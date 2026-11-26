import { config } from "../config.js";
import { HttpError } from "../lib/http.js";

// ---------------------------------------------------------------- Prometheus

interface PromVector {
  metric: Record<string, string>;
  value: [number, string];
}
interface PromMatrix {
  metric: Record<string, string>;
  values: [number, string][];
}

export const prometheusConfigured = () => Boolean(config.PROMETHEUS_URL);
export const lokiConfigured = () => Boolean(config.LOKI_URL);

async function prom<T>(path: string, params: Record<string, string>): Promise<T> {
  if (!config.PROMETHEUS_URL) throw new HttpError(503, "Prometheus is not configured. Set PROMETHEUS_URL (see the observability compose profile).");
  const url = new URL(path, config.PROMETHEUS_URL.replace(/\/?$/, "/"));
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch((e: Error) => {
    throw new HttpError(502, `Prometheus unreachable: ${e.message}`);
  });
  const body = (await res.json().catch(() => null)) as { status: string; data: { result: T }; error?: string } | null;
  if (!res.ok || body?.status !== "success") throw new HttpError(502, `Prometheus: ${body?.error ?? res.statusText}`);
  return body.data.result;
}

export async function instantQuery(query: string) {
  const r = await prom<PromVector[]>("api/v1/query", { query });
  return r.map((x) => ({ metric: x.metric, value: Number(x.value[1]) }));
}

export async function rangeQuery(query: string, minutes: number, stepSec?: number) {
  const end = Math.floor(Date.now() / 1000);
  const start = end - minutes * 60;
  const step = stepSec ?? Math.max(15, Math.ceil((minutes * 60) / 240));
  const r = await prom<PromMatrix[]>("api/v1/query_range", { query, start: String(start), end: String(end), step: String(step) });
  return r.map((x) => ({ metric: x.metric, values: x.values.map(([t, v]) => ({ t: t * 1000, v: Number(v) })) }));
}

/** Instance label values are user-provided; escape them for PromQL string literals. */
export const promStr = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** Node-exporter queries for one instance. */
export function nodeQueries(instance: string) {
  const i = `instance=${promStr(instance)}`;
  return {
    up: `up{${i}}`,
    cpu: `100 * (1 - avg(rate(node_cpu_seconds_total{${i},mode="idle"}[5m])))`,
    memory: `100 * (1 - node_memory_MemAvailable_bytes{${i}} / node_memory_MemTotal_bytes{${i}})`,
    disk: `100 * (1 - node_filesystem_avail_bytes{${i},mountpoint="/",fstype!~"tmpfs|overlay"} / node_filesystem_size_bytes{${i},mountpoint="/",fstype!~"tmpfs|overlay"})`,
    netIn: `sum(rate(node_network_receive_bytes_total{${i},device!~"lo|veth.*|docker.*|br-.*"}[5m]))`,
    netOut: `sum(rate(node_network_transmit_bytes_total{${i},device!~"lo|veth.*|docker.*|br-.*"}[5m]))`,
    uptime: `node_time_seconds{${i}} - node_boot_time_seconds{${i}}`,
    load1: `node_load1{${i}}`,
  };
}

export function containerQueries(instance: string) {
  const i = `instance=${promStr(instance)},name!=""`;
  return {
    cpu: `sum by (name) (rate(container_cpu_usage_seconds_total{${i}}[5m])) * 100`,
    memory: `sum by (name) (container_memory_working_set_bytes{${i}})`,
  };
}

export async function nodeSnapshot(instance: string) {
  const q = nodeQueries(instance);
  const entries = await Promise.all(
    Object.entries(q).map(async ([k, query]) => {
      const r = await instantQuery(query).catch(() => []);
      return [k, r[0]?.value ?? null] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<keyof typeof q, number | null>;
}

// ---------------------------------------------------------------- Loki

export interface LogLine {
  ts: number;
  line: string;
  labels: Record<string, string>;
  level: string | null;
}

/** Build a LogQL query from safe parts: label equality matchers, optional text filter and level. */
export function buildLogQuery(input: { labels: Record<string, string>; text?: string; level?: string }) {
  const sel = Object.entries(input.labels)
    .filter(([k, v]) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k) && v)
    .map(([k, v]) => `${k}=${promStr(v)}`);
  if (!sel.length) sel.push(`job=~".+"`);
  let q = `{${sel.join(",")}}`;
  if (input.text) q += ` |= ${promStr(input.text)}`;
  if (input.level) q += ` |~ ${promStr(`(?i)\\b(level=)?"?${input.level}"?\\b`)}`;
  return q;
}

const LEVEL = /\b(?:level[=:]"?)?(fatal|panic|error|err|warn(?:ing)?|info|debug|trace)\b/i;

function normalizeLevel(line: string): string | null {
  const m = line.match(LEVEL);
  if (!m) return null;
  const l = m[1].toLowerCase();
  return l === "err" ? "error" : l.startsWith("warn") ? "warn" : l === "panic" ? "fatal" : l;
}

export async function queryLogs(query: string, opts: { minutes?: number; start?: number; limit?: number; direction?: "backward" | "forward" }) {
  if (!config.LOKI_URL) throw new HttpError(503, "Loki is not configured. Set LOKI_URL (see the observability compose profile).");
  const url = new URL("loki/api/v1/query_range", config.LOKI_URL.replace(/\/?$/, "/"));
  const endNs = BigInt(Date.now()) * 1_000_000n;
  const startNs = opts.start ? BigInt(opts.start) * 1_000_000n + 1n : endNs - BigInt((opts.minutes ?? 60) * 60) * 1_000_000_000n;
  url.searchParams.set("query", query);
  url.searchParams.set("start", startNs.toString());
  url.searchParams.set("end", endNs.toString());
  url.searchParams.set("limit", String(Math.min(opts.limit ?? 500, 5000)));
  url.searchParams.set("direction", opts.direction ?? "backward");
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) }).catch((e: Error) => {
    throw new HttpError(502, `Loki unreachable: ${e.message}`);
  });
  if (!res.ok) throw new HttpError(res.status === 400 ? 400 : 502, `Loki: ${(await res.text()).slice(0, 300)}`);
  const body = (await res.json()) as { data: { result: { stream: Record<string, string>; values: [string, string][] }[] } };
  const lines: LogLine[] = [];
  for (const s of body.data.result) {
    for (const [ns, line] of s.values) lines.push({ ts: Number(BigInt(ns) / 1_000_000n), line, labels: s.stream, level: s.stream.level ?? normalizeLevel(line) });
  }
  lines.sort((a, b) => b.ts - a.ts);
  return lines;
}

export async function logLabels() {
  if (!config.LOKI_URL) return { configured: false, labels: {} as Record<string, string[]> };
  const base = config.LOKI_URL.replace(/\/?$/, "/");
  const get = async (p: string) => {
    const r = await fetch(new URL(p, base), { signal: AbortSignal.timeout(5_000) });
    return ((await r.json()) as { data?: string[] }).data ?? [];
  };
  try {
    const names = (await get("loki/api/v1/labels")).filter((n) => !n.startsWith("__")).slice(0, 15);
    const labels: Record<string, string[]> = {};
    for (const n of names) labels[n] = (await get(`loki/api/v1/label/${encodeURIComponent(n)}/values`)).slice(0, 200);
    return { configured: true, labels };
  } catch {
    return { configured: true, labels: {}, error: "Loki unreachable" };
  }
}
