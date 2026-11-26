import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { notFound } from "../lib/http.js";
import { audit, requirePermission } from "../middleware/auth.js";

export const teamsRouter = Router();

const member = { user: { select: { id: true, login: true, name: true, avatarUrl: true, role: true, active: true } } } as const;

teamsRouter.get("/", requirePermission("users:read"), async (_req, res) => {
  const teams = await prisma.team.findMany({
    orderBy: { name: "asc" },
    include: { members: { include: member }, projects: { select: { id: true, key: true, name: true } } },
  });
  res.json(teams);
});

const teamInput = z.object({
  name: z.string().min(2).max(60),
  description: z.string().max(500).nullable().optional(),
});

teamsRouter.post("/", requirePermission("teams:write"), async (req, res) => {
  const team = await prisma.team.create({ data: teamInput.parse(req.body) });
  await audit(req, "team.create", team.name);
  res.status(201).json(team);
});

teamsRouter.patch("/:id", requirePermission("teams:write"), async (req, res) => {
  const team = await prisma.team.update({ where: { id: String(req.params.id) }, data: teamInput.partial().parse(req.body) });
  await audit(req, "team.update", team.name);
  res.json(team);
});

teamsRouter.delete("/:id", requirePermission("teams:write"), async (req, res) => {
  const team = await prisma.team.delete({ where: { id: String(req.params.id) } });
  await audit(req, "team.delete", team.name);
  res.status(204).end();
});

teamsRouter.put("/:id/members/:userId", requirePermission("teams:write"), async (req, res) => {
  const { isLead } = z.object({ isLead: z.boolean().default(false) }).parse(req.body ?? {});
  const teamId = String(req.params.id);
  const userId = String(req.params.userId);
  const [team, user] = await Promise.all([prisma.team.findUnique({ where: { id: teamId } }), prisma.user.findUnique({ where: { id: userId } })]);
  if (!team) throw notFound("Team");
  if (!user) throw notFound("User");
  const m = await prisma.teamMember.upsert({
    where: { teamId_userId: { teamId, userId } },
    create: { teamId, userId, isLead },
    update: { isLead },
    include: member,
  });
  await audit(req, "team.member.set", team.name, { login: user.login, isLead });
  res.json(m);
});

teamsRouter.delete("/:id/members/:userId", requirePermission("teams:write"), async (req, res) => {
  const teamId = String(req.params.id);
  const userId = String(req.params.userId);
  await prisma.teamMember.delete({ where: { teamId_userId: { teamId, userId } } });
  await audit(req, "team.member.remove", teamId, { userId });
  res.status(204).end();
});
