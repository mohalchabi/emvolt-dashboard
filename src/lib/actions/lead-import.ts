"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireRole } from "@/lib/auth-helpers";
import { normalizeSaudiPhone } from "@/lib/phone";
import { SECTIONS, TRAINING_TYPES } from "@/lib/constants";
import { sendSms } from "@/lib/notify/unifonic-sms";

/**
 * Replacing the lead list from a spreadsheet, in three steps the import page
 * runs in order: archive what is there, add the new numbers in chunks, then
 * hand out the first batch.
 *
 * Every step returns its result as data. Next redacts thrown messages in
 * production, and an admin halfway through a nine-thousand-row import needs
 * to know which step stopped and why, not a digest.
 *
 * Admin only. Bulk changes to who works which leads stay with the owner.
 */

export type ArchiveResult = { ok: true; archived: number } | { ok: false; error: string };

/** Takes every working lead off everyone's lists. History and reports keep them. */
export async function archiveActiveLeads(): Promise<ArchiveResult> {
  await requireRole(["admin"]);
  try {
    const { count } = await prisma.lead.updateMany({
      where: { archivedAt: null },
      data: { archivedAt: new Date(), assignedStaffId: null },
    });
    revalidatePath("/leads");
    revalidatePath("/my-leads");
    return { ok: true, archived: count };
  } catch (err) {
    console.error("archiveActiveLeads failed", err);
    return { ok: false, error: "Could not archive the current leads. Nothing was imported." };
  }
}

const chunkSchema = z.object({
  batch: z.string().trim().min(1).max(80),
  section: z.enum(SECTIONS).nullable(),
  interestedIn: z.enum(TRAINING_TYPES),
  rows: z
    .array(
      z.object({
        phone: z.string().max(40),
        name: z.string().max(120).nullable(),
        rank: z.number().int().min(0),
      })
    )
    .min(1)
    .max(1000),
});

export type ImportChunkResult =
  | { ok: true; created: number; skippedClients: number; skippedExisting: number; invalid: number }
  | { ok: false; error: string };

/**
 * Adds one chunk. Safe to send twice: a number already on a working lead is
 * skipped, so retrying after a dropped connection doesn't duplicate anyone.
 * Numbers that belong to current clients are skipped too, so nobody cold-calls
 * a customer.
 */
export async function importLeadChunk(input: z.input<typeof chunkSchema>): Promise<ImportChunkResult> {
  await requireRole(["admin"]);
  const parsed = chunkSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That chunk of the file wasn't in the expected shape." };
  const { batch, section, interestedIn, rows } = parsed.data;

  try {
    // Re-checked here: the browser's cleaning is a convenience, not a guarantee.
    const clean = new Map<string, { name: string | null; rank: number }>();
    let invalid = 0;
    for (const r of rows) {
      const phone = normalizeSaudiPhone(r.phone);
      if (!phone) invalid++;
      else if (!clean.has(phone)) clean.set(phone, { name: r.name, rank: r.rank });
    }
    const phones = [...clean.keys()];

    // Client phones were typed in by hand over the years, so compare them in
    // the same normalised shape rather than as stored.
    const clientPhones = new Set(
      (await prisma.client.findMany({ select: { phone: true } }))
        .map((c) => normalizeSaudiPhone(c.phone))
        .filter((p): p is string => p !== null)
    );
    const working = new Set(
      (
        await prisma.lead.findMany({
          where: { archivedAt: null, phone: { in: phones } },
          select: { phone: true },
        })
      ).map((l) => l.phone)
    );

    let skippedClients = 0;
    let skippedExisting = 0;
    const data = [];
    for (const phone of phones) {
      if (clientPhones.has(phone)) {
        skippedClients++;
        continue;
      }
      if (working.has(phone)) {
        skippedExisting++;
        continue;
      }
      const { name, rank } = clean.get(phone)!;
      data.push({
        // No name in the list: the last four digits keep rows tellable apart
        // until the trainer learns the name on the call and edits it.
        name: name ?? `Lead ${phone.slice(-4)}`,
        phone,
        source: "bulk_import",
        interestedIn,
        section,
        status: "new",
        importBatch: batch,
        importRank: rank,
      });
    }

    if (data.length > 0) await prisma.lead.createMany({ data });
    return { ok: true, created: data.length, skippedClients, skippedExisting, invalid };
  } catch (err) {
    console.error("importLeadChunk failed", err);
    return { ok: false, error: "The database refused this chunk. Retrying is safe." };
  }
}

const assignSchema = z.object({
  batch: z.string().trim().min(1).max(80),
  plan: z
    .array(z.object({ staffId: z.string().min(1), count: z.number().int().min(1).max(1000) }))
    .min(1),
});

export type AssignResult =
  | { ok: true; assigned: { staffId: string; name: string; count: number }[]; remaining: number }
  | { ok: false; error: string };

/**
 * Hands out the next unassigned leads from a list, best first, dealt round
 * robin so nobody's thirty are all the oldest numbers.
 */
export async function assignFromImport(input: z.input<typeof assignSchema>): Promise<AssignResult> {
  const session = await requireRole(["admin"]);
  const parsed = assignSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Choose at least one person and how many leads they get." };
  const { batch, plan } = parsed.data;

  try {
    const staff = await prisma.staff.findMany({
      where: { id: { in: plan.map((p) => p.staffId) }, active: true },
      select: { id: true, name: true, phone: true },
    });
    if (staff.length !== new Set(plan.map((p) => p.staffId)).size) {
      return { ok: false, error: "One of the people chosen is no longer active. Reload the page." };
    }

    const wanted = plan.reduce((sum, p) => sum + p.count, 0);
    const pool = await prisma.lead.findMany({
      where: { importBatch: batch, archivedAt: null, assignedStaffId: null, status: "new" },
      orderBy: { importRank: "asc" },
      take: wanted,
      select: { id: true },
    });
    if (pool.length === 0) return { ok: false, error: "There are no unassigned leads left in this list." };

    // Deal like cards: one each in turn, skipping anyone whose count is full.
    const hands = new Map(plan.map((p) => [p.staffId, [] as string[]]));
    let i = 0;
    for (const lead of pool) {
      for (let tries = 0; tries < plan.length; tries++) {
        const p = plan[(i + tries) % plan.length];
        const hand = hands.get(p.staffId)!;
        if (hand.length < p.count) {
          hand.push(lead.id);
          i = (i + tries + 1) % plan.length;
          break;
        }
      }
    }

    await prisma.$transaction(
      [...hands].flatMap(([staffId, ids]) => {
        if (ids.length === 0) return [];
        const name = staff.find((s) => s.id === staffId)!.name;
        return [
          prisma.lead.updateMany({ where: { id: { in: ids } }, data: { assignedStaffId: staffId } }),
          prisma.activityLog.createMany({
            data: ids.map((leadId) => ({ leadId, authorId: session.user.id, text: `Assigned to ${name}.` })),
          }),
        ];
      })
    );

    for (const s of staff) {
      const count = hands.get(s.id)!.length;
      if (s.phone && count > 0) {
        await sendSms(s.phone, `${count} new leads assigned to you. Open the app to start reaching out.`).catch((err) =>
          console.error(`Failed to SMS ${s.phone} about imported leads:`, err)
        );
      }
    }

    const remaining = await prisma.lead.count({
      where: { importBatch: batch, archivedAt: null, assignedStaffId: null, status: "new" },
    });

    revalidatePath("/leads");
    revalidatePath("/leads/import");
    revalidatePath("/my-leads");
    return {
      ok: true,
      assigned: staff.map((s) => ({ staffId: s.id, name: s.name, count: hands.get(s.id)!.length })),
      remaining,
    };
  } catch (err) {
    console.error("assignFromImport failed", err);
    return { ok: false, error: "Could not assign the leads. Nothing was changed." };
  }
}
