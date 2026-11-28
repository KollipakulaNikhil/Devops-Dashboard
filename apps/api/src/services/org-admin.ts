import type { User } from "@prisma/client";
import { config } from "../config.js";
import { orgRole } from "../lib/github.js";
import { prisma } from "../lib/prisma.js";
import { orgAdminRole } from "../lib/rbac.js";
import { disconnectUser } from "../lib/realtime.js";
import { REFRESH_MS, collaboratorRepositories } from "./external-access.js";

const refreshing = new Map<string, Promise<User>>();

async function refresh(user: User): Promise<User> {
  const role = await orgRole(config.GITHUB_ORG, user.login);
  // Removed from the organization altogether: only repository access can remain.
  const outside = role === null ? { external: true, repoAccess: await collaboratorRepositories(user.login) } : {};
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { ...orgAdminRole(user, role === "admin"), ...outside, accessCheckedAt: new Date() },
  });
  if (updated.external) disconnectUser(user.id);
  return updated;
}

/** An organization admin whose GitHub role was confirmed no longer than REFRESH_MS ago. */
export function withCurrentOrgRole(user: User): Promise<User> {
  if (user.accessCheckedAt && Date.now() - user.accessCheckedAt.getTime() < REFRESH_MS) return Promise.resolve(user);
  let pending = refreshing.get(user.id);
  if (!pending) {
    pending = refresh(user)
      .catch((err: Error) => {
        // Not confirmed: withhold the admin role for this request, without saving that.
        console.warn(`Could not confirm the organization role of ${user.login}: ${err.message}`);
        return { ...user, ...orgAdminRole(user, false) };
      })
      .finally(() => refreshing.delete(user.id));
    refreshing.set(user.id, pending);
  }
  return pending;
}
