import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { dealLeads } from "@/lib/lead-dealing";
import { gymDayKey, startOfGymDay } from "@/lib/time";

/**
 * The morning lead handout: everyone in the daily plan gets their number of
 * fresh leads from the imported lists, best first, from their own section.
 *
 * Runs every morning (07:00 Riyadh, see vercel.json) and does nothing on a
 * Friday, the studio's day off for calling. The day is claimed in the database
 * before a single lead moves, so a retried or doubled call can't hand out a
 * second batch.
 */

// Same arrangement as the trainer reminders: Vercel Cron sends the secret when
// CRON_SECRET is set. The claim below keeps an outside call to at most the
// handout that was going to happen that day anyway.
function isAuthorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  return request.headers.get("authorization") === `Bearer ${secret}`;
}

const FRIDAY = 5;

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const now = new Date();
  const dayKey = gymDayKey(now);
  if (new Date(`${dayKey}T00:00:00Z`).getUTCDay() === FRIDAY) {
    return NextResponse.json({ day: dayKey, skipped: "friday" });
  }

  const plan = await prisma.leadAutoAssign.findMany({
    where: { staff: { active: true } },
    select: { staffId: true, dailyCount: true },
  });
  if (plan.length === 0) return NextResponse.json({ day: dayKey, skipped: "no plan" });

  // Assignment notes need an author; the handout is the owner's standing order.
  const admin = await prisma.staff.findFirst({
    where: { role: "admin", active: true },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!admin) return NextResponse.json({ day: dayKey, skipped: "no active admin" });

  const day = startOfGymDay(now);
  try {
    await prisma.leadAutoAssignRun.create({ data: { day } });
  } catch {
    // Primary key taken: today's handout already ran.
    return NextResponse.json({ day: dayKey, skipped: "already ran today" });
  }

  try {
    const dealt = await dealLeads({
      plan: plan.map((p) => ({ staffId: p.staffId, count: p.dailyCount })),
      matchSection: true,
      authorId: admin.id,
      note: " (daily handout)",
    });
    const assigned = dealt.reduce((sum, d) => sum + d.count, 0);
    await prisma.leadAutoAssignRun.update({ where: { day }, data: { assigned } });
    return NextResponse.json({ day: dayKey, assigned, people: dealt });
  } catch (err) {
    // Nothing was assigned (the deal is one transaction), so release the day
    // and let a retry try again.
    console.error("Daily lead handout failed:", err);
    await prisma.leadAutoAssignRun.delete({ where: { day } }).catch(() => {});
    return NextResponse.json({ day: dayKey, error: "handout failed" }, { status: 500 });
  }
}
