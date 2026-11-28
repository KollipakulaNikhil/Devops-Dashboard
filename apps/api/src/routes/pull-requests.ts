import { Router, type Request } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { HttpError, notFound } from "../lib/http.js";
import { userOctokit } from "../lib/github.js";
import { emit, recordActivity } from "../lib/realtime.js";
import { audit, requirePermission } from "../middleware/auth.js";
import { canSeeRepo, repoScope } from "../lib/external-access.js";
import { automatedGate, latestReviewPerReviewer, mergeReadiness, resolvePolicy } from "../services/scoring.js";
import { octokitForRepo, upsertPullRequest, upsertReview, type GhPull, type GhReview } from "../services/sync.js";
import { runAiReview } from "../services/ai-review.js";

export const pullRequestsRouter = Router();

pullRequestsRouter.get("/", requirePermission("prs:read"), async (req, res) => {
  const { state = "OPEN", repositoryId, projectId, author, q } = req.query as Record<string, string | undefined>;
  const scope = repoScope(req.user!);
  const where: Prisma.PullRequestWhereInput = {
    ...(scope ? { AND: [{ repositoryId: { in: scope } }] } : {}),
    ...(state !== "ALL" ? { state: state as "OPEN" | "CLOSED" | "MERGED" } : {}),
    ...(repositoryId ? { repositoryId } : {}),
    ...(projectId ? { repository: { projectId } } : {}),
    ...(author ? { authorLogin: author } : {}),
    ...(q ? { title: { contains: q, mode: "insensitive" } } : {}),
  };
  const prs = await prisma.pullRequest.findMany({
    where,
    orderBy: { openedAt: "desc" },
    take: 200,
    include: {
      repository: { select: { id: true, fullName: true, project: { select: { key: true, name: true, securityPolicy: true } } } },
      reviews: true,
    },
  });

  // Attach the latest check report for each PR's head SHA in one query.
  const reports = await prisma.checkReport.findMany({
    where: { OR: prs.map((p) => ({ repositoryId: p.repositoryId, headSha: p.headSha })) },
    include: { findings: { select: { severity: true, category: true, advisory: true } }, results: { select: { key: true, mandatory: true, status: true } } },
  });
  const byKey = new Map(reports.map((r) => [`${r.repositoryId}:${r.headSha}`, r]));

  res.json(
    prs.map(({ reviews, ...pr }) => {
      const report = byKey.get(`${pr.repositoryId}:${pr.headSha}`);
      const gate = automatedGate(report?.results ?? [], report?.findings ?? [], resolvePolicy(pr.repository.project?.securityPolicy), report?.qualityScore ?? undefined);
      const readiness = mergeReadiness({ gate, state: pr.state, draft: pr.draft, mergeableState: pr.mergeableState, latestReviews: latestReviewPerReviewer(reviews) });
      return {
        ...pr,
        repository: scope ? { ...pr.repository, project: null } : pr.repository,
        checks: report
          ? { status: report.status, qualityScore: report.qualityScore, coverage: report.coverage, failed: report.results.filter((r) => r.status === "FAILED").length, total: report.results.length }
          : null,
        approvals: readiness.approvals,
        mergeReady: readiness.passed,
        blockers: readiness.reasons,
      };
    }),
  );
});

async function policyFor(projectId: string | null) {
  if (!projectId) return resolvePolicy(null);
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { securityPolicy: true } });
  return resolvePolicy(p?.securityPolicy);
}

/** The pull request in the URL, if the signed-in user may see its repository. */
async function loadPr(req: Request) {
  const pr = await prisma.pullRequest.findUnique({
    where: { id: String(req.params.id) },
    include: { repository: true, reviews: { orderBy: { submittedAt: "asc" } } },
  });
  if (!pr || !canSeeRepo(req.user!, pr.repositoryId)) throw notFound("Pull request");
  return pr;
}

pullRequestsRouter.get("/:id", requirePermission("prs:read"), async (req, res) => {
  const pr = await loadPr(req);
  const [report, history] = await Promise.all([
    prisma.checkReport.findUnique({
      where: { repositoryId_headSha: { repositoryId: pr.repositoryId, headSha: pr.headSha } },
      include: { results: { orderBy: { key: "asc" } }, findings: { orderBy: [{ severity: "asc" }] } },
    }),
    prisma.checkReport.findMany({
      where: { repositoryId: pr.repositoryId, prNumber: pr.number },
      orderBy: { createdAt: "desc" },
      select: { id: true, headSha: true, status: true, qualityScore: true, createdAt: true, runUrl: true },
    }),
  ]);
  const gate = automatedGate(report?.results ?? [], report?.findings ?? [], await policyFor(pr.repository.projectId), report?.qualityScore ?? undefined);
  const latestReviews = latestReviewPerReviewer(pr.reviews);
  const readiness = mergeReadiness({ gate, state: pr.state, draft: pr.draft, mergeableState: pr.mergeableState, latestReviews });

  res.json({
    ...pr,
    report,
    reportHistory: history,
    gate,
    readiness,
    latestReviews,
    reviewResponseMinutes: pr.firstReviewAt ? Math.round((pr.firstReviewAt.getTime() - pr.openedAt.getTime()) / 60000) : null,
  });
});

/** Changed files + unified diff patches, fetched live from GitHub. */
pullRequestsRouter.get("/:id/files", requirePermission("prs:read"), async (req, res) => {
  const pr = await loadPr(req);
  const { octokit, owner, repo } = await octokitForRepo(pr.repositoryId);
  const files = await octokit.paginate(octokit.rest.pulls.listFiles, { owner, repo, pull_number: pr.number, per_page: 100 });
  res.json(
    files.map((f) => ({
      filename: f.filename,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      patch: f.patch ?? null,
      previousFilename: f.previous_filename ?? null,
    })),
  );
});

pullRequestsRouter.get("/:id/comments", requirePermission("prs:read"), async (req, res) => {
  const pr = await loadPr(req);
  const { octokit, owner, repo } = await octokitForRepo(pr.repositoryId);
  const [issueComments, reviewComments] = await Promise.all([
    octokit.paginate(octokit.rest.issues.listComments, { owner, repo, issue_number: pr.number, per_page: 100 }),
    octokit.paginate(octokit.rest.pulls.listReviewComments, { owner, repo, pull_number: pr.number, per_page: 100 }),
  ]);
  res.json(
    [
      ...issueComments.map((c) => ({ id: c.id, kind: "issue", author: c.user?.login, avatarUrl: c.user?.avatar_url, body: c.body, createdAt: c.created_at, path: null, line: null })),
      ...reviewComments.map((c) => ({ id: c.id, kind: "review", author: c.user?.login, avatarUrl: c.user?.avatar_url, body: c.body, createdAt: c.created_at, path: c.path, line: c.line ?? null })),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  );
});

/**
 * Submit a review AS THE SIGNED-IN USER (their own GitHub token). Approval is
 * always a human decision: the platform never approves on anyone's behalf.
 */
pullRequestsRouter.post("/:id/reviews", requirePermission("prs:review"), async (req, res) => {
  const input = z
    .object({
      event: z.enum(["APPROVE", "REQUEST_CHANGES", "COMMENT"]),
      body: z.string().max(65000).optional(),
      comments: z.array(z.object({ path: z.string(), line: z.number().int().positive(), body: z.string().min(1) })).default([]),
    })
    .parse(req.body);
  if (input.event !== "APPROVE" && !input.body?.trim() && !input.comments.length) {
    throw new HttpError(400, "A comment is required when requesting changes or commenting");
  }
  const pr = await loadPr(req);
  if (pr.authorLogin === req.user!.login && input.event === "APPROVE") {
    throw new HttpError(400, "You cannot approve your own pull request");
  }
  const octokit = userOctokit(req.user!);
  const { data } = await octokit.rest.pulls.createReview({
    owner: pr.repository.owner,
    repo: pr.repository.name,
    pull_number: pr.number,
    commit_id: pr.headSha,
    event: input.event,
    body: input.body,
    comments: input.comments.map((c) => ({ path: c.path, line: c.line, body: c.body })),
  });
  await upsertReview(pr.id, data as GhReview);
  await audit(req, `pr.review.${input.event.toLowerCase()}`, `${pr.repository.fullName}#${pr.number}`);
  emit("pr:updated", { id: pr.id }, `pr:${pr.id}`);
  res.status(201).json({ ok: true });
});

pullRequestsRouter.post("/:id/reviewers", requirePermission("prs:review"), async (req, res) => {
  const { reviewers } = z.object({ reviewers: z.array(z.string().min(1)).min(1).max(15) }).parse(req.body);
  const pr = await loadPr(req);
  const octokit = userOctokit(req.user!);
  const { data } = await octokit.rest.pulls.requestReviewers({
    owner: pr.repository.owner,
    repo: pr.repository.name,
    pull_number: pr.number,
    reviewers,
  });
  await upsertPullRequest(pr.repositoryId, data as unknown as GhPull);
  await audit(req, "pr.reviewers.request", `${pr.repository.fullName}#${pr.number}`, { reviewers });
  res.json({ ok: true });
});

/** Close (reject) a PR. */
pullRequestsRouter.post("/:id/close", requirePermission("prs:merge"), async (req, res) => {
  const pr = await loadPr(req);
  const octokit = userOctokit(req.user!);
  const { data } = await octokit.rest.pulls.update({ owner: pr.repository.owner, repo: pr.repository.name, pull_number: pr.number, state: "closed" });
  await upsertPullRequest(pr.repositoryId, data as unknown as GhPull);
  await audit(req, "pr.close", `${pr.repository.fullName}#${pr.number}`);
  res.json({ ok: true });
});

/**
 * Merge, only if the platform's readiness gate passes. GitHub branch
 * rulesets enforce the same requirements independently, so this cannot be
 * used to bypass them.
 */
pullRequestsRouter.post("/:id/merge", requirePermission("prs:merge"), async (req, res) => {
  const { method } = z.object({ method: z.enum(["merge", "squash", "rebase"]).default("squash") }).parse(req.body ?? {});
  const pr = await loadPr(req);
  const report = await prisma.checkReport.findUnique({
    where: { repositoryId_headSha: { repositoryId: pr.repositoryId, headSha: pr.headSha } },
    include: { results: true, findings: true },
  });
  const readiness = mergeReadiness({
    gate: automatedGate(report?.results ?? [], report?.findings ?? [], await policyFor(pr.repository.projectId), report?.qualityScore ?? undefined),
    state: pr.state,
    draft: pr.draft,
    mergeableState: pr.mergeableState,
    latestReviews: latestReviewPerReviewer(pr.reviews),
  });
  if (!readiness.passed) throw new HttpError(409, "Pull request is not eligible to merge", readiness.reasons);

  const octokit = userOctokit(req.user!);
  await octokit.rest.pulls.merge({
    owner: pr.repository.owner,
    repo: pr.repository.name,
    pull_number: pr.number,
    sha: pr.headSha, // refuse if new commits arrived since the checks ran
    merge_method: method,
  });
  await audit(req, "pr.merge", `${pr.repository.fullName}#${pr.number}`, { method });
  await recordActivity({
    type: "pr.merged",
    title: `${req.user!.login} merged ${pr.repository.fullName}#${pr.number}: ${pr.title}`,
    actorLogin: req.user!.login,
    repoFullName: pr.repository.fullName,
    url: pr.htmlUrl,
    severity: "success",
  });
  res.json({ ok: true });
});

/** Re-run the PR checks workflow for the PR's latest run. */
pullRequestsRouter.post("/:id/rerun-checks", requirePermission("checks:rerun"), async (req, res) => {
  const pr = await loadPr(req);
  const report = await prisma.checkReport.findUnique({
    where: { repositoryId_headSha: { repositoryId: pr.repositoryId, headSha: pr.headSha } },
  });
  if (!report?.workflowRunId) throw new HttpError(409, "No workflow run recorded for the current head commit");
  const { octokit, owner, repo } = await octokitForRepo(pr.repositoryId);
  await octokit.rest.actions.reRunWorkflow({ owner, repo, run_id: Number(report.workflowRunId) });
  await prisma.checkReport.update({ where: { id: report.id }, data: { status: "RUNNING", completedAt: null } });
  await audit(req, "pr.checks.rerun", `${pr.repository.fullName}#${pr.number}`);
  emit("checks:updated", { reportId: report.id, status: "RUNNING" }, `pr:${pr.id}`);
  res.json({ ok: true });
});

/**
 * Advisory AI review (Claude). Produces AI_SUGGESTION findings only; they
 * never change the score or the merge gate, and nothing is posted to GitHub.
 */
pullRequestsRouter.post("/:id/ai-review", requirePermission("checks:rerun"), async (req, res) => {
  const pr = await loadPr(req);
  const result = await runAiReview(pr.id, req.user!.login);
  await audit(req, "pr.ai_review", `${pr.repository.fullName}#${pr.number}`, { findings: result.findings, model: result.model, usage: result.usage });
  res.json(result);
});
