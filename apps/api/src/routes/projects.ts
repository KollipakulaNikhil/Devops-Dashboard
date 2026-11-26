import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { generateToken, sha256 } from "../lib/crypto.js";
import { HttpError, notFound } from "../lib/http.js";
import { audit, requirePermission } from "../middleware/auth.js";
import { octokitForRepo } from "../services/sync.js";

export const projectsRouter = Router();

const roleEnum = z.enum(["SUPER_ADMIN", "DEVOPS_ENGINEER", "TEAM_LEAD", "SECURITY_ENGINEER", "DEVELOPER", "VIEWER"]);

const projectInput = z.object({
  key: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-z0-9-]+$/, "lowercase letters, numbers and dashes"),
  name: z.string().min(2).max(100),
  description: z.string().max(1000).optional(),
  ownerId: z.string().optional(),
  teamId: z.string().optional(),
  repositoryIds: z.array(z.string()).default([]),
});

projectsRouter.get("/", requirePermission("projects:read"), async (_req, res) => {
  const projects = await prisma.project.findMany({
    orderBy: { name: "asc" },
    include: {
      owner: { select: { id: true, login: true, name: true, avatarUrl: true } },
      team: { select: { id: true, name: true } },
      _count: { select: { members: true } },
      repositories: {
        select: {
          id: true,
          fullName: true,
          language: true,
          _count: { select: { pullRequests: { where: { state: "OPEN" } } } },
          checkReports: { orderBy: { createdAt: "desc" }, take: 1, select: { qualityScore: true, status: true } },
        },
      },
    },
  });
  res.json(
    projects.map(({ ingestTokenHash, ...p }) => ({
      ...p,
      hasIngestToken: Boolean(ingestTokenHash),
      healthScore: repoHealth(p.repositories.flatMap((r) => r.checkReports.map((c) => c.qualityScore))),
    })),
  );
});

function repoHealth(scores: (number | null)[]) {
  const s = scores.filter((x): x is number => x != null);
  return s.length ? Math.round(s.reduce((a, b) => a + b, 0) / s.length) : null;
}

projectsRouter.post("/", requirePermission("projects:write"), async (req, res) => {
  const input = projectInput.parse(req.body);
  const project = await prisma.project.create({
    data: {
      key: input.key,
      name: input.name,
      description: input.description,
      ownerId: input.ownerId ?? req.user!.id,
      teamId: input.teamId,
      repositories: { connect: input.repositoryIds.map((id) => ({ id })) },
      environments: {
        create: [
          { kind: "DEVELOPMENT", name: "Development", branch: "develop" },
          { kind: "STAGING", name: "Staging", branch: "main" },
          { kind: "PRODUCTION", name: "Production", branch: "main", requiresApproval: true },
        ],
      },
    },
  });
  await audit(req, "project.create", project.key);
  res.status(201).json(project);
});

projectsRouter.get("/:id", requirePermission("projects:read"), async (req, res) => {
  const project = await prisma.project.findFirst({
    where: { OR: [{ id: String(req.params.id) }, { key: String(req.params.id) }] },
    include: {
      owner: { select: { id: true, login: true, name: true, avatarUrl: true } },
      team: true,
      environments: { orderBy: { kind: "asc" } },
      members: { include: { user: { select: { id: true, login: true, name: true, avatarUrl: true, role: true } } } },
      repositories: {
        include: {
          pullRequests: { where: { state: "OPEN" }, orderBy: { openedAt: "desc" }, take: 10 },
          workflowRuns: { orderBy: { startedAt: "desc" }, take: 10 },
          commits: { orderBy: { committedAt: "desc" }, take: 10 },
          checkReports: { orderBy: { createdAt: "desc" }, take: 5, select: { qualityScore: true, status: true, createdAt: true } },
        },
      },
    },
  });
  if (!project) throw notFound("Project");
  const { ingestTokenHash, ...rest } = project;
  res.json({ ...rest, hasIngestToken: Boolean(ingestTokenHash) });
});

projectsRouter.patch("/:id", requirePermission("projects:write"), async (req, res) => {
  const input = projectInput
    .partial()
    .extend({
      status: z.enum(["ACTIVE", "PAUSED", "ARCHIVED"]).optional(),
      integrations: z.record(z.boolean()).optional(),
    })
    .parse(req.body);
  const { repositoryIds, ...data } = input;
  const project = await prisma.project.update({
    where: { id: String(req.params.id) },
    data: {
      ...data,
      ...(repositoryIds ? { repositories: { set: repositoryIds.map((id) => ({ id })) } } : {}),
    },
  });
  await audit(req, "project.update", project.key, input);
  res.json(project);
});

projectsRouter.delete("/:id", requirePermission("projects:admin"), async (req, res) => {
  const project = await prisma.project.delete({ where: { id: String(req.params.id) } });
  await audit(req, "project.delete", project.key);
  res.status(204).end();
});

projectsRouter.put("/:id/members", requirePermission("projects:write"), async (req, res) => {
  const { members } = z
    .object({ members: z.array(z.object({ userId: z.string(), role: roleEnum.default("DEVELOPER") })) })
    .parse(req.body);
  if (members.some((m) => m.role === "SUPER_ADMIN")) throw new HttpError(400, "Super Admin is a platform role");
  await prisma.$transaction([
    prisma.projectMember.deleteMany({ where: { projectId: String(req.params.id) } }),
    prisma.projectMember.createMany({ data: members.map((m) => ({ ...m, projectId: String(req.params.id) })) }),
  ]);
  await audit(req, "project.members", String(req.params.id), { count: members.length });
  res.json({ ok: true });
});

projectsRouter.put("/:id/environments/:kind", requirePermission("projects:write"), async (req, res) => {
  const kind = z.enum(["DEVELOPMENT", "STAGING", "PRODUCTION"]).parse(String(req.params.kind));
  const input = z
    .object({
      name: z.string().min(1).max(50),
      url: z.string().url().nullish(),
      branch: z.string().max(200).nullish(),
      requiresApproval: z.boolean().default(false),
    })
    .parse(req.body);
  const env = await prisma.environment.upsert({
    where: { projectId_kind: { projectId: String(req.params.id), kind } },
    create: { projectId: String(req.params.id), kind, ...input },
    update: input,
  });
  await audit(req, "project.environment", `${String(req.params.id)}/${kind}`, input);
  res.json(env);
});

/** Rotate the bearer token CI uses to upload PR reports. Shown once. */
projectsRouter.post("/:id/ingest-token", requirePermission("projects:admin"), async (req, res) => {
  const token = generateToken("accesco");
  await prisma.project.update({ where: { id: String(req.params.id) }, data: { ingestTokenHash: sha256(token) } });
  await audit(req, "project.ingest_token.rotate", String(req.params.id));
  res.json({
    token,
    note: "Store this as the ACCESCO_INGEST_TOKEN Actions secret. It will not be shown again.",
  });
});

/**
 * Apply a GitHub ruleset to the default branch that requires a PR, at least
 * one human approval, and the mandatory Accesco checks. GitHub (not this
 * platform) then enforces the merge requirements.
 */
projectsRouter.post("/:id/repositories/:repoId/protect", requirePermission("projects:admin"), async (req, res) => {
  const { approvals, requiredChecks } = z
    .object({
      approvals: z.number().int().min(1).max(6).default(1),
      requiredChecks: z.array(z.string()).default(["Accesco PR Report"]),
    })
    .parse(req.body ?? {});
  const repo = await prisma.repository.findFirst({ where: { id: String(req.params.repoId), projectId: String(req.params.id) } });
  if (!repo) throw notFound("Repository");
  const { octokit, owner, repo: name } = await octokitForRepo(repo.id);

  const { data } = await octokit.request("POST /repos/{owner}/{repo}/rulesets", {
    owner,
    repo: name,
    name: "Accesco merge policy",
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    rules: [
      { type: "deletion" },
      { type: "non_fast_forward" },
      {
        type: "pull_request",
        parameters: {
          required_approving_review_count: approvals,
          dismiss_stale_reviews_on_push: true,
          require_code_owner_review: false,
          require_last_push_approval: true,
          required_review_thread_resolution: true,
        },
      },
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: true,
          required_status_checks: requiredChecks.map((context) => ({ context })),
        },
      },
    ],
  } as never);
  await audit(req, "repository.protect", repo.fullName, { approvals, requiredChecks });
  res.json({ ok: true, rulesetId: (data as { id: number }).id });
});
