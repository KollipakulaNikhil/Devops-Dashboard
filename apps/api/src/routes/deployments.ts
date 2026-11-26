import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { safeEqual, sha256 } from "../lib/crypto.js";
import { HttpError, notFound } from "../lib/http.js";
import { audit, requirePermission } from "../middleware/auth.js";
import {
  ENV_NAME,
  applyCallback,
  approveRelease,
  cancelRelease,
  checkHealth,
  needsApproval,
  rejectRelease,
  requestRelease,
} from "../services/deploy.js";

export const deploymentsRouter = Router();

/**
 * Called by the deploy workflow (templates/accesco-deploy.yml). Authenticated
 * with the project's ingest token, not a user session; mounted before
 * `authenticate` in app.ts.
 */
export const deploymentCallbackRouter = Router();
deploymentCallbackRouter.post("/callback", async (req, res) => {
  const token = req.header("authorization")?.replace(/^Bearer /, "");
  if (!token) throw new HttpError(401, "Missing ingest token");
  const input = z
    .object({
      releaseId: z.string().min(1).max(40),
      status: z.enum(["IN_PROGRESS", "SUCCESS", "FAILURE"]),
      sha: z.string().max(40).optional(),
      version: z.string().max(100).optional(),
      runId: z.union([z.number().int(), z.string().regex(/^\d+$/)]).optional(),
      runUrl: z.string().url().optional(),
    })
    .parse(req.body);
  const release = await prisma.release.findUnique({ where: { id: input.releaseId }, include: { project: { select: { ingestTokenHash: true } } } });
  const hash = release?.project.ingestTokenHash;
  if (!release || !hash || !safeEqual(hash, sha256(token))) throw new HttpError(401, "Invalid ingest token for release");
  const { releaseId, ...rest } = input;
  await applyCallback(releaseId, rest);
  res.json({ ok: true });
});

const userSelect = { id: true, login: true, name: true, avatarUrl: true } as const;

async function withUsers<T extends { requestedById: string; approvedById: string | null }>(releases: T[]) {
  const ids = [...new Set(releases.flatMap((r) => [r.requestedById, r.approvedById].filter((x): x is string => Boolean(x))))];
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: userSelect });
  const byId = new Map(users.map((u) => [u.id, u]));
  return releases.map((r) => ({
    ...r,
    requestedBy: byId.get(r.requestedById) ?? null,
    approvedBy: r.approvedById ? (byId.get(r.approvedById) ?? null) : null,
  }));
}

/** Environment board: every project's environments with what's running there now. */
deploymentsRouter.get("/environments", requirePermission("deployments:read"), async (_req, res) => {
  const envs = await prisma.environment.findMany({
    orderBy: [{ project: { name: "asc" } }, { kind: "asc" }],
    include: {
      project: { select: { id: true, key: true, name: true, deployWorkflow: true } },
      server: { select: { id: true, name: true } },
      _count: { select: { variables: true } },
    },
  });
  const latest = await Promise.all(
    envs.map(async (e) => {
      const [current, active] = await Promise.all([
        prisma.release.findFirst({ where: { environmentId: e.id, status: "SUCCESS" }, orderBy: { finishedAt: "desc" } }),
        prisma.release.findFirst({
          where: { environmentId: e.id, status: { in: ["PENDING_APPROVAL", "QUEUED", "IN_PROGRESS"] } },
          orderBy: { createdAt: "desc" },
        }),
      ]);
      return { ...e, name: e.name || ENV_NAME[e.kind], approvalRequired: needsApproval(e), current, active };
    }),
  );
  res.json(latest);
});

deploymentsRouter.patch("/environments/:id", requirePermission("projects:write"), async (req, res) => {
  const input = z
    .object({
      requiresApproval: z.boolean().optional(),
      healthUrl: z
        .string()
        .url()
        .refine((u) => /^https?:\/\//.test(u), "http(s) only")
        .nullable()
        .optional(),
      url: z.string().url().nullable().optional(),
      serverId: z.string().nullable().optional(),
    })
    .parse(req.body);
  const env = await prisma.environment.findUnique({ where: { id: String(req.params.id) } });
  if (!env) throw notFound("Environment");
  if (env.kind === "PRODUCTION" && input.requiresApproval === false) {
    throw new HttpError(400, "Production deployments always require approval.");
  }
  const updated = await prisma.environment.update({ where: { id: env.id }, data: input });
  await audit(req, "environment.update", env.id, input);
  res.json(updated);
});

deploymentsRouter.post("/environments/:id/health", requirePermission("deployments:read"), async (req, res) => {
  const env = await prisma.environment.findUnique({ where: { id: String(req.params.id) } });
  if (!env) throw notFound("Environment");
  if (!env.healthUrl) throw new HttpError(400, "No health URL configured for this environment");
  res.json(await checkHealth(env.healthUrl));
});

// ---------------------------------------------------------------- variables & secret references

const KEY = /^[A-Z_][A-Z0-9_]{0,127}$/;
const SECRET_REF = /^(github:secrets\.[A-Z_][A-Z0-9_]*|github:vars\.[A-Z_][A-Z0-9_]*|vault:[\w/.-]+|aws-sm:[\w/+=.@-]+|env:[A-Z_][A-Z0-9_]*)$/;

deploymentsRouter.get("/environments/:id/variables", requirePermission("deployments:read"), async (req, res) => {
  const vars = await prisma.envVar.findMany({ where: { environmentId: String(req.params.id) }, orderBy: { key: "asc" } });
  res.json(vars);
});

deploymentsRouter.put("/environments/:id/variables/:key", requirePermission("projects:write"), async (req, res) => {
  const environmentId = String(req.params.id);
  const key = String(req.params.key);
  if (!KEY.test(key)) throw new HttpError(400, "Variable names use UPPER_SNAKE_CASE");
  const input = z
    .discriminatedUnion("isSecret", [
      z.object({ isSecret: z.literal(false), value: z.string().max(4000) }),
      // Secrets are never stored: only where the deploy workflow should read them from.
      z.object({
        isSecret: z.literal(true),
        secretRef: z.string().regex(SECRET_REF, "Use github:secrets.NAME, github:vars.NAME, vault:path, aws-sm:name or env:NAME"),
      }),
    ])
    .parse(req.body);
  const data = input.isSecret
    ? { isSecret: true, secretRef: input.secretRef, value: null }
    : { isSecret: false, value: input.value, secretRef: null };
  const v = await prisma.envVar.upsert({
    where: { environmentId_key: { environmentId, key } },
    create: { environmentId, key, ...data, updatedById: req.user!.id },
    update: { ...data, updatedById: req.user!.id },
  });
  // Values of non-secret config are fine in the audit log; secret refs are just names.
  await audit(req, "environment.variable.set", `${environmentId}:${key}`, { isSecret: data.isSecret });
  res.json(v);
});

deploymentsRouter.delete("/environments/:id/variables/:key", requirePermission("projects:write"), async (req, res) => {
  const environmentId = String(req.params.id);
  const key = String(req.params.key);
  await prisma.envVar.delete({ where: { environmentId_key: { environmentId, key } } });
  await audit(req, "environment.variable.delete", `${environmentId}:${key}`);
  res.status(204).end();
});

// ---------------------------------------------------------------- project deploy settings

deploymentsRouter.patch("/projects/:projectId/settings", requirePermission("projects:write"), async (req, res) => {
  const input = z
    .object({
      deployWorkflow: z
        .string()
        .regex(/^[\w.-]+\.ya?ml$/, "Workflow file name, e.g. accesco-deploy.yml")
        .nullable()
        .optional(),
      deployRepositoryId: z.string().nullable().optional(),
    })
    .parse(req.body);
  const projectId = String(req.params.projectId);
  if (input.deployRepositoryId) {
    const repo = await prisma.repository.findUnique({ where: { id: input.deployRepositoryId } });
    if (repo?.projectId !== projectId) throw new HttpError(400, "That repository is not part of this project");
  }
  const project = await prisma.project.update({
    where: { id: projectId },
    data: input,
    select: { id: true, deployWorkflow: true, deployRepositoryId: true },
  });
  await audit(req, "project.deploy_settings", projectId, input);
  res.json(project);
});

// ---------------------------------------------------------------- releases

deploymentsRouter.get("/", requirePermission("deployments:read"), async (req, res) => {
  const q = z
    .object({
      projectId: z.string().optional(),
      environmentId: z.string().optional(),
      status: z.enum(["PENDING_APPROVAL", "REJECTED", "QUEUED", "IN_PROGRESS", "SUCCESS", "FAILURE", "CANCELLED"]).optional(),
      take: z.coerce.number().int().min(1).max(200).default(50),
    })
    .parse(req.query);
  const releases = await prisma.release.findMany({
    where: { projectId: q.projectId, environmentId: q.environmentId, status: q.status },
    orderBy: { createdAt: "desc" },
    take: q.take,
    include: { project: { select: { id: true, key: true, name: true } }, environment: { select: { id: true, name: true, kind: true } } },
  });
  res.json(await withUsers(releases));
});

deploymentsRouter.get("/:id", requirePermission("deployments:read"), async (req, res) => {
  const release = await prisma.release.findUnique({
    where: { id: String(req.params.id) },
    include: { project: { select: { id: true, key: true, name: true } }, environment: true },
  });
  if (!release) throw notFound("Release");
  const [withU] = await withUsers([release]);
  const repository = await prisma.repository.findUnique({ where: { id: release.repositoryId }, select: { id: true, fullName: true, htmlUrl: true } });
  const rollbackOf = release.rollbackOfId ? await prisma.release.findUnique({ where: { id: release.rollbackOfId } }) : null;
  res.json({ ...withU, repository, rollbackOf, canApprove: release.requestedById !== req.user!.id });
});

deploymentsRouter.post("/", requirePermission("deployments:request"), async (req, res) => {
  const input = z
    .object({
      projectId: z.string(),
      environmentId: z.string(),
      action: z.enum(["DEPLOY", "ROLLBACK", "RESTART"]).default("DEPLOY"),
      ref: z.string().max(250).optional(),
      notes: z.string().max(2000).optional(),
    })
    .parse(req.body);
  const release = await requestRelease(req.user!, input);
  await audit(req, `deploy.request.${input.action.toLowerCase()}`, release.id, { environmentId: input.environmentId, ref: release.ref });
  res.status(201).json(release);
});

deploymentsRouter.post("/:id/approve", requirePermission("deployments:approve"), async (req, res) => {
  await approveRelease(req.user!, String(req.params.id));
  await audit(req, "deploy.approve", String(req.params.id));
  res.json({ ok: true });
});

deploymentsRouter.post("/:id/reject", requirePermission("deployments:approve"), async (req, res) => {
  const { reason } = z.object({ reason: z.string().min(3).max(1000) }).parse(req.body);
  await rejectRelease(req.user!, String(req.params.id), reason);
  await audit(req, "deploy.reject", String(req.params.id), { reason });
  res.json({ ok: true });
});

deploymentsRouter.post("/:id/cancel", requirePermission("deployments:read"), async (req, res) => {
  await cancelRelease(req.user!, String(req.params.id));
  await audit(req, "deploy.cancel", String(req.params.id));
  res.json({ ok: true });
});
