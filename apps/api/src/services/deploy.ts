import type { Environment, EnvironmentKind, Project, Release, User } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http.js";
import { emit, recordActivity } from "../lib/realtime.js";
import { can } from "../lib/rbac.js";
import { notify } from "./notify.js";
import { octokitForRepo } from "./sync.js";
import { restartContainer } from "./ssh.js";

export const ENV_NAME: Record<EnvironmentKind, string> = { DEVELOPMENT: "development", STAGING: "staging", PRODUCTION: "production" };

/** Production always needs a human approver, whatever the environment flag says. */
export const needsApproval = (env: Pick<Environment, "kind" | "requiresApproval">) => env.kind === "PRODUCTION" || env.requiresApproval;

type ReleaseWithCtx = Release & { project: Project; environment: Environment };

async function loadRelease(id: string): Promise<ReleaseWithCtx> {
  const r = await prisma.release.findUnique({ where: { id }, include: { project: true, environment: true } });
  if (!r) throw new HttpError(404, "Release not found");
  return r;
}

/** Repository whose deploy workflow is dispatched for a project. */
export async function deployRepository(project: Project) {
  if (project.deployRepositoryId) return prisma.repository.findUnique({ where: { id: project.deployRepositoryId } });
  return prisma.repository.findFirst({ where: { projectId: project.id }, orderBy: { createdAt: "asc" } });
}

export interface RequestInput {
  projectId: string;
  environmentId: string;
  action: "DEPLOY" | "ROLLBACK" | "RESTART";
  ref?: string;
  notes?: string;
}

/** Create a release. Production (or flagged) environments wait for approval; others dispatch now. */
export async function requestRelease(user: User, input: RequestInput) {
  const environment = await prisma.environment.findUnique({ where: { id: input.environmentId }, include: { project: true, server: true } });
  if (!environment || environment.projectId !== input.projectId) throw new HttpError(404, "Environment not found for this project");
  const project = environment.project;

  const active = await prisma.release.findFirst({
    where: { environmentId: environment.id, status: { in: ["QUEUED", "IN_PROGRESS"] } },
  });
  if (active) throw new HttpError(409, `A ${active.action.toLowerCase()} is already running in ${environment.name}. Wait for it or cancel it.`);

  const repository = await deployRepository(project);
  if (!repository) throw new HttpError(400, "Link a repository to this project before deploying.");

  let ref = input.ref?.trim();
  let rollbackOfId: string | null = null;
  if (input.action === "ROLLBACK") {
    const [current, ...previous] = await prisma.release.findMany({
      where: { environmentId: environment.id, status: "SUCCESS", action: { in: ["DEPLOY", "ROLLBACK"] }, sha: { not: null } },
      orderBy: { finishedAt: "desc" },
      take: 20,
    });
    const target = previous.find((r) => r.sha !== current?.sha);
    if (!current || !target) throw new HttpError(400, "There is no earlier successful release to roll back to.");
    ref = target.sha!;
    rollbackOfId = current.id;
  } else if (input.action === "RESTART") {
    const current = await prisma.release.findFirst({
      where: { environmentId: environment.id, status: "SUCCESS", sha: { not: null } },
      orderBy: { finishedAt: "desc" },
    });
    ref = current?.sha ?? repository.defaultBranch;
  }
  if (!ref) throw new HttpError(400, "Choose a branch, tag or commit to deploy.");
  if (!/^[\w./-]{1,250}$/.test(ref)) throw new HttpError(400, "Invalid ref");

  const sshRestart = input.action === "RESTART" && (await restartTarget(environment.id));
  if (!project.deployWorkflow && !sshRestart) {
    throw new HttpError(400, "No deploy workflow is configured for this project. Add templates/accesco-deploy.yml to the repository and set it in the project's deployment settings.");
  }

  const pending = needsApproval(environment);
  const release = await prisma.release.create({
    data: {
      projectId: project.id,
      environmentId: environment.id,
      repositoryId: repository.id,
      action: input.action,
      ref,
      sha: /^[0-9a-f]{40}$/.test(ref) ? ref : null,
      notes: input.notes,
      status: pending ? "PENDING_APPROVAL" : "QUEUED",
      requestedById: user.id,
      rollbackOfId,
    },
  });

  await recordActivity({
    type: pending ? "deploy.requested" : "deploy.queued",
    title: `${user.login} requested ${input.action.toLowerCase()} of ${project.name} (${shortRef(ref)}) to ${environment.name}${pending ? ". Waiting for approval" : ""}`,
    actorLogin: user.login,
    repoFullName: repository.fullName,
    url: `/deployments/${release.id}`,
    severity: "info",
  });

  if (pending) {
    const approverRoles = (["SUPER_ADMIN", "DEVOPS_ENGINEER", "TEAM_LEAD"] as const).filter((r) => can(r, "deployments:approve"));
    await notify({
      type: "deploy.approval_needed",
      title: `${project.name}: ${input.action.toLowerCase()} to ${environment.name} needs approval`,
      body: `Requested by ${user.login}. Ref ${shortRef(ref)}.${input.notes ? `\n\n${input.notes}` : ""}`,
      url: `/deployments/${release.id}`,
      roles: [...approverRoles],
      excludeUserId: user.id,
    });
  } else {
    await dispatch(release.id);
  }
  emit("deploy:updated", { id: release.id });
  return prisma.release.findUniqueOrThrow({ where: { id: release.id } });
}

/** Approve a pending release. The requester can never approve their own request. */
export async function approveRelease(user: User, releaseId: string) {
  const r = await loadRelease(releaseId);
  if (!can(user.role, "deployments:approve")) throw new HttpError(403, "You can't approve deployments");
  if (r.status !== "PENDING_APPROVAL") throw new HttpError(409, `Release is ${r.status.toLowerCase().replace("_", " ")}`);
  if (r.requestedById === user.id) throw new HttpError(403, "You can't approve your own deployment request. Ask another approver.");

  // Conditional update: two approvers clicking at once can't both dispatch.
  const { count } = await prisma.release.updateMany({
    where: { id: r.id, status: "PENDING_APPROVAL" },
    data: { status: "QUEUED", approvedById: user.id, approvedAt: new Date() },
  });
  if (!count) throw new HttpError(409, "Release was already handled");
  await recordActivity({
    type: "deploy.approved",
    title: `${user.login} approved ${r.action.toLowerCase()} of ${r.project.name} to ${r.environment.name}`,
    actorLogin: user.login,
    url: `/deployments/${r.id}`,
    severity: "success",
  });
  await dispatch(r.id);
  emit("deploy:updated", { id: r.id });
}

export async function rejectRelease(user: User, releaseId: string, reason: string) {
  const r = await loadRelease(releaseId);
  if (r.status !== "PENDING_APPROVAL") throw new HttpError(409, "Only pending requests can be rejected");
  const { count } = await prisma.release.updateMany({
    where: { id: r.id, status: "PENDING_APPROVAL" },
    data: { status: "REJECTED", approvedById: user.id, approvedAt: new Date(), rejectedReason: reason, finishedAt: new Date() },
  });
  if (!count) throw new HttpError(409, "Release was already handled");
  await notify({
    type: "deploy.finished",
    title: `${r.project.name}: ${r.action.toLowerCase()} to ${r.environment.name} was rejected`,
    body: `${user.login}: ${reason}`,
    url: `/deployments/${r.id}`,
    userIds: [r.requestedById],
  });
  emit("deploy:updated", { id: r.id });
}

export async function cancelRelease(user: User, releaseId: string) {
  const r = await loadRelease(releaseId);
  const mine = r.requestedById === user.id;
  if (!mine && !can(user.role, "deployments:approve")) throw new HttpError(403, "Only the requester or an approver can cancel");
  if (!["PENDING_APPROVAL", "QUEUED", "IN_PROGRESS"].includes(r.status)) throw new HttpError(409, "Release already finished");
  if (r.workflowRunId) {
    const { octokit, owner, repo } = await octokitForRepo(r.repositoryId);
    await octokit.rest.actions.cancelWorkflowRun({ owner, repo, run_id: Number(r.workflowRunId) }).catch(() => undefined);
  }
  await prisma.release.update({ where: { id: r.id }, data: { status: "CANCELLED", finishedAt: new Date() } });
  emit("deploy:updated", { id: r.id });
}

async function restartTarget(environmentId: string) {
  const env = await prisma.environment.findUnique({
    where: { id: environmentId },
    include: { server: { include: { apps: true } } },
  });
  if (!env?.server?.sshUser) return null;
  const app = env.server.apps.find((a) => a.projectId === env.projectId && a.containerName);
  return app ? { serverId: env.server.id, container: app.containerName! } : null;
}

/** Start the delivery: SSH restart when possible, otherwise dispatch the deploy workflow. */
export async function dispatch(releaseId: string) {
  const r = await loadRelease(releaseId);
  try {
    if (r.action === "RESTART") {
      const target = await restartTarget(r.environmentId);
      if (target) {
        await prisma.release.update({ where: { id: r.id }, data: { status: "IN_PROGRESS", startedAt: new Date() } });
        const out = await restartContainer(target.serverId, target.container);
        await finishRelease(r.id, { status: out.code === 0 ? "SUCCESS" : "FAILURE", detail: out.output.slice(-2000) });
        return;
      }
    }
    if (!r.project.deployWorkflow) throw new Error("No deploy workflow configured");
    const { octokit, owner, repo } = await octokitForRepo(r.repositoryId);
    const repository = await prisma.repository.findUniqueOrThrow({ where: { id: r.repositoryId } });
    // workflow_dispatch needs a branch, so the workflow file is taken from the
    // default branch and checks out the requested ref itself.
    await octokit.rest.actions.createWorkflowDispatch({
      owner,
      repo,
      workflow_id: r.project.deployWorkflow,
      ref: repository.defaultBranch,
      inputs: { environment: ENV_NAME[r.environment.kind], ref: r.ref, release_id: r.id, action: r.action.toLowerCase() },
    });
    await prisma.release.update({ where: { id: r.id }, data: { status: "QUEUED", startedAt: new Date() } });
  } catch (err) {
    await finishRelease(r.id, { status: "FAILURE", detail: `Could not start: ${(err as Error).message}` });
  }
}

export interface CallbackInput {
  status: "IN_PROGRESS" | "SUCCESS" | "FAILURE";
  sha?: string;
  version?: string;
  runId?: number | string;
  runUrl?: string;
}

/** Status report from the deploy workflow (authenticated with the project ingest token). */
export async function applyCallback(releaseId: string, input: CallbackInput) {
  const r = await loadRelease(releaseId);
  if (!["QUEUED", "IN_PROGRESS"].includes(r.status)) return r; // late or duplicate callback
  const data = {
    sha: input.sha && /^[0-9a-f]{40}$/.test(input.sha) ? input.sha : undefined,
    version: input.version?.slice(0, 100),
    workflowRunId: input.runId != null ? BigInt(input.runId) : undefined,
    runUrl: input.runUrl,
  };
  if (input.status === "IN_PROGRESS") {
    await prisma.release.update({ where: { id: r.id }, data: { ...data, status: "IN_PROGRESS", startedAt: r.startedAt ?? new Date() } });
    emit("deploy:updated", { id: r.id });
    return r;
  }
  await prisma.release.update({ where: { id: r.id }, data });
  return finishRelease(r.id, { status: input.status });
}

export async function finishRelease(releaseId: string, outcome: { status: "SUCCESS" | "FAILURE"; detail?: string }) {
  const r = await loadRelease(releaseId);
  let health: { status: string; detail: string } | null = null;
  if (outcome.status === "SUCCESS" && r.environment.healthUrl) health = await checkHealth(r.environment.healthUrl);
  const updated = await prisma.release.update({
    where: { id: r.id },
    data: {
      status: outcome.status,
      finishedAt: new Date(),
      healthStatus: health?.status ?? (outcome.status === "SUCCESS" ? "unknown" : null),
      healthDetail: health?.detail ?? outcome.detail ?? null,
    },
  });
  const ok = outcome.status === "SUCCESS";
  await recordActivity({
    type: ok ? "deploy.success" : "deploy.failure",
    title: `${r.action === "ROLLBACK" ? "Rollback" : r.action === "RESTART" ? "Restart" : "Deployment"} of ${r.project.name} (${shortRef(updated.sha ?? r.ref)}) to ${r.environment.name} ${ok ? "succeeded" : "failed"}${health?.status === "unhealthy" ? ", but the health check failed" : ""}`,
    url: `/deployments/${r.id}`,
    severity: ok && health?.status !== "unhealthy" ? "success" : "error",
  });
  await notify({
    type: "deploy.finished",
    title: `${r.project.name} ${r.action.toLowerCase()} to ${r.environment.name}: ${ok ? "succeeded" : "failed"}`,
    body: health ? `Health check: ${health.status} (${health.detail})` : outcome.detail,
    url: `/deployments/${r.id}`,
    userIds: [r.requestedById, ...(r.approvedById ? [r.approvedById] : [])],
  });
  emit("deploy:updated", { id: r.id });
  return updated;
}

/** GET the health URL. 2xx within 10 s = healthy. Only http(s) URLs are accepted when saving. */
export async function checkHealth(url: string): Promise<{ status: "healthy" | "unhealthy"; detail: string; latencyMs: number; code?: number }> {
  const started = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: "follow" });
    const latencyMs = Date.now() - started;
    return { status: res.ok ? "healthy" : "unhealthy", detail: `HTTP ${res.status} in ${latencyMs} ms`, latencyMs, code: res.status };
  } catch (err) {
    return { status: "unhealthy", detail: (err as Error).name === "TimeoutError" ? "Timed out after 10 s" : (err as Error).message, latencyMs: Date.now() - started };
  }
}

/** Releases that never got a callback are marked failed so the environment isn't blocked forever. */
export async function expireStaleReleases(maxAgeMs = 2 * 60 * 60 * 1000) {
  const stale = await prisma.release.findMany({
    where: { status: { in: ["QUEUED", "IN_PROGRESS"] }, startedAt: { lt: new Date(Date.now() - maxAgeMs) } },
    select: { id: true },
  });
  for (const s of stale) await finishRelease(s.id, { status: "FAILURE", detail: "No result from the deploy workflow within 2 hours" });
  return stale.length;
}

const shortRef = (ref: string) => (/^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 7) : ref);
