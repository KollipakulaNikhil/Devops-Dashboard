"use client";
import type * as React from "react";

import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

interface Series {
  key: string;
  label: string;
  color: string;
}

/**
 * Daily stacked pass/fail bars. Status colors with a legend and text labels,
 * never color alone; thin bars, 2px surface gap between segments, recessive grid.
 */
export function StackedDailyBars({
  data,
  series,
  height = 220,
  xKey = "date",
  weekly = false,
}: {
  data: Record<string, number | string | null>[];
  series: [Series, Series, ...Series[]];
  height?: number;
  xKey?: string;
  weekly?: boolean;
}) {
  return (
    <div>
      <div className="mb-3 flex gap-4 text-xs text-muted-foreground" aria-hidden>
        {series.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 4, left: -20, bottom: 0 }} barCategoryGap="30%">
            <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="0" />
            <XAxis
              dataKey={xKey}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              tickFormatter={(d: string) => new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
              interval="preserveStartEnd"
              minTickGap={16}
            />
            <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
            <Tooltip
              cursor={{ fill: "var(--muted)", opacity: 0.6 }}
              content={({ active, payload, label }) =>
                active && payload?.length ? (
                  <div className="rounded-lg border bg-card px-3 py-2 text-xs shadow-md">
                    <div className="mb-1 font-medium">
                      {weekly ? "Week of " : ""}
                      {new Date(String(label)).toLocaleDateString(undefined, weekly ? { month: "short", day: "numeric" } : { weekday: "short", month: "short", day: "numeric" })}
                    </div>
                    {series.map((s) => (
                      <div key={s.key} className="flex items-center justify-between gap-6">
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                          <span className="h-2 w-2 rounded-sm" style={{ background: s.color }} />
                          {s.label}
                        </span>
                        <span className="font-medium tabular-nums">{payload.find((p) => p.dataKey === s.key)?.value ?? 0}</span>
                      </div>
                    ))}
                  </div>
                ) : null
              }
            />
            {/* Bottom segments anchor to the baseline; only the top segment gets the rounded data-end. */}
            {series.map((s, i) => (
              <Bar key={s.key} dataKey={s.key} stackId="a" fill={s.color} stroke="var(--card)" strokeWidth={2} radius={i === series.length - 1 ? [4, 4, 0, 0] : [0, 0, 0, 0]} maxBarSize={22} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** Horizontal meter for a 0..1 rate. */
export function Meter({ value, tone = "success" }: { value: number | null; tone?: "success" | "warning" | "danger" }) {
  const color = tone === "success" ? "bg-success" : tone === "warning" ? "bg-warning" : "bg-danger";
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value == null ? undefined : Math.round(value * 100)}>
      <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.round((value ?? 0) * 100)}%` }} />
    </div>
  );
}

interface LineSeries {
  key: string;
  label: string;
  color: string;
}

/**
 * Single-axis line chart with a crosshair tooltip. One y-scale only: series
 * that need different units go in separate charts. Gaps (null) are not joined.
 */
export function LineSeriesChart({
  data,
  series,
  xKey = "t",
  height = 200,
  yFormat = (v: number) => String(Math.round(v * 10) / 10),
  xFormat = (v: number | string) => new Date(v).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
  tooltipX = (v: number | string) => new Date(v).toLocaleString(),
  yDomain,
}: {
  data: Record<string, number | string | null>[];
  series: LineSeries[];
  xKey?: string;
  height?: number;
  yFormat?: (v: number) => string;
  xFormat?: (v: number | string) => string;
  tooltipX?: (v: number | string) => string;
  yDomain?: [number | "auto", number | "auto"];
}) {
  return (
    <div>
      {series.length > 1 && (
        <div className="mb-3 flex flex-wrap gap-4 text-xs text-muted-foreground" aria-hidden>
          {series.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3 rounded-full" style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      )}
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 4, right: 8, left: -12, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis
              dataKey={xKey}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              tickFormatter={xFormat}
              interval="preserveStartEnd"
              minTickGap={28}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              tickFormatter={yFormat}
              domain={yDomain ?? ["auto", "auto"]}
              width={52}
            />
            <Tooltip
              cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1, strokeDasharray: "3 3" }}
              content={({ active, payload, label }) =>
                active && payload?.length ? (
                  <div className="rounded-lg border bg-card px-3 py-2 text-xs shadow-md">
                    <div className="mb-1 font-medium">{tooltipX(label as number | string)}</div>
                    {series.map((s) => {
                      const v = payload.find((p) => p.dataKey === s.key)?.value;
                      return (
                        <div key={s.key} className="flex items-center justify-between gap-6">
                          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                            <span className="h-0.5 w-3 rounded-full" style={{ background: s.color }} />
                            {s.label}
                          </span>
                          <span className="font-medium tabular-nums">{typeof v === "number" ? yFormat(v) : "–"}</span>
                        </div>
                      );
                    })}
                  </div>
                ) : null
              }
            />
            {series.map((s) => (
              <Line key={s.key} type="monotone" dataKey={s.key} stroke={s.color} strokeWidth={2} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }} connectNulls={false} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** Big number with a label: for single headline values (no chart needed). */
export function StatTile({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "success" | "warning" | "danger" }) {
  const color = tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : tone === "danger" ? "text-danger" : "";
  return (
    <div className="rounded-xl border bg-card px-4 py-3 shadow-sm">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums tracking-tight ${color}`}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}
