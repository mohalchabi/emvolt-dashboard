"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, FileSpreadsheet, Upload, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { readSpreadsheet, scanForLeads, type ImportScan, type ScanError } from "@/lib/lead-import";
import { archiveActiveLeads, importLeadChunk, assignFromImport, saveDailyHandout } from "@/lib/actions/lead-import";
import type { Dictionary, Locale } from "@/lib/i18n";

type T = Dictionary["leadImport"];

/** Small enough to stay well inside a server action's body limit. */
const CHUNK = 500;

const fill = (s: string, vars: Record<string, string | number>) =>
  Object.entries(vars).reduce((out, [k, v]) => out.replaceAll(`{${k}}`, String(v)), s);

const selectClass =
  "h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

type Phase =
  | { kind: "idle" }
  | { kind: "reading" }
  | { kind: "ready"; scan: ImportScan }
  | { kind: "running"; scan: ImportScan; archiving: boolean; done: number }
  | { kind: "done"; archived: number; created: number; skippedClients: number; skippedExisting: number }
  | { kind: "stopped"; done: number; total: number; error: string };

export function LeadImporter({
  activeLeads,
  locale,
  t,
  labels,
}: {
  activeLeads: number;
  locale: Locale;
  t: T;
  labels: Record<"female" | "male" | "ems" | "pilates" | "pt", string>;
}) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [list, setList] = useState("");
  const [section, setSection] = useState<"" | "female" | "male" | "unknown">("");
  const [interest, setInterest] = useState<"ems" | "pilates" | "pt">("ems");
  const [archiveFirst, setArchiveFirst] = useState(true);
  const [confirming, setConfirming] = useState(false);

  const n = (v: number) => v.toLocaleString(locale === "ar" ? "ar-u-nu-latn" : "en-US");

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setConfirming(false);
    setPhase({ kind: "reading" });
    // Let "Reading…" paint before the parse holds the main thread.
    await new Promise((r) => setTimeout(r, 30));
    let result: ImportScan | ScanError;
    try {
      result = scanForLeads(readSpreadsheet(new Uint8Array(await file.arrayBuffer()), file.name));
    } catch {
      result = "unreadable";
    }
    if (typeof result === "string") {
      setError(result === "no-phone-column" ? t.errNoPhone : result === "no-numbers" ? t.errNoNumbers : t.errUnreadable);
      setPhase({ kind: "idle" });
      return;
    }
    setList(file.name.replace(/\.[^.]+$/, "").slice(0, 80));
    setPhase({ kind: "ready", scan: result });
  }

  async function run(scan: ImportScan) {
    setConfirming(false);
    const total = scan.candidates.length;
    let archived = 0;
    if (archiveFirst && activeLeads > 0) {
      setPhase({ kind: "running", scan, archiving: true, done: 0 });
      const res = await archiveActiveLeads();
      if (!res.ok) return setPhase({ kind: "stopped", done: 0, total, error: res.error });
      archived = res.archived;
    }

    const sum = { created: 0, skippedClients: 0, skippedExisting: 0 };
    for (let start = 0; start < total; start += CHUNK) {
      setPhase({ kind: "running", scan, archiving: false, done: start });
      const rows = scan.candidates.slice(start, start + CHUNK).map((c, i) => ({ phone: c.phone, name: c.name, rank: start + i }));
      const res = await importLeadChunk({
        batch: list.trim(),
        section: section === "female" || section === "male" ? section : null,
        interestedIn: interest,
        rows,
      });
      if (!res.ok) return setPhase({ kind: "stopped", done: start, total, error: res.error });
      sum.created += res.created;
      sum.skippedClients += res.skippedClients;
      sum.skippedExisting += res.skippedExisting;
    }
    setPhase({ kind: "done", archived, ...sum });
    router.refresh();
  }

  const scan = phase.kind === "ready" || phase.kind === "running" ? phase.scan : null;
  const busy = phase.kind === "running" || phase.kind === "reading";
  const canImport = phase.kind === "ready" && list.trim() !== "" && section !== "";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileSpreadsheet className="size-4 text-primary" />
          {t.fileLabel}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <Input
          id="lead-import-file"
          type="file"
          accept=".xlsx,.csv"
          disabled={busy}
          onChange={(e) => onFile(e.target.files?.[0])}
          className="max-w-md"
        />
        {phase.kind === "reading" && <p className="text-sm text-muted-foreground">{t.reading}</p>}
        {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}

        {scan && (
          <div className="grid gap-5 lg:grid-cols-2">
            <section className="flex flex-col gap-3">
              <h3 className="text-sm font-medium">{t.summaryTitle}</h3>
              <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
                <dt className="text-muted-foreground">{t.sheet}</dt>
                <dd><bdi>{scan.sheet}</bdi></dd>
                <dt className="text-muted-foreground">{t.rowsRead}</dt>
                <dd className="tabular-nums">{n(scan.rowsRead)}</dd>
                <dt className="text-muted-foreground">{t.unique}</dt>
                <dd className="font-semibold tabular-nums">{n(scan.candidates.length)}</dd>
                <dt className="text-muted-foreground">{t.merged}</dt>
                <dd className="tabular-nums">{n(scan.duplicatesMerged)}</dd>
                <dt className="text-muted-foreground">{t.invalid}</dt>
                <dd className="tabular-nums">{n(scan.invalid)}</dd>
                {scan.earliest && (
                  <>
                    <dt className="text-muted-foreground">{t.dateRange}</dt>
                    <dd className="tabular-nums"><bdi>{scan.earliest} → {scan.latest}</bdi></dd>
                  </>
                )}
                <dt className="text-muted-foreground">{t.columnsUsed}</dt>
                <dd><bdi>{[scan.columns.phone, scan.columns.name, ...scan.columns.dates].filter(Boolean).join(" · ")}</bdi></dd>
              </dl>
              {!scan.columns.name && <p className="text-xs text-muted-foreground">{t.noNameNote}</p>}
            </section>

            <section className="flex flex-col gap-3">
              <h3 className="text-sm font-medium">{t.previewTitle}</h3>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-start text-xs text-muted-foreground">
                    <th className="w-8 py-1 text-start font-normal">#</th>
                    <th className="py-1 text-start font-normal">{t.colPhone}</th>
                    <th className="py-1 text-start font-normal">{t.colLastSeen}</th>
                  </tr>
                </thead>
                <tbody>
                  {scan.candidates.slice(0, 6).map((c, i) => (
                    <tr key={c.phone} className="border-t border-border">
                      <td className="py-1.5 tabular-nums text-muted-foreground">{i + 1}</td>
                      <td className="py-1.5 tabular-nums"><bdi>{c.phone}</bdi></td>
                      <td className="py-1.5 tabular-nums text-muted-foreground"><bdi>{c.lastSeen ?? "—"}</bdi></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>
        )}

        {phase.kind === "ready" && (
          <section className="flex flex-col gap-4 border-t border-border pt-5">
            <h3 className="text-sm font-medium">{t.settingsTitle}</h3>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="lead-import-list">{t.listName}</Label>
                <Input id="lead-import-list" value={list} maxLength={80} onChange={(e) => setList(e.target.value)} />
                <p className="text-xs text-muted-foreground">{t.listNameHint}</p>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="lead-import-section">{t.section}</Label>
                <select
                  id="lead-import-section"
                  className={selectClass}
                  value={section}
                  onChange={(e) => setSection(e.target.value as typeof section)}
                >
                  <option value="" disabled>—</option>
                  <option value="female">{labels.female}</option>
                  <option value="male">{labels.male}</option>
                  <option value="unknown">{t.sectionUnknown}</option>
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="lead-import-interest">{t.interest}</Label>
                <select
                  id="lead-import-interest"
                  className={selectClass}
                  value={interest}
                  onChange={(e) => setInterest(e.target.value as typeof interest)}
                >
                  <option value="ems">{labels.ems}</option>
                  <option value="pilates">{labels.pilates}</option>
                  <option value="pt">{labels.pt}</option>
                </select>
              </div>
            </div>

            {activeLeads > 0 && (
              <label htmlFor="lead-import-archive" className="flex items-start gap-3 rounded-lg border border-border p-3 text-sm">
                <input
                  id="lead-import-archive"
                  type="checkbox"
                  className="mt-0.5 size-4 accent-primary"
                  checked={archiveFirst}
                  onChange={(e) => setArchiveFirst(e.target.checked)}
                />
                <span className="flex flex-col gap-0.5">
                  <span className="font-medium">{fill(t.archiveFirst, { count: n(activeLeads) })}</span>
                  <span className="text-xs text-muted-foreground">{t.archiveHint}</span>
                </span>
              </label>
            )}

            {!confirming ? (
              <Button className="w-fit" disabled={!canImport} onClick={() => setConfirming(true)}>
                <Upload className="size-4" />
                {fill(t.importButton, { count: n(phase.scan.candidates.length) })}
              </Button>
            ) : (
              <div className="flex flex-col gap-3 rounded-lg border border-primary/40 bg-primary/10 p-4 text-sm">
                <p className="font-medium">{t.confirmTitle}</p>
                <p>
                  {archiveFirst && activeLeads > 0
                    ? fill(t.confirmArchive, { count: n(activeLeads), new: n(phase.scan.candidates.length), list: list.trim() })
                    : fill(t.confirmNoArchive, { new: n(phase.scan.candidates.length), list: list.trim() })}
                </p>
                <div className="flex gap-2">
                  <Button onClick={() => run(phase.scan)}>{t.confirmYes}</Button>
                  <Button variant="outline" onClick={() => setConfirming(false)}>{t.cancel}</Button>
                </div>
              </div>
            )}
          </section>
        )}

        {phase.kind === "running" && (
          <div className="flex flex-col gap-2" role="status">
            <p className="text-sm">
              {phase.archiving
                ? t.progressArchiving
                : fill(t.progressImporting, { done: n(phase.done), total: n(phase.scan.candidates.length) })}
            </p>
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width]"
                style={{ width: `${phase.archiving ? 2 : Math.max(2, (phase.done / phase.scan.candidates.length) * 100)}%` }}
              />
            </div>
          </div>
        )}

        {phase.kind === "done" && (
          <div className="flex flex-col gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm" role="status">
            <p className="font-medium">{t.doneTitle}</p>
            {phase.archived > 0 && <p>{fill(t.doneArchived, { count: n(phase.archived) })}</p>}
            <p>{fill(t.doneCreated, { count: n(phase.created) })}</p>
            {phase.skippedClients > 0 && <p>{fill(t.doneSkippedClients, { count: n(phase.skippedClients) })}</p>}
            {phase.skippedExisting > 0 && <p>{fill(t.doneSkippedExisting, { count: n(phase.skippedExisting) })}</p>}
          </div>
        )}

        {phase.kind === "stopped" && (
          <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive" role="alert">
            {fill(t.stoppedAt, { done: n(phase.done), total: n(phase.total), error: phase.error })}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

export function LeadAssigner({
  lists,
  staff,
  t,
}: {
  lists: { name: string; total: number; unassigned: number }[];
  staff: { id: string; name: string; detail: string }[];
  t: T;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [list, setList] = useState(lists[0]?.name ?? "");
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // A list imported since the page loaded becomes the default once refreshed.
  const current = lists.find((l) => l.name === list) ?? lists[0];
  const plan = staff
    .map((s) => ({ staffId: s.id, count: Math.floor(Number(counts[s.id] || 0)) }))
    .filter((p) => p.count > 0);
  const wanted = plan.reduce((sum, p) => sum + p.count, 0);

  function assign() {
    if (!current) return;
    if (plan.length === 0) return setMessage({ ok: false, text: t.noneChosen });
    setMessage(null);
    startTransition(async () => {
      const res = await assignFromImport({ batch: current.name, plan });
      if (!res.ok) return setMessage({ ok: false, text: res.error });
      setCounts({});
      setMessage({
        ok: true,
        text: fill(t.assignedDone, {
          summary: res.assigned.map((a) => fill(t.assignedTo, { name: a.name, count: a.count })).join(", "),
          remaining: res.remaining.toLocaleString("en-US"),
        }),
      });
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Users className="size-4 text-primary" />
          {t.assignTitle}
        </CardTitle>
        <CardDescription>{t.assignSubtitle}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!current ? (
          <p className="text-sm text-muted-foreground">{t.noLists}</p>
        ) : (
          <>
            <div className="flex max-w-md flex-col gap-1.5">
              <Label htmlFor="lead-assign-list">{t.list}</Label>
              <select id="lead-assign-list" className={selectClass} value={current.name} onChange={(e) => setList(e.target.value)}>
                {lists.map((l) => (
                  <option key={l.name} value={l.name}>
                    {l.name} · {fill(t.unassignedLeft, { count: l.unassigned.toLocaleString("en-US"), total: l.total.toLocaleString("en-US") })}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">{t.perPerson}</span>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {staff.map((s) => (
                  <label
                    key={s.id}
                    htmlFor={`lead-assign-${s.id}`}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2"
                  >
                    <span className="flex min-w-0 flex-col">
                      <bdi className="truncate text-sm font-medium">{s.name}</bdi>
                      <span className="truncate text-xs text-muted-foreground">{s.detail}</span>
                    </span>
                    <Input
                      id={`lead-assign-${s.id}`}
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={1000}
                      placeholder="0"
                      value={counts[s.id] ?? ""}
                      onChange={(e) => setCounts((c) => ({ ...c, [s.id]: e.target.value }))}
                      className="w-20 text-center tabular-nums"
                    />
                  </label>
                ))}
              </div>
            </div>

            <Button className="w-fit" disabled={isPending || wanted === 0} onClick={assign}>
              {fill(t.assignButton, { count: wanted })}
            </Button>
            {message && (
              <p
                className={
                  message.ok
                    ? "rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm"
                    : "rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
                }
                role={message.ok ? "status" : "alert"}
              >
                {message.text}
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The standing order: who gets fresh leads every working morning, and how many.
 * Saving replaces the whole plan, so an empty box takes that person out of it.
 */
export function DailyHandout({
  staff,
  plan,
  pool,
  runs,
  t,
}: {
  staff: { id: string; name: string; detail: string }[];
  plan: Record<string, number>;
  /** Unassigned imported leads still waiting. */
  pool: number;
  runs: { date: string; count: number }[];
  t: T;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [counts, setCounts] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(plan).map(([id, n]) => [id, String(n)]))
  );
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const perDay = staff.reduce((sum, s) => sum + Math.max(0, Math.floor(Number(counts[s.id] || 0))), 0);
  const savedPerDay = Object.values(plan).reduce((a, b) => a + b, 0);

  function save() {
    setMessage(null);
    startTransition(async () => {
      const res = await saveDailyHandout({
        plan: staff.map((s) => ({ staffId: s.id, count: Math.max(0, Math.floor(Number(counts[s.id] || 0))) })),
      });
      if (!res.ok) return setMessage({ ok: false, text: res.error });
      setMessage({ ok: true, text: res.people > 0 ? fill(t.dailySaved, { people: res.people }) : t.dailyCleared });
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarClock className="size-4 text-primary" />
          {t.dailyTitle}
        </CardTitle>
        <CardDescription>{t.dailySubtitle}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm">
          {savedPerDay > 0 ? fill(t.dailyTotal, { count: savedPerDay }) : t.dailyOff}
          <span className="text-muted-foreground">
            {" · "}
            {fill(t.dailyPool, { count: pool.toLocaleString("en-US") })}
            {savedPerDay > 0 && `, ${fill(t.dailyLasts, { days: Math.floor(pool / savedPerDay) })}`}
          </span>
        </p>

        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{t.dailyPerPerson}</span>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {staff.map((s) => (
              <label
                key={s.id}
                htmlFor={`lead-daily-${s.id}`}
                className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2"
              >
                <span className="flex min-w-0 flex-col">
                  <bdi className="truncate text-sm font-medium">{s.name}</bdi>
                  <span className="truncate text-xs text-muted-foreground">{s.detail}</span>
                </span>
                <Input
                  id={`lead-daily-${s.id}`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={200}
                  placeholder="0"
                  value={counts[s.id] ?? ""}
                  onChange={(e) => setCounts((c) => ({ ...c, [s.id]: e.target.value }))}
                  className="w-20 text-center tabular-nums"
                />
              </label>
            ))}
          </div>
        </div>

        <Button className="w-fit" disabled={isPending} onClick={save}>
          {t.dailySave}
          {perDay > 0 && <span className="tabular-nums opacity-80">· {perDay}</span>}
        </Button>
        {message && (
          <p
            className={
              message.ok
                ? "rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm"
                : "rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
            }
            role={message.ok ? "status" : "alert"}
          >
            {message.text}
          </p>
        )}

        <div className="flex flex-col gap-1.5 border-t border-border pt-4">
          <span className="text-xs font-medium text-muted-foreground">{t.dailyRecent}</span>
          {runs.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t.dailyNone}</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm">
              {runs.map((r) => (
                <li key={r.date} className="tabular-nums">
                  <bdi>{fill(t.dailyRun, { date: r.date, count: r.count })}</bdi>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
