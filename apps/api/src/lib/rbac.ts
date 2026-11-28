import type { Role } from "@prisma/client";

/**
 * Platform permissions. Kept deliberately separate from GitHub repository
 * permissions: a platform permission lets a user *ask* for an action, and
 * GitHub still enforces its own branch protection and repo access on top.
 */
export const PERMISSIONS = [
  "dashboard:read",
  "projects:read",
  "projects:write",
  "projects:admin",
  "prs:read",
  "prs:review", // comment / request changes / approve (as the user, via their own GitHub token)
  "prs:merge",
  "checks:read",
  "checks:rerun",
  "pipelines:read",
  "pipelines:write",
  "deployments:read",
  "deployments:approve",
  "deployments:request", // ask for a deploy / rollback / restart
  "servers:read",
  "servers:write", // register / edit servers
  "servers:operate", // allow-listed SSH operations (restart container, read logs)
  "monitoring:read",
  "monitoring:write", // monitors and alert rules
  "security:read",
  "security:write", // ignore / reopen vulnerabilities, edit security policy
  "reports:read",
  "teams:write",
  "users:read",
  "users:admin",
  "audit:read",
  "integrations:admin",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const read: Permission[] = [
  "dashboard:read",
  "projects:read",
  "prs:read",
  "checks:read",
  "pipelines:read",
  "deployments:read",
  "servers:read",
  "monitoring:read",
  "reports:read",
];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  SUPER_ADMIN: PERMISSIONS,
  DEVOPS_ENGINEER: [
    ...read,
    "projects:write",
    "checks:rerun",
    "pipelines:write",
    "deployments:request",
    "deployments:approve",
    "servers:write",
    "servers:operate",
    "monitoring:write",
    "security:read",
    "users:read",
  ],
  TEAM_LEAD: [
    ...read,
    "projects:write",
    "prs:review",
    "prs:merge",
    "checks:rerun",
    "pipelines:write",
    "deployments:request",
    "deployments:approve",
    "security:read",
    "teams:write",
    "users:read",
  ],
  SECURITY_ENGINEER: [...read, "security:read", "security:write", "audit:read", "users:read", "prs:review"],
  DEVELOPER: [...read, "prs:review", "checks:rerun", "deployments:request"],
  VIEWER: read,
};

export const ROLE_LABELS: Record<Role, string> = {
  SUPER_ADMIN: "Super Admin",
  DEVOPS_ENGINEER: "DevOps Engineer",
  TEAM_LEAD: "Team Lead",
  SECURITY_ENGINEER: "Security Engineer",
  DEVELOPER: "Developer",
  VIEWER: "Viewer",
};

/** Outside collaborators: read-only, whatever role is stored. See lib/external-access.ts. */
const EXTERNAL_PERMISSIONS: readonly Permission[] = ["projects:read", "prs:read", "checks:read"];
export const EXTERNAL_LABEL = "Outside collaborator";

export const permissionsFor = (user: { role: Role; external: boolean }) => (user.external ? EXTERNAL_PERMISSIONS : ROLE_PERMISSIONS[user.role]);

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
