import { Router } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { HttpError, notFound } from "../lib/http.js";
import { EXTERNAL_LABEL, ROLE_LABELS } from "../lib/rbac.js";
import { audit, requirePermission } from "../middleware/auth.js";
import { DEFAULT_SECURITY_POLICY, resolvePolicy } from "../services/scoring.js";
import { toCsv } from "../services/csv.js";

export const securityRouter = Router();

const severities = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"] as const;
const vulnQuery = z.object({
  status: z.enum(["OPEN", "FIXED", "IGNORED"]).optional(),
  severity: z.enum(severities).optional(),
  category: z.enum(["SECURITY", "SECRET", "DEPENDENCY", "LICENSE"]).optional(),
  repositoryId: z.string().optional(),
  projectId: z.string().optional(),
  q: z.string().max(200).optional(),
});

function vulnWhere(q: z.infer<typeof vulnQuery>): Prisma.VulnerabilityWhereInput {
  return {
    status: q.status,
    severity: q.severity,
    category: q.category,
    repositoryId: q.repositoryId,
    repository: q.projectId ? { projectId: q.projectId } : undefined,
    ...(q.q ? { OR: [{ title: { contains: q.q, mode: "insensitive" } }, { file: { contains: q.q, mode: "insensitive" } }, { ruleId: { contains: q.q, mode: "insensitive" } }] } : {}),
  };
}

securityRouter.get("/overview", requirePermission("security:read"), async (_req, res) => {
  const [open, byRepoRaw, recent] = await Promise.all([
    prisma.vulnerability.groupBy({ by: ["severity", "category"], where: { status: "OPEN" }, _count: true }),
    prisma.vulnerability.groupBy({ by: ["repositoryId", "severity"], where: { status: "OPEN" }, _count: true }),
    prisma.vulnerability.findMany({
      where: { OR: [{ firstSeenAt: { gte: new Date(Date.now() - 90 * 86400_000) } }, { fixedAt: { gte: new Date(Date.now() - 90 * 86400_000) } }] },
      select: { firstSeenAt: true, fixedAt: true, severity: true },
    }),
  ]);

  // Weekly trend: new vs fixed.
  const week = (d: Date) => {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
    return x.toISOString().slice(0, 10);
  };
  const trend = new Map<string, { week: string; opened: number; fixed: number }>();
  const since = Date.now() - 90 * 86400_000;
  for (const v of recent) {
    if (v.firstSeenAt.getTime() >= since) {
      const k = week(v.firstSeenAt);
      trend.set(k, { ...(trend.get(k) ?? { week: k, opened: 0, fixed: 0 }), opened: (trend.get(k)?.opened ?? 0) + 1 });
    }
    if (v.fixedAt && v.fixedAt.getTime() >= since) {
      const k = week(v.fixedAt);
      const cur = trend.get(k) ?? { week: k, opened: 0, fixed: 0 };
      trend.set(k, { ...cur, fixed: cur.fixed + 1 });
    }
  }

  const repos = await prisma.repository.findMany({
    where: { id: { in: [...new Set(byRepoRaw.map((r) => r.repositoryId))] } },
    select: { id: true, fullName: true },
  });
  const byRepo = repos
    .map((r) => {
      const counts = Object.fromEntries(severities.map((s) => [s, byRepoRaw.find((x) => x.repositoryId === r.id && x.severity === s)?._count ?? 0])) as Record<(typeof severities)[number], number>;
      return { repositoryId: r.id, fullName: r.fullName, ...counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
    })
    .sort((a, b) => b.CRITICAL - a.CRITICAL || b.HIGH - a.HIGH || b.total - a.total);

  // Findings waiting in open PRs (not yet in the register).
  const openPrs = await prisma.pullRequest.findMany({ where: { state: "OPEN" }, select: { repositoryId: true, headSha: true } });
  const prFindings = openPrs.length
    ? await prisma.finding.groupBy({
        by: ["severity"],
        where: {
          advisory: false,
          category: { in: ["SECURITY", "SECRET", "DEPENDENCY", "LICENSE"] },
          report: { OR: openPrs.map((p) => ({ repositoryId: p.repositoryId, headSha: p.headSha })) },
        },
        _count: true,
      })
    : [];

  const totals = Object.fromEntries(severities.map((s) => [s, open.filter((o) => o.severity === s).reduce((a, o) => a + o._count, 0)]));
  const byCategory = Object.fromEntries(
    ["SECURITY", "SECRET", "DEPENDENCY", "LICENSE"].map((c) => [c, open.filter((o) => o.category === c).reduce((a, o) => a + o._count, 0)]),
  );
  const scannedRepos = await prisma.checkReport.findMany({
    where: { prNumber: null },
    distinct: ["repositoryId"],
    select: { repositoryId: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  const repoCount = await prisma.repository.count({ where: { archived: false } });

  res.json({
    open: totals,
    byCategory,
    byRepo,
    trend: [...trend.values()].sort((a, b) => a.week.localeCompare(b.week)),
    openPrFindings: Object.fromEntries(prFindings.map((f) => [f.severity, f._count])),
    coverage: { scannedRepositories: scannedRepos.length, repositories: repoCount },
  });
});

securityRouter.get("/vulnerabilities", requirePermission("security:read"), async (req, res) => {
  const q = vulnQuery.extend({ take: z.coerce.number().int().min(1).max(500).default(200) }).parse(req.query);
  const vulns = await prisma.vulnerability.findMany({
    where: vulnWhere(q),
    orderBy: [{ status: "asc" }, { severity: "asc" }, { lastSeenAt: "desc" }],
    take: q.take,
    include: { repository: { select: { id: true, fullName: true, htmlUrl: true, defaultBranch: true } } },
  });
  res.json(vulns);
});

securityRouter.get("/vulnerabilities.csv", requirePermission("security:read"), async (req, res) => {
  const q = vulnQuery.parse(req.query);
  const vulns = await prisma.vulnerability.findMany({
    where: vulnWhere(q),
    orderBy: [{ severity: "asc" }, { firstSeenAt: "asc" }],
    include: { repository: { select: { fullName: true } } },
  });
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="vulnerabilities-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(
    toCsv(
      ["repository", "severity", "category", "tool", "rule", "title", "file", "status", "first_seen", "last_seen", "fixed_at", "ignore_reason"],
      vulns.map((v) => [v.repository.fullName, v.severity, v.category, v.tool, v.ruleId, v.title, v.file, v.status, v.firstSeenAt, v.lastSeenAt, v.fixedAt, v.ignoreReason]),
    ),
  );
});

securityRouter.post("/vulnerabilities/:id/ignore", requirePermission("security:write"), async (req, res) => {
  const { reason } = z.object({ reason: z.string().min(5, "Explain why (at least 5 characters)").max(1000) }).parse(req.body);
  const v = await prisma.vulnerability.update({
    where: { id: String(req.params.id) },
    data: { status: "IGNORED", ignoredById: req.user!.id, ignoreReason: reason },
  });
  await audit(req, "vulnerability.ignore", v.id, { title: v.title, reason });
  res.json(v);
});

securityRouter.post("/vulnerabilities/:id/reopen", requirePermission("security:write"), async (req, res) => {
  const v = await prisma.vulnerability.update({
    where: { id: String(req.params.id) },
    data: { status: "OPEN", ignoredById: null, ignoreReason: null, fixedAt: null },
  });
  await audit(req, "vulnerability.reopen", v.id, { title: v.title });
  res.json(v);
});

// ---------------------------------------------------------------- policy

const policyInput = z.object({
  blockSeverity: z.enum(["CRITICAL", "HIGH", "MEDIUM", "LOW"]),
  blockCategories: z.array(z.enum(["SECURITY", "SECRET", "DEPENDENCY", "LICENSE", "QUALITY", "TEST"])).max(6),
  blockOnAnySecret: z.boolean(),
  minQualityScore: z.number().int().min(0).max(100),
});

securityRouter.get("/policies", requirePermission("security:read"), async (_req, res) => {
  const projects = await prisma.project.findMany({ orderBy: { name: "asc" }, select: { id: true, key: true, name: true, securityPolicy: true } });
  res.json({
    default: DEFAULT_SECURITY_POLICY,
    projects: projects.map((p) => ({ ...p, custom: p.securityPolicy != null, securityPolicy: resolvePolicy(p.securityPolicy) })),
  });
});

securityRouter.put("/policies/:projectId", requirePermission("security:write"), async (req, res) => {
  const policy = policyInput.parse(req.body);
  const project = await prisma.project.findUnique({ where: { id: String(req.params.projectId) } });
  if (!project) throw notFound("Project");
  await prisma.project.update({ where: { id: project.id }, data: { securityPolicy: policy } });
  await audit(req, "security.policy.update", project.key, policy);
  res.json(policy);
});

securityRouter.delete("/policies/:projectId", requirePermission("security:write"), async (req, res) => {
  const project = await prisma.project.update({ where: { id: String(req.params.projectId) }, data: { securityPolicy: Prisma.DbNull } });
  await audit(req, "security.policy.reset", project.key);
  res.status(204).end();
});

// ---------------------------------------------------------------- access audit

const SENSITIVE = [
  "user.",
  "deploy.approve",
  "deploy.reject",
  "server.ssh.restart",
  "server.reset_host_key",
  "security.policy",
  "vulnerability.ignore",
  "project.ingest_token",
  "repository.protect",
  "pr.merge",
  "team.",
];

securityRouter.get("/access", requirePermission("audit:read"), async (_req, res) => {
  const [users, events] = await Promise.all([
    prisma.user.findMany({
      orderBy: [{ role: "asc" }, { login: "asc" }],
      select: { id: true, login: true, name: true, role: true, external: true, active: true, lastLoginAt: true, createdAt: true, githubId: true, githubTokenEnc: true },
    }),
    prisma.auditLog.findMany({
      where: { OR: SENSITIVE.map((s) => ({ action: { startsWith: s } })) },
      orderBy: { createdAt: "desc" },
      take: 200,
      include: { user: { select: { login: true } } },
    }),
  ]);
  const stale = Date.now() - 90 * 86400_000;
  res.json({
    users: users.map(({ githubTokenEnc, ...u }) => ({
      ...u,
      roleLabel: u.external ? EXTERNAL_LABEL : ROLE_LABELS[u.role],
      hasGithubToken: Boolean(githubTokenEnc),
      localOnly: u.githubId == null,
      stale: u.active && (!u.lastLoginAt || u.lastLoginAt.getTime() < stale),
    })),
    privileged: users.filter((u) => u.active && !u.external && (u.role === "SUPER_ADMIN" || u.role === "DEVOPS_ENGINEER")).length,
    events,
  });
});

