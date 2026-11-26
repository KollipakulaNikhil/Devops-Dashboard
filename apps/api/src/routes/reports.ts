import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http.js";
import { requirePermission } from "../middleware/auth.js";
import { toCsv } from "../services/csv.js";
import { DAY, dora, mean, median, weekStart, weeksBetween, type ProdDeploy } from "../services/metrics.js";

export const reportsRouter = Router();

const query = z.object({
  days: z.coerce.number().int().min(7).max(365).default(90),
  projectId: z.string().optional(),
});

const PROD = /^prod/i;

async function collect(days: number, projectId?: string) {
  const since = new Date(Date.now() - days * DAY);
  const repos = await prisma.repository.findMany({
    where: projectId ? { projectId } : { archived: false },
    select: { id: true, fullName: true },
  });
  const repoIds = repos.map((r) => r.id);
  const repoIn = { in: repoIds };

  const [releases, ghDeploys, merged, openedPrs, reviews, runs, reports, commits, vulns] = await Promise.all([
    prisma.release.findMany({
      where: { createdAt: { gte: since }, status: { in: ["SUCCESS", "FAILURE"] }, environment: { kind: "PRODUCTION" }, projectId },
      select: { environmentId: true, repositoryId: true, finishedAt: true, status: true, action: true, sha: true },
    }),
    // Deployments made outside the platform (reported by GitHub webhooks).
    prisma.deployment.findMany({
      where: { repositoryId: repoIn, createdAt: { gte: since }, state: { in: ["success", "failure", "error"] } },
      select: { repositoryId: true, environment: true, state: true, updatedAt: true, sha: true },
    }),
    prisma.pullRequest.findMany({
      where: { repositoryId: repoIn, mergedAt: { gte: since } },
      select: { repositoryId: true, openedAt: true, mergedAt: true, firstReviewAt: true, authorLogin: true, additions: true, deletions: true },
    }),
    prisma.pullRequest.findMany({
      where: { repositoryId: repoIn, openedAt: { gte: since } },
      select: { openedAt: true, firstReviewAt: true, authorLogin: true },
    }),
    prisma.pullRequestReview.findMany({
      where: { submittedAt: { gte: since }, pullRequest: { repositoryId: repoIn } },
      select: { reviewerLogin: true, state: true, submittedAt: true },
    }),
    prisma.workflowRun.findMany({
      where: { repositoryId: repoIn, startedAt: { gte: since } },
      select: { status: true, conclusion: true, startedAt: true, completedAt: true },
    }),
    prisma.checkReport.findMany({
      where: { repositoryId: repoIn, createdAt: { gte: since }, qualityScore: { not: null } },
      select: { createdAt: true, qualityScore: true, coverage: true },
    }),
    prisma.commit.findMany({
      where: { repositoryId: repoIn, committedAt: { gte: since } },
      select: { authorLogin: true, authorName: true, committedAt: true },
    }),
    prisma.vulnerability.findMany({
      where: { repositoryId: repoIn },
      select: { severity: true, status: true, firstSeenAt: true, fixedAt: true },
    }),
  ]);
  return { since, repos, releases, ghDeploys, merged, openedPrs, reviews, runs, reports, commits, vulns };
}

type Data = Awaited<ReturnType<typeof collect>>;

function summarize(d: Data, days: number) {
  const now = new Date();
  const weeks = weeksBetween(d.since, now);
  const blankWeeks = <T extends object>(init: () => T) => new Map(weeks.map((w) => [w, { week: w, ...init() }]));

  // ---- DORA: platform releases first; GitHub deployments for repos the platform doesn't deploy.
  const platformRepos = new Set(d.releases.map((r) => r.repositoryId));
  const prodDeploys: ProdDeploy[] = [
    ...d.releases
      .filter((r) => r.finishedAt)
      .map((r) => ({
        environmentKey: r.environmentId,
        repositoryId: r.repositoryId,
        finishedAt: r.finishedAt!,
        success: r.status === "SUCCESS",
        isRollback: r.action === "ROLLBACK",
        sha: r.sha,
      })),
    ...d.ghDeploys
      .filter((g) => PROD.test(g.environment) && !platformRepos.has(g.repositoryId))
      .map((g) => ({
        environmentKey: `${g.repositoryId}:${g.environment}`,
        repositoryId: g.repositoryId,
        finishedAt: g.updatedAt,
        success: g.state === "success",
        isRollback: false,
        sha: g.sha,
      })),
  ];
  const mergedPrs = d.merged.filter((p) => p.mergedAt).map((p) => ({ ...p, mergedAt: p.mergedAt! }));
  const doraMetrics = dora(prodDeploys, mergedPrs, days);

  const deploysByWeek = blankWeeks(() => ({ success: 0, failure: 0 }));
  for (const p of prodDeploys) {
    const w = deploysByWeek.get(weekStart(p.finishedAt));
    if (w) p.success ? w.success++ : w.failure++;
  }

  // ---- Pull requests
  const reviewTimes = d.openedPrs.filter((p) => p.firstReviewAt).map((p) => p.firstReviewAt!.getTime() - p.openedAt.getTime());
  const mergeTimes = mergedPrs.map((p) => p.mergedAt.getTime() - p.openedAt.getTime());
  const prsByWeek = blankWeeks(() => ({ opened: 0, merged: 0 }));
  for (const p of d.openedPrs) {
    const w = prsByWeek.get(weekStart(p.openedAt));
    if (w) w.opened++;
  }
  for (const p of mergedPrs) {
    const w = prsByWeek.get(weekStart(p.mergedAt));
    if (w) w.merged++;
  }

  // ---- Pipelines
  const completed = d.runs.filter((r) => r.status === "completed" && r.conclusion && !["skipped", "cancelled", "neutral"].includes(r.conclusion));
  const pipelineByWeek = blankWeeks(() => ({ success: 0, failure: 0, durations: [] as number[] }));
  for (const r of completed) {
    const w = pipelineByWeek.get(weekStart(r.startedAt));
    if (!w) continue;
    r.conclusion === "success" ? w.success++ : w.failure++;
    if (r.completedAt) w.durations.push(r.completedAt.getTime() - r.startedAt.getTime());
  }

  // ---- Quality
  const qualityByWeek = blankWeeks(() => ({ scores: [] as number[], coverage: [] as number[] }));
  for (const r of d.reports) {
    const w = qualityByWeek.get(weekStart(r.createdAt));
    if (!w) continue;
    w.scores.push(r.qualityScore!);
    if (r.coverage != null) w.coverage.push(r.coverage);
  }

  // ---- Vulnerabilities: open count at the end of each week
  const vulnByWeek = weeks.map((w) => {
    const end = new Date(w + "T00:00:00Z").getTime() + 7 * DAY;
    const open = d.vulns.filter((v) => v.firstSeenAt.getTime() < end && (!v.fixedAt || v.fixedAt.getTime() >= end) && v.status !== "IGNORED");
    return {
      week: w,
      critical: open.filter((v) => v.severity === "CRITICAL").length,
      high: open.filter((v) => v.severity === "HIGH").length,
      other: open.filter((v) => v.severity !== "CRITICAL" && v.severity !== "HIGH").length,
    };
  });

  // ---- Contributors
  const people = new Map<string, { login: string; commits: number; prsMerged: number; reviews: number; linesChanged: number }>();
  const person = (login: string) => {
    const p = people.get(login) ?? { login, commits: 0, prsMerged: 0, reviews: 0, linesChanged: 0 };
    people.set(login, p);
    return p;
  };
  for (const c of d.commits) person(c.authorLogin ?? c.authorName ?? "unknown").commits++;
  for (const p of mergedPrs) {
    const x = person(p.authorLogin);
    x.prsMerged++;
    x.linesChanged += p.additions + p.deletions;
  }
  for (const r of d.reviews) if (r.state !== "PENDING") person(r.reviewerLogin).reviews++;

  return {
    days,
    since: d.since,
    repositories: d.repos.length,
    dora: doraMetrics,
    deploysByWeek: [...deploysByWeek.values()],
    pullRequests: {
      opened: d.openedPrs.length,
      merged: mergedPrs.length,
      medianTimeToFirstReviewMs: median(reviewTimes),
      medianTimeToMergeMs: median(mergeTimes),
      byWeek: [...prsByWeek.values()],
    },
    pipelines: {
      runs: d.runs.length,
      successRate: completed.length ? completed.filter((r) => r.conclusion === "success").length / completed.length : null,
      medianDurationMs: median(completed.filter((r) => r.completedAt).map((r) => r.completedAt!.getTime() - r.startedAt.getTime())),
      byWeek: [...pipelineByWeek.values()].map(({ durations, ...w }) => ({
        ...w,
        successRate: w.success + w.failure ? w.success / (w.success + w.failure) : null,
        medianDurationMs: median(durations),
      })),
    },
    quality: {
      averageScore: mean(d.reports.map((r) => r.qualityScore!)),
      averageCoverage: mean(d.reports.filter((r) => r.coverage != null).map((r) => r.coverage!)),
      byWeek: [...qualityByWeek.values()].map(({ scores, coverage, ...w }) => ({ ...w, score: mean(scores), coverage: mean(coverage), reports: scores.length })),
    },
    vulnerabilities: { byWeek: vulnByWeek },
    contributors: [...people.values()].sort((a, b) => b.commits + b.prsMerged * 3 + b.reviews * 2 - (a.commits + a.prsMerged * 3 + a.reviews * 2)).slice(0, 50),
  };
}

reportsRouter.get("/summary", requirePermission("reports:read"), async (req, res) => {
  const { days, projectId } = query.parse(req.query);
  res.json(summarize(await collect(days, projectId), days));
});

const hours = (ms: number | null) => (ms == null ? null : Math.round((ms / 3600_000) * 10) / 10);
const pct = (x: number | null) => (x == null ? null : Math.round(x * 1000) / 10);

reportsRouter.get("/export.csv", requirePermission("reports:read"), async (req, res) => {
  const { days, projectId, section } = query
    .extend({ section: z.enum(["weekly", "contributors", "dora"]).default("weekly") })
    .parse(req.query);
  const s = summarize(await collect(days, projectId), days);
  let csv: string;
  if (section === "contributors") {
    csv = toCsv(["login", "commits", "prs_merged", "reviews", "lines_changed"], s.contributors.map((c) => [c.login, c.commits, c.prsMerged, c.reviews, c.linesChanged]));
  } else if (section === "dora") {
    const m = s.dora;
    csv = toCsv(
      ["metric", "value", "unit", "samples", "band"],
      [
        ["deployment_frequency", Math.round(m.deploymentFrequency.perDay * 100) / 100, "per_day", m.deploymentFrequency.total, m.deploymentFrequency.band],
        ["lead_time_for_changes", hours(m.leadTime.medianMs), "hours_median", m.leadTime.samples, m.leadTime.band],
        ["change_failure_rate", pct(m.changeFailureRate.rate), "percent", m.changeFailureRate.total, m.changeFailureRate.band],
        ["time_to_restore", hours(m.timeToRestore.medianMs), "hours_median", m.timeToRestore.samples, m.timeToRestore.band],
      ],
    );
  } else {
    csv = toCsv(
      ["week", "prod_deploys_ok", "prod_deploys_failed", "prs_opened", "prs_merged", "pipeline_success_pct", "pipeline_median_min", "avg_quality_score", "avg_coverage_pct", "open_critical", "open_high"],
      s.deploysByWeek.map((d, i) => {
        const p = s.pullRequests.byWeek[i];
        const pl = s.pipelines.byWeek[i];
        const q = s.quality.byWeek[i];
        const v = s.vulnerabilities.byWeek[i];
        return [
          d.week,
          d.success,
          d.failure,
          p.opened,
          p.merged,
          pct(pl.successRate),
          pl.medianDurationMs == null ? null : Math.round(pl.medianDurationMs / 6000) / 10,
          q.score == null ? null : Math.round(q.score),
          q.coverage == null ? null : Math.round(q.coverage * 10) / 10,
          v.critical,
          v.high,
        ];
      }),
    );
  }
  if (!csv) throw new HttpError(500, "Export failed");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="accesco-${section}-${days}d.csv"`);
  res.send(csv);
});
