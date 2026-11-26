import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http.js";
import { NOTIFICATION_TYPES, emailConfigured, type NotificationType } from "../services/notify.js";

/** Everything here is scoped to the signed-in user. */
export const notificationsRouter = Router();

notificationsRouter.get("/", async (req, res) => {
  const { unread, take } = z
    .object({ unread: z.enum(["true", "false"]).optional(), take: z.coerce.number().int().min(1).max(200).default(50) })
    .parse(req.query);
  const userId = req.user!.id;
  const [items, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where: { userId, ...(unread === "true" ? { readAt: null } : {}) },
      orderBy: { createdAt: "desc" },
      take,
    }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  res.json({ items, unreadCount });
});

notificationsRouter.post("/read", async (req, res) => {
  const { ids } = z.object({ ids: z.array(z.string()).max(500).optional() }).parse(req.body ?? {});
  const { count } = await prisma.notification.updateMany({
    where: { userId: req.user!.id, readAt: null, ...(ids ? { id: { in: ids } } : {}) },
    data: { readAt: new Date() },
  });
  res.json({ updated: count });
});

notificationsRouter.get("/preferences", async (req, res) => {
  const prefs = await prisma.notificationPreference.findMany({ where: { userId: req.user!.id } });
  res.json({
    emailConfigured: emailConfigured(),
    hasEmail: Boolean(req.user!.email),
    types: Object.entries(NOTIFICATION_TYPES).map(([type, d]) => {
      const p = prefs.find((x) => x.type === type);
      return { type, label: d.label, inApp: p?.inApp ?? true, email: p?.email ?? d.email };
    }),
  });
});

notificationsRouter.put("/preferences/:type", async (req, res) => {
  const type = String(req.params.type) as NotificationType;
  if (!(type in NOTIFICATION_TYPES)) throw new HttpError(400, "Unknown notification type");
  const { inApp, email } = z.object({ inApp: z.boolean(), email: z.boolean() }).parse(req.body);
  const userId = req.user!.id;
  const pref = await prisma.notificationPreference.upsert({
    where: { userId_type: { userId, type } },
    create: { userId, type, inApp, email },
    update: { inApp, email },
  });
  res.json(pref);
});
