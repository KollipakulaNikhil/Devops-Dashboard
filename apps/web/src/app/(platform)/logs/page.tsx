"use client";

import { Activity, BellRing, ExternalLink, Pause, Play, Plus, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Can } from "@/components/auth";
import { LineSeriesChart, StatTile } from "@/components/charts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  Empty,
  ErrorBanner,
  Input,
  Label,
  PageHeader,
  Select,
  Spinner,
  Table,
  Tabs,
  Td,
  Th,
} from "@/components/ui";
import { api, type AlertItem, type AlertRuleItem, type MonitorItem } from "@/lib/api";
import { useApi, useRealtime } from "@/lib/hooks";
import { cn, pct, timeAgo } from "@/lib/utils";

type Tab = "logs" | "monitors" | "alerts" | "metrics";
interface Status {
  prometheus: boolean;
  loki: boolean;
  grafanaUrl: string | null;
  monitors: Record<string, number>;
  firingAlerts: number;
}

export default function LogsPage() {
  const [tab, setTab] = useState<Tab>("logs");
  const status = useApi<Status>("/monitoring/status");
  const s = status.data;

  return (
    <>
      <PageHeader
        title="Logs & monitoring"
        description="Search application logs (Loki), watch uptime, and alert on Prometheus metrics."
        actions={
          s?.grafanaUrl ? (
            <a href={s.grafanaUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg border bg-card px-3 text-sm hover:bg-muted">
              <ExternalLink className="h-4 w-4" /> Grafana
            </a>
          ) : undefined
        }
      />
      {s && (
        <div className="mb-6 grid gap-4 sm:grid-cols-4">
          <StatTile label="Monitors up" value={s.monitors.up ?? 0} tone={s.monitors.up ? "success" : undefined} />
          <StatTile label="Monitors down" value={s.monitors.down ?? 0} tone={s.monitors.down ? "danger" : undefined} />
          <StatTile label="Firing alerts" value={s.firingAlerts} tone={s.firingAlerts ? "danger" : undefined} />
          <StatTile label="Data sources" value={<span className="text-base">{[s.loki && "Loki", s.prometheus && "Prometheus"].filter(Boolean).join(" · ") || "None"}</span>} hint={!s.loki || !s.prometheus ? "Set LOKI_URL / PROMETHEUS_URL on the API" : undefined} />
        </div>
      )}
      <div className="mb-4">
        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            { value: "logs", label: "Logs" },
            { value: "monitors", label: "Uptime monitors" },
            { value: "alerts", label: s?.firingAlerts ? `Alerts (${s.firingAlerts})` : "Alerts" },
            { value: "metrics", label: "Metrics" },
          ]}
        />
      </div>
      {tab === "logs" && <Logs enabled={s?.loki ?? true} />}
      {tab === "monitors" && <Monitors onChange={() => void status.reload()} />}
      {tab === "alerts" && <Alerts prometheus={s?.prometheus ?? false} />}
      {tab === "metrics" && <Metrics enabled={s?.prometheus ?? true} />}
    </>
  );
}

// ---------------------------------------------------------------- logs

interface LogLine {
  ts: number;
  line: string;
  labels: Record<string, string>;
  level: string | null;
}
const LEVEL_TONE: Record<string, "danger" | "warning" | "info" | "muted"> = { fatal: "danger", error: "danger", warn: "warning", info: "info", debug: "muted", trace: "muted" };

function Logs({ enabled }: { enabled: boolean }) {
  const labels = useApi<{ configured: boolean; labels: Record<string, string[]>; error?: string }>("/monitoring/logs/labels");
  const [labelKey, setLabelKey] = useState("");
  const [labelValue, setLabelValue] = useState("");
  const [text, setText] = useState("");
  const [level, setLevel] = useState("");
  const [minutes, setMinutes] = useState("60");
  const [lines, setLines] = useState<LogLine[]>([]);
  const [query, setQuery] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [tail, setTail] = useState(false);
  const newest = useRef<number>(0);

  const params = useCallback(
    (since?: number) => {
      const p = new URLSearchParams({ minutes, limit: "500" });
      if (labelKey && labelValue) p.set("labels", JSON.stringify({ [labelKey]: labelValue }));
      if (text) p.set("text", text);
      if (level) p.set("level", level);
      if (since) p.set("since", String(since));
      return p.toString();
    },
    [labelKey, labelValue, text, level, minutes],
  );

  const search = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const r = await api<{ query: string; lines: LogLine[] }>(`/monitoring/logs?${params()}`);
      setLines(r.lines);
      setQuery(r.query);
      newest.current = r.lines[0]?.ts ?? Date.now();
    } catch (e) {
      setErr(e);
    } finally {
      setLoading(false);
    }
  }, [params]);

  // Live tail: poll for lines newer than the newest we have.
  useEffect(() => {
    if (!tail) return;
    const t = setInterval(async () => {
      try {
        const r = await api<{ lines: LogLine[] }>(`/monitoring/logs?${params(newest.current)}`);
        if (r.lines.length) {
          newest.current = r.lines[0].ts;
          setLines((old) => [...r.lines, ...old].slice(0, 2000));
        }
      } catch (e) {
        setErr(e);
        setTail(false);
      }
    }, 3000);
    return () => clearInterval(t);
  }, [tail, params]);

  if (!enabled) {
    return (
      <Card>
        <Empty title="Loki is not connected" icon={<Search className="h-6 w-6" />}>
          Set <code>LOKI_URL</code> on the API. <code>docker compose --profile observability up -d</code> starts Loki and Promtail, which ship Docker container logs.
        </Empty>
      </Card>
    );
  }

  const keys = Object.keys(labels.data?.labels ?? {});
  return (
    <Card>
      <CardHeader className="flex-wrap">
        <form
          className="flex flex-1 flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void search();
          }}
        >
          <div>
            <Label htmlFor="lk">Label</Label>
            <Select id="lk" value={labelKey} onChange={(e) => { setLabelKey(e.target.value); setLabelValue(""); }} className="w-36">
              <option value="">any</option>
              {keys.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </Select>
          </div>
          {labelKey && (
            <div>
              <Label htmlFor="lv">Value</Label>
              <Select id="lv" value={labelValue} onChange={(e) => setLabelValue(e.target.value)} className="w-48">
                <option value="">choose…</option>
                {labels.data?.labels[labelKey]?.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </Select>
            </div>
          )}
          <div className="min-w-48 flex-1">
            <Label htmlFor="lt">Contains</Label>
            <Input id="lt" value={text} onChange={(e) => setText(e.target.value)} placeholder="text to find" />
          </div>
          <div>
            <Label htmlFor="ll">Level</Label>
            <Select id="ll" value={level} onChange={(e) => setLevel(e.target.value)} className="w-28">
              <option value="">all</option>
              <option value="error">error</option>
              <option value="warn">warn</option>
              <option value="info">info</option>
              <option value="debug">debug</option>
            </Select>
          </div>
          <div>
            <Label htmlFor="lm">Range</Label>
            <Select id="lm" value={minutes} onChange={(e) => setMinutes(e.target.value)} className="w-32">
              <option value="15">15 min</option>
              <option value="60">1 hour</option>
              <option value="360">6 hours</option>
              <option value="1440">24 hours</option>
            </Select>
          </div>
          <Button type="submit" disabled={loading}>
            <Search className="h-4 w-4" /> Search
          </Button>
          <Button type="button" variant={tail ? "danger" : "secondary"} onClick={() => (tail ? setTail(false) : search().then(() => setTail(true)))}>
            {tail ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />} {tail ? "Stop tail" : "Live tail"}
          </Button>
        </form>
      </CardHeader>
      <CardContent>
        <ErrorBanner error={err ?? labels.data?.error} />
        {query && <p className="mb-2 font-mono text-[11px] text-muted-foreground">{query}</p>}
        {loading && !lines.length ? (
          <div className="flex justify-center py-12">
            <Spinner />
          </div>
        ) : !lines.length ? (
          <p className="py-12 text-center text-sm text-muted-foreground">{query ? "No log lines match." : "Run a search to see logs."}</p>
        ) : (
          <div className="max-h-[600px] overflow-auto rounded-lg border font-mono text-[11px]">
            {lines.map((l, i) => (
              <div key={`${l.ts}-${i}`} className={cn("flex gap-3 border-b px-3 py-1 last:border-0", (l.level === "error" || l.level === "fatal") && "bg-danger/5")}>
                <span className="shrink-0 text-muted-foreground tabular-nums">{new Date(l.ts).toLocaleTimeString()}</span>
                {l.level ? <Badge tone={LEVEL_TONE[l.level] ?? "muted"} className="h-4 shrink-0 px-1 text-[10px]">{l.level}</Badge> : <span className="w-8 shrink-0" />}
                <span className="shrink-0 text-muted-foreground">{l.labels.container ?? l.labels.service_name ?? l.labels.job ?? ""}</span>
                <span className="min-w-0 whitespace-pre-wrap break-all">{l.line}</span>
              </div>
            ))}
          </div>
        )}
        {tail && <p className="mt-2 text-xs text-muted-foreground">Live: checking for new lines every 3 seconds.</p>}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- monitors

function Monitors({ onChange }: { onChange: () => void }) {
  const { data, error, loading, reload } = useApi<MonitorItem[]>("/monitoring/monitors");
  useRealtime("monitor:updated", () => void reload());
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<MonitorItem | null>(null);

  async function remove(m: MonitorItem) {
    await api(`/monitoring/monitors/${m.id}`, { method: "DELETE" });
    void reload();
    onChange();
  }

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Can permission="monitoring:write">
          <Button onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" /> Add monitor
          </Button>
        </Can>
      </div>
      <ErrorBanner error={error} />
      <Card>
        {loading && !data ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : !data?.length ? (
          <Empty title="No uptime monitors" icon={<Activity className="h-6 w-6" />}>
            Add an HTTP check for each app's health endpoint. Two failures in a row mark it down and notify DevOps.
          </Empty>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Monitor</Th>
                <Th>Status</Th>
                <Th className="text-right">Uptime 24h</Th>
                <Th className="text-right">Avg latency</Th>
                <Th className="text-right">Checked</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {data.map((m) => (
                <tr key={m.id} className="hover:bg-muted/40">
                  <Td>
                    <button onClick={() => setSelected(m)} className="font-medium hover:underline">
                      {m.name}
                    </button>
                    <div className="max-w-md truncate text-xs text-muted-foreground">
                      {m.method} {m.url} · every {m.intervalSec}s
                    </div>
                  </Td>
                  <Td>
                    {!m.enabled ? <Badge>paused</Badge> : <Badge tone={m.status === "up" ? "success" : m.status === "down" ? "danger" : "muted"}>{m.status}</Badge>}
                  </Td>
                  <Td className="text-right tabular-nums">{pct(m.uptime24h, 2)}</Td>
                  <Td className="text-right tabular-nums">{m.avgLatencyMs == null ? "–" : `${Math.round(m.avgLatencyMs)} ms`}</Td>
                  <Td className="text-right text-muted-foreground">{timeAgo(m.lastCheckedAt)}</Td>
                  <Td className="text-right">
                    <Can permission="monitoring:write">
                      <button onClick={() => remove(m)} className="rounded p-1 text-muted-foreground hover:bg-muted" aria-label={`Delete ${m.name}`}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </Can>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {adding && <MonitorForm onClose={() => setAdding(false)} onSaved={() => { void reload(); onChange(); }} />}
      {selected && <MonitorHistory monitor={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

function MonitorForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: "", url: "https://", expectedStatus: "200", intervalSec: "60", method: "GET" });
  const [err, setErr] = useState<unknown>(null);
  async function save() {
    try {
      await api("/monitoring/monitors", {
        method: "POST",
        json: { name: f.name, url: f.url, method: f.method, expectedStatus: Number(f.expectedStatus), intervalSec: Number(f.intervalSec) },
      });
      onSaved();
      onClose();
    } catch (e) {
      setErr(e);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add uptime monitor"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!f.name || f.url.length < 10}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={err} />
        <div>
          <Label htmlFor="mn">Name</Label>
          <Input id="mn" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Website (production)" />
        </div>
        <div>
          <Label htmlFor="mu">URL</Label>
          <Input id="mu" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <Label htmlFor="mm">Method</Label>
            <Select id="mm" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>
              <option>GET</option>
              <option>HEAD</option>
            </Select>
          </div>
          <div>
            <Label htmlFor="ms">Expected status</Label>
            <Input id="ms" value={f.expectedStatus} onChange={(e) => setF({ ...f, expectedStatus: e.target.value })} inputMode="numeric" />
          </div>
          <div>
            <Label htmlFor="mi">Every</Label>
            <Select id="mi" value={f.intervalSec} onChange={(e) => setF({ ...f, intervalSec: e.target.value })}>
              <option value="30">30 s</option>
              <option value="60">1 min</option>
              <option value="300">5 min</option>
            </Select>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

function MonitorHistory({ monitor, onClose }: { monitor: MonitorItem; onClose: () => void }) {
  const { data, loading } = useApi<{ checkedAt: string; ok: boolean; latencyMs: number | null; error: string | null; status: number | null }[]>(`/monitoring/monitors/${monitor.id}/checks?hours=24`);
  const failures = data?.filter((c) => !c.ok).slice(-5).reverse() ?? [];
  return (
    <Dialog open onClose={onClose} title={`${monitor.name}: last 24 hours`} footer={<Button onClick={onClose}>Close</Button>}>
      {loading ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : (
        <>
          <div className="mb-1 text-xs text-muted-foreground">Response time</div>
          <LineSeriesChart
            data={(data ?? []).map((c) => ({ t: new Date(c.checkedAt).getTime(), latency: c.ok ? c.latencyMs : null }))}
            series={[{ key: "latency", label: "Latency", color: "var(--chart-3)" }]}
            yFormat={(v) => `${Math.round(v)} ms`}
            height={160}
          />
          <div className="mt-4 text-sm font-medium">Recent failures</div>
          {!failures.length ? (
            <p className="text-sm text-muted-foreground">None in the last 24 hours.</p>
          ) : (
            <ul className="mt-1 space-y-1 text-sm">
              {failures.map((c) => (
                <li key={c.checkedAt}>
                  <span className="text-muted-foreground">{new Date(c.checkedAt).toLocaleTimeString()}</span> {c.error}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------- alerts

const PRESETS = [
  { name: "CPU above 90%", query: '100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])))', comparator: ">", threshold: 90 },
  { name: "Memory above 90%", query: "100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)", comparator: ">", threshold: 90 },
  { name: "Disk above 85%", query: '100 * (1 - node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"})', comparator: ">", threshold: 85 },
  { name: "Target down", query: "up", comparator: "==", threshold: 0 },
];

function Alerts({ prometheus }: { prometheus: boolean }) {
  const alerts = useApi<AlertItem[]>("/monitoring/alerts");
  const rules = useApi<AlertRuleItem[]>("/monitoring/alert-rules");
  const monitors = useApi<MonitorItem[]>("/monitoring/monitors");
  useRealtime("alert:updated", () => void alerts.reload());
  const [adding, setAdding] = useState(false);

  async function toggle(r: AlertRuleItem) {
    await api(`/monitoring/alert-rules/${r.id}`, { method: "PATCH", json: { enabled: !r.enabled } });
    void rules.reload();
  }
  async function remove(r: AlertRuleItem) {
    await api(`/monitoring/alert-rules/${r.id}`, { method: "DELETE" });
    void rules.reload();
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Alerts</CardTitle>
            <CardDescription>Firing and recently resolved</CardDescription>
          </div>
        </CardHeader>
        {!alerts.data?.length ? (
          <Empty title="No alerts" icon={<BellRing className="h-6 w-6" />} />
        ) : (
          <div className="divide-y">
            {alerts.data.map((a) => (
              <div key={a.id} className="flex items-start justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium">{a.title}</div>
                  <div className="text-xs text-muted-foreground">
                    started {timeAgo(a.startedAt)}
                    {a.resolvedAt ? ` · resolved ${timeAgo(a.resolvedAt)}` : ""}
                  </div>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Badge tone={a.severity === "critical" ? "danger" : a.severity === "warning" ? "warning" : "info"}>{a.severity}</Badge>
                  <Badge tone={a.status === "firing" ? "danger" : "success"}>{a.status}</Badge>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Alert rules</CardTitle>
            <CardDescription>Evaluated every minute. Firing alerts notify DevOps and admins.</CardDescription>
          </div>
          <Can permission="monitoring:write">
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus className="h-3.5 w-3.5" /> Add rule
            </Button>
          </Can>
        </CardHeader>
        {!rules.data?.length ? (
          <Empty title="No rules yet">Add rules for CPU, memory, disk or a down monitor.</Empty>
        ) : (
          <div className="divide-y">
            {rules.data.map((r) => (
              <div key={r.id} className="flex items-start justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium">{r.name}</div>
                  <div className="truncate font-mono text-[11px] text-muted-foreground">
                    {r.kind === "prometheus" ? `${r.query} ${r.comparator} ${r.threshold}` : `monitor down`} · for {r.forMinutes}m
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {r.lastEvaluatedAt ? `last value ${r.lastValue ?? "–"} · ${timeAgo(r.lastEvaluatedAt)}` : "not evaluated yet"}
                    {r.pendingSince && <span className="text-warning"> · pending since {timeAgo(r.pendingSince)}</span>}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Badge tone={r.severity === "critical" ? "danger" : r.severity === "warning" ? "warning" : "info"}>{r.severity}</Badge>
                  <Can permission="monitoring:write">
                    <Button variant="ghost" size="sm" onClick={() => toggle(r)}>
                      {r.enabled ? "Pause" : "Enable"}
                    </Button>
                    <button onClick={() => remove(r)} className="rounded p-1 text-muted-foreground hover:bg-muted" aria-label={`Delete ${r.name}`}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </Can>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
      {adding && <RuleForm prometheus={prometheus} monitors={monitors.data ?? []} onClose={() => setAdding(false)} onSaved={() => void rules.reload()} />}
    </div>
  );
}

function RuleForm({ prometheus, monitors, onClose, onSaved }: { prometheus: boolean; monitors: MonitorItem[]; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<"prometheus" | "monitor_down">(prometheus ? "prometheus" : "monitor_down");
  const [f, setF] = useState({ name: "", query: "", comparator: ">", threshold: "", forMinutes: "5", severity: "warning", monitorId: "" });
  const [err, setErr] = useState<unknown>(null);
  async function save() {
    try {
      await api("/monitoring/alert-rules", {
        method: "POST",
        json: {
          name: f.name,
          kind,
          severity: f.severity,
          forMinutes: Number(f.forMinutes),
          ...(kind === "prometheus" ? { query: f.query, comparator: f.comparator, threshold: Number(f.threshold) } : { monitorId: f.monitorId }),
        },
      });
      onSaved();
      onClose();
    } catch (e) {
      setErr(e);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add alert rule"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!f.name}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={err} />
        <div>
          <Label htmlFor="rk">Type</Label>
          <Select id="rk" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="prometheus" disabled={!prometheus}>
              Prometheus metric{!prometheus ? " (not configured)" : ""}
            </option>
            <option value="monitor_down">Uptime monitor down</option>
          </Select>
        </div>
        {kind === "prometheus" && (
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                className="rounded-md border px-2 py-1 text-xs hover:bg-muted"
                onClick={() => setF({ ...f, name: p.name, query: p.query, comparator: p.comparator, threshold: String(p.threshold) })}
              >
                {p.name}
              </button>
            ))}
          </div>
        )}
        <div>
          <Label htmlFor="rn">Name</Label>
          <Input id="rn" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
        {kind === "prometheus" ? (
          <>
            <div>
              <Label htmlFor="rq">PromQL</Label>
              <Input id="rq" className="font-mono text-xs" value={f.query} onChange={(e) => setF({ ...f, query: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="rc">Fires when value is</Label>
                <Select id="rc" value={f.comparator} onChange={(e) => setF({ ...f, comparator: e.target.value })}>
                  {[">", ">=", "<", "<=", "==", "!="].map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="rt">Threshold</Label>
                <Input id="rt" value={f.threshold} onChange={(e) => setF({ ...f, threshold: e.target.value })} inputMode="decimal" />
              </div>
            </div>
          </>
        ) : (
          <div>
            <Label htmlFor="rm">Monitor</Label>
            <Select id="rm" value={f.monitorId} onChange={(e) => setF({ ...f, monitorId: e.target.value })}>
              <option value="">Choose…</option>
              {monitors.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="rf">For (minutes)</Label>
            <Input id="rf" value={f.forMinutes} onChange={(e) => setF({ ...f, forMinutes: e.target.value })} inputMode="numeric" />
          </div>
          <div>
            <Label htmlFor="rs">Severity</Label>
            <Select id="rs" value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}>
              <option value="info">info</option>
              <option value="warning">warning</option>
              <option value="critical">critical</option>
            </Select>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- metrics explorer

function Metrics({ enabled }: { enabled: boolean }) {
  const [q, setQ] = useState('100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])))');
  const [minutes, setMinutes] = useState("60");
  const [result, setResult] = useState<{ metric: Record<string, string>; values: { t: number; v: number }[] }[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);

  async function run() {
    setLoading(true);
    setErr(null);
    try {
      setResult(await api(`/monitoring/metrics?query=${encodeURIComponent(q)}&minutes=${minutes}`));
    } catch (e) {
      setErr(e);
    } finally {
      setLoading(false);
    }
  }

  if (!enabled) {
    return (
      <Card>
        <Empty title="Prometheus is not connected">Set PROMETHEUS_URL on the API.</Empty>
      </Card>
    );
  }

  // One chart per series up to 8; the categorical palette is never cycled.
  const COLORS = ["var(--chart-3)", "var(--chart-4)", "var(--chart-1)", "var(--chart-2)"];
  const series = (result ?? []).slice(0, 4);
  const times = [...new Set(series.flatMap((s) => s.values.map((v) => v.t)))].sort((a, b) => a - b);
  const data = times.map((t) => Object.fromEntries([["t", t], ...series.map((s, i) => [`s${i}`, s.values.find((v) => v.t === t)?.v ?? null])]));
  const label = (m: Record<string, string>) => m.instance ?? m.name ?? m.job ?? (Object.entries(m).map(([k, v]) => `${k}=${v}`).join(",") || "value");

  return (
    <Card>
      <CardHeader className="flex-wrap">
        <form
          className="flex flex-1 flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <div className="min-w-72 flex-1">
            <Label htmlFor="pq">PromQL</Label>
            <Input id="pq" className="font-mono text-xs" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Select value={minutes} onChange={(e) => setMinutes(e.target.value)} className="w-32" aria-label="Range">
            <option value="60">1 hour</option>
            <option value="360">6 hours</option>
            <option value="1440">24 hours</option>
          </Select>
          <Button type="submit" disabled={loading}>
            Run
          </Button>
        </form>
      </CardHeader>
      <CardContent>
        <ErrorBanner error={err} />
        {loading ? (
          <div className="flex justify-center py-12">
            <Spinner />
          </div>
        ) : result ? (
          result.length ? (
            <>
              <LineSeriesChart data={data} series={series.map((s, i) => ({ key: `s${i}`, label: label(s.metric), color: COLORS[i] }))} height={280} />
              {result.length > 4 && <p className="mt-2 text-xs text-muted-foreground">Showing 4 of {result.length} series. Aggregate the query (e.g. <code>topk(4, …)</code>) to choose which.</p>}
            </>
          ) : (
            <p className="py-12 text-center text-sm text-muted-foreground">No data for this query.</p>
          )
        ) : (
          <p className="py-12 text-center text-sm text-muted-foreground">Run a query.</p>
        )}
      </CardContent>
    </Card>
  );
}
