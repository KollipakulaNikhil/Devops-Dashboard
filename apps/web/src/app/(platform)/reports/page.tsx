"use client";

import { Download, Printer } from "lucide-react";
import { useState } from "react";
import { LineSeriesChart, StackedDailyBars, StatTile } from "@/components/charts";
import { CheckReportList } from "@/components/check-reports";
import { useAuth } from "@/components/auth";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, ErrorBanner, PageHeader, Select, Spinner, Table, Td, Th } from "@/components/ui";
import type { ProjectItem } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { duration, pct } from "@/lib/utils";

type Band = "elite" | "high" | "medium" | "low" | null;
interface Summary {
  days: number;
  repositories: number;
  dora: {
    deploymentFrequency: { perDay: number; total: number; band: Band };
    leadTime: { medianMs: number | null; samples: number; band: Band };
    changeFailureRate: { rate: number | null; failures: number; total: number; band: Band };
    timeToRestore: { medianMs: number | null; samples: number; band: Band };
  };
  deploysByWeek: { week: string; success: number; failure: number }[];
  pullRequests: { opened: number; merged: number; medianTimeToFirstReviewMs: number | null; medianTimeToMergeMs: number | null; byWeek: { week: string; opened: number; merged: number }[] };
  pipelines: { runs: number; successRate: number | null; medianDurationMs: number | null; byWeek: { week: string; success: number; failure: number; successRate: number | null; medianDurationMs: number | null }[] };
  quality: { averageScore: number | null; averageCoverage: number | null; byWeek: { week: string; score: number | null; coverage: number | null; reports: number }[] };
  vulnerabilities: { byWeek: { week: string; critical: number; high: number; other: number }[] };
  contributors: { login: string; commits: number; prsMerged: number; reviews: number; linesChanged: number }[];
}

const BAND_TONE = { elite: "success", high: "success", medium: "warning", low: "danger" } as const;
const weekLabel = (v: number | string) => new Date(String(v) + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

function frequency(perDay: number) {
  if (perDay >= 1) return `${perDay.toFixed(1)} / day`;
  if (perDay * 7 >= 1) return `${(perDay * 7).toFixed(1)} / week`;
  return `${(perDay * 30).toFixed(1)} / month`;
}

function Dora({ label, value, band, hint }: { label: string; value: string; band: Band; hint: string }) {
  return (
    <Card>
      <CardContent className="pt-5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">{label}</span>
          {band && <Badge tone={BAND_TONE[band]}>{band}</Badge>}
        </div>
        <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
        <div className="mt-1 text-xs text-muted-foreground">{hint}</div>
      </CardContent>
    </Card>
  );
}

export default function ReportsPage() {
  const { me } = useAuth();
  if (!me.user.external) return <MetricsReports />;
  return (
    <>
      <PageHeader title="Check reports" description="The latest checks on open pull requests in your repositories." />
      <CheckReportList scope="pr" />
    </>
  );
}

function MetricsReports() {
  const { can } = useAuth();
  const [days, setDays] = useState("90");
  const [projectId, setProjectId] = useState("");
  const projects = useApi<ProjectItem[]>("/projects");
  const qs = `days=${days}${projectId ? `&projectId=${projectId}` : ""}`;
  const { data: s, error, loading } = useApi<Summary>(`/reports/summary?${qs}`);

  return (
    <>
      <PageHeader
        title="Reports"
        description="DORA metrics and engineering trends. Production deploys come from platform releases, plus GitHub deployments for repositories the platform doesn't deploy."
        actions={
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-48" aria-label="Project">
              <option value="">All projects</option>
              {projects.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            <Select value={days} onChange={(e) => setDays(e.target.value)} className="w-36" aria-label="Period">
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="180">Last 6 months</option>
              <option value="365">Last year</option>
            </Select>
            <button onClick={() => window.print()} className="inline-flex h-9 items-center gap-1.5 rounded-lg border bg-card px-3 text-sm hover:bg-muted">
              <Printer className="h-4 w-4" /> PDF
            </button>
          </div>
        }
      />
      {can("checks:read") && (
        <section className="mb-6 space-y-2 print:hidden">
          <h2 className="text-sm font-semibold">Pull request check reports</h2>
          <CheckReportList scope="pr" />
        </section>
      )}
      <h2 className="mb-2 text-sm font-semibold">Engineering metrics</h2>
      <ErrorBanner error={error} />
      {loading && !s ? (
        <div className="flex justify-center py-24">
          <Spinner />
        </div>
      ) : s ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Dora
              label="Deployment frequency"
              value={s.dora.deploymentFrequency.total ? frequency(s.dora.deploymentFrequency.perDay) : "–"}
              band={s.dora.deploymentFrequency.band}
              hint={`${s.dora.deploymentFrequency.total} successful production deploys`}
            />
            <Dora label="Lead time for changes" value={duration(s.dora.leadTime.medianMs)} band={s.dora.leadTime.band} hint={`Median merge → production, ${s.dora.leadTime.samples} changes`} />
            <Dora
              label="Change failure rate"
              value={pct(s.dora.changeFailureRate.rate)}
              band={s.dora.changeFailureRate.band}
              hint={`${s.dora.changeFailureRate.failures} of ${s.dora.changeFailureRate.total} deploys failed or rolled back`}
            />
            <Dora label="Time to restore" value={duration(s.dora.timeToRestore.medianMs)} band={s.dora.timeToRestore.band} hint={`Median, ${s.dora.timeToRestore.samples} incidents`} />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <ChartCard title="Production deploys per week" csv="weekly" qs={qs}>
              <StackedDailyBars
                data={s.deploysByWeek}
                xKey="week"
                weekly
                series={[
                  { key: "success", label: "Succeeded", color: "var(--chart-3)" },
                  { key: "failure", label: "Failed", color: "var(--chart-4)" },
                ]}
              />
            </ChartCard>
            <ChartCard title="Pull requests per week" description={`${s.pullRequests.merged} merged · median ${duration(s.pullRequests.medianTimeToFirstReviewMs)} to first review, ${duration(s.pullRequests.medianTimeToMergeMs)} to merge`}>
              <LineSeriesChart
                data={s.pullRequests.byWeek}
                xKey="week"
                xFormat={weekLabel}
                tooltipX={weekLabel}
                series={[
                  { key: "opened", label: "Opened", color: "var(--chart-1)" },
                  { key: "merged", label: "Merged", color: "var(--chart-3)" },
                ]}
              />
            </ChartCard>
            <ChartCard title="Pipeline success rate" description={`${s.pipelines.runs} runs · ${pct(s.pipelines.successRate)} overall · median ${duration(s.pipelines.medianDurationMs)}`}>
              <LineSeriesChart
                data={s.pipelines.byWeek}
                xKey="week"
                xFormat={weekLabel}
                tooltipX={weekLabel}
                yDomain={[0, 1]}
                yFormat={(v) => pct(v)}
                series={[{ key: "successRate", label: "Success rate", color: "var(--chart-3)" }]}
              />
            </ChartCard>
            <ChartCard title="Code quality score" description={`Average ${s.quality.averageScore == null ? "–" : Math.round(s.quality.averageScore)} · coverage ${s.quality.averageCoverage == null ? "–" : `${Math.round(s.quality.averageCoverage)}%`}`}>
              <LineSeriesChart
                data={s.quality.byWeek}
                xKey="week"
                xFormat={weekLabel}
                tooltipX={weekLabel}
                yDomain={[0, 100]}
                series={[{ key: "score", label: "Quality score", color: "var(--chart-1)" }]}
              />
            </ChartCard>
            <ChartCard title="Open vulnerabilities" description="On default branches, at the end of each week">
              <StackedDailyBars
                data={s.vulnerabilities.byWeek}
                xKey="week"
                weekly
                series={[
                  { key: "critical", label: "Critical", color: "var(--chart-4)" },
                  { key: "high", label: "High", color: "var(--chart-2)" },
                  { key: "other", label: "Other", color: "var(--chart-1)" },
                ]}
              />
            </ChartCard>
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Contributors</CardTitle>
                  <CardDescription>Activity in the period. Context for conversations, not a ranking.</CardDescription>
                </div>
                <CsvLink section="contributors" qs={qs} />
              </CardHeader>
              <div className="max-h-[300px] overflow-y-auto">
                <Table>
                  <thead>
                    <tr>
                      <Th>Person</Th>
                      <Th className="text-right">Commits</Th>
                      <Th className="text-right">PRs merged</Th>
                      <Th className="text-right">Reviews</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.contributors.map((c) => (
                      <tr key={c.login}>
                        <Td className="font-medium">{c.login}</Td>
                        <Td className="text-right tabular-nums">{c.commits}</Td>
                        <Td className="text-right tabular-nums">{c.prsMerged}</Td>
                        <Td className="text-right tabular-nums">{c.reviews}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            </Card>
          </div>
          <div className="flex flex-wrap gap-2 print:hidden">
            <CsvLink section="dora" qs={qs} label="DORA metrics CSV" />
            <CsvLink section="weekly" qs={qs} label="Weekly trends CSV" />
          </div>
        </div>
      ) : null}
    </>
  );
}

function CsvLink({ section, qs, label = "CSV" }: { section: string; qs: string; label?: string }) {
  return (
    <a href={`/api/reports/export.csv?${qs}&section=${section}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-card px-3 text-xs hover:bg-muted print:hidden">
      <Download className="h-3.5 w-3.5" /> {label}
    </a>
  );
}

function ChartCard({ title, description, csv, qs, children }: { title: string; description?: string; csv?: string; qs?: string; children: React.ReactNode }) {
  return (
    <Card className="break-inside-avoid">
      <CardHeader>
        <div>
          <CardTitle>{title}</CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </div>
        {csv && qs && <CsvLink section={csv} qs={qs} />}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
