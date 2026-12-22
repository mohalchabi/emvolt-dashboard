import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth-helpers";
import { MANAGER_ROLES } from "@/lib/constants";
import { getDictionary } from "@/lib/i18n";
import { getStaffDay, getStaffHistory } from "@/lib/daily-report";
import { gymDayFromKey, gymDayKey, gymMinuteOfDay, startOfGymDay } from "@/lib/time";
import { buildEodHtml } from "@/lib/eod-pdf/html";
import { htmlToPdf } from "@/lib/eod-pdf/render";

// Starting a browser is the slow part; a cold one can take several seconds.
export const maxDuration = 60;

/** The hour (gym time) after which today's report counts as final. */
const FINAL_HOUR = 22;

/**
 * One person's end-of-day report as a PDF.
 *
 * Made on request rather than stored, so a session closed out late or a lead
 * logged after the fact is always reflected, and any past day can be pulled
 * again. Before 10 pm today's report is marked as still in progress.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ staffId: string }> }) {
  await requireRole([...MANAGER_ROLES]);
  const { staffId } = await ctx.params;
  const { locale, t } = await getDictionary();

  const dayParam = req.nextUrl.searchParams.get("day");
  const day = (dayParam ? gymDayFromKey(dayParam) : null) ?? startOfGymDay();
  const now = new Date();
  const isToday = gymDayKey(day) === gymDayKey(now);
  const final = !isToday || gymMinuteOfDay(now) >= FINAL_HOUR * 60;

  const [staffDay, history] = await Promise.all([getStaffDay(staffId, day), getStaffHistory(staffId, day, 7)]);
  if (!staffDay) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const html = buildEodHtml({
    day: staffDay,
    history,
    locale,
    t: t.eodPdf,
    hoursShort: t.attendance.hoursShort,
    minutesShort: t.attendance.minutesShort,
    origin: req.nextUrl.origin,
    final,
    generatedAt: now,
  });

  const key = gymDayKey(day);
  const pdf = await htmlToPdf(html, `EmVolt · ${key}`);
  // "Nermeen Daily Report 21-12-2026.pdf": the name a manager sees when it
  // lands in WhatsApp, so it reads as words rather than a slug.
  const [y, m, d] = key.split("-");
  const person = staffDay.staff.name.replace(/[\\/:*?"<>|\r\n]+/g, " ").trim() || "Staff";
  const filename = `${person} Daily Report ${d}-${m}-${y}.pdf`;
  // Plain-ASCII fallback for the few clients that ignore filename*.
  const asciiName = filename.replace(/[^\x20-\x7E]+/g, "").replace(/\s+/g, " ").trim() || `Daily Report ${d}-${m}-${y}.pdf`;

  return new NextResponse(Buffer.from(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${asciiName.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Cache-Control": "private, no-store",
    },
  });
}
