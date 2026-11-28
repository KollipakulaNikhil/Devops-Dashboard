import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http.js";
import { ROLE_LABELS, ROLE_PERMISSIONS } from "../lib/rbac.js";
import { audit, requirePermission } from "../middleware/auth.js";

export const usersRouter = Router();

const safeUser = { id: true, login: true, name: true, email: true, avatarUrl: true, role: true, active: true, external: true, lastLoginAt: true, createdAt: true } as const;

usersRouter.get("/", requirePermission("users:read"), async (_req, res) => {
  res.json(await prisma.user.findMany({ select: safeUser, orderBy: { login: "asc" } }));
});

usersRouter.get("/roles", (_req, res) => {
  res.json(Object.entries(ROLE_LABELS).map(([role, label]) => ({ role, label, permissions: ROLE_PERMISSIONS[role as keyof typeof ROLE_LABELS] })));
});

usersRouter.patch("/:id", requirePermission("users:admin"), async (req, res) => {
  const input = z
    .object({
      role: z.enum(["SUPER_ADMIN", "DEVOPS_ENGINEER", "TEAM_LEAD", "SECURITY_ENGINEER", "DEVELOPER", "VIEWER"]).optional(),
      active: z.boolean().optional(),
    })
    .parse(req.body);
  if (String(req.params.id) === req.user!.id && (input.role && input.role !== "SUPER_ADMIN" || input.active === false)) {
    throw new HttpError(400, "You cannot demote or disable yourself");
  }
  if (input.role && (await prisma.user.findUnique({ where: { id: String(req.params.id) }, select: { external: true } }))?.external) {
    throw new HttpError(400, "Outside collaborators have fixed read-only access. Add them to the GitHub organization to give them a role.");
  }
  const user = await prisma.user.update({ where: { id: String(req.params.id) }, data: input, select: safeUser });
  await audit(req, "user.update", user.login, input);
  res.json(user);
});

usersRouter.get("/teams", requirePermission("users:read"), async (_req, res) => {
  res.json(
    await prisma.team.findMany({
      include: { members: { include: { user: { select: { id: true, login: true, avatarUrl: true } } } }, _count: { select: { projects: true } } },
      orderBy: { name: "asc" },
    }),
  );
});

export const activityRouter = Router();

activityRouter.get("/", requirePermission("dashboard:read"), async (req, res) => {
  const take = Math.min(Number(req.query.limit ?? 50), 200);
  res.json(await prisma.activityEvent.findMany({ orderBy: { createdAt: "desc" }, take }));
});

activityRouter.get("/audit", requirePermission("audit:read"), async (_req, res) => {
  res.json(
    await prisma.auditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: 200,
      include: { user: { select: { login: true, avatarUrl: true } } },
    }),
  );
});
