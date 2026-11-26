import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { requirePermission } from "../middleware/auth.js";

export const dashboardRouter = Router();

const DAY = 24 * 60 * 60 * 1000;

dashboardRouter.get("/overview", requirePermission("dashboard:read"), async (_req, res) => {
  const since = new Date(Date.now() - 14 * DAY);
  const activeSince = new Date(Date.now() - 30 * DAY);

  const [
    projects,
    repositories,
    activeUsers,
    teams,
    openPrs,
    runs,
    deployments,
    latestReports,
    activity,
    projectList,
  ] = await Promise.all([
    prisma.project.count({ where: { status: "ACTIVE" } }),
    prisma.repository.count({ where: { archived: false } }),
    prisma.user.count({ where: { active: true, lastLoginAt: { gte: activeSince } } }),
    prisma.team.count(),
    prisma.pullRequest.count({ where: { state: "OPEN" } }),
    prisma.workflowRun.findMany({ where: { startedAt: { gte: since } }, select: { status: true, conclusion: true, startedAt: true } }),
    prisma.deployment.findMany({
      where: { createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
      include: { repository: { select: { fullName: true } } },
    }),
    // Latest report for each open PR's head commit.
    prisma.checkReport.findMany({
      where: { createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
      include: { findings: { select: { severity: true, advisory: true, category: true } } },
    }),
    prisma.activityEvent.findMany({ orderBy: { createdAt: "desc" }, take: 15 }),
    prisma.project.findMany({
      where: { status: "ACTIVE" },
      include: {
        repositories: {
          select: {
            id: true,
            pullRequests: { where: { state: "OPEN" }, select: { id: true } },
            checkReports: { orderBy: { createdAt: "desc" }, take: 5, select: { status: true, qualityScore: true } },
            workflowRuns: { orderBy: { startedAt: "desc" }, take: 10, select: { conclusion: true } },
          },
        },
      },
    }),
  ]);

  const running = runs.filter((r) => r.status !== "completed").length;
  const failedRuns = runs.filter((r) => r.conclusion === "failure").length;
  const succeededRuns = runs.filter((r) => r.conclusion === "success").length;

  // 14-day daily series for build + deployment success charts.
  const series = Array.from({ length: 14 }, (_, i) => {
    const day = new Date(Date.now() - (13 - i) * DAY);
    const key = day.toISOString().slice(0, 10);
    const r = runs.filter((x) => x.startedAt.toISOString().slice(0, 10) === key);
    const d = deployments.filter((x) => x.createdAt.toISOString().slice(0, 10) === key);
    return {
      date: key,
      buildsPassed: r.filter((x) => x.conclusion === "success").length,
      buildsFailed: r.filter((x) => x.conclusion === "failure").length,
      deploysPassed: d.filter((x) => x.state === "success").length,
      deploysFailed: d.filter((x) => x.state === "failure" || x.state === "error").length,
    };
  });

  const findings = latestReports.flatMap((r) => r.findings).filter((f) => !f.advisory);
  const vuln = (sev: string) =>
    findings.filter((f) => f.severity === sev && ["SECURITY", "SECRET", "DEPENDENCY"].includes(f.category)).length;
  const scores = latestReports.map((r) => r.qualityScore).filter((s): s is number => s != null);

  const projectHealth = projectList.map((p) => {
    const reports = p.repositories.flatMap((r) => r.checkReports);
    const runs = p.repositories.flatMap((r) => r.workflowRuns);
    const passRate = runs.length ? runs.filter((r) => r.conclusion === "success").length / runs.length : null;
    const avgScore = reports.length
      ? Math.round(reports.reduce((s, r) => s + (r.qualityScore ?? 0), 0) / reports.length)
      : null;
    const health =
      avgScore == null && passRate == null
        ? "unknown"
        : (avgScore ?? 100) >= 80 && (passRate ?? 1) >= 0.85
          ? "healthy"
          : (avgScore ?? 100) >= 60 && (passRate ?? 1) >= 0.6
            ? "degraded"
            : "critical";
    return {
      id: p.id,
      key: p.key,
      name: p.name,
      repositories: p.repositories.length,
      openPrs: p.repositories.reduce((s, r) => s + r.pullRequests.length, 0),
      avgScore,
      passRate,
      health,
    };
  });

  res.json({
    totals: {
      projects,
      repositories,
      activeUsers,
      teams,
      openPrs,
      runningPipelines: running,
      failedPipelines: failedRuns,
      successfulDeployments: deployments.filter((d) => d.state === "success").length,
      failedDeployments: deployments.filter((d) => d.state === "failure" || d.state === "error").length,
    },
    rates: {
      buildSuccess: succeededRuns + failedRuns ? succeededRuns / (succeededRuns + failedRuns) : null,
      avgQualityScore: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    },
    vulnerabilities: { critical: vuln("CRITICAL"), high: vuln("HIGH"), medium: vuln("MEDIUM"), low: vuln("LOW") },
    series,
    deployments: deployments.slice(0, 8).map((d) => ({
      id: d.id,
      repository: d.repository.fullName,
      environment: d.environment,
      ref: d.ref,
      sha: d.sha.slice(0, 7),
      state: d.state,
      creator: d.creatorLogin,
      createdAt: d.createdAt,
    })),
    projectHealth,
    activity,
    // Server metrics arrive with Module 7 (Prometheus/Node Exporter).
    servers: null,
  });
});
