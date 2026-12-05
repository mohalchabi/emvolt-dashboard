import Link from "next/link";
import { ArrowLeft, MessageCircle, Phone } from "lucide-react";
import { requireRole } from "@/lib/auth-helpers";
import { MANAGER_ROLES, DAILY_LEAD_TARGET, label } from "@/lib/constants";
import { getDictionary } from "@/lib/i18n";
import { getLeadActivity, getLeadWork, LEAD_STATES } from "@/lib/lead-activity";
import { isReportPeriod, type ReportPeriod } from "@/lib/report-periods";
import { formatGymDate, formatGymTime } from "@/lib/time";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ReportPeriodSelect } from "@/components/reports/period-select";
import { LeadDailyChart, LeadStateChart } from "@/components/reports/lead-work-charts";
import { PERSON_COLOURS, STATE_COLOURS } from "@/lib/lead-colours";
import { cn } from "@/lib/utils";

/**
 * Whether the leads being handed out are actually being worked: who called how
 * many, what came of it, and which leads are still sitting untouched.
 *
 * Built around the people holding leads, each with one colour used in their
 * card, both charts and the feed, so you can follow one person down the page.
 */
export default async function LeadActivityPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; staff?: string }>;
}) {
  await requireRole([...MANAGER_ROLES]);
  const { locale, t } = await getDictionary();
  const c = t.leadActivity;

  const params = await searchParams;
  const period: ReportPeriod = isReportPeriod(params.period) ? params.period : "this_week";
  const rows = await getLeadActivity(period);

  // Only the people actually holding or working leads; everyone else is noise here.
  const working = rows.filter((r) => r.assigned > 0 || r.attempts > 0).sort((a, b) => a.staff.name.localeCompare(b.staff.name));
  const ids = working.map((r) => r.staff.id);
  const onlyStaff = params.staff && ids.includes(params.staff) ? params.staff : undefined;
  const work = ids.length > 0 ? await getLeadWork(period, ids, onlyStaff) : null;

  const colourOf = (id: string) => PERSON_COLOURS[Math.max(0, ids.indexOf(id)) % PERSON_COLOURS.length];
  const totalReached = rows.reduce((sum, r) => sum + r.leadsReached, 0);
  const totalAttempts = rows.reduce((sum, r) => sum + r.attempts, 0);
  const silent = rows.filter((r) => r.assigned > 0 && r.leadsReached === 0).length;

  const stateLabel = (k: string) =>
    k === "not_contacted" ? c.stateNotContacted : k === "converted" ? c.stateConverted : label(k, locale);

  const feedHref = (staff?: string) => {
    const p = new URLSearchParams({ period });
    if (staff) p.set("staff", staff);
    return `/reports/leads?${p.toString()}#feed`;
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/reports" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4 rtl:rotate-180" />
          {c.backToReports}
        </Link>
        <h1 className="mt-2 font-heading text-2xl font-semibold tracking-tight">{c.title}</h1>
        <p className="text-sm text-muted-foreground">{c.subtitle}</p>
      </div>

      <ReportPeriodSelect current={period} t={t.reports} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Summary label={c.leadsReached} value={totalReached} />
        <Summary label={c.attempts} value={totalAttempts} />
        <Summary label={c.noneAtAll} value={silent} tone={silent > 0 ? "bad" : "good"} sublabel={c.noneAtAllHint} />
      </div>

      {!work ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">{c.nobodyWorking}</CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {working.map((row) => {
              const p = work.people.find((x) => x.id === row.staff.id)!;
              const untouched = p.states.not_contacted;
              const onTarget = p.today >= DAILY_LEAD_TARGET;
              return (
                <Card key={row.staff.id} className="gap-0 py-0">
                  <CardContent className="flex flex-col gap-4 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="size-2.5 shrink-0 rounded-full" style={{ background: colourOf(row.staff.id) }} />
                        <div className="flex min-w-0 flex-col">
                          <bdi className="truncate font-medium">{row.staff.name}</bdi>
                          <span className="text-xs text-muted-foreground">{label(row.staff.role, locale)}</span>
                        </div>
                      </div>
                      <Badge
                        variant="outline"
                        className={cn(
                          "tabular-nums",
                          onTarget ? "border-emerald-500/50 text-emerald-500" : "border-amber-500/50 text-amber-500"
                        )}
                      >
                        {c.todayOf.replace("{done}", String(p.today)).replace("{target}", String(DAILY_LEAD_TARGET))}
                      </Badge>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <Figure value={row.leadsReached} label={c.reached} />
                      <Figure value={p.trialsBooked} label={c.trialsBooked} />
                      <Figure value={p.signedUp} label={c.signedUp} />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <div className="flex justify-between text-xs text-muted-foreground">
                        <span>
                          {c.assignedNow} <bdi className="font-medium text-foreground tabular-nums">{row.assigned}</bdi>
                        </span>
                        <span className={cn(untouched > 0 && "text-amber-500")}>
                          {c.notContactedYet} <bdi className="font-medium tabular-nums">{untouched}</bdi>
                        </span>
                      </div>
                      {/* The same split as the chart below, small enough to read in a glance. */}
                      <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
                        {LEAD_STATES.map((k) =>
                          p.states[k] > 0 ? (
                            <span
                              key={k}
                              title={`${stateLabel(k)}: ${p.states[k]}`}
                              style={{ flexGrow: p.states[k], background: STATE_COLOURS[k] }}
                            />
                          ) : null
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span>
                        {c.daysOnTarget}{" "}
                        <bdi className={cn("font-medium tabular-nums", row.daysMetTarget === 0 ? "text-destructive" : "text-foreground")}>
                          {row.daysMetTarget}
                        </bdi>
                      </span>
                      <span>
                        {c.attempts} <bdi className="font-medium text-foreground tabular-nums">{row.attempts}</bdi>
                      </span>
                      {row.lastContactAt && (
                        <span>
                          {c.lastCall} <bdi>{formatGymDate(row.lastContactAt, locale)}</bdi>
                        </span>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{c.dailyTitle}</CardTitle>
              <CardDescription>{c.dailyHint.replace("{target}", String(DAILY_LEAD_TARGET))}</CardDescription>
            </CardHeader>
            <CardContent>
              <LeadDailyChart
                data={work.daily}
                people={working.map((r) => ({ id: r.staff.id, name: r.staff.name }))}
                target={DAILY_LEAD_TARGET}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{c.statesTitle}</CardTitle>
              <CardDescription>{c.statesHint}</CardDescription>
            </CardHeader>
            <CardContent>
              <LeadStateChart
                rows={work.people.map((p) => ({ name: p.name, ...p.states }))}
                states={LEAD_STATES.map((k) => ({ key: k, label: stateLabel(k) }))}
              />
            </CardContent>
          </Card>

          <Card id="feed">
            <CardHeader>
              <CardTitle className="text-base">{c.feedTitle}</CardTitle>
              <CardDescription>{c.feedHint}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-1.5">
                <FilterChip href={feedHref()} active={!onlyStaff}>
                  {c.everyone}
                </FilterChip>
                {working.map((r) => (
                  <FilterChip key={r.staff.id} href={feedHref(r.staff.id)} active={onlyStaff === r.staff.id} colour={colourOf(r.staff.id)}>
                    <bdi>{r.staff.name}</bdi>
                  </FilterChip>
                ))}
              </div>

              {work.feed.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">{c.feedEmpty}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border">
                  {work.feed.map((f) => {
                    const Icon = f.method === "call" ? Phone : MessageCircle;
                    return (
                      <li
                        key={f.id}
                        className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 py-2.5 text-sm sm:grid-cols-[6.5rem_8rem_minmax(0,1fr)_auto] sm:items-center"
                      >
                        <span className="col-span-2 text-xs tabular-nums text-muted-foreground sm:col-span-1">
                          <bdi>
                            {formatGymDate(f.at, locale)} {formatGymTime(f.at, locale)}
                          </bdi>
                        </span>
                        <span className="col-span-2 flex min-w-0 items-center gap-1.5 sm:col-span-1">
                          <span className="size-2 shrink-0 rounded-full" style={{ background: colourOf(f.staffId) }} />
                          <bdi className="truncate">{f.staffName}</bdi>
                        </span>
                        <Link href={`/leads/${f.lead.id}`} className="flex min-w-0 flex-col hover:underline">
                          <bdi className="truncate font-medium">{f.lead.name}</bdi>
                          <bdi className="truncate text-xs tabular-nums text-muted-foreground">{f.lead.phone}</bdi>
                        </Link>
                        <span className="flex items-center gap-2 justify-self-end">
                          <Icon className="size-3.5 text-muted-foreground" aria-label={label(f.method, locale)} />
                          <Badge
                            variant="outline"
                            className="gap-1.5"
                            style={{ borderColor: `color-mix(in oklch, ${STATE_COLOURS[f.outcome] ?? "var(--border)"} 60%, transparent)` }}
                          >
                            <span className="size-1.5 rounded-full" style={{ background: STATE_COLOURS[f.outcome] ?? "var(--muted-foreground)" }} />
                            {label(f.outcome, locale)}
                          </Badge>
                        </span>
                        {f.notes && (
                          <p className="col-span-2 rounded-md bg-muted/50 px-2 py-1 text-xs text-muted-foreground sm:col-span-2 sm:col-start-3">
                            {f.notes}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <p className="text-xs text-muted-foreground">{c.targetNote.replace("{target}", String(DAILY_LEAD_TARGET))}</p>
    </div>
  );
}

function Figure({ value, label: l }: { value: number; label: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-xl font-semibold tabular-nums">{value}</span>
      <span className="text-xs text-muted-foreground">{l}</span>
    </div>
  );
}

function FilterChip({
  href,
  active,
  colour,
  children,
}: {
  href: string;
  active: boolean;
  colour?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? "true" : undefined}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
        active ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:text-foreground"
      )}
    >
      {colour && <span className="size-2 rounded-full" style={{ background: colour }} />}
      {children}
    </Link>
  );
}

function Summary({
  label: l,
  value,
  sublabel,
  tone = "neutral",
}: {
  label: string;
  value: number;
  sublabel?: string;
  tone?: "neutral" | "good" | "bad";
}) {
  const colour = tone === "bad" ? "text-destructive" : tone === "good" ? "text-emerald-400" : "text-foreground";
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-4">
      <span className={`text-2xl font-semibold tabular-nums ${colour}`}>{value}</span>
      <span className="text-sm font-medium">{l}</span>
      {sublabel && <span className="text-xs text-muted-foreground">{sublabel}</span>}
    </div>
  );
}
