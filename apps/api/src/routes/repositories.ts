import { Router } from "express";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { HttpError, notFound } from "../lib/http.js";
import { githubApp } from "../lib/github.js";
import { audit, requirePermission } from "../middleware/auth.js";
import { octokitForRepo, syncInstallation, syncRepository } from "../services/sync.js";

export const repositoriesRouter = Router();

repositoriesRouter.get("/", requirePermission("projects:read"), async (req, res) => {
  const q = (req.query.q as string | undefined)?.trim();
  const repos = await prisma.repository.findMany({
    where: q ? { fullName: { contains: q, mode: "insensitive" } } : undefined,
    orderBy: [{ pushedAt: { sort: "desc", nulls: "last" } }],
    include: {
      project: { select: { id: true, key: true, name: true } },
      _count: { select: { pullRequests: { where: { state: "OPEN" } } } },
      checkReports: { orderBy: { createdAt: "desc" }, take: 5, select: { qualityScore: true, status: true } },
      workflowRuns: { orderBy: { startedAt: "desc" }, take: 10, select: { conclusion: true } },
    },
  });
  res.json(
    repos.map(({ checkReports, workflowRuns, ...r }) => ({
      ...r,
      healthScore: healthScore(checkReports, workflowRuns),
      lastCheck: checkReports[0]?.status ?? null,
    })),
  );
});

/**
 * Repository health score: 60% recent PR quality scores, 40% CI pass rate.
 */
export function healthScore(
  reports: { qualityScore: number | null }[],
  runs: { conclusion: string | null }[],
): number | null {
  const scores = reports.map((r) => r.qualityScore).filter((s): s is number => s != null);
  const done = runs.filter((r) => r.conclusion);
  if (!scores.length && !done.length) return null;
  const quality = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 100;
  const pass = done.length ? (done.filter((r) => r.conclusion === "success").length / done.length) * 100 : 100;
  return Math.round(quality * 0.6 + pass * 0.4);
}

/** GitHub App install link + status, for the "Connect GitHub organization" screen. */
repositoriesRouter.get("/github/status", requirePermission("projects:read"), async (_req, res) => {
  const installations = await prisma.installation.findMany({ include: { _count: { select: { repositories: true } } } });
  res.json({
    configured: config.githubAppConfigured,
    org: config.GITHUB_ORG,
    installUrl: config.GITHUB_APP_SLUG ? `https://github.com/apps/${config.GITHUB_APP_SLUG}/installations/new` : null,
    installations,
  });
});

/** Import repositories from every installation of the GitHub App. */
repositoriesRouter.post("/import", requirePermission("integrations:admin"), async (req, res) => {
  const app = githubApp();
  const results = [];
  for await (const { installation } of app.eachInstallation.iterator()) {
    results.push(await syncInstallation(installation.id));
  }
  await audit(req, "github.import", undefined, { installations: results.length });
  res.json({ installations: results.length, repositories: results.reduce((s, r) => s + r.repositories, 0) });
});

repositoriesRouter.get("/:id", requirePermission("projects:read"), async (req, res) => {
  const repo = await prisma.repository.findUnique({
    where: { id: String(req.params.id) },
    include: {
      project: { select: { id: true, key: true, name: true } },
      pullRequests: { orderBy: { openedAt: "desc" }, take: 25 },
      commits: { orderBy: { committedAt: "desc" }, take: 30 },
      workflowRuns: { orderBy: { startedAt: "desc" }, take: 25 },
      checkReports: { orderBy: { createdAt: "desc" }, take: 10, select: { id: true, qualityScore: true, status: true, prNumber: true, headSha: true, createdAt: true } },
    },
  });
  if (!repo) throw notFound("Repository");
  res.json({ ...repo, healthScore: healthScore(repo.checkReports, repo.workflowRuns) });
});

/** Live branch list incl. protection status (straight from GitHub). */
repositoriesRouter.get("/:id/branches", requirePermission("projects:read"), async (req, res) => {
  const { octokit, owner, repo } = await octokitForRepo(String(req.params.id));
  const branches = await octokit.paginate(octokit.rest.repos.listBranches, { owner, repo, per_page: 100 });
  res.json(branches.map((b) => ({ name: b.name, sha: b.commit.sha, protected: b.protected })));
});

repositoriesRouter.post("/:id/sync", requirePermission("projects:write"), async (req, res) => {
  if (!config.githubAppConfigured) throw new HttpError(503, "GitHub App is not configured");
  const result = await syncRepository(String(req.params.id));
  res.json(result);
});
