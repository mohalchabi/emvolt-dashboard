"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { PERSON_COLOURS, STATE_COLOURS } from "@/lib/lead-colours";

const tooltipStyle = {
  contentStyle: {
    background: "var(--popover)",
    border: "1px solid var(--border)",
    borderRadius: 8,
    fontSize: 12,
  },
  labelStyle: { color: "var(--popover-foreground)", marginBottom: 4 },
  itemStyle: { padding: 0 },
};

const axisTick = { fontSize: 11, fill: "var(--muted-foreground)" };

/** Different leads each person reached per day, against the daily minimum. */
export function LeadDailyChart({
  data,
  people,
  target,
}: {
  data: ({ day: string } & Record<string, number | string>)[];
  people: { id: string; name: string }[];
  target: number;
}) {
  const tickEvery = Math.max(1, Math.ceil(data.length / 10));

  return (
    // Recharts ignores CSS direction; mirrored by dir="rtl" its labels drift
    // off their bars. Same fix as the other charts in the app.
    <div dir="ltr">
      <ResponsiveContainer width="100%" height={280}>
        <BarChart data={data} margin={{ left: 0, right: 8, top: 12, bottom: 0 }} barCategoryGap="22%" barGap={1}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis
            dataKey="day"
            tickLine={false}
            axisLine={false}
            interval={tickEvery - 1}
            tickFormatter={(v: string) => v.slice(5)}
            tick={axisTick}
          />
          {/* Always tall enough to show the minimum line, even on a quiet week. */}
          <YAxis
            tickLine={false}
            axisLine={false}
            width={28}
            allowDecimals={false}
            domain={[0, (dataMax: number) => Math.max(dataMax, target + 1)]}
            tick={axisTick}
          />
          <Tooltip cursor={{ fill: "color-mix(in oklch, var(--muted-foreground) 10%, transparent)" }} {...tooltipStyle} />
          <ReferenceLine
            y={target}
            stroke="var(--foreground)"
            strokeOpacity={0.55}
            strokeDasharray="5 4"
          />
          {people.map((p, i) => (
            <Bar
              key={p.id}
              dataKey={p.id}
              name={p.name}
              fill={PERSON_COLOURS[i % PERSON_COLOURS.length]}
              radius={[2, 2, 0, 0]}
              maxBarSize={14}
              isAnimationActive={false}
            />
          ))}
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, paddingTop: 6 }} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Each person's assigned leads, split by what last happened on them. */
export function LeadStateChart({
  rows,
  states,
}: {
  rows: ({ name: string } & Record<string, number | string>)[];
  states: { key: string; label: string }[];
}) {
  return (
    <div dir="ltr">
      <ResponsiveContainer width="100%" height={64 + rows.length * 46}>
        <BarChart data={rows} layout="vertical" margin={{ left: 0, right: 12, top: 4, bottom: 0 }} barCategoryGap="28%">
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
          <XAxis type="number" tickLine={false} axisLine={false} allowDecimals={false} tick={axisTick} />
          <YAxis
            type="category"
            dataKey="name"
            tickLine={false}
            axisLine={false}
            width={96}
            tick={{ fontSize: 12, fill: "var(--foreground)" }}
          />
          <Tooltip cursor={{ fill: "color-mix(in oklch, var(--muted-foreground) 10%, transparent)" }} {...tooltipStyle} />
          {states.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              stackId="state"
              fill={STATE_COLOURS[s.key]}
              radius={i === states.length - 1 ? [0, 3, 3, 0] : 0}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
      {/* Drawn here rather than by Recharts so it follows the bar's own order. */}
      <ul className="mt-3 flex flex-wrap justify-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        {states.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-[2px] border border-border" style={{ background: STATE_COLOURS[s.key] }} />
            {s.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
