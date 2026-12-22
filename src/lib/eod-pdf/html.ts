import { label, DAILY_LEAD_TARGET } from "@/lib/constants";
import { formatGymTime, gymMinuteOfDay, GYM_TIME_ZONE } from "@/lib/time";
import { formatWorked } from "@/lib/attendance-summary";
import type { HistoryDay, StaffDay } from "@/lib/daily-report";
import type { Dictionary, Locale } from "@/lib/i18n";

/**
 * The end-of-day report as one self-contained HTML document, for headless
 * Chrome to print.
 *
 * Written as a string rather than rendered from the app's React components:
 * the PDF is printed on white paper and shared in WhatsApp, so it wants its
 * own light, dense layout, and charts drawn as plain SVG print sharper than
 * the interactive ones on screen. Chrome does the Arabic shaping and the
 * right-to-left layout, which is the whole reason for printing with a browser.
 */
export type EodInput = {
  day: StaffDay;
  history: HistoryDay[];
  locale: Locale;
  t: Dictionary["eodPdf"];
  hoursShort: string;
  minutesShort: string;
  /** Origin the logo is served from, e.g. https://emvolt-dashboard.vercel.app */
  origin: string;
  /** Whether the day is over (a past day, or today after 10 pm). */
  final: boolean;
  generatedAt: Date;
};

const BLUE = "#0189FF";
const INK = "#0B1220";
const MUTED = "#5A6B85";
const LINE = "#E3E9F2";

const STATUS_COLOURS: Record<string, string> = {
  completed: BLUE,
  scheduled: "#9AA8BC",
  cancelled: "#EF4444",
  no_show: "#F59E0B",
};

/** Same order as the funnel: best result first. */
const OUTCOMES = ["booked_trial", "interested_later", "no_answer", "not_interested"] as const;
const OUTCOME_COLOURS: Record<string, string> = {
  booked_trial: "#10B981",
  interested_later: BLUE,
  no_answer: "#9AA8BC",
  not_interested: "#EF4444",
};

export function buildEodHtml(input: EodInput): string {
  const { day, history, locale, t, final, generatedAt } = input;
  const rtl = locale === "ar";
  const done = day.classes.filter((c) => c.status === "completed").length;
  const trials = day.contacts.filter((c) => c.outcome === "booked_trial").length;
  const time = (d: Date) => formatGymTime(d, locale);
  const worked =
    day.workedMinutes === null ? "—" : formatWorked(day.workedMinutes, input.hoursShort, input.minutesShort);

  const status = final
    ? `<span class="chip ok">${esc(t.final)}</span>`
    : `<span class="chip warn">${esc(t.inProgress.replace("{time}", time(generatedAt)))}</span>`;

  const kpis = [
    kpi(
      t.hoursWorked,
      worked,
      day.startedAt && !day.endedAt ? `${shiftText(day, time)} · ${t.notClockedOut}` : shiftText(day, time),
      day.startedAt !== null && day.endedAt === null ? "warn" : ""
    ),
    kpi(t.sessionsDone, String(done), t.ofScheduled.replace("{total}", String(day.classes.length)), ""),
    kpi(
      t.leadsReached,
      String(day.leadsReached),
      t.target.replace("{target}", String(DAILY_LEAD_TARGET)),
      day.metTarget ? "ok" : "bad"
    ),
    kpi(t.trialsBooked, String(trials), "", trials > 0 ? "ok" : ""),
  ].join("");

  return `<!doctype html>
<html lang="${locale}" dir="${rtl ? "rtl" : "ltr"}"><head><meta charset="utf-8">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@600&family=Space+Grotesk:wght@500;700&family=Tajawal:wght@500;700;800&display=block" rel="stylesheet">
<style>${css(rtl)}</style></head><body>
<header class="band">
  <div class="brand"><img src="${esc(input.origin)}/logo-mark-white.png" alt=""><div><div class="kicker">EMVOLT</div><div class="title">${esc(t.title)}</div></div></div>
  <div class="who"><div class="name"><bdi>${esc(day.staff.name)}</bdi></div><div class="sub">${esc(label(day.staff.role, locale))} · <bdi>${esc(longDate(day.day, locale))}</bdi></div></div>
</header>
<div class="statusrow">${status}</div>
<section class="kpis">${kpis}</section>

<section class="card"><h2>${esc(t.timeline)}</h2>${timelineSvg(day, t, locale, final, generatedAt)}</section>

<div class="two">
  <section class="card"><h2>${esc(t.outcomes)}</h2>${outcomesSvg(day, t, locale)}</section>
  <section class="card"><h2>${esc(t.last7)} · ${esc(t.leadsPerDay)}</h2>${historySvg(history, (h) => h.leadsReached, DAILY_LEAD_TARGET, locale, BLUE)}</section>
</div>
<div class="two">
  <section class="card"><h2>${esc(t.last7)} · ${esc(t.sessionsPerDay)}</h2>${historySvg(history, (h) => h.sessionsDone, null, locale, "#10B981")}</section>
  <section class="card"><h2>${esc(t.last7)} · ${esc(t.hoursPerDay)}</h2>${historySvg(history, (h) => (h.workedMinutes === null ? 0 : Math.round((h.workedMinutes / 60) * 10) / 10), null, locale, "#7C5CFF")}</section>
</div>

<section class="card"><h2>${esc(t.clockEvents)}</h2>${clockTable(day, t, locale)}</section>
<section class="card"><h2>${esc(t.sessions)} <span class="count">${done}/${day.classes.length}</span></h2>${sessionsTable(day, t, locale)}</section>
<section class="card"><h2>${esc(t.outreach)} <span class="count">${day.contacts.length}</span></h2>${outreachTable(day, t, locale)}</section>
${notesBlock(day, input)}
<footer>${esc(t.generated.replace("{date}", longDate(generatedAt, locale)).replace("{time}", time(generatedAt)))}</footer>
</body></html>`;
}

function shiftText(day: StaffDay, time: (d: Date) => string): string {
  if (!day.startedAt) return "—";
  return `${time(day.startedAt)} → ${day.endedAt ? time(day.endedAt) : "…"}`;
}

function kpi(title: string, value: string, sub: string, tone: string): string {
  return `<div class="kpi ${tone}"><div class="k">${esc(title)}</div><div class="v"><bdi>${esc(value)}</bdi></div>${
    sub ? `<div class="s"><bdi>${esc(sub)}</bdi></div>` : ""
  }</div>`;
}

/* ---------- charts ---------- */

function timelineSvg(day: StaffDay, t: Dictionary["eodPdf"], locale: Locale, final: boolean, now: Date): string {
  const marks: number[] = [];
  if (day.startedAt) marks.push(gymMinuteOfDay(day.startedAt));
  if (day.endedAt) marks.push(gymMinuteOfDay(day.endedAt));
  for (const c of day.classes) marks.push(gymMinuteOfDay(c.at), gymMinuteOfDay(c.at) + 30);
  for (const c of day.contacts) marks.push(gymMinuteOfDay(c.at));
  // A working day's usual span, widened to whatever actually happened.
  let from = 8 * 60;
  let to = 22 * 60;
  for (const m of marks) {
    from = Math.min(from, Math.floor(m / 60) * 60);
    to = Math.max(to, Math.ceil(m / 60) * 60);
  }
  to = Math.min(to, 24 * 60);

  const W = 760;
  const L = 112;
  const R = 12;
  const x = (m: number) => L + ((m - from) / (to - from)) * (W - L - R);
  const rows = [
    { y: 30, label: t.shiftBar },
    { y: 74, label: t.sessionsRow },
    { y: 118, label: t.outreachRow },
  ];
  const H = 156;
  let g = "";
  for (let h = from; h <= to; h += 60) {
    g += `<line x1="${x(h)}" y1="14" x2="${x(h)}" y2="${H - 22}" stroke="${LINE}" stroke-width="1"/>`;
    g += `<text x="${x(h)}" y="${H - 6}" class="tick" text-anchor="middle">${String((h / 60) % 24).padStart(2, "0")}</text>`;
  }
  for (const r of rows) {
    g += `<text x="0" y="${r.y + 5}" class="rowlabel">${esc(r.label)}</text>`;
    g += `<line x1="${L}" y1="${r.y}" x2="${W - R}" y2="${r.y}" stroke="#F1F4F9" stroke-width="18" stroke-linecap="round"/>`;
  }
  // Shift
  if (day.startedAt) {
    const s = gymMinuteOfDay(day.startedAt);
    const open = !day.endedAt;
    const e = day.endedAt ? gymMinuteOfDay(day.endedAt) : final ? s : Math.max(s, gymMinuteOfDay(now));
    g += `<rect x="${x(s)}" y="${rows[0].y - 9}" width="${Math.max(4, x(e) - x(s))}" height="18" rx="9" fill="${BLUE}" ${open ? 'fill-opacity=".35" stroke="' + BLUE + '" stroke-dasharray="4 3"' : ""}/>`;
  }
  // Sessions: 20-minute blocks coloured by how they ended.
  for (const c of day.classes) {
    const s = gymMinuteOfDay(c.at);
    g += `<rect x="${x(s)}" y="${rows[1].y - 9}" width="${Math.max(6, x(s + 20) - x(s))}" height="18" rx="4" fill="${STATUS_COLOURS[c.status] ?? "#9AA8BC"}"/>`;
  }
  // Outreach: one tick per attempt, coloured by outcome.
  for (const c of day.contacts) {
    const m = gymMinuteOfDay(c.at);
    g += `<rect x="${x(m) - 1.5}" y="${rows[2].y - 10}" width="3" height="20" rx="1.5" fill="${OUTCOME_COLOURS[c.outcome] ?? MUTED}"/>`;
  }
  const legend =
    ["completed", "scheduled", "cancelled", "no_show"]
      .map((s) => `<span><i style="background:${STATUS_COLOURS[s]}"></i>${esc(label(s, locale))}</span>`)
      .join("") +
    OUTCOMES.map((o) => `<span><i class="tickkey" style="background:${OUTCOME_COLOURS[o]}"></i>${esc(label(o, locale))}</span>`).join("");
  return `<div class="ltr"><svg viewBox="0 0 ${W} ${H}" width="100%">${g}</svg></div><div class="legend">${legend}</div>`;
}

function outcomesSvg(day: StaffDay, t: Dictionary["eodPdf"], locale: Locale): string {
  if (day.contacts.length === 0) return `<p class="empty">${esc(t.noOutreach)}</p>`;
  const max = Math.max(1, ...OUTCOMES.map((o) => day.outcomeCounts[o] ?? 0));
  const rows = OUTCOMES.map((o) => {
    const n = day.outcomeCounts[o] ?? 0;
    return `<div class="hbar"><span class="hl">${esc(label(o, locale))}</span><span class="track"><span style="width:${(n / max) * 100}%;background:${OUTCOME_COLOURS[o]}"></span></span><b>${n}</b></div>`;
  }).join("");
  return `<div class="hbars">${rows}</div>`;
}

function historySvg(
  history: HistoryDay[],
  value: (h: HistoryDay) => number,
  target: number | null,
  locale: Locale,
  colour: string
): string {
  const W = 340;
  const H = 150;
  const top = 14;
  const bottom = 30;
  const vals = history.map(value);
  const max = Math.max(target ?? 0, ...vals, 1) * 1.15;
  const bw = (W - 10) / history.length;
  const y = (v: number) => top + (1 - v / max) * (H - top - bottom);
  let g = `<line x1="0" y1="${H - bottom}" x2="${W}" y2="${H - bottom}" stroke="${LINE}"/>`;
  history.forEach((h, i) => {
    const v = vals[i];
    const last = i === history.length - 1;
    const bx = 5 + i * bw + bw * 0.18;
    const w = bw * 0.64;
    const by = y(v);
    g += `<rect x="${bx}" y="${by}" width="${w}" height="${Math.max(0, H - bottom - by)}" rx="4" fill="${colour}" fill-opacity="${last ? 1 : 0.45}"/>`;
    g += `<text x="${bx + w / 2}" y="${by - 4}" class="val" text-anchor="middle">${v}</text>`;
    g += `<text x="${bx + w / 2}" y="${H - 12}" class="tick${last ? " strong" : ""}" text-anchor="middle">${esc(weekday(h.day, locale))}</text>`;
  });
  if (target !== null) {
    const ty = y(target);
    g += `<line x1="0" y1="${ty}" x2="${W}" y2="${ty}" stroke="#EF4444" stroke-dasharray="5 4" stroke-width="1.5"/>`;
    g += `<text x="${W - 2}" y="${ty - 4}" class="tick" text-anchor="end" fill="#EF4444">${target}</text>`;
  }
  return `<div class="ltr"><svg viewBox="0 0 ${W} ${H}" width="100%">${g}</svg></div>`;
}

/* ---------- tables ---------- */

function clockTable(day: StaffDay, t: Dictionary["eodPdf"], locale: Locale): string {
  if (day.clockEvents.length === 0) return `<p class="empty">${esc(t.noClock)}</p>`;
  const rows = day.clockEvents
    .map(
      (e) =>
        `<tr><td class="num"><bdi>${esc(formatGymTime(e.at, locale))}</bdi></td><td>${esc(
          e.kind === "in" ? t.clockIn : t.clockOut
        )}</td><td>${e.departureReason ? esc(label(e.departureReason, locale)) : ""}</td><td><bdi>${esc(e.note ?? "")}</bdi></td></tr>`
    )
    .join("");
  return `<table><thead><tr><th>${esc(t.time)}</th><th></th><th>${esc(t.reason)}</th><th>${esc(t.notes)}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function sessionsTable(day: StaffDay, t: Dictionary["eodPdf"], locale: Locale): string {
  if (day.classes.length === 0) return `<p class="empty">—</p>`;
  const rows = day.classes
    .map(
      (c) =>
        `<tr><td class="num"><bdi>${esc(formatGymTime(c.at, locale))}</bdi></td><td><bdi>${esc(c.clientName)}</bdi></td><td>${esc(
          label(c.type, locale)
        )}</td><td><span class="dot" style="background:${STATUS_COLOURS[c.status] ?? MUTED}"></span>${esc(label(c.status, locale))}</td></tr>`
    )
    .join("");
  return `<table><thead><tr><th>${esc(t.time)}</th><th>${esc(t.who)}</th><th>${esc(t.type)}</th><th>${esc(t.status)}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function outreachTable(day: StaffDay, t: Dictionary["eodPdf"], locale: Locale): string {
  if (day.contacts.length === 0) return `<p class="empty">${esc(t.noOutreach)}</p>`;
  const rows = day.contacts
    .map(
      (c) =>
        `<tr><td class="num"><bdi>${esc(formatGymTime(c.at, locale))}</bdi></td><td><bdi>${esc(c.leadName)}</bdi></td><td>${esc(
          label(c.method, locale)
        )}</td><td><span class="dot" style="background:${OUTCOME_COLOURS[c.outcome] ?? MUTED}"></span>${esc(
          label(c.outcome, locale)
        )}</td><td class="note" dir="auto">${esc(c.notes ?? "")}</td></tr>`
    )
    .join("");
  return `<table><thead><tr><th>${esc(t.time)}</th><th>${esc(t.lead)}</th><th>${esc(t.method)}</th><th>${esc(t.outcome)}</th><th>${esc(t.notes)}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function notesBlock(day: StaffDay, input: EodInput): string {
  const remarks = day.remarks?.trim();
  const issues = day.issues?.trim();
  if (!remarks && !issues) return "";
  return `<div class="two">${
    remarks ? `<section class="card"><h2>${esc(input.t.notes)}</h2><p class="pre" dir="auto">${esc(remarks)}</p></section>` : ""
  }${issues ? `<section class="card issue"><h2>${esc(input.t.issues)}</h2><p class="pre" dir="auto">${esc(issues)}</p></section>` : ""}</div>`;
}

/* ---------- helpers ---------- */

function weekday(d: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-u-ca-gregory-nu-latn" : "en-GB", {
    weekday: "short",
    timeZone: GYM_TIME_ZONE,
  }).format(d);
}

function longDate(d: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-u-ca-gregory-nu-latn" : "en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: GYM_TIME_ZONE,
  }).format(d);
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function css(rtl: boolean): string {
  const body = rtl ? "'Tajawal','Space Grotesk',sans-serif" : "'Space Grotesk','Tajawal',sans-serif";
  return `
@page{size:A4;margin:14mm 12mm 16mm}
*{box-sizing:border-box;margin:0;padding:0}
html,body{font-family:${body};color:${INK};font-size:10.5pt;-webkit-print-color-adjust:exact;print-color-adjust:exact}
bdi{unicode-bidi:isolate}
.ltr{direction:ltr}
.band{background:#05080F;color:#fff;border-radius:14px;padding:16px 20px;display:flex;justify-content:space-between;align-items:center;gap:16px;
 background-image:radial-gradient(420px 160px at ${rtl ? "10%" : "90%"} 0%,rgba(1,137,255,.45),transparent 70%)}
.brand{display:flex;align-items:center;gap:12px}
.brand img{height:40px}
.kicker{font-family:'IBM Plex Mono',monospace;font-size:8pt;letter-spacing:.3em;color:#8FC8FF}
.title{font-weight:700;font-size:17pt;line-height:1.1}
.who{text-align:${rtl ? "left" : "right"}}
.name{font-weight:700;font-size:15pt}
.sub{font-size:9pt;color:#B9C6D8;margin-top:2px}
.statusrow{margin:10px 0 2px;display:flex}
.chip{font-size:8.5pt;font-weight:700;padding:4px 10px;border-radius:999px}
.chip.ok{background:#E6F7EF;color:#067A4E}
.chip.warn{background:#FFF4DE;color:#9A5B00}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:8px}
.kpi{border:1px solid ${LINE};border-radius:12px;padding:10px 12px;border-top:4px solid ${BLUE}}
.kpi.ok{border-top-color:#10B981}.kpi.bad{border-top-color:#EF4444}.kpi.warn{border-top-color:#F59E0B}
.kpi .k{font-size:8.5pt;color:${MUTED};font-weight:500;line-height:1.25}
.kpi .v{font-family:'Space Grotesk',sans-serif;font-weight:700;font-size:21pt;line-height:1.15;margin-top:3px}
.kpi .s{font-size:8pt;color:${MUTED}}
.card{border:1px solid ${LINE};border-radius:12px;padding:10px 12px;margin-top:10px;break-inside:avoid}
.card.issue{border-color:#F5B5B5;background:#FFF7F7}
h2{font-size:10pt;font-weight:700;margin-bottom:6px;display:flex;gap:8px;align-items:baseline}
h2 .count{font-family:'IBM Plex Mono',monospace;font-size:8.5pt;color:${MUTED}}
.two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.two .card{margin-top:10px}
svg text{font-family:'Space Grotesk','Tajawal',sans-serif}
.tick{font-size:9px;fill:${MUTED}}
.tick.strong{fill:${INK};font-weight:700}
.val{font-size:9.5px;font-weight:700;fill:${INK}}
.rowlabel{font-size:10px;fill:${MUTED};font-weight:500}
.legend{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:4px;font-size:8pt;color:${MUTED}}
.legend span{display:inline-flex;align-items:center;gap:5px}
.legend i{width:10px;height:10px;border-radius:3px;display:inline-block}
.legend i.tickkey{width:3px;height:11px;border-radius:2px}
.hbars{display:flex;flex-direction:column;gap:9px;padding-top:4px}
.hbar{display:grid;grid-template-columns:38% 1fr 26px;align-items:center;gap:8px;font-size:9pt}
.hbar .track{height:12px;background:#F1F4F9;border-radius:6px;overflow:hidden;display:block}
.hbar .track span{display:block;height:100%;border-radius:6px}
.hbar b{text-align:${rtl ? "left" : "right"};font-family:'Space Grotesk',sans-serif}
table{width:100%;border-collapse:collapse;font-size:9pt}
th{font-size:7.5pt;font-weight:700;color:${MUTED};text-align:${rtl ? "right" : "left"};padding:4px 6px;border-bottom:1px solid ${LINE};text-transform:uppercase;letter-spacing:.04em}
td{padding:5px 6px;border-bottom:1px solid #F1F4F9;vertical-align:top;text-align:${rtl ? "right" : "left"}}
tr{break-inside:avoid}
td.num{font-family:'Space Grotesk',sans-serif;white-space:nowrap;color:${MUTED};width:52px}
td.note{color:${MUTED};max-width:220px}
.dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-${rtl ? "left" : "right"}:5px;vertical-align:1px}
.empty{font-size:9pt;color:${MUTED}}
.pre{white-space:pre-wrap;font-size:9.5pt;line-height:1.5}
footer{margin-top:12px;font-size:7.5pt;color:${MUTED};text-align:center}
`;
}
