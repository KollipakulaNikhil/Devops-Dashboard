import type { Octokit } from "octokit";
import type { PrState, ReviewState } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { config } from "../config.js";
import { isOwnAccount } from "../lib/external-access.js";
import { installationOctokit } from "../lib/github.js";
import { HttpError } from "../lib/http.js";

/* Minimal shapes of the GitHub REST/webhook payloads we persist. */
export interface GhRepo {
  id: number;
  name: string;
  full_name: string;
  owner: { login: string };
  description?: string | null;
  private: boolean;
  default_branch?: string;
  language?: string | null;
  html_url: string;
  archived?: boolean;
  pushed_at?: string | null;
}

export interface GhPull {
  id: number;
  number: number;
  title: string;
  body?: string | null;
  state: string;
  draft?: boolean;
  merged_at?: string | null;
  closed_at?: string | null;
  created_at: string;
  user: { login: string; avatar_url?: string } | null;
  head: { ref: string; sha: string };
  base: { ref: string };
  html_url: string;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  mergeable?: boolean | null;
  mergeable_state?: string;
  requested_reviewers?: ({ login: string } | null)[] | null;
  labels?: ({ name?: string } | string)[];
}

export interface GhReview {
  id: number;
  user: { login: string } | null;
  state: string;
  body?: string | null;
  submitted_at?: string | null;
}

export async function upsertRepository(repo: GhRepo, installationId?: string | null) {
  const data = {
    owner: repo.owner.login,
    name: repo.name,
    fullName: repo.full_name,
    description: repo.description ?? null,
    private: repo.private,
    defaultBranch: repo.default_branch ?? "main",
    language: repo.language ?? null,
    htmlUrl: repo.html_url,
    archived: repo.archived ?? false,
    pushedAt: repo.pushed_at ? new Date(repo.pushed_at) : null,
    ...(installationId !== undefined ? { installationId } : {}),
  };
  return prisma.repository.upsert({
    where: { githubId: repo.id },
    create: { githubId: repo.id, ...data },
    update: data,
  });
}

export function prState(pr: Pick<GhPull, "state" | "merged_at">): PrState {
  if (pr.merged_at) return "MERGED";
  return pr.state === "open" ? "OPEN" : "CLOSED";
}

export async function upsertPullRequest(repositoryId: string, pr: GhPull) {
  const data = {
    number: pr.number,
    repositoryId,
    title: pr.title,
    body: pr.body ?? null,
    state: prState(pr),
    draft: pr.draft ?? false,
    authorLogin: pr.user?.login ?? "ghost",
    authorAvatarUrl: pr.user?.avatar_url ?? null,
    headRef: pr.head.ref,
    headSha: pr.head.sha,
    baseRef: pr.base.ref,
    htmlUrl: pr.html_url,
    ...(pr.additions !== undefined ? { additions: pr.additions } : {}),
    ...(pr.deletions !== undefined ? { deletions: pr.deletions } : {}),
    ...(pr.changed_files !== undefined ? { changedFiles: pr.changed_files } : {}),
    ...(pr.mergeable !== undefined ? { mergeable: pr.mergeable } : {}),
    ...(pr.mergeable_state !== undefined ? { mergeableState: pr.mergeable_state } : {}),
    requestedReviewers: (pr.requested_reviewers ?? []).flatMap((r) => (r?.login ? [r.login] : [])),
    labels: (pr.labels ?? []).map((l) => (typeof l === "string" ? l : (l.name ?? ""))).filter(Boolean),
    openedAt: new Date(pr.created_at),
    closedAt: pr.closed_at ? new Date(pr.closed_at) : null,
    mergedAt: pr.merged_at ? new Date(pr.merged_at) : null,
  };
  return prisma.pullRequest.upsert({
    where: { githubId: BigInt(pr.id) },
    create: { githubId: BigInt(pr.id), ...data },
    update: data,
  });
}

const REVIEW_STATES: Record<string, ReviewState> = {
  approved: "APPROVED",
  changes_requested: "CHANGES_REQUESTED",
  commented: "COMMENTED",
  dismissed: "DISMISSED",
  pending: "PENDING",
};

export async function upsertReview(pullRequestId: string, review: GhReview) {
  const state = REVIEW_STATES[review.state.toLowerCase()] ?? "COMMENTED";
  const submittedAt = review.submitted_at ? new Date(review.submitted_at) : new Date();
  const saved = await prisma.pullRequestReview.upsert({
    where: { githubId: BigInt(review.id) },
    create: {
      githubId: BigInt(review.id),
      pullRequestId,
      reviewerLogin: review.user?.login ?? "ghost",
      state,
      body: review.body ?? null,
      submittedAt,
    },
    update: { state, body: review.body ?? null },
  });
  // Track first-response time for review analytics.
  const pr = await prisma.pullRequest.findUnique({ where: { id: pullRequestId }, select: { firstReviewAt: true } });
  if (pr && (!pr.firstReviewAt || pr.firstReviewAt > submittedAt)) {
    await prisma.pullRequest.update({ where: { id: pullRequestId }, data: { firstReviewAt: submittedAt } });
  }
  return saved;
}

/** Import every repository the installation can see. */
export async function syncInstallation(installationGithubId: number) {
  const octokit = await installationOctokit(installationGithubId);
  const { data: inst } = await octokit.rest.apps.getInstallation({ installation_id: installationGithubId });
  const account = inst.account as { login?: string; slug?: string; type?: string } | null;
  // The App may be public so that collaborators can sign in; installations by others are ignored.
  if (!isOwnAccount(account?.login ?? account?.slug, config.GITHUB_ORG)) return { installation: null, repositories: 0 };
  const installation = await prisma.installation.upsert({
    where: { githubId: installationGithubId },
    create: {
      githubId: installationGithubId,
      accountLogin: account?.login ?? account?.slug ?? "unknown",
      accountType: account?.type ?? "Organization",
    },
    update: { suspended: Boolean(inst.suspended_at) },
  });

  const repos = await octokit.paginate(octokit.rest.apps.listReposAccessibleToInstallation, { per_page: 100 });
  for (const repo of repos as unknown as GhRepo[]) {
    await upsertRepository(repo, installation.id);
  }
  return { installation, repositories: repos.length };
}

async function octokitForRepo(repositoryId: string): Promise<{ octokit: Octokit; owner: string; repo: string }> {
  const repository = await prisma.repository.findUniqueOrThrow({
    where: { id: repositoryId },
    include: { installation: true },
  });
  if (!repository.installation) {
    throw new HttpError(503, `${repository.fullName} is not connected to the GitHub App. Install the app and import repositories.`);
  }
  const octokit = await installationOctokit(repository.installation.githubId);
  return { octokit, owner: repository.owner, repo: repository.name };
}

/** Pull open PRs (and their reviews) plus recent commits for one repository. */
export async function syncRepository(repositoryId: string) {
  const { octokit, owner, repo } = await octokitForRepo(repositoryId);

  const pulls = await octokit.paginate(octokit.rest.pulls.list, { owner, repo, state: "open", per_page: 100 });
  for (const p of pulls) {
    // The list endpoint omits mergeability and line counts, so fetch details.
    const { data: full } = await octokit.rest.pulls.get({ owner, repo, pull_number: p.number });
    const saved = await upsertPullRequest(repositoryId, full as unknown as GhPull);
    const reviews = await octokit.paginate(octokit.rest.pulls.listReviews, {
      owner,
      repo,
      pull_number: p.number,
      per_page: 100,
    });
    for (const r of reviews) await upsertReview(saved.id, r as GhReview);
  }

  const repository = await prisma.repository.findUniqueOrThrow({ where: { id: repositoryId } });
  const { data: commits } = await octokit.rest.repos.listCommits({
    owner,
    repo,
    sha: repository.defaultBranch,
    per_page: 50,
  });
  for (const c of commits) {
    await prisma.commit.upsert({
      where: { repositoryId_sha: { repositoryId, sha: c.sha } },
      create: {
        repositoryId,
        sha: c.sha,
        branch: repository.defaultBranch,
        message: c.commit.message,
        authorLogin: c.author?.login ?? null,
        authorName: c.commit.author?.name ?? null,
        committedAt: new Date(c.commit.author?.date ?? Date.now()),
        url: c.html_url,
      },
      update: {},
    });
  }
  return { pullRequests: pulls.length, commits: commits.length };
}

export { octokitForRepo };
