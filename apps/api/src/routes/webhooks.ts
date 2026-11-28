import express, { Router } from "express";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { githubApp } from "../lib/github.js";
import { emit, recordActivity } from "../lib/realtime.js";
import { syncInstallation, upsertPullRequest, upsertRepository, upsertReview, type GhPull, type GhRepo, type GhReview } from "../services/sync.js";
import { notify } from "../services/notify.js";
import { isOwnAccount } from "../lib/external-access.js";
import { upsertRun, type GhRun } from "../services/pipelines.js";

export const webhooksRouter = Router();

/* eslint-disable @typescript-eslint/no-explicit-any */
type Payload = Record<string, any>;

/**
 * GitHub App webhook endpoint. Mounted BEFORE express.json() because the
 * HMAC signature must be verified against the exact raw body.
 */
webhooksRouter.post("/github", express.raw({ type: "*/*", limit: "25mb" }), async (req, res) => {
  if (!config.githubAppConfigured) return res.status(503).json({ error: "GitHub App not configured" });
  const signature = req.header("x-hub-signature-256");
  const event = req.header("x-github-event");
  const deliveryId = req.header("x-github-delivery");
  const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
  if (!signature || !event || !raw) return res.status(400).json({ error: "Missing signature, event or body" });

  const valid = await githubApp().webhooks.verify(raw, signature);
  if (!valid) return res.status(401).json({ error: "Invalid signature" });

  // Acknowledge fast; GitHub times out deliveries after 10 seconds.
  res.status(202).json({ ok: true });

  try {
    await handleEvent(event, JSON.parse(raw) as Payload);
  } catch (err) {
    console.error(`Webhook ${event} (${deliveryId}) failed:`, err);
  }
});

async function repoFromPayload(p: Payload) {
  if (!p.repository) return null;
  const installation = p.installation?.id
    ? await prisma.installation.findUnique({ where: { githubId: p.installation.id } })
    : null;
  return upsertRepository(p.repository as GhRepo, installation?.id);
}

export async function handleEvent(event: string, p: Payload) {
  const owner: string | undefined = p.repository?.owner?.login ?? p.installation?.account?.login;
  if (owner && !isOwnAccount(owner, config.GITHUB_ORG)) return;
  switch (event) {
    case "installation":
    case "installation_repositories": {
      if (p.action === "deleted") {
        await prisma.installation.deleteMany({ where: { githubId: p.installation.id } });
        return;
      }
      if (p.action === "suspend" || p.action === "unsuspend") {
        await prisma.installation.updateMany({ where: { githubId: p.installation.id }, data: { suspended: p.action === "suspend" } });
        return;
      }
      await syncInstallation(p.installation.id);
      for (const r of p.repositories_removed ?? []) {
        await prisma.repository.updateMany({ where: { githubId: r.id }, data: { installationId: null } });
      }
      return;
    }

    case "pull_request": {
      const repo = await repoFromPayload(p);
      if (!repo) return;
      const pr = await upsertPullRequest(repo.id, p.pull_request as GhPull);
      emit("pr:updated", { id: pr.id, action: p.action });
      emit("pr:updated", { id: pr.id, action: p.action }, `pr:${pr.id}`);
      const ref = `${repo.fullName}#${pr.number}`;
      if (p.action === "opened" || p.action === "ready_for_review") {
        await recordActivity({ type: "pr.opened", title: `${pr.authorLogin} opened ${ref}: ${pr.title}`, actorLogin: pr.authorLogin, repoFullName: repo.fullName, url: pr.htmlUrl });
      } else if (p.action === "review_requested") {
        const who = p.requested_reviewer?.login ?? p.requested_team?.name;
        await recordActivity({ type: "pr.review_requested", title: `Review requested from ${who} on ${ref}`, actorLogin: p.sender?.login, repoFullName: repo.fullName, url: pr.htmlUrl, severity: "warning" });
        if (p.requested_reviewer?.login) {
          await notify({
            type: "pr.review_requested",
            title: `${p.sender?.login ?? "Someone"} requested your review on ${ref}`,
            body: pr.title,
            url: `/pull-requests/${pr.id}`,
            logins: [p.requested_reviewer.login],
          });
        }
      } else if (p.action === "closed") {
        await recordActivity({
          type: pr.state === "MERGED" ? "pr.merged" : "pr.closed",
          title: `${ref} was ${pr.state === "MERGED" ? "merged" : "closed"} by ${p.sender?.login}`,
          actorLogin: p.sender?.login,
          repoFullName: repo.fullName,
          url: pr.htmlUrl,
          severity: pr.state === "MERGED" ? "success" : "info",
        });
      } else if (p.action === "synchronize") {
        // New commits pushed: the PR checks workflow re-runs automatically on
        // GitHub; we mark the PR so the UI shows checks as pending for the new SHA.
        emit("checks:updated", { prId: pr.id, status: "QUEUED" }, `pr:${pr.id}`);
      }
      return;
    }

    case "pull_request_review": {
      const repo = await repoFromPayload(p);
      if (!repo) return;
      const pr = await upsertPullRequest(repo.id, p.pull_request as GhPull);
      await upsertReview(pr.id, p.review as GhReview);
      emit("pr:updated", { id: pr.id }, `pr:${pr.id}`);
      const state = String(p.review.state).toLowerCase();
      if (state === "approved" || state === "changes_requested") {
        await recordActivity({
          type: `pr.review.${state}`,
          title: `${p.review.user?.login} ${state === "approved" ? "approved" : "requested changes on"} ${repo.fullName}#${pr.number}`,
          actorLogin: p.review.user?.login,
          repoFullName: repo.fullName,
          url: p.review.html_url,
          severity: state === "approved" ? "success" : "warning",
        });
        await notify({
          type: state === "approved" ? "pr.approved" : "pr.changes_requested",
          title: `${p.review.user?.login} ${state === "approved" ? "approved" : "requested changes on"} ${repo.fullName}#${pr.number}`,
          body: p.review.body?.slice(0, 500) || pr.title,
          url: `/pull-requests/${pr.id}`,
          logins: [pr.authorLogin],
        });
      }
      return;
    }

    case "push": {
      const repo = await repoFromPayload(p);
      if (!repo || !p.ref?.startsWith("refs/heads/")) return;
      const branch = p.ref.slice("refs/heads/".length);
      for (const c of p.commits ?? []) {
        await prisma.commit.upsert({
          where: { repositoryId_sha: { repositoryId: repo.id, sha: c.id } },
          create: {
            repositoryId: repo.id,
            sha: c.id,
            branch,
            message: c.message,
            authorLogin: c.author?.username ?? null,
            authorName: c.author?.name ?? null,
            committedAt: new Date(c.timestamp),
            url: c.url,
          },
          update: {},
        });
      }
      return;
    }

    case "workflow_run": {
      const repo = await repoFromPayload(p);
      if (!repo) return;
      const run = p.workflow_run;
      const data = await upsertRun(repo.id, run as GhRun);
      emit("pipeline:updated", { repository: repo.fullName, runId: String(run.id), status: run.status, conclusion: run.conclusion });
      if (p.action === "completed" && run.conclusion === "failure") {
        await recordActivity({ type: "pipeline.failed", title: `Pipeline "${data.name}" failed on ${repo.fullName} (${data.branch})`, actorLogin: data.actorLogin, repoFullName: repo.fullName, url: run.html_url, severity: "error" });
        await notify({
          type: "pipeline.failed",
          title: `Pipeline "${data.name}" failed on ${repo.fullName} (${data.branch})`,
          url: `/pipelines?repositoryId=${repo.id}`,
          logins: [data.actorLogin],
        });
      }
      return;
    }

    case "deployment":
    case "deployment_status": {
      const repo = await repoFromPayload(p);
      if (!repo) return;
      const d = p.deployment;
      const state = event === "deployment_status" ? p.deployment_status.state : "pending";
      const data = {
        repositoryId: repo.id,
        environment: d.environment,
        ref: d.ref,
        sha: d.sha,
        state,
        creatorLogin: d.creator?.login ?? null,
        createdAt: new Date(d.created_at),
      };
      await prisma.deployment.upsert({ where: { githubId: BigInt(d.id) }, create: { githubId: BigInt(d.id), ...data }, update: { state } });
      if (state === "success" || state === "failure" || state === "error") {
        await recordActivity({
          type: `deployment.${state}`,
          title: `Deployment of ${repo.fullName}@${d.sha.slice(0, 7)} to ${d.environment} ${state === "success" ? "succeeded" : "failed"}`,
          repoFullName: repo.fullName,
          url: p.deployment_status?.target_url ?? null,
          severity: state === "success" ? "success" : "error",
        });
      }
      return;
    }

    case "repository": {
      if (p.action === "deleted") {
        await prisma.repository.deleteMany({ where: { githubId: p.repository.id } });
      } else {
        await repoFromPayload(p);
      }
      return;
    }

    default:
      return;
  }
}
