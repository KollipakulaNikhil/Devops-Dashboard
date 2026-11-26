"use client";

import { AlertTriangle, Boxes, FolderGit2, GitPullRequest, Rocket, Server, ShieldAlert, Users, Workflow } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { StackedDailyBars, Meter } from "@/components/charts";
import { DeploymentStateBadge, HealthDot, ScoreBadge } from "@/components/status";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Empty, ErrorBanner, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";
import type { ActivityEvent, Overview } from "@/lib/api";
import { useApi, useRealtime } from "@/lib/hooks";
import { pct, timeAgo } from "@/lib/utils";

function Stat({ label, value, icon, hint, href, tone }: { label: string; value: ReactNode; icon: ReactNode; hint?: ReactNode; href?: string; tone?: "danger" | "warning" }) {
  const body = (
    <Card className="h-full p-4 transition-colors hover:bg-muted/40">
      <div className="flex items-center justify-between text-muted-foreground">
        <span className="text-xs font-medium">{label}</span>
        {icon}
      </div>
      <div className={`mt-2 text-2xl font-semibold tabular-nums ${tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : ""}`}>{value}</div>
      {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
    </Card>
  );
  return href ? <Link href={href}>{body}</Link> : body;
}

const ACTIVITY_DOT: Record<ActivityEvent["severity"], string> = { info: "bg-info", success: "bg-success", warning: "bg-warning", error: "bg-danger" };

export default function OverviewPage() {
  const { data, error, loading, reload, setData } = useApi<Overview>("/dashboard/overview");

  useRealtime<ActivityEvent>("activity", (event) => {
    setData((d) => (d ? { ...d, activity: [event, ...d.activity].slice(0, 15) } : d));
  });
  useRealtime("checks:updated", () => void reload());

  if (loading && !data) return <div className="flex justify-center py-24"><Spinner /></div>;
  if (error) return <ErrorBanner error={error} />;
  if (!data) return null;
  const t = data.totals;
  const v = data.vulnerabilities;

  return (
    <>
      <PageHeader title="Engineering overview" description="Health of Accesco's projects, pull requests, pipelines and deployments over the last 14 days." />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
        <Stat label="Projects" value={t.projects} icon={<Boxes className="h-4 w-4" />} href="/projects" />
        <Stat label="Repositories" value={t.repositories} icon={<FolderGit2 className="h-4 w-4" />} href="/repositories" />
        <Stat label="Active developers" value={t.activeUsers} icon={<Users className="h-4 w-4" />} hint={`${t.teams} team${t.teams === 1 ? "" : "s"}`} />
        <Stat label="Open PRs" value={t.openPrs} icon={<GitPullRequest className="h-4 w-4" />} href="/pull-requests" />
        <Stat label="Running pipelines" value={t.runningPipelines} icon={<Workflow className="h-4 w-4" />} />
        <Stat label="Failed pipelines" value={t.failedPipelines} icon={<AlertTriangle className="h-4 w-4" />} tone={t.failedPipelines ? "danger" : undefined} hint="last 14 days" />
        <Stat label="Deployments" value={t.successfulDeployments} icon={<Rocket className="h-4 w-4" />} hint={<span className={t.failedDeployments ? "text-danger" : ""}>{t.failedDeployments} failed</span>} />
        <Stat
          label="Critical / high vulns"
          value={`${v.critical} / ${v.high}`}
          icon={<ShieldAlert className="h-4 w-4" />}
          tone={v.critical ? "danger" : v.high ? "warning" : undefined}
          hint={`${v.medium} medium · ${v.low} low`}
        />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <div>
              <CardTitle>Builds per day</CardTitle>
              <CardDescription>GitHub Actions workflow runs across all repositories</CardDescription>
            </div>
            <div className="text-right">
              <div className="text-lg font-semibold tabular-nums">{pct(data.rates.buildSuccess)}</div>
              <div className="text-xs text-muted-foreground">success rate</div>
            </div>
          </CardHeader>
          <CardContent>
            <StackedDailyBars
              data={data.series}
              series={[
                { key: "buildsPassed", label: "Passed", color: "var(--success)" },
                { key: "buildsFailed", label: "Failed", color: "var(--danger)" },
              ]}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Code quality</CardTitle>
              <CardDescription>Average PR quality score (automated checks)</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-baseline gap-2">
              <span className="text-4xl font-semibold tabular-nums">{data.rates.avgQualityScore ?? "–"}</span>
              <span className="text-sm text-muted-foreground">/ 100</span>
            </div>
            <Meter value={data.rates.avgQualityScore != null ? data.rates.avgQualityScore / 100 : null} tone={(data.rates.avgQualityScore ?? 0) >= 80 ? "success" : (data.rates.avgQualityScore ?? 0) >= 60 ? "warning" : "danger"} />
            <div className="grid grid-cols-4 gap-2 pt-2 text-center">
              {(["critical", "high", "medium", "low"] as const).map((s) => (
                <div key={s} className="rounded-lg bg-muted px-2 py-2">
                  <div className={`text-lg font-semibold tabular-nums ${s === "critical" || s === "high" ? (v[s] ? "text-danger" : "") : ""}`}>{v[s]}</div>
                  <div className="text-[11px] capitalize text-muted-foreground">{s}</div>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
              <Server className="h-4 w-4" /> Server health and resource metrics arrive with Phase 4 (Prometheus).
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <div>
              <CardTitle>Project health</CardTitle>
              <CardDescription>Combines PR quality scores and CI pass rate</CardDescription>
            </div>
          </CardHeader>
          {data.projectHealth.length ? (
            <Table>
              <thead>
                <tr>
                  <Th>Project</Th>
                  <Th className="text-right">Repos</Th>
                  <Th className="text-right">Open PRs</Th>
                  <Th>Quality</Th>
                  <Th className="w-40">CI pass rate</Th>
                </tr>
              </thead>
              <tbody>
                {data.projectHealth.map((p) => (
                  <tr key={p.id} className="hover:bg-muted/40">
                    <Td>
                      <Link href={`/projects/${p.key}`} className="flex items-center gap-2 font-medium hover:underline">
                        <HealthDot health={p.health} /> {p.name}
                        <span className="text-xs font-normal capitalize text-muted-foreground">{p.health}</span>
                      </Link>
                    </Td>
                    <Td className="text-right tabular-nums">{p.repositories}</Td>
                    <Td className="text-right tabular-nums">{p.openPrs}</Td>
                    <Td><ScoreBadge score={p.avgScore} /></Td>
                    <Td>
                      <div className="flex items-center gap-2">
                        <Meter value={p.passRate} tone={(p.passRate ?? 1) >= 0.85 ? "success" : (p.passRate ?? 1) >= 0.6 ? "warning" : "danger"} />
                        <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">{pct(p.passRate)}</span>
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <Empty title="No projects yet"><Link className="text-primary hover:underline" href="/projects">Register a project</Link> to start tracking health.</Empty>
          )}
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
            <Link href="/activity" className="text-xs text-primary hover:underline">View all</Link>
          </CardHeader>
          <ul className="divide-y">
            {data.activity.length ? (
              data.activity.slice(0, 8).map((a) => (
                <li key={a.id} className="flex gap-3 px-5 py-3">
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${ACTIVITY_DOT[a.severity]}`} />
                  <div className="min-w-0">
                    <p className="text-sm leading-snug">{a.url ? <a href={a.url} className="hover:underline">{a.title}</a> : a.title}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{timeAgo(a.createdAt)}</p>
                  </div>
                </li>
              ))
            ) : (
              <Empty title="No activity yet" />
            )}
          </ul>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Deployments per day</CardTitle>
              <CardDescription>From GitHub deployment statuses</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <StackedDailyBars
              height={180}
              data={data.series}
              series={[
                { key: "deploysPassed", label: "Succeeded", color: "var(--success)" },
                { key: "deploysFailed", label: "Failed", color: "var(--danger)" },
              ]}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Deployment history</CardTitle>
          </CardHeader>
          {data.deployments.length ? (
            <Table>
              <thead>
                <tr>
                  <Th>Repository</Th>
                  <Th>Environment</Th>
                  <Th>Commit</Th>
                  <Th>Status</Th>
                  <Th className="text-right">When</Th>
                </tr>
              </thead>
              <tbody>
                {data.deployments.map((d) => (
                  <tr key={d.id}>
                    <Td className="font-medium">{d.repository.split("/")[1]}</Td>
                    <Td><Badge tone={d.environment === "production" ? "primary" : "muted"}>{d.environment}</Badge></Td>
                    <Td className="font-mono text-xs">{d.sha}</Td>
                    <Td><DeploymentStateBadge state={d.state} /></Td>
                    <Td className="text-right text-xs text-muted-foreground">{timeAgo(d.createdAt)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <Empty title="No deployments in the last 14 days" />
          )}
        </Card>
      </div>
    </>
  );
}
