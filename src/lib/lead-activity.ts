import { prisma } from "@/lib/db";
import { periodRange, type ReportPeriod } from "@/lib/report-periods";
import { addGymDays, eachGymDay, endOfGymDay, gymDayKey, startOfGymDay } from "@/lib/time";
import { DAILY_LEAD_TARGET } from "@/lib/constants";

/**
 * Who is working their leads, and who isn't.
 *
 * Counts attempts and the people behind them separately on purpose. Ten
 * attempts can be one lead rung ten times, which is not what "call ten a day"
 * asks for, so the figure that matters is how many different leads were
 * reached. Both are reported so the difference is visible rather than hidden
 * in an average.
 */
export type LeadActivityRow = {
  staff: { id: string; name: string; role: string };
  /** Open leads sitting with them right now. */
  assigned: number;
  /** Of those, how many have never been contacted by anyone. */
  neverContacted: number;
  attempts: number;
  leadsReached: number;
  outcomes: Record<string, number>;
  lastContactAt: Date | null;
  /** Days in the period on which they logged at least one contact. */
  activeDays: number;
  /** Of those, how many cleared the daily minimum. */
  daysMetTarget: number;
};

const OPEN_LEAD_STATUSES = ["new", "contacted", "trial_scheduled", "trial_completed"];

function countDaysMeetingTarget(attempts: { leadId: string; createdAt: Date }[]): number {
  const leadsByDay = new Map<string, Set<string>>();
  for (const a of attempts) {
    const key = gymDayKey(a.createdAt);
    const set = leadsByDay.get(key) ?? new Set<string>();
    set.add(a.leadId);
    leadsByDay.set(key, set);
  }
  return [...leadsByDay.values()].filter((s) => s.size >= DAILY_LEAD_TARGET).length;
}

export async function getLeadActivity(period: ReportPeriod): Promise<LeadActivityRow[]> {
  const { start, end } = periodRange(period);
  const window = start ? { gte: start, lte: end } : { lte: end };

  const [staff, attempts, assigned, uncontacted] = await Promise.all([
    // Everyone who could be working leads, so a trainer who did nothing still
    // appears with a zero rather than dropping off the report entirely.
    prisma.staff.findMany({
      where: { active: true, role: { in: ["trainer", "front_desk", "trainer_manager"] } },
      select: { id: true, name: true, role: true },
      orderBy: { name: "asc" },
    }),
    prisma.leadContactAttempt.findMany({
      where: { createdAt: window },
      select: { staffId: true, leadId: true, outcome: true, createdAt: true },
    }),
    prisma.lead.groupBy({
      by: ["assignedStaffId"],
      where: { status: { in: OPEN_LEAD_STATUSES }, assignedStaffId: { not: null } },
      _count: { _all: true },
    }),
    prisma.lead.findMany({
      where: {
        status: { in: OPEN_LEAD_STATUSES },
        assignedStaffId: { not: null },
        contactAttempts: { none: {} },
      },
      select: { assignedStaffId: true },
    }),
  ]);

  const assignedBy = new Map(assigned.map((a) => [a.assignedStaffId as string, a._count._all]));
  const neverBy = new Map<string, number>();
  for (const l of uncontacted) {
    const id = l.assignedStaffId as string;
    neverBy.set(id, (neverBy.get(id) ?? 0) + 1);
  }

  const byStaff = new Map<string, typeof attempts>();
  for (const a of attempts) {
    const list = byStaff.get(a.staffId);
    if (list) list.push(a);
    else byStaff.set(a.staffId, [a]);
  }

  return staff.map((person) => {
    const mine = byStaff.get(person.id) ?? [];
    const outcomes: Record<string, number> = {};
    for (const a of mine) outcomes[a.outcome] = (outcomes[a.outcome] ?? 0) + 1;

    return {
      staff: person,
      assigned: assignedBy.get(person.id) ?? 0,
      neverContacted: neverBy.get(person.id) ?? 0,
      attempts: mine.length,
      leadsReached: new Set(mine.map((a) => a.leadId)).size,
      outcomes,
      lastContactAt: mine.reduce<Date | null>(
        (latest, a) => (latest === null || a.createdAt > latest ? a.createdAt : latest),
        null
      ),
      activeDays: new Set(mine.map((a) => gymDayKey(a.createdAt))).size,
      // Counted per day rather than over the period: five a day is the ask,
      // and twenty in one Monday does not make the rest of the week fine.
      daysMetTarget: countDaysMeetingTarget(mine),
    };
  });
}

/**
 * Where each person's leads stand right now, by what last happened on them.
 * "Not contacted" is the number to watch: leads handed out and never touched.
 */
export const LEAD_STATES = [
  "converted",
  "booked_trial",
  "interested_later",
  "no_answer",
  "declined",
  "not_contacted",
] as const;
export type LeadState = (typeof LEAD_STATES)[number];

export type LeadWork = {
  people: {
    id: string;
    name: string;
    role: string;
    /** Different leads reached today, against the daily minimum. */
    today: number;
    trialsBooked: number;
    signedUp: number;
    states: Record<LeadState, number>;
  }[];
  /** One point per gym day: different leads reached, keyed by staff id. */
  daily: ({ day: string } & Record<string, number | string>)[];
  feed: {
    id: string;
    at: Date;
    staffId: string;
    staffName: string;
    lead: { id: string; name: string; phone: string };
    method: string;
    outcome: string;
    notes: string | null;
  }[];
};

/** A chart of every day since the studio opened says nothing; a month does. */
const MAX_CHART_DAYS = 31;

export async function getLeadWork(period: ReportPeriod, staffIds: string[], onlyStaff?: string): Promise<LeadWork> {
  const { start, end } = periodRange(period);
  const now = new Date();
  const chartEnd = end < now ? end : now;
  const chartStart = start && start > addGymDays(chartEnd, -(MAX_CHART_DAYS - 1)) ? start : addGymDays(chartEnd, -(MAX_CHART_DAYS - 1));
  const window = start ? { gte: start, lte: end } : { lte: end };

  const [staff, attempts, todays, leads, conversions, feed] = await Promise.all([
    prisma.staff.findMany({ where: { id: { in: staffIds } }, select: { id: true, name: true, role: true }, orderBy: { name: "asc" } }),
    prisma.leadContactAttempt.findMany({
      where: { staffId: { in: staffIds }, createdAt: { gte: startOfGymDay(chartStart), lte: chartEnd } },
      select: { staffId: true, leadId: true, createdAt: true },
    }),
    prisma.leadContactAttempt.findMany({
      where: { staffId: { in: staffIds }, createdAt: { gte: startOfGymDay(now), lte: endOfGymDay(now) } },
      select: { staffId: true, leadId: true },
    }),
    prisma.lead.findMany({
      where: { assignedStaffId: { in: staffIds }, archivedAt: null },
      select: {
        assignedStaffId: true,
        status: true,
        contactAttempts: { orderBy: { createdAt: "desc" }, take: 1, select: { outcome: true } },
      },
    }),
    prisma.client.findMany({
      where: { createdAt: window, convertedFromLead: { assignedStaffId: { in: staffIds } } },
      select: { convertedFromLead: { select: { assignedStaffId: true } } },
    }),
    prisma.leadContactAttempt.findMany({
      where: { staffId: onlyStaff ? onlyStaff : { in: staffIds }, createdAt: window },
      orderBy: { createdAt: "desc" },
      take: 40,
      select: {
        id: true,
        createdAt: true,
        staffId: true,
        method: true,
        outcome: true,
        notes: true,
        staff: { select: { name: true } },
        lead: { select: { id: true, name: true, phone: true } },
      },
    }),
  ]);

  const trials = await prisma.leadContactAttempt.groupBy({
    by: ["staffId"],
    where: { staffId: { in: staffIds }, outcome: "booked_trial", createdAt: window },
    _count: { _all: true },
  });

  // Different leads per person per day, the same way the daily minimum counts.
  const perDay = new Map<string, Map<string, Set<string>>>();
  for (const a of attempts) {
    const key = gymDayKey(a.createdAt);
    const day = perDay.get(key) ?? new Map<string, Set<string>>();
    const set = day.get(a.staffId) ?? new Set<string>();
    set.add(a.leadId);
    day.set(a.staffId, set);
    perDay.set(key, day);
  }
  const daily = eachGymDay(chartStart, chartEnd).map((d) => {
    const key = gymDayKey(d);
    const point: { day: string } & Record<string, number | string> = { day: key };
    for (const s of staff) point[s.id] = perDay.get(key)?.get(s.id)?.size ?? 0;
    return point;
  });

  const people = staff.map((s) => {
    const states = Object.fromEntries(LEAD_STATES.map((k) => [k, 0])) as Record<LeadState, number>;
    for (const l of leads) {
      if (l.assignedStaffId !== s.id) continue;
      const last = l.contactAttempts[0]?.outcome;
      const state: LeadState =
        l.status === "converted"
          ? "converted"
          : l.status === "lost"
            ? "declined"
            : // A trial booked straight on the calendar has no "booked" call logged.
              l.status === "trial_scheduled" || l.status === "trial_completed"
              ? "booked_trial"
              : last && (LEAD_STATES as readonly string[]).includes(last)
              ? (last as LeadState)
              : last
                ? "no_answer"
                : "not_contacted";
      states[state]++;
    }
    return {
      ...s,
      today: new Set(todays.filter((a) => a.staffId === s.id).map((a) => a.leadId)).size,
      trialsBooked: trials.find((t) => t.staffId === s.id)?._count._all ?? 0,
      signedUp: conversions.filter((c) => c.convertedFromLead?.assignedStaffId === s.id).length,
      states,
    };
  });

  return {
    people,
    daily,
    feed: feed.map((f) => ({
      id: f.id,
      at: f.createdAt,
      staffId: f.staffId,
      staffName: f.staff.name,
      lead: f.lead,
      method: f.method,
      outcome: f.outcome,
      notes: f.notes,
    })),
  };
}
