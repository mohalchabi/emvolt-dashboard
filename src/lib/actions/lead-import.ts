"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireRole } from "@/lib/auth-helpers";
import { normalizeSaudiPhone } from "@/lib/phone";
import { SECTIONS, TRAINING_TYPES } from "@/lib/constants";
import { dealLeads } from "@/lib/lead-dealing";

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
    const active = await prisma.staff.count({ where: { id: { in: plan.map((p) => p.staffId) }, active: true } });
    if (active !== new Set(plan.map((p) => p.staffId)).size) {
      return { ok: false, error: "One of the people chosen is no longer active. Reload the page." };
    }

    const assigned = await dealLeads({ plan, batch, matchSection: false, authorId: session.user.id });
    if (assigned.every((a) => a.count === 0)) {
      return { ok: false, error: "There are no unassigned leads left in this list." };
    }

    const remaining = await prisma.lead.count({
      where: { importBatch: batch, archivedAt: null, assignedStaffId: null, status: "new" },
    });

    revalidatePath("/leads");
    revalidatePath("/leads/import");
    revalidatePath("/my-leads");
    return { ok: true, assigned, remaining };
  } catch (err) {
    console.error("assignFromImport failed", err);
    return { ok: false, error: "Could not assign the leads. Nothing was changed." };
  }
}

const dailySchema = z.object({
  plan: z.array(z.object({ staffId: z.string().min(1), count: z.number().int().min(0).max(200) })),
});

export type SaveDailyResult = { ok: true; people: number } | { ok: false; error: string };

/**
 * Sets who gets leads every working morning and how many. Replaces the whole
 * plan, so clearing someone's number takes them out of it.
 */
export async function saveDailyHandout(input: z.input<typeof dailySchema>): Promise<SaveDailyResult> {
  await requireRole(["admin"]);
  const parsed = dailySchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Each daily number has to be between 0 and 200." };
  const plan = parsed.data.plan.filter((p) => p.count > 0);

  try {
    await prisma.$transaction([
      prisma.leadAutoAssign.deleteMany({}),
      prisma.leadAutoAssign.createMany({ data: plan.map((p) => ({ staffId: p.staffId, dailyCount: p.count })) }),
    ]);
    revalidatePath("/leads/import");
    return { ok: true, people: plan.length };
  } catch (err) {
    console.error("saveDailyHandout failed", err);
    return { ok: false, error: "Could not save the daily handout. Nothing was changed." };
  }
}
