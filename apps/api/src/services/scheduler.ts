import type { AlertRule, Monitor } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { emit, recordActivity } from "../lib/realtime.js";
import { expireStaleReleases } from "./deploy.js";
import { notify } from "./notify.js";
import { instantQuery, prometheusConfigured, promStr } from "./observability.js";

/**
 * In-process scheduler. Fine for the single-VPS deployment the platform
 * targets; with several API replicas, run it on one only (SCHEDULER_ENABLED=false elsewhere).
 */
const OPS_ROLES = ["SUPER_ADMIN", "DEVOPS_ENGINEER"] as const;
const FAILURES_BEFORE_DOWN = 2;

const timers: NodeJS.Timeout[] = [];
const running = new Set<string>();

function every(name: string, ms: number, fn: () => Promise<unknown>) {
  const tick = async () => {
    if (running.has(name)) return; // previous tick still running
    running.add(name);
    try {
      await fn();
    } catch (err) {
      console.warn(`[scheduler] ${name} failed:`, (err as Error).message);
    } finally {
      running.delete(name);
    }
  };
  timers.push(setInterval(tick, ms));
  setTimeout(tick, 5_000);
}

export function startScheduler() {
  if (!config.SCHEDULER_ENABLED || config.NODE_ENV === "test") return;
  every("monitors", 30_000, runDueMonitors);
  every("servers", 60_000, refreshServerStatus);
  every("alerts", 60_000, evaluateAlertRules);
  every("housekeeping", 10 * 60_000, housekeeping);
  console.log("Scheduler started (monitors 30s, servers/alerts 60s)");
}

export function stopScheduler() {
  for (const t of timers) clearInterval(t);
  timers.length = 0;
}

// ---------------------------------------------------------------- uptime monitors

export async function probe(m: Pick<Monitor, "url" | "method" | "expectedStatus" | "timeoutMs">) {
  const started = Date.now();
  try {
    const res = await fetch(m.url, { method: m.method, redirect: "manual", signal: AbortSignal.timeout(m.timeoutMs) });
    const latencyMs = Date.now() - started;
    const ok = res.status === m.expectedStatus;
    return { ok, status: res.status, latencyMs, error: ok ? null : `Expected HTTP ${m.expectedStatus}, got ${res.status}` };
  } catch (err) {
    const e = err as Error;
    return { ok: false, status: null, latencyMs: Date.now() - started, error: e.name === "TimeoutError" ? `Timed out after ${m.timeoutMs} ms` : e.message };
  }
}

export async function runMonitor(m: Monitor) {
  const r = await probe(m);
  await prisma.monitorCheck.create({ data: { monitorId: m.id, ok: r.ok, status: r.status, latencyMs: r.latencyMs, error: r.error } });
  const failures = r.ok ? 0 : m.consecutiveFailures + 1;
  const status = r.ok ? "up" : failures >= FAILURES_BEFORE_DOWN ? "down" : m.status === "unknown" ? "unknown" : m.status;
  const changed = status !== m.status && status !== "unknown";
  await prisma.monitor.update({
    where: { id: m.id },
    data: { consecutiveFailures: failures, status, lastCheckedAt: new Date(), ...(changed ? { lastChangeAt: new Date() } : {}) },
  });
  if (changed && (m.status !== "unknown" || status === "down")) {
    const down = status === "down";
    await recordActivity({
      type: down ? "monitor.down" : "monitor.up",
      title: down ? `${m.name} is down: ${r.error}` : `${m.name} is back up (${r.latencyMs} ms)`,
      url: `/monitoring`,
      severity: down ? "error" : "success",
    });
    await notify({
      type: "server.down",
      title: down ? `DOWN: ${m.name}` : `RECOVERED: ${m.name}`,
      body: down ? `${m.url}\n${r.error}` : `${m.url} responded in ${r.latencyMs} ms`,
      url: "/monitoring",
      roles: [...OPS_ROLES],
    });
  }
  emit("monitor:updated", { id: m.id, status, ok: r.ok });
  return r;
}

async function runDueMonitors() {
  const monitors = await prisma.monitor.findMany({ where: { enabled: true } });
  const now = Date.now();
  const due = monitors.filter((m) => !m.lastCheckedAt || now - m.lastCheckedAt.getTime() >= m.intervalSec * 1000 - 1_000);
  await Promise.all(due.map((m) => runMonitor(m)));
}

// ---------------------------------------------------------------- servers

async function refreshServerStatus() {
  if (!prometheusConfigured()) return;
  const servers = await prisma.server.findMany({ where: { nodeExporterTarget: { not: null } } });
  for (const s of servers) {
    const r = await instantQuery(`up{instance=${promStr(s.nodeExporterTarget!)}}`).catch(() => null);
    if (r === null) continue; // Prometheus itself unreachable: don't flap every server
    const status = r[0]?.value === 1 ? "up" : "down";
    if (status === s.status) {
      if (status === "up") await prisma.server.update({ where: { id: s.id }, data: { lastSeenAt: new Date() } });
      continue;
    }
    await prisma.server.update({ where: { id: s.id }, data: { status, ...(status === "up" ? { lastSeenAt: new Date() } : {}) } });
    if (s.status === "unknown" && status === "up") continue;
    await recordActivity({
      type: status === "down" ? "server.down" : "server.up",
      title: status === "down" ? `Server ${s.name} is not reporting metrics` : `Server ${s.name} is reporting again`,
      url: `/servers/${s.id}`,
      severity: status === "down" ? "error" : "success",
    });
    await notify({
      type: "server.down",
      title: status === "down" ? `DOWN: server ${s.name}` : `RECOVERED: server ${s.name}`,
      body: `${s.host} (${s.nodeExporterTarget})`,
      url: `/servers/${s.id}`,
      roles: [...OPS_ROLES],
    });
    emit("server:updated", { id: s.id, status });
  }
}

// ---------------------------------------------------------------- alert rules

export function compare(value: number, comparator: string, threshold: number) {
  switch (comparator) {
    case ">":
      return value > threshold;
    case ">=":
      return value >= threshold;
    case "<":
      return value < threshold;
    case "<=":
      return value <= threshold;
    case "==":
      return value === threshold;
    case "!=":
      return value !== threshold;
    default:
      return false;
  }
}

async function currentValue(rule: AlertRule): Promise<{ breached: boolean; value: number | null } | null> {
  if (rule.kind === "monitor_down") {
    if (!rule.monitorId) return null;
    const m = await prisma.monitor.findUnique({ where: { id: rule.monitorId } });
    if (!m) return null;
    return { breached: m.status === "down", value: m.status === "down" ? 0 : 1 };
  }
  if (rule.kind === "prometheus" && rule.query && rule.threshold != null) {
    if (!prometheusConfigured()) return null;
    const r = await instantQuery(rule.query).catch(() => null);
    if (!r) return null;
    // Any series breaching counts; report the worst value.
    const values = r.map((x) => x.value).filter((v) => Number.isFinite(v));
    const breaching = values.filter((v) => compare(v, rule.comparator, rule.threshold!));
    const value = breaching.length ? breaching.sort((a, b) => b - a)[0] : (values[0] ?? null);
    return { breached: breaching.length > 0, value };
  }
  return null;
}

export async function evaluateAlertRules() {
  const rules = await prisma.alertRule.findMany({ where: { enabled: true } });
  for (const rule of rules) {
    const cur = await currentValue(rule);
    if (!cur) continue;
    const now = new Date();
    const firing = await prisma.alert.findFirst({ where: { ruleId: rule.id, status: "firing" } });

    if (!cur.breached) {
      await prisma.alertRule.update({ where: { id: rule.id }, data: { pendingSince: null, lastValue: cur.value, lastEvaluatedAt: now } });
      if (firing) {
        await prisma.alert.update({ where: { id: firing.id }, data: { status: "resolved", resolvedAt: now } });
        await recordActivity({ type: "alert.resolved", title: `Resolved: ${rule.name}`, url: "/monitoring", severity: "success" });
        emit("alert:updated", { id: firing.id });
      }
      continue;
    }

    const pendingSince = rule.pendingSince ?? now;
    await prisma.alertRule.update({ where: { id: rule.id }, data: { pendingSince, lastValue: cur.value, lastEvaluatedAt: now } });
    const held = now.getTime() - pendingSince.getTime() >= rule.forMinutes * 60_000;
    if (!held || firing) continue;

    const title = `${rule.name}${rule.kind === "prometheus" && cur.value != null ? ` (value ${round(cur.value)} ${rule.comparator} ${rule.threshold})` : ""}`;
    const alert = await prisma.alert.create({ data: { ruleId: rule.id, title, severity: rule.severity, value: cur.value } });
    await recordActivity({ type: "alert.firing", title: `Alert: ${title}`, url: "/monitoring", severity: rule.severity === "critical" ? "error" : "warning" });
    await notify({
      type: "alert.firing",
      title: `[${rule.severity.toUpperCase()}] ${title}`,
      body: rule.query ?? undefined,
      url: "/monitoring",
      roles: [...OPS_ROLES],
    });
    emit("alert:updated", { id: alert.id });
  }
}

const round = (v: number) => Math.round(v * 100) / 100;

// ---------------------------------------------------------------- housekeeping

async function housekeeping() {
  await expireStaleReleases();
  const cutoff = new Date(Date.now() - 30 * 86400_000);
  await prisma.monitorCheck.deleteMany({ where: { checkedAt: { lt: cutoff } } });
  await prisma.notification.deleteMany({ where: { readAt: { lt: new Date(Date.now() - 90 * 86400_000) } } });
}
