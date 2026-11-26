import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { HttpError, notFound } from "../lib/http.js";
import { audit, requirePermission } from "../middleware/auth.js";
import {
  containerQueries,
  instantQuery,
  nodeQueries,
  nodeSnapshot,
  prometheusConfigured,
  rangeQuery,
} from "../services/observability.js";
import { SSH_OPERATIONS, parseJsonLines, runOperation, sshConfigured, type SshOperation } from "../services/ssh.js";

export const serversRouter = Router();

const hostPort = z.string().regex(/^[\w.-]+:\d{1,5}$/, "host:port").max(200);
const serverInput = z.object({
  name: z.string().min(2).max(60).regex(/^[\w.-]+$/, "letters, numbers, dot, dash, underscore"),
  host: z.string().min(1).max(253).regex(/^[\w.:-]+$/, "hostname or IP"),
  sshUser: z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/).nullable().optional(),
  sshPort: z.number().int().min(1).max(65535).default(22),
  nodeExporterTarget: hostPort.nullable().optional(),
  cadvisorTarget: hostPort.nullable().optional(),
  environment: z.enum(["development", "staging", "production"]).nullable().optional(),
  tags: z.array(z.string().max(30)).max(20).default([]),
  apps: z
    .array(z.object({ projectId: z.string(), containerName: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/).nullable().optional() }))
    .optional(),
});

serversRouter.get("/", requirePermission("servers:read"), async (_req, res) => {
  const servers = await prisma.server.findMany({
    orderBy: { name: "asc" },
    include: { apps: { include: { project: { select: { id: true, key: true, name: true } } } } },
  });
  // Live metrics when Prometheus is available; otherwise just the registry.
  const withMetrics = await Promise.all(
    servers.map(async (s) => ({
      ...s,
      metrics: prometheusConfigured() && s.nodeExporterTarget ? await nodeSnapshot(s.nodeExporterTarget).catch(() => null) : null,
    })),
  );
  res.json({ prometheus: prometheusConfigured(), ssh: sshConfigured(), operations: SSH_OPERATIONS, servers: withMetrics });
});

serversRouter.post("/", requirePermission("servers:write"), async (req, res) => {
  const { apps, ...input } = serverInput.parse(req.body);
  const server = await prisma.server.create({
    data: { ...input, apps: apps ? { create: apps.map((a) => ({ projectId: a.projectId, containerName: a.containerName ?? null })) } : undefined },
  });
  await audit(req, "server.create", server.name, { host: server.host });
  res.status(201).json(server);
});

serversRouter.get("/:id", requirePermission("servers:read"), async (req, res) => {
  const server = await prisma.server.findUnique({
    where: { id: String(req.params.id) },
    include: {
      apps: { include: { project: { select: { id: true, key: true, name: true } } } },
      environments: { include: { project: { select: { key: true, name: true } } } },
      monitors: true,
    },
  });
  if (!server) throw notFound("Server");
  const metrics = prometheusConfigured() && server.nodeExporterTarget ? await nodeSnapshot(server.nodeExporterTarget).catch(() => null) : null;
  let containers: { name: string; cpu: number | null; memory: number | null }[] = [];
  if (prometheusConfigured() && server.cadvisorTarget) {
    const q = containerQueries(server.cadvisorTarget);
    const [cpu, mem] = await Promise.all([instantQuery(q.cpu).catch(() => []), instantQuery(q.memory).catch(() => [])]);
    const names = new Set([...cpu, ...mem].map((x) => x.metric.name));
    containers = [...names].sort().map((name) => ({
      name,
      cpu: cpu.find((x) => x.metric.name === name)?.value ?? null,
      memory: mem.find((x) => x.metric.name === name)?.value ?? null,
    }));
  }
  res.json({ ...server, metrics, containers, prometheus: prometheusConfigured(), ssh: sshConfigured() });
});

serversRouter.get("/:id/history", requirePermission("servers:read"), async (req, res) => {
  const { minutes } = z.object({ minutes: z.coerce.number().int().min(5).max(10080).default(360) }).parse(req.query);
  const server = await prisma.server.findUnique({ where: { id: String(req.params.id) } });
  if (!server) throw notFound("Server");
  if (!server.nodeExporterTarget) throw new HttpError(400, "No node-exporter target configured for this server");
  const q = nodeQueries(server.nodeExporterTarget);
  const series = await Promise.all(
    (["cpu", "memory", "disk", "netIn", "netOut"] as const).map(async (k) => [k, (await rangeQuery(q[k], minutes))[0]?.values ?? []] as const),
  );
  res.json(Object.fromEntries(series));
});

serversRouter.patch("/:id", requirePermission("servers:write"), async (req, res) => {
  const { apps, ...input } = serverInput.partial().parse(req.body);
  const id = String(req.params.id);
  const before = await prisma.server.findUnique({ where: { id } });
  if (!before) throw notFound("Server");
  // Changing the host invalidates the pinned key.
  const hostChanged = input.host && input.host !== before.host;
  const server = await prisma.$transaction(async (tx) => {
    if (apps) {
      await tx.serverApp.deleteMany({ where: { serverId: id } });
      await tx.serverApp.createMany({ data: apps.map((a) => ({ serverId: id, projectId: a.projectId, containerName: a.containerName ?? null })) });
    }
    return tx.server.update({ where: { id }, data: { ...input, ...(hostChanged ? { hostKeySha256: null } : {}) } });
  });
  await audit(req, "server.update", server.name, input);
  res.json(server);
});

serversRouter.post("/:id/reset-host-key", requirePermission("servers:write"), async (req, res) => {
  const server = await prisma.server.update({ where: { id: String(req.params.id) }, data: { hostKeySha256: null } });
  await audit(req, "server.reset_host_key", server.name);
  res.json({ ok: true });
});

serversRouter.delete("/:id", requirePermission("servers:write"), async (req, res) => {
  const server = await prisma.server.delete({ where: { id: String(req.params.id) } });
  await audit(req, "server.delete", server.name);
  res.status(204).end();
});

/** Run one allow-listed SSH operation. Read-only ops need servers:read + servers:operate; restart is audited. */
serversRouter.post("/:id/ssh/:op", requirePermission("servers:operate"), async (req, res) => {
  const op = String(req.params.op) as SshOperation;
  if (!(op in SSH_OPERATIONS)) throw new HttpError(400, `Operation not allowed. Allowed: ${Object.keys(SSH_OPERATIONS).join(", ")}`);
  const { target, tail } = z
    .object({ target: z.string().max(128).optional(), tail: z.number().int().min(1).max(2000).optional() })
    .parse(req.body ?? {});
  const server = await prisma.server.findUnique({ where: { id: String(req.params.id) } });
  if (!server) throw notFound("Server");
  const result = await runOperation(server.id, op, target, { tail });
  await audit(req, `server.ssh.${op}`, server.name, { target, exitCode: result.code, pinnedHostKey: result.pinnedHostKey });
  const parsed = op === "containers" || op === "stats" ? parseJsonLines(result.output) : null;
  res.json({ ...result, parsed });
});
