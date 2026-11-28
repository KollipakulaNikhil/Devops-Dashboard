import type { User } from "@prisma/client";
import { config } from "../config.js";
import { installationOctokit } from "../lib/github.js";
import { prisma } from "../lib/prisma.js";

/** How long GitHub's answer is trusted before access is checked again. */
export const REFRESH_MS = 10 * 60 * 1000;

/**
 * Ids of the connected organization repositories the GitHub user collaborates
 * on. Throws if GitHub can't answer, so callers never guess.
 */
export async function collaboratorRepositories(login: string) {
  if (!config.GITHUB_ORG) return [];
  const repositories = await prisma.repository.findMany({
    where: { owner: { equals: config.GITHUB_ORG, mode: "insensitive" }, installation: { is: { suspended: false } } },
    select: { id: true, owner: true, name: true, installation: { select: { githubId: true } } },
  });
  const clients = new Map<number, ReturnType<typeof installationOctokit>>();
  const allowed: string[] = [];
  const check = async (r: (typeof repositories)[number]) => {
    const installationId = r.installation!.githubId;
    if (!clients.has(installationId)) clients.set(installationId, installationOctokit(installationId));
    try {
      const octokit = await clients.get(installationId)!;
      await octokit.rest.repos.checkCollaborator({ owner: r.owner, repo: r.name, username: login });
      allowed.push(r.id);
    } catch (err) {
      if ((err as { status?: number }).status !== 404) throw err;
    }
  };
  // A few at a time: quick enough for sign-in without bursting GitHub's rate limits.
  for (let i = 0; i < repositories.length; i += 8) await Promise.all(repositories.slice(i, i + 8).map(check));
  return allowed;
}

const refreshing = new Map<string, Promise<User>>();

/** The outside collaborator with repository access no older than REFRESH_MS. */
export function withFreshAccess(user: User): Promise<User> {
  if (user.accessCheckedAt && Date.now() - user.accessCheckedAt.getTime() < REFRESH_MS) return Promise.resolve(user);
  let pending = refreshing.get(user.id);
  if (!pending) {
    pending = collaboratorRepositories(user.login)
      .then((repoAccess) => prisma.user.update({ where: { id: user.id }, data: { repoAccess, accessCheckedAt: new Date() } }))
      .finally(() => refreshing.delete(user.id));
    refreshing.set(user.id, pending);
  }
  return pending;
}
