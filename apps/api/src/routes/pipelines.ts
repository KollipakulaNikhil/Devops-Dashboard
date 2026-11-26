import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { HttpError, notFound } from "../lib/http.js";
import { emit } from "../lib/realtime.js";
import { audit, requirePermission } from "../middleware/auth.js";
import { octokitForRepo } from "../services/sync.js";
import {
  PIPELINE_TEMPLATES,
  failedStage,
  renderTemplate,
  syncRuns,
  upsertRun,
  type GhRun,
  type TemplateKey,
} from "../services/pipelines.js";

export const pipelinesRouter = Router();

const id = (v: unknown) => String(v);
const numericId = (v: unknown) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, "Invalid id");
  return n;
};

/** All runs in the database (kept fresh by workflow_run webhooks and /sync). */
pipelinesRouter.get("/runs", requirePermission("pipelines:read"), async (req, res) => {
  const q = z
    .object({
      repositoryId: z.string().optional(),
      projectId: z.string().optional(),
      status: z.enum(["queued", "in_progress", "completed"]).optional(),
      conclusion: z.string().optional(),
      branch: z.string().optional(),
      take: z.coerce.number().int().min(1).max(200).default(50),
    })
    .parse(req.query);
  const runs = await prisma.workflowRun.findMany({
    where: {
      repositoryId: q.repositoryId,
      repository: q.projectId ? { projectId: q.projectId } : undefined,
      status: q.status,
      conclusion: q.conclusion,
      branch: q.branch,
    },
    orderBy: { startedAt: "desc" },
    take: q.take,
    include: { repository: { select: { id: true, fullName: true } } },
  });
  res.json(
    runs.map((r) => ({
      ...r,
      durationMs: r.completedAt ? r.completedAt.getTime() - r.startedAt.getTime() : null,
    })),
  );
});

/** Duration and success analytics over the last N days. */
pipelinesRouter.get("/analytics", requirePermission("pipelines:read"), async (req, res) => {
  const { days, repositoryId } = z
    .object({ days: z.coerce.number().int().min(1).max(180).default(30), repositoryId: z.string().optional() })
    .parse(req.query);
  const since = new Date(Date.now() - days * 86400_000);
  const runs = await prisma.workflowRun.findMany({
    where: { startedAt: { gte: since }, repositoryId },
    select: {
      name: true,
      status: true,
      conclusion: true,
      startedAt: true,
      completedAt: true,
      repository: { select: { fullName: true } },
    },
  });

  type Agg = { name: string; repository: string; total: number; success: number; failure: number; durations: number[] };
  const byWorkflow = new Map<string, Agg>();
  const daily = new Map<string, { date: string; success: number; failure: number; other: number }>();
  for (const r of runs) {
    const key = `${r.repository.fullName}::${r.name}`;
    const a = byWorkflow.get(key) ?? { name: r.name, repository: r.repository.fullName, total: 0, success: 0, failure: 0, durations: [] };
    a.total++;
    if (r.conclusion === "success") a.success++;
    if (r.conclusion === "failure") a.failure++;
    if (r.completedAt) a.durations.push(r.completedAt.getTime() - r.startedAt.getTime());
    byWorkflow.set(key, a);

    const date = r.startedAt.toISOString().slice(0, 10);
    const d = daily.get(date) ?? { date, success: 0, failure: 0, other: 0 };
    if (r.conclusion === "success") d.success++;
    else if (r.conclusion === "failure") d.failure++;
    else d.other++;
    daily.set(date, d);
  }

  const pct = (xs: number[], p: number) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
  };
  const completed = runs.filter((r) => r.status === "completed" && r.conclusion !== "skipped" && r.conclusion !== "cancelled");
  res.json({
    days,
    total: runs.length,
    successRate: completed.length ? completed.filter((r) => r.conclusion === "success").length / completed.length : null,
    workflows: [...byWorkflow.values()]
      .map(({ durations, ...a }) => ({
        ...a,
        successRate: a.success + a.failure ? a.success / (a.success + a.failure) : null,
        p50DurationMs: pct(durations, 50),
        p90DurationMs: pct(durations, 90),
      }))
      .sort((a, b) => b.total - a.total),
    daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
  });
});

pipelinesRouter.get("/templates", requirePermission("pipelines:read"), (_req, res) => {
  res.json(Object.entries(PIPELINE_TEMPLATES).map(([key, t]) => ({ key, ...t })));
});

const templateOptions = z.object({
  nodeVersion: z.string().regex(/^[\d.x]+$/).max(10).optional(),
  packageManager: z.enum(["npm", "pnpm", "yarn"]).optional(),
  branches: z.array(z.string().regex(/^[\w./-]+$/).max(100)).max(10).optional(),
  dockerfile: z.string().regex(/^[\w./-]+$/).max(200).optional(),
  platformUrl: z.string().url().optional(),
});

/**
 * Render a template. The platform's GitHub App only has read access to
 * repository contents, so it never commits workflows itself: the UI opens
 * GitHub's "new file" page prefilled, and a human commits (or opens a PR).
 */
pipelinesRouter.post("/templates/:key/render", requirePermission("pipelines:read"), async (req, res) => {
  const key = id(req.params.key) as TemplateKey;
  if (!(key in PIPELINE_TEMPLATES)) throw notFound("Template");
  const { repositoryId, ...options } = templateOptions.extend({ repositoryId: z.string().optional() }).parse(req.body ?? {});
  const yaml = renderTemplate(key, options);
  let githubUrl: string | null = null;
  if (repositoryId) {
    const repo = await prisma.repository.findUnique({ where: { id: repositoryId } });
    if (!repo) throw notFound("Repository");
    const path = PIPELINE_TEMPLATES[key].path;
    const dir = path.slice(0, path.lastIndexOf("/"));
    const file = path.slice(path.lastIndexOf("/") + 1);
    githubUrl =
      `https://github.com/${repo.fullName}/new/${encodeURIComponent(repo.defaultBranch)}/${dir}` +
      `?filename=${encodeURIComponent(file)}&value=${encodeURIComponent(yaml)}`;
    // GitHub truncates very long URLs. The UI falls back to copy/paste.
    if (githubUrl.length > 8000) githubUrl = `https://github.com/${repo.fullName}/new/${encodeURIComponent(repo.defaultBranch)}/${dir}?filename=${encodeURIComponent(file)}`;
  }
  res.json({ yaml, path: PIPELINE_TEMPLATES[key].path, githubUrl });
});

// ---------------------------------------------------------------- per repository (live from GitHub)

pipelinesRouter.get("/repositories/:repoId/workflows", requirePermission("pipelines:read"), async (req, res) => {
  const { octokit, owner, repo } = await octokitForRepo(id(req.params.repoId));
  const { data } = await octokit.rest.actions.listRepoWorkflows({ owner, repo, per_page: 100 });
  // Which workflows accept workflow_dispatch? Only those can be triggered manually.
  const workflows = await Promise.all(
    data.workflows.map(async (w) => {
      let dispatchable = false;
      let inputs: Record<string, { description?: string; required?: boolean; default?: string; type?: string; options?: string[] }> = {};
      try {
        const { data: file } = await octokit.rest.repos.getContent({ owner, repo, path: w.path });
        if (!Array.isArray(file) && file.type === "file" && "content" in file) {
          const text = Buffer.from(file.content, "base64").toString("utf8");
          dispatchable = /^\s*workflow_dispatch\s*:/m.test(text) || /on:\s*\[?[^\n]*workflow_dispatch/.test(text);
          inputs = parseDispatchInputs(text);
        }
      } catch {
        /* file may be gone from the default branch */
      }
      return { id: w.id, name: w.name, path: w.path, state: w.state, htmlUrl: w.html_url, dispatchable, inputs };
    }),
  );
  res.json(workflows);
});

/** Tiny, forgiving parser for `workflow_dispatch.inputs` names (avoids a YAML dependency). */
export function parseDispatchInputs(text: string) {
  type Input = { description?: string; required?: boolean; default?: string; type?: string; options?: string[] };
  const out: Record<string, Input> = {};
  const lines = text.replace(/\r/g, "").split("\n");
  const indentOf = (l: string) => l.length - l.trimStart().length;
  const isBlank = (l: string) => !l.trim() || l.trim().startsWith("#");
  const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, "");

  const wd = lines.findIndex((l) => /^\s*workflow_dispatch:\s*(#.*)?$/.test(l));
  if (wd < 0) return out;
  const wdIndent = indentOf(lines[wd]);
  let i = wd + 1;
  let inputsAt = -1;
  for (; i < lines.length; i++) {
    if (isBlank(lines[i])) continue;
    if (indentOf(lines[i]) <= wdIndent) break;
    if (/^\s*inputs:\s*(#.*)?$/.test(lines[i])) {
      inputsAt = i;
      break;
    }
  }
  if (inputsAt < 0) return out;
  const inputsIndent = indentOf(lines[inputsAt]);
  let nameIndent = -1;
  let current: Input | null = null;
  let inOptions = false;
  for (i = inputsAt + 1; i < lines.length; i++) {
    const line = lines[i];
    if (isBlank(line)) continue;
    const ind = indentOf(line);
    if (ind <= inputsIndent) break;
    if (nameIndent < 0) nameIndent = ind;
    const t = line.trim();
    if (ind === nameIndent) {
      const m = t.match(/^([\w-]+):\s*(\{.*\})?\s*$/);
      if (!m) continue;
      current = {};
      out[m[1]] = current;
      inOptions = false;
      const inline = m[2];
      if (inline) {
        const desc = inline.match(/description:\s*("[^"]*"|'[^']*'|[^,}]+)/)?.[1];
        if (desc) current.description = unquote(desc);
        current.required = /required:\s*true/.test(inline);
        const d = inline.match(/default:\s*("[^"]*"|'[^']*'|[^,}]+)/)?.[1];
        if (d) current.default = unquote(d);
        current.type = inline.match(/type:\s*(\w+)/)?.[1];
      }
    } else if (current) {
      if (inOptions && t.startsWith("- ")) {
        (current.options ??= []).push(unquote(t.slice(2)));
        continue;
      }
      inOptions = false;
      const kv = t.match(/^(\w+):\s*(.*)$/);
      if (!kv) continue;
      const [, k, v] = kv;
      if (k === "description") current.description = unquote(v);
      else if (k === "required") current.required = v.trim() === "true";
      else if (k === "default") current.default = unquote(v);
      else if (k === "type") current.type = v.trim();
      else if (k === "options") {
        inOptions = !v.trim();
        if (v.trim().startsWith("[")) current.options = v.replace(/[[\]]/g, "").split(",").map(unquote).filter(Boolean);
      }
    }
  }
  return out;
}

pipelinesRouter.post("/repositories/:repoId/sync", requirePermission("pipelines:read"), async (req, res) => {
  const count = await syncRuns(id(req.params.repoId));
  res.json({ synced: count });
});

pipelinesRouter.get("/repositories/:repoId/runs/:runId", requirePermission("pipelines:read"), async (req, res) => {
  const repositoryId = id(req.params.repoId);
  const runId = numericId(req.params.runId);
  const { octokit, owner, repo } = await octokitForRepo(repositoryId);
  const [{ data: run }, jobs] = await Promise.all([
    octokit.rest.actions.getWorkflowRun({ owner, repo, run_id: runId }),
    octokit.paginate(octokit.rest.actions.listJobsForWorkflowRun, { owner, repo, run_id: runId, per_page: 100, filter: "latest" }),
  ]);
  await upsertRun(repositoryId, run as GhRun);
  res.json({
    run: {
      id: run.id,
      name: run.name,
      displayTitle: run.display_title,
      event: run.event,
      branch: run.head_branch,
      headSha: run.head_sha,
      status: run.status,
      conclusion: run.conclusion,
      attempt: run.run_attempt,
      htmlUrl: run.html_url,
      actorLogin: run.actor?.login,
      workflowId: run.workflow_id,
      startedAt: run.run_started_at,
      updatedAt: run.updated_at,
    },
    jobs: jobs.map((j) => ({
      id: j.id,
      name: j.name,
      status: j.status,
      conclusion: j.conclusion,
      startedAt: j.started_at,
      completedAt: j.completed_at,
      htmlUrl: j.html_url,
      runnerName: j.runner_name,
      steps: (j.steps ?? []).map((s) => ({
        name: s.name,
        number: s.number,
        status: s.status,
        conclusion: s.conclusion,
        startedAt: s.started_at,
        completedAt: s.completed_at,
      })),
    })),
    failedStage: failedStage(jobs as never),
  });
});

const MAX_LOG_BYTES = 400_000;

pipelinesRouter.get("/repositories/:repoId/jobs/:jobId/logs", requirePermission("pipelines:read"), async (req, res) => {
  const { octokit, owner, repo } = await octokitForRepo(id(req.params.repoId));
  const { data } = await octokit.rest.actions.downloadJobLogsForWorkflowRun({ owner, repo, job_id: numericId(req.params.jobId) });
  let text = typeof data === "string" ? data : Buffer.from(data as ArrayBuffer).toString("utf8");
  const truncated = text.length > MAX_LOG_BYTES;
  if (truncated) text = text.slice(-MAX_LOG_BYTES); // the end of a log is where failures are
  res.json({ log: text, truncated });
});

pipelinesRouter.post("/repositories/:repoId/workflows/:workflowId/dispatch", requirePermission("pipelines:write"), async (req, res) => {
  const body = z
    .object({
      ref: z.string().min(1).max(250),
      inputs: z.record(z.string().max(1000)).optional(),
    })
    .parse(req.body);
  const repositoryId = id(req.params.repoId);
  const workflowId = numericId(req.params.workflowId);
  const { octokit, owner, repo } = await octokitForRepo(repositoryId);
  await octokit.rest.actions.createWorkflowDispatch({ owner, repo, workflow_id: workflowId, ref: body.ref, inputs: body.inputs });
  await audit(req, "pipeline.dispatch", `${owner}/${repo}`, { workflowId, ref: body.ref, inputs: body.inputs });
  emit("pipeline:updated", { repository: `${owner}/${repo}` });
  res.status(202).json({ ok: true });
});

pipelinesRouter.post("/repositories/:repoId/runs/:runId/rerun", requirePermission("pipelines:write"), async (req, res) => {
  const { failedOnly } = z.object({ failedOnly: z.boolean().default(false) }).parse(req.body ?? {});
  const runId = numericId(req.params.runId);
  const { octokit, owner, repo } = await octokitForRepo(id(req.params.repoId));
  if (failedOnly) await octokit.rest.actions.reRunWorkflowFailedJobs({ owner, repo, run_id: runId });
  else await octokit.rest.actions.reRunWorkflow({ owner, repo, run_id: runId });
  await audit(req, "pipeline.rerun", `${owner}/${repo}`, { runId, failedOnly });
  res.status(202).json({ ok: true });
});

pipelinesRouter.post("/repositories/:repoId/runs/:runId/cancel", requirePermission("pipelines:write"), async (req, res) => {
  const runId = numericId(req.params.runId);
  const { octokit, owner, repo } = await octokitForRepo(id(req.params.repoId));
  await octokit.rest.actions.cancelWorkflowRun({ owner, repo, run_id: runId });
  await audit(req, "pipeline.cancel", `${owner}/${repo}`, { runId });
  res.status(202).json({ ok: true });
});
