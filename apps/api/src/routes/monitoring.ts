import { Router } from "express";
import { z } from "zod";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { notFound } from "../lib/http.js";
import { audit, requirePermission } from "../middleware/auth.js";
import {
  buildLogQuery,
  logLabels,
  lokiConfigured,
  prometheusConfigured,
  queryLogs,
  rangeQuery,
} from "../services/observability.js";
import { runMonitor } from "../services/scheduler.js";

export const monitoringRouter = Router();

monitoringRouter.get("/status", requirePermission("monitoring:read"), async (_req, res) => {
  const [monitors, firing] = await Promise.all([
    prisma.monitor.groupBy({ by: ["status"], _count: true }),
    prisma.alert.count({ where: { status: "firing" } }),
  ]);
  res.json({
    prometheus: prometheusConfigured(),
    loki: lokiConfigured(),
    grafanaUrl: config.GRAFANA_URL ?? null,
    monitors: Object.fromEntries(monitors.map((m) => [m.status, m._count])),
    firingAlerts: firing,
  });
});

// ---------------------------------------------------------------- logs (Loki)

monitoringRouter.get("/logs/labels", requirePermission("monitoring:read"), async (_req, res) => {
  res.json(await logLabels());
});

monitoringRouter.get("/logs", requirePermission("monitoring:read"), async (req, res) => {
  const q = z
    .object({
      text: z.string().max(200).optional(),
      level: z.enum(["fatal", "error", "warn", "info", "debug"]).optional(),
      minutes: z.coerce.number().int().min(1).max(10080).default(60),
      since: z.coerce.number().int().optional(), // ms epoch: live tail polls with the newest ts it has
      limit: z.coerce.number().int().min(1).max(2000).default(300),
      // JSON object of label matchers, e.g. {"container":"api"}
      labels: z
        .string()
        .max(2000)
        .optional()
        .transform((s, ctx) => {
          if (!s) return {} as Record<string, string>;
          try {
            return z.record(z.string().max(200)).parse(JSON.parse(s));
          } catch {
            ctx.addIssue({ code: "custom", message: "labels must be a JSON object of strings" });
            return z.NEVER;
          }
        }),
    })
    .parse(req.query);
  const query = buildLogQuery({ labels: q.labels, text: q.text, level: q.level });
  const lines = await queryLogs(query, { minutes: q.minutes, start: q.since, limit: q.limit, direction: q.since ? "forward" : "backward" });
  res.json({ query, lines });
});

// ---------------------------------------------------------------- metrics (Prometheus, read-only PromQL)

monitoringRouter.get("/metrics", requirePermission("monitoring:read"), async (req, res) => {
  const { query, minutes } = z
    .object({ query: z.string().min(1).max(2000), minutes: z.coerce.number().int().min(5).max(10080).default(60) })
    .parse(req.query);
  res.json(await rangeQuery(query, minutes));
});

// ---------------------------------------------------------------- uptime monitors

const monitorInput = z.object({
  name: z.string().min(2).max(80),
  url: z
    .string()
    .url()
    .refine((u) => /^https?:\/\//.test(u), "http(s) URLs only"),
  method: z.enum(["GET", "HEAD"]).default("GET"),
  expectedStatus: z.number().int().min(100).max(599).default(200),
  intervalSec: z.number().int().min(30).max(3600).default(60),
  timeoutMs: z.number().int().min(1000).max(30000).default(10000),
  enabled: z.boolean().default(true),
  projectId: z.string().nullable().optional(),
  serverId: z.string().nullable().optional(),
});

monitoringRouter.get("/monitors", requirePermission("monitoring:read"), async (_req, res) => {
  const monitors = await prisma.monitor.findMany({
    orderBy: { name: "asc" },
    include: { project: { select: { key: true, name: true } }, server: { select: { id: true, name: true } } },
  });
  const since = new Date(Date.now() - 24 * 3600_000);
  const stats = await prisma.monitorCheck.groupBy({
    by: ["monitorId", "ok"],
    where: { checkedAt: { gte: since } },
    _count: true,
    _avg: { latencyMs: true },
  });
  res.json(
    monitors.map((m) => {
      const ok = stats.find((s) => s.monitorId === m.id && s.ok);
      const bad = stats.find((s) => s.monitorId === m.id && !s.ok);
      const total = (ok?._count ?? 0) + (bad?._count ?? 0);
      return { ...m, uptime24h: total ? (ok?._count ?? 0) / total : null, avgLatencyMs: ok?._avg.latencyMs ?? null };
    }),
  );
});

monitoringRouter.post("/monitors", requirePermission("monitoring:write"), async (req, res) => {
  const monitor = await prisma.monitor.create({ data: monitorInput.parse(req.body) });
  await audit(req, "monitor.create", monitor.name, { url: monitor.url });
  runMonitor(monitor).catch(() => undefined);
  res.status(201).json(monitor);
});

monitoringRouter.patch("/monitors/:id", requirePermission("monitoring:write"), async (req, res) => {
  const monitor = await prisma.monitor.update({ where: { id: String(req.params.id) }, data: monitorInput.partial().parse(req.body) });
  await audit(req, "monitor.update", monitor.name);
  res.json(monitor);
});

monitoringRouter.delete("/monitors/:id", requirePermission("monitoring:write"), async (req, res) => {
  const monitor = await prisma.monitor.delete({ where: { id: String(req.params.id) } });
  await audit(req, "monitor.delete", monitor.name);
  res.status(204).end();
});

monitoringRouter.post("/monitors/:id/check", requirePermission("monitoring:read"), async (req, res) => {
  const monitor = await prisma.monitor.findUnique({ where: { id: String(req.params.id) } });
  if (!monitor) throw notFound("Monitor");
  res.json(await runMonitor(monitor));
});

monitoringRouter.get("/monitors/:id/checks", requirePermission("monitoring:read"), async (req, res) => {
  const { hours } = z.object({ hours: z.coerce.number().int().min(1).max(720).default(24) }).parse(req.query);
  const checks = await prisma.monitorCheck.findMany({
    where: { monitorId: String(req.params.id), checkedAt: { gte: new Date(Date.now() - hours * 3600_000) } },
    orderBy: { checkedAt: "asc" },
    take: 3000,
  });
  res.json(checks);
});

// ---------------------------------------------------------------- alert rules & alerts

const ruleInput = z
  .object({
    name: z.string().min(2).max(120),
    kind: z.enum(["monitor_down", "prometheus"]),
    query: z.string().max(2000).nullable().optional(),
    comparator: z.enum([">", ">=", "<", "<=", "==", "!="]).default(">"),
    threshold: z.number().nullable().optional(),
    forMinutes: z.number().int().min(0).max(1440).default(5),
    severity: z.enum(["info", "warning", "critical"]).default("warning"),
    monitorId: z.string().nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .refine((r) => (r.kind === "prometheus" ? Boolean(r.query) && r.threshold != null : Boolean(r.monitorId)), {
    message: "Prometheus rules need a query and threshold; monitor rules need a monitor",
  });

monitoringRouter.get("/alert-rules", requirePermission("monitoring:read"), async (_req, res) => {
  res.json(await prisma.alertRule.findMany({ orderBy: { createdAt: "desc" } }));
});

monitoringRouter.post("/alert-rules", requirePermission("monitoring:write"), async (req, res) => {
  const rule = await prisma.alertRule.create({ data: ruleInput.parse(req.body) });
  await audit(req, "alert_rule.create", rule.name);
  res.status(201).json(rule);
});

monitoringRouter.patch("/alert-rules/:id", requirePermission("monitoring:write"), async (req, res) => {
  const existing = await prisma.alertRule.findUnique({ where: { id: String(req.params.id) } });
  if (!existing) throw notFound("Alert rule");
  const merged = ruleInput.parse({ ...existing, ...req.body });
  const rule = await prisma.alertRule.update({ where: { id: existing.id }, data: { ...merged, pendingSince: null } });
  await audit(req, "alert_rule.update", rule.name);
  res.json(rule);
});

monitoringRouter.delete("/alert-rules/:id", requirePermission("monitoring:write"), async (req, res) => {
  const rule = await prisma.alertRule.delete({ where: { id: String(req.params.id) } });
  await audit(req, "alert_rule.delete", rule.name);
  res.status(204).end();
});

monitoringRouter.get("/alerts", requirePermission("monitoring:read"), async (req, res) => {
  const { status } = z.object({ status: z.enum(["firing", "resolved"]).optional() }).parse(req.query);
  res.json(await prisma.alert.findMany({ where: { status }, orderBy: { startedAt: "desc" }, take: 200 }));
});
