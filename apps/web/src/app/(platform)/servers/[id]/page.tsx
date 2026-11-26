"use client";

import { ArrowLeft, KeyRound, Pencil, RefreshCcw, ScrollText, TerminalSquare, Trash2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Can } from "@/components/auth";
import { LineSeriesChart, StatTile } from "@/components/charts";
import { ServerForm, StatusBadge, formatBytes, formatUptime } from "@/components/servers";
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Dialog, ErrorBanner, PageHeader, Select, Spinner, Table, Td, Th } from "@/components/ui";
import { api, type NodeMetrics, type ServerItem } from "@/lib/api";
import { useApi } from "@/lib/hooks";

interface ServerDetail extends ServerItem {
  containers: { name: string; cpu: number | null; memory: number | null }[];
  prometheus: boolean;
  ssh: boolean;
  environments: { id: string; name: string; project: { key: string; name: string } }[];
}
type Point = { t: number; v: number };
type History = Record<"cpu" | "memory" | "disk" | "netIn" | "netOut", Point[]>;

interface SshResult {
  code: number;
  output: string;
  parsed: Record<string, string>[] | null;
  pinnedHostKey?: string;
}

const tone = (v: number | null | undefined) => (v == null ? undefined : v >= 90 ? "danger" : v >= 75 ? "warning" : "success");

export default function ServerPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data: s, error, loading, reload } = useApi<ServerDetail>(`/servers/${id}`);
  const [minutes, setMinutes] = useState("360");
  const history = useApi<History>(s?.prometheus && s.nodeExporterTarget ? `/servers/${id}/history?minutes=${minutes}` : null);
  const [editing, setEditing] = useState(false);
  const [ssh, setSsh] = useState<{ title: string; result: SshResult | null; error: unknown; loading: boolean } | null>(null);
  const [confirmRestart, setConfirmRestart] = useState<string | null>(null);

  async function run(op: string, target?: string, title = op) {
    setSsh({ title, result: null, error: null, loading: true });
    try {
      const result = await api<SshResult>(`/servers/${id}/ssh/${op}`, { method: "POST", json: { target, tail: op === "logs" ? 500 : undefined } });
      setSsh({ title, result, error: null, loading: false });
      if (result.pinnedHostKey) void reload();
    } catch (e) {
      setSsh({ title, result: null, error: e, loading: false });
    }
  }

  async function remove() {
    await api(`/servers/${id}`, { method: "DELETE" });
    router.replace("/servers");
  }

  if (loading && !s) {
    return (
      <div className="flex justify-center py-24">
        <Spinner />
      </div>
    );
  }
  if (!s) return <ErrorBanner error={error ?? "Server not found"} />;
  const m: NodeMetrics | null = s.metrics;
  const span = Number(minutes);
  const xFormat = (v: number | string) =>
    new Date(v).toLocaleString(undefined, span > 1440 ? { month: "short", day: "numeric" } : { hour: "2-digit", minute: "2-digit" });

  const series = (key: keyof History) => history.data?.[key].map((p) => ({ t: p.t, v: p.v })) ?? [];
  const net = history.data ? history.data.netIn.map((p, i) => ({ t: p.t, in: p.v, out: history.data!.netOut[i]?.v ?? null })) : [];

  return (
    <>
      <Link href="/servers" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Servers
      </Link>
      <PageHeader
        title={s.name}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <StatusBadge status={s.status} />
            <span>{s.host}</span>
            {s.environment && <Badge>{s.environment}</Badge>}
            {s.hostKeySha256 ? (
              <span className="inline-flex items-center gap-1 text-xs" title={`SHA256:${s.hostKeySha256}`}>
                <KeyRound className="h-3 w-3" /> host key pinned
              </span>
            ) : (
              <span className="text-xs">host key pinned on first SSH connection</span>
            )}
          </span>
        }
        actions={
          <Can permission="servers:write">
            <Button variant="secondary" onClick={() => setEditing(true)}>
              <Pencil className="h-4 w-4" /> Edit
            </Button>
            {s.hostKeySha256 && (
              <Button variant="ghost" onClick={() => api(`/servers/${id}/reset-host-key`, { method: "POST" }).then(() => reload())} title="Use after rebuilding the server">
                Reset host key
              </Button>
            )}
            <Button variant="ghost" onClick={remove} aria-label="Delete server">
              <Trash2 className="h-4 w-4" />
            </Button>
          </Can>
        }
      />

      {!s.prometheus || !s.nodeExporterTarget ? (
        <p className="mb-4 rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          {!s.prometheus ? "Prometheus is not configured on the API (PROMETHEUS_URL)." : "Set a node-exporter target to see metrics."}
        </p>
      ) : (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <StatTile label="CPU" value={m?.cpu == null ? "–" : `${m.cpu.toFixed(0)}%`} tone={tone(m?.cpu)} />
            <StatTile label="Memory" value={m?.memory == null ? "–" : `${m.memory.toFixed(0)}%`} tone={tone(m?.memory)} />
            <StatTile label="Disk /" value={m?.disk == null ? "–" : `${m.disk.toFixed(0)}%`} tone={tone(m?.disk)} />
            <StatTile label="Load (1m)" value={m?.load1 == null ? "–" : m.load1.toFixed(2)} />
            <StatTile label="Network in" value={`${formatBytes(m?.netIn ?? null)}/s`} />
            <StatTile label="Uptime" value={formatUptime(m?.uptime ?? null)} />
          </div>
          <Card className="mb-6">
            <CardHeader>
              <div>
                <CardTitle>History</CardTitle>
                <CardDescription>Percent of capacity</CardDescription>
              </div>
              <Select value={minutes} onChange={(e) => setMinutes(e.target.value)} className="w-36" aria-label="Range">
                <option value="60">Last hour</option>
                <option value="360">Last 6 hours</option>
                <option value="1440">Last 24 hours</option>
                <option value="10080">Last 7 days</option>
              </Select>
            </CardHeader>
            <CardContent>
              <ErrorBanner error={history.error} />
              {history.loading && !history.data ? (
                <div className="flex justify-center py-12">
                  <Spinner />
                </div>
              ) : (
                <div className="grid gap-6 lg:grid-cols-2">
                  {(
                    [
                      ["cpu", "CPU"],
                      ["memory", "Memory"],
                      ["disk", "Disk /"],
                    ] as const
                  ).map(([k, label]) => (
                    <div key={k}>
                      <div className="mb-2 text-xs font-medium text-muted-foreground">{label}</div>
                      <LineSeriesChart
                        data={series(k)}
                        series={[{ key: "v", label, color: "var(--chart-3)" }]}
                        yFormat={(v) => `${Math.round(v)}%`}
                        yDomain={[0, 100]}
                        xFormat={xFormat}
                        height={160}
                      />
                    </div>
                  ))}
                  <div>
                    <div className="mb-2 text-xs font-medium text-muted-foreground">Network (bytes/s)</div>
                    <LineSeriesChart
                      data={net}
                      series={[
                        { key: "in", label: "In", color: "var(--chart-3)" },
                        { key: "out", label: "Out", color: "var(--chart-4)" },
                      ]}
                      yFormat={(v) => formatBytes(v)}
                      xFormat={xFormat}
                      height={160}
                    />
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Containers</CardTitle>
              <CardDescription>{s.cadvisorTarget ? "From cAdvisor" : "Set a cAdvisor target, or list them over SSH"}</CardDescription>
            </div>
            <Can permission="servers:operate">
              <Button variant="secondary" size="sm" onClick={() => run("containers", undefined, "docker ps")} disabled={!s.ssh || !s.sshUser}>
                <TerminalSquare className="h-3.5 w-3.5" /> List over SSH
              </Button>
            </Can>
          </CardHeader>
          {s.containers.length ? (
            <Table>
              <thead>
                <tr>
                  <Th>Container</Th>
                  <Th className="text-right">CPU</Th>
                  <Th className="text-right">Memory</Th>
                  <Th className="text-right">Actions</Th>
                </tr>
              </thead>
              <tbody>
                {s.containers.map((c) => (
                  <tr key={c.name}>
                    <Td className="font-mono text-xs">{c.name}</Td>
                    <Td className="text-right tabular-nums">{c.cpu == null ? "–" : `${c.cpu.toFixed(1)}%`}</Td>
                    <Td className="text-right tabular-nums">{formatBytes(c.memory)}</Td>
                    <Td className="text-right">
                      <ContainerActions name={c.name} enabled={s.ssh && Boolean(s.sshUser)} onLogs={() => run("logs", c.name, `logs: ${c.name}`)} onRestart={() => setConfirmRestart(c.name)} />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <CardContent>
              <p className="text-sm text-muted-foreground">No container metrics.</p>
            </CardContent>
          )}
        </Card>
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Applications</CardTitle>
              <CardDescription>Projects deployed here</CardDescription>
            </div>
            <Can permission="servers:operate">
              <Button variant="secondary" size="sm" onClick={() => run("system", undefined, "uptime / df / free")} disabled={!s.ssh || !s.sshUser}>
                <TerminalSquare className="h-3.5 w-3.5" /> System info
              </Button>
            </Can>
          </CardHeader>
          <CardContent className="space-y-2">
            {!s.apps.length && <p className="text-sm text-muted-foreground">None linked. Edit the server to add them.</p>}
            {s.apps.map((a) => (
              <div key={a.projectId} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
                <div>
                  <Link href={`/projects/${a.project.key}`} className="text-sm font-medium hover:underline">
                    {a.project.name}
                  </Link>
                  <div className="font-mono text-xs text-muted-foreground">{a.containerName ?? "no container set"}</div>
                </div>
                {a.containerName && (
                  <ContainerActions name={a.containerName} enabled={s.ssh && Boolean(s.sshUser)} onLogs={() => run("logs", a.containerName!, `logs: ${a.containerName}`)} onRestart={() => setConfirmRestart(a.containerName)} />
                )}
              </div>
            ))}
            {!s.ssh && <p className="pt-2 text-xs text-muted-foreground">SSH operations need SSH_PRIVATE_KEY_PATH on the API server.</p>}
          </CardContent>
        </Card>
      </div>

      {confirmRestart && (
        <Dialog
          open
          onClose={() => setConfirmRestart(null)}
          title={`Restart ${confirmRestart}?`}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirmRestart(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  const c = confirmRestart;
                  setConfirmRestart(null);
                  void run("restart", c, `restart: ${c}`);
                }}
              >
                Restart
              </Button>
            </>
          }
        >
          <p className="text-sm">
            Runs <code>docker restart {confirmRestart}</code> on {s.name}. The container is briefly unavailable. This is recorded in the audit log.
          </p>
          {s.environment === "production" && <p className="mt-2 text-sm text-warning">This is a production server. For releases, prefer Deployments → Restart, which goes through approval.</p>}
        </Dialog>
      )}

      {ssh && (
        <Dialog open onClose={() => setSsh(null)} title={ssh.title} footer={<Button onClick={() => setSsh(null)}>Close</Button>}>
          {ssh.loading ? (
            <div className="flex justify-center py-8">
              <Spinner />
            </div>
          ) : ssh.error ? (
            <ErrorBanner error={ssh.error} />
          ) : ssh.result ? (
            <>
              {ssh.result.pinnedHostKey && <p className="mb-2 text-xs text-muted-foreground">First connection: pinned host key SHA256:{ssh.result.pinnedHostKey}</p>}
              {ssh.result.parsed?.length ? (
                <div className="max-h-[50vh] overflow-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-muted-foreground">
                        <th className="py-1 pr-3">Name</th>
                        <th className="py-1 pr-3">Image</th>
                        <th className="py-1">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ssh.result.parsed.map((c, i) => (
                        <tr key={i} className="border-t">
                          <td className="py-1 pr-3 font-mono">{c.Names ?? c.Name}</td>
                          <td className="py-1 pr-3 font-mono">{c.Image ?? `${c.CPUPerc ?? ""} ${c.MemUsage ?? ""}`}</td>
                          <td className="py-1">{c.Status ?? c.MemPerc}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <pre className="max-h-[55vh] overflow-auto rounded-lg bg-[oklch(0.18_0.01_260)] p-3 font-mono text-[11px] leading-relaxed text-[oklch(0.9_0_0)]">
                  {ssh.result.output || "(no output)"}
                </pre>
              )}
              <p className="mt-2 text-xs text-muted-foreground">Exit code {ssh.result.code}</p>
            </>
          ) : null}
        </Dialog>
      )}
      {editing && <ServerForm server={s} onClose={() => setEditing(false)} onSaved={() => void reload()} />}
    </>
  );
}

function ContainerActions({ name, enabled, onLogs, onRestart }: { name: string; enabled: boolean; onLogs: () => void; onRestart: () => void }) {
  return (
    <Can permission="servers:operate">
      <div className="inline-flex gap-1">
        <Button variant="ghost" size="sm" onClick={onLogs} disabled={!enabled} aria-label={`Logs for ${name}`}>
          <ScrollText className="h-3.5 w-3.5" /> Logs
        </Button>
        <Button variant="ghost" size="sm" onClick={onRestart} disabled={!enabled} aria-label={`Restart ${name}`}>
          <RefreshCcw className="h-3.5 w-3.5" /> Restart
        </Button>
      </div>
    </Can>
  );
}
