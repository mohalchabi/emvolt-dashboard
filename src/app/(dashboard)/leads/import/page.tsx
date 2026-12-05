import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireRole } from "@/lib/auth-helpers";
import { getDictionary } from "@/lib/i18n";
import { label } from "@/lib/constants";
import { LeadImporter, LeadAssigner, DailyHandout } from "@/components/leads/lead-importer";
import { formatGymDate } from "@/lib/time";

export default async function LeadImportPage() {
  await requireRole(["admin"]);
  const { locale, t } = await getDictionary();

  const [activeLeads, staff, totals, unassigned, plan, runs, pool] = await Promise.all([
    prisma.lead.count({ where: { archivedAt: null } }),
    prisma.staff.findMany({
      where: { active: true, role: { not: "admin" } },
      orderBy: [{ role: "asc" }, { name: "asc" }],
      select: { id: true, name: true, role: true, section: true },
    }),
    prisma.lead.groupBy({
      by: ["importBatch"],
      where: { archivedAt: null, importBatch: { not: null } },
      _count: { _all: true },
      _max: { createdAt: true },
    }),
    prisma.lead.groupBy({
      by: ["importBatch"],
      where: { archivedAt: null, importBatch: { not: null }, assignedStaffId: null, status: "new" },
      _count: { _all: true },
    }),
    prisma.leadAutoAssign.findMany({ select: { staffId: true, dailyCount: true } }),
    prisma.leadAutoAssignRun.findMany({ orderBy: { day: "desc" }, take: 5 }),
    prisma.lead.count({ where: { archivedAt: null, assignedStaffId: null, status: "new", importBatch: { not: null } } }),
  ]);

  const people = staff.map((s) => ({
    id: s.id,
    name: s.name,
    detail: [label(s.role, locale), s.section ? label(s.section, locale) : null].filter(Boolean).join(" · "),
  }));

  const left = new Map(unassigned.map((u) => [u.importBatch, u._count._all]));
  const lists = totals
    .map((b) => ({
      name: b.importBatch as string,
      total: b._count._all,
      unassigned: left.get(b.importBatch) ?? 0,
      importedAt: b._max.createdAt?.getTime() ?? 0,
    }))
    .sort((a, b) => b.importedAt - a.importedAt);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/leads" className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4 rtl:rotate-180" />
          {t.leadImport.backToLeads}
        </Link>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">{t.leadImport.title}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">{t.leadImport.subtitle}</p>
      </div>

      <LeadImporter activeLeads={activeLeads} locale={locale} t={t.leadImport} labels={{
        female: label("female", locale),
        male: label("male", locale),
        ems: label("ems", locale),
        pilates: label("pilates", locale),
        pt: label("pt", locale),
      }} />

      <DailyHandout
        staff={people}
        plan={Object.fromEntries(plan.map((p) => [p.staffId, p.dailyCount]))}
        pool={pool}
        runs={runs.map((r) => ({ date: formatGymDate(r.day, locale), count: r.assigned }))}
        t={t.leadImport}
      />

      <LeadAssigner lists={lists} staff={people} t={t.leadImport} />
    </div>
  );
}
