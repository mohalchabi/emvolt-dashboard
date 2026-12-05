import { prisma } from "@/lib/db";
import { sendSms } from "@/lib/notify/unifonic-sms";

/**
 * Handing out unassigned imported leads, best first, dealt one at a time in
 * turn so nobody's share is all the oldest numbers.
 *
 * Shared by the admin's "Hand out leads" button and the daily handout, so both
 * pick the same leads the same way.
 */

export type DealPlan = { staffId: string; count: number }[];
export type Dealt = { staffId: string; name: string; count: number };

export async function dealLeads(opts: {
  plan: DealPlan;
  /** One imported list, or every imported list when left out. */
  batch?: string;
  /**
   * Only hand someone leads from their own section (or leads with none). On
   * for the daily handout, which no one is watching; off for the button, where
   * the admin has already chosen the list.
   */
  matchSection: boolean;
  /** Recorded as the author of each "Assigned to …" note. */
  authorId: string;
  /** Appended to that note, e.g. " (daily handout)". */
  note?: string;
}): Promise<Dealt[]> {
  const plan = opts.plan.filter((p) => p.count > 0);
  if (plan.length === 0) return [];

  const staff = await prisma.staff.findMany({
    where: { id: { in: plan.map((p) => p.staffId) }, active: true },
    select: { id: true, name: true, phone: true, section: true },
  });
  const active = plan.filter((p) => staff.some((s) => s.id === p.staffId));
  const total = active.reduce((sum, p) => sum + p.count, 0);
  if (total === 0) return [];

  // Enough headroom that a section filter can still find everyone's share.
  const pool = await prisma.lead.findMany({
    where: {
      archivedAt: null,
      assignedStaffId: null,
      status: "new",
      importBatch: opts.batch ?? { not: null },
    },
    orderBy: [{ importRank: "asc" }, { createdAt: "asc" }],
    take: Math.min(total * 4, 5000),
    select: { id: true, section: true },
  });

  const hands = new Map(active.map((p) => [p.staffId, [] as string[]]));
  const taken = new Set<string>();
  const fits = (staffId: string, section: string | null) => {
    if (!opts.matchSection) return true;
    const mine = staff.find((s) => s.id === staffId)?.section ?? null;
    return mine === null || section === null || section === mine;
  };

  // Deal like cards: one each in turn until everyone is full or the pool runs dry.
  let dealtThisRound = true;
  while (dealtThisRound) {
    dealtThisRound = false;
    for (const p of active) {
      const hand = hands.get(p.staffId)!;
      if (hand.length >= p.count) continue;
      const next = pool.find((l) => !taken.has(l.id) && fits(p.staffId, l.section));
      if (!next) continue;
      taken.add(next.id);
      hand.push(next.id);
      dealtThisRound = true;
    }
  }

  const nameOf = (id: string) => staff.find((s) => s.id === id)!.name;
  await prisma.$transaction(
    [...hands].flatMap(([staffId, ids]) =>
      ids.length === 0
        ? []
        : [
            prisma.lead.updateMany({ where: { id: { in: ids } }, data: { assignedStaffId: staffId } }),
            prisma.activityLog.createMany({
              data: ids.map((leadId) => ({
                leadId,
                authorId: opts.authorId,
                text: `Assigned to ${nameOf(staffId)}.${opts.note ?? ""}`,
              })),
            }),
          ]
    )
  );

  for (const s of staff) {
    const count = hands.get(s.id)?.length ?? 0;
    if (s.phone && count > 0) {
      await sendSms(s.phone, `${count} new leads assigned to you. Open the app to start reaching out.`).catch((err) =>
        console.error(`Failed to SMS ${s.phone} about assigned leads:`, err)
      );
    }
  }

  return active.map((p) => ({ staffId: p.staffId, name: nameOf(p.staffId), count: hands.get(p.staffId)!.length }));
}

/** Unassigned imported leads still waiting, per section. */
export async function handoutPool() {
  const rows = await prisma.lead.groupBy({
    by: ["section"],
    where: { archivedAt: null, assignedStaffId: null, status: "new", importBatch: { not: null } },
    _count: { _all: true },
  });
  return Object.fromEntries(rows.map((r) => [r.section ?? "none", r._count._all])) as Record<string, number>;
}
