/**
 * Rules for outside collaborators: people who aren't organization members but
 * collaborate on a connected repository. Deny by default: only the requests
 * listed here are allowed, and each handler limits them to the user's
 * repositories with repoScope() or canSeeRepo().
 */
const ID = "[a-z0-9]+";
const ALLOWED = [
  "auth/me",
  "pull-requests",
  `pull-requests/${ID}`,
  `pull-requests/${ID}/files`,
  `pull-requests/${ID}/comments`,
  "repositories",
  `repositories/${ID}`,
  `repositories/${ID}/branches`,
  "checks/latest",
  `checks/reports/${ID}`,
].map(rule);

/** Extra actions for an outside collaborator who has been made Developer. */
const DEVELOPER_ACTIONS = [`pull-requests/${ID}/reviews`, `pull-requests/${ID}/rerun-checks`].map(rule);

function rule(path: string) {
  return new RegExp(`^/api/${path}$`);
}

export function externalMayCall(method: string, url: string, role = "VIEWER") {
  const path = url.split("?")[0]!.replace(/\/+$/, "");
  const rules = method === "GET" ? ALLOWED : method === "POST" && role === "DEVELOPER" ? DEVELOPER_ACTIONS : [];
  return rules.some((r) => r.test(path));
}

type Scoped = { external: boolean; repoAccess: string[] };

/** Repository ids the user is limited to, or null for no limit. */
export const repoScope = (user: Scoped) => (user.external ? user.repoAccess : null);

export const canSeeRepo = (user: Scoped, repositoryId: string) => !user.external || user.repoAccess.includes(repositoryId);

/** Whether a GitHub account is the company's. With no organization configured, any is accepted. */
export const isOwnAccount = (login: string | null | undefined, org: string | undefined) => !org || login?.toLowerCase() === org.toLowerCase();
