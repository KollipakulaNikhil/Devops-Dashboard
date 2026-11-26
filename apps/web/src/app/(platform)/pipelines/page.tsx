"use client";

import { Copy, ExternalLink, Play, RefreshCw, Workflow } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { Can } from "@/components/auth";
import { StackedDailyBars, StatTile } from "@/components/charts";
import { RunStatusBadge } from "@/components/pipeline-status";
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
import { api, type RepositoryItem, type WorkflowRunItem } from "@/lib/api";
import { useApi, useRealtime } from "@/lib/hooks";
import { duration, pct, timeAgo } from "@/lib/utils";

type Tab = "runs" | "workflows" | "analytics" | "templates";

interface Analytics {
  total: number;
  successRate: number | null;
  workflows: { name: string; repository: string; total: number; success: number; failure: number; successRate: number | null; p50DurationMs: number | null; p90DurationMs: number | null }[];
  daily: { date: string; success: number; failure: number; other: number }[];
}

interface WorkflowDef {
  id: number;
  name: string;
  path: string;
  state: string;
  htmlUrl: string;
  dispatchable: boolean;
  inputs: Record<string, { description?: string; required?: boolean; default?: string; type?: string; options?: string[] }>;
}

export default function PipelinesPage() {
  return (
    <Suspense fallback={<div className="flex justify-center py-16"><Spinner /></div>}>
      <PipelinesInner />
    </Suspense>
  );
}

function PipelinesInner() {
  const params = useSearchParams();
  const router = useRouter();
  const repositoryId = params.get("repositoryId") ?? "";
  const [tab, setTab] = useState<Tab>("runs");
  const repos = useApi<RepositoryItem[]>("/repositories");

  const setRepo = (id: string) => router.replace(id ? `/pipelines?repositoryId=${id}` : "/pipelines");

  return (
    <>
      <PageHeader
        title="CI/CD pipelines"
        description="GitHub Actions runs across Accesco repositories. Trigger, re-run and inspect jobs, steps and logs."
        actions={
          <Select value={repositoryId} onChange={(e) => setRepo(e.target.value)} aria-label="Repository" className="w-64">
            <option value="">All repositories</option>
            {repos.data?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.fullName}
              </option>
            ))}
          </Select>
        }
      />
      <div className="mb-4">
        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            { value: "runs", label: "Runs" },
            { value: "workflows", label: "Workflows" },
            { value: "analytics", label: "Analytics" },
            { value: "templates", label: "Templates" },
          ]}
        />
      </div>
      {tab === "runs" && <Runs repositoryId={repositoryId} repos={repos.data ?? []} />}
      {tab === "workflows" && (repositoryId ? <Workflows repositoryId={repositoryId} repo={repos.data?.find((r) => r.id === repositoryId)} /> : <PickRepo />)}
      {tab === "analytics" && <AnalyticsView repositoryId={repositoryId} />}
      {tab === "templates" && <Templates repositoryId={repositoryId} />}
    </>
  );
}

function PickRepo() {
  return (
    <Card>
      <Empty title="Choose a repository" icon={<Workflow className="h-6 w-6" />}>
        Pick a repository in the top-right menu to see its workflows.
      </Empty>
    </Card>
  );
}

function Runs({ repositoryId, repos }: { repositoryId: string; repos: RepositoryItem[] }) {
  const [conclusion, setConclusion] = useState("");
  const [branch, setBranch] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const qs = new URLSearchParams({ take: "100" });
  if (repositoryId) qs.set("repositoryId", repositoryId);
  if (conclusion) qs.set("conclusion", conclusion);
  if (branch) qs.set("branch", branch);
  const { data, error, loading, reload } = useApi<WorkflowRunItem[]>(`/pipelines/runs?${qs}`);
  useRealtime("pipeline:updated", () => void reload());

  async function sync() {
    setSyncing(true);
    setErr(null);
    try {
      const targets = repositoryId ? [repositoryId] : repos.map((r) => r.id);
      for (const id of targets) await api(`/pipelines/repositories/${id}/sync`, { method: "POST" });
      await reload();
    } catch (e) {
      setErr(e);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select value={conclusion} onChange={(e) => setConclusion(e.target.value)} className="w-40" aria-label="Result">
          <option value="">Any result</option>
          <option value="success">Success</option>
          <option value="failure">Failure</option>
          <option value="cancelled">Cancelled</option>
        </Select>
        <Input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="Branch (exact)" className="w-48" aria-label="Branch" />
        <Button variant="secondary" size="sm" onClick={sync} disabled={syncing}>
          <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
          {syncing ? "Syncing…" : "Sync from GitHub"}
        </Button>
        <span className="text-xs text-muted-foreground">Webhooks keep runs current; sync pulls the latest 50 per repository.</span>
      </div>
      <ErrorBanner error={error ?? err} />
      <Card>
        {loading && !data ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : !data?.length ? (
          <Empty title="No runs yet" icon={<Workflow className="h-6 w-6" />}>
            Click <b>Sync from GitHub</b> to load recent runs.
          </Empty>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Run</Th>
                <Th>Repository</Th>
                <Th>Branch</Th>
                <Th>Result</Th>
                <Th className="text-right">Duration</Th>
                <Th className="text-right">Started</Th>
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id} className="hover:bg-muted/40">
                  <Td>
                    <Link href={`/pipelines/${r.repository.id}/${r.githubId}`} className="font-medium hover:underline">
                      {r.name}
                    </Link>
                    <div className="text-xs text-muted-foreground">
                      {r.event} · {r.headSha.slice(0, 7)}
                      {r.actorLogin ? ` · ${r.actorLogin}` : ""}
                    </div>
                  </Td>
                  <Td className="text-muted-foreground">{r.repository.fullName.split("/")[1]}</Td>
                  <Td>
                    <code className="text-xs">{r.branch ?? "–"}</code>
                  </Td>
                  <Td>
                    <RunStatusBadge status={r.status} conclusion={r.conclusion} />
                  </Td>
                  <Td className="text-right tabular-nums">{duration(r.durationMs)}</Td>
                  <Td className="text-right text-muted-foreground">{timeAgo(r.startedAt)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}

function Workflows({ repositoryId, repo }: { repositoryId: string; repo?: RepositoryItem }) {
  const { data, error, loading } = useApi<WorkflowDef[]>(`/pipelines/repositories/${repositoryId}/workflows`);
  const [target, setTarget] = useState<WorkflowDef | null>(null);

  return (
    <>
      <ErrorBanner error={error} />
      <Card>
        {loading && !data ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : !data?.length ? (
          <Empty title="No workflows in this repository" icon={<Workflow className="h-6 w-6" />}>
            Add one from the Templates tab.
          </Empty>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Workflow</Th>
                <Th>File</Th>
                <Th>State</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {data.map((w) => (
                <tr key={w.id}>
                  <Td className="font-medium">{w.name}</Td>
                  <Td>
                    <code className="text-xs">{w.path}</code>
                  </Td>
                  <Td>
                    <Badge tone={w.state === "active" ? "success" : "muted"}>{w.state.replace(/_/g, " ")}</Badge>
                  </Td>
                  <Td className="text-right">
                    <div className="flex justify-end gap-2">
                      <a href={w.htmlUrl} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs hover:bg-muted">
                        <ExternalLink className="h-3.5 w-3.5" /> GitHub
                      </a>
                      <Can permission="pipelines:write">
                        <Button
                          size="sm"
                          onClick={() => setTarget(w)}
                          disabled={!w.dispatchable || w.state !== "active"}
                          title={w.dispatchable ? "Run this workflow" : "This workflow has no workflow_dispatch trigger"}
                        >
                          <Play className="h-3.5 w-3.5" /> Run
                        </Button>
                      </Can>
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {target && <DispatchDialog workflow={target} repositoryId={repositoryId} defaultRef={repo?.defaultBranch ?? "main"} onClose={() => setTarget(null)} />}
    </>
  );
}

function DispatchDialog({ workflow, repositoryId, defaultRef, onClose }: { workflow: WorkflowDef; repositoryId: string; defaultRef: string; onClose: () => void }) {
  const [ref, setRef] = useState(defaultRef);
  const [inputs, setInputs] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(workflow.inputs).map(([k, v]) => [k, v.default ?? (v.options?.[0] ?? "")])),
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [done, setDone] = useState(false);

  async function run() {
    setBusy(true);
    setErr(null);
    try {
      const clean = Object.fromEntries(Object.entries(inputs).filter(([, v]) => v !== ""));
      await api(`/pipelines/repositories/${repositoryId}/workflows/${workflow.id}/dispatch`, { method: "POST", json: { ref, inputs: clean } });
      setDone(true);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Run "${workflow.name}"`}
      footer={
        done ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={run} disabled={busy || !ref}>
              {busy ? "Starting…" : "Run workflow"}
            </Button>
          </>
        )
      }
    >
      {done ? (
        <p className="text-sm">Started. GitHub takes a few seconds to queue the run; it will appear in the Runs tab.</p>
      ) : (
        <div className="space-y-3">
          <ErrorBanner error={err} />
          <div>
            <Label htmlFor="ref">Branch or tag</Label>
            <Input id="ref" value={ref} onChange={(e) => setRef(e.target.value)} />
          </div>
          {Object.entries(workflow.inputs).map(([k, v]) => (
            <div key={k}>
              <Label htmlFor={`in-${k}`}>
                {k}
                {v.required && <span className="text-danger"> *</span>}
              </Label>
              {v.options?.length ? (
                <Select id={`in-${k}`} value={inputs[k]} onChange={(e) => setInputs({ ...inputs, [k]: e.target.value })}>
                  {v.options.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </Select>
              ) : v.type === "boolean" ? (
                <Select id={`in-${k}`} value={inputs[k] || "false"} onChange={(e) => setInputs({ ...inputs, [k]: e.target.value })}>
                  <option>false</option>
                  <option>true</option>
                </Select>
              ) : (
                <Input id={`in-${k}`} value={inputs[k]} onChange={(e) => setInputs({ ...inputs, [k]: e.target.value })} />
              )}
              {v.description && <p className="mt-1 text-xs text-muted-foreground">{v.description}</p>}
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}

function AnalyticsView({ repositoryId }: { repositoryId: string }) {
  const [days, setDays] = useState("30");
  const { data, error, loading } = useApi<Analytics>(`/pipelines/analytics?days=${days}${repositoryId ? `&repositoryId=${repositoryId}` : ""}`);
  const failing = useMemo(() => (data?.workflows ?? []).filter((w) => w.failure > 0).sort((a, b) => b.failure - a.failure).slice(0, 5), [data]);
  const allDurations = data?.workflows.map((w) => w.p50DurationMs).filter((x): x is number => x != null) ?? [];

  return (
    <>
      <div className="mb-4 flex items-center gap-2">
        <Select value={days} onChange={(e) => setDays(e.target.value)} className="w-40" aria-label="Period">
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
          <option value="90">Last 90 days</option>
        </Select>
        <span className="text-xs text-muted-foreground">Based on runs the platform has stored (sync or webhooks).</span>
      </div>
      <ErrorBanner error={error} />
      {loading && !data ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : data ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <StatTile label="Runs" value={data.total} />
            <StatTile
              label="Success rate"
              value={pct(data.successRate)}
              tone={data.successRate == null ? undefined : data.successRate >= 0.9 ? "success" : data.successRate >= 0.75 ? "warning" : "danger"}
              hint="Completed runs, excluding cancelled and skipped"
            />
            <StatTile label="Typical duration" value={allDurations.length ? duration(Math.max(...allDurations)) : "–"} hint="Slowest workflow median" />
          </div>
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Runs per day</CardTitle>
                <CardDescription>Successful and failed runs</CardDescription>
              </div>
            </CardHeader>
            <CardContent>
              {data.daily.length ? (
                <StackedDailyBars
                  data={data.daily}
                  series={[
                    { key: "success", label: "Success", color: "var(--success)" },
                    { key: "failure", label: "Failure", color: "var(--danger)" },
                  ]}
                />
              ) : (
                <p className="py-8 text-center text-sm text-muted-foreground">No runs in this period.</p>
              )}
            </CardContent>
          </Card>
          <div className="grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Workflows</CardTitle>
              </CardHeader>
              <Table>
                <thead>
                  <tr>
                    <Th>Workflow</Th>
                    <Th className="text-right">Runs</Th>
                    <Th className="text-right">Success</Th>
                    <Th className="text-right">Median</Th>
                    <Th className="text-right">p90</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.workflows.map((w) => (
                    <tr key={w.repository + w.name}>
                      <Td>
                        <div className="font-medium">{w.name}</div>
                        <div className="text-xs text-muted-foreground">{w.repository}</div>
                      </Td>
                      <Td className="text-right tabular-nums">{w.total}</Td>
                      <Td className="text-right tabular-nums">{pct(w.successRate)}</Td>
                      <Td className="text-right tabular-nums">{duration(w.p50DurationMs)}</Td>
                      <Td className="text-right tabular-nums">{duration(w.p90DurationMs)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Most failures</CardTitle>
                  <CardDescription>Where to look first</CardDescription>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {!failing.length && <p className="text-sm text-muted-foreground">No failures in this period.</p>}
                {failing.map((w) => (
                  <div key={w.repository + w.name} className="flex items-center justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{w.name}</div>
                      <div className="truncate text-xs text-muted-foreground">{w.repository}</div>
                    </div>
                    <Badge tone="danger">{w.failure} failed</Badge>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
        </div>
      ) : null}
    </>
  );
}

function Templates({ repositoryId }: { repositoryId: string }) {
  const templates = useApi<{ key: string; name: string; description: string; path: string }[]>("/pipelines/templates");
  const [key, setKey] = useState("node-ci");
  const [opts, setOpts] = useState({ nodeVersion: "22", packageManager: "npm", branches: "main" });
  const [out, setOut] = useState<{ yaml: string; path: string; githubUrl: string | null } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [copied, setCopied] = useState(false);

  async function render() {
    setErr(null);
    try {
      setOut(
        await api(`/pipelines/templates/${key}/render`, {
          method: "POST",
          json: {
            repositoryId: repositoryId || undefined,
            nodeVersion: opts.nodeVersion,
            packageManager: opts.packageManager,
            branches: opts.branches.split(",").map((b) => b.trim()).filter(Boolean),
          },
        }),
      );
    } catch (e) {
      setErr(e);
    }
  }

  async function copy() {
    if (!out) return;
    await navigator.clipboard.writeText(out.yaml);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="grid gap-6 lg:grid-cols-5">
      <Card className="lg:col-span-2">
        <CardHeader>
          <div>
            <CardTitle>Pipeline builder</CardTitle>
            <CardDescription>Generate a workflow, then commit it on GitHub. The platform only has read access to code, so a person always commits.</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-2">
            {templates.data?.map((t) => (
              <label key={t.key} className={`flex cursor-pointer gap-3 rounded-lg border p-3 ${key === t.key ? "border-primary bg-primary/5" : "hover:bg-muted/40"}`}>
                <input type="radio" name="tpl" className="mt-1" checked={key === t.key} onChange={() => setKey(t.key)} />
                <span>
                  <span className="block text-sm font-medium">{t.name}</span>
                  <span className="block text-xs text-muted-foreground">{t.description}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="node">Node version</Label>
              <Input id="node" value={opts.nodeVersion} onChange={(e) => setOpts({ ...opts, nodeVersion: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="pm">Package manager</Label>
              <Select id="pm" value={opts.packageManager} onChange={(e) => setOpts({ ...opts, packageManager: e.target.value })}>
                <option>npm</option>
                <option>pnpm</option>
                <option>yarn</option>
              </Select>
            </div>
          </div>
          <div>
            <Label htmlFor="br">Branches (comma separated)</Label>
            <Input id="br" value={opts.branches} onChange={(e) => setOpts({ ...opts, branches: e.target.value })} />
          </div>
          <ErrorBanner error={err} />
          <Button onClick={render}>Generate</Button>
          {!repositoryId && <p className="text-xs text-muted-foreground">Pick a repository at the top to get a one-click “Create on GitHub” link.</p>}
        </CardContent>
      </Card>
      <Card className="lg:col-span-3">
        <CardHeader>
          <div>
            <CardTitle>{out ? out.path : "Preview"}</CardTitle>
            <CardDescription>Review before committing.</CardDescription>
          </div>
          {out && (
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" onClick={copy}>
                <Copy className="h-3.5 w-3.5" />
                {copied ? "Copied" : "Copy"}
              </Button>
              {out.githubUrl && (
                <a href={out.githubUrl} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90">
                  <ExternalLink className="h-3.5 w-3.5" /> Create on GitHub
                </a>
              )}
            </div>
          )}
        </CardHeader>
        <CardContent>
          {out ? (
            <pre className="max-h-[560px] overflow-auto rounded-lg bg-muted p-4 text-xs leading-relaxed">{out.yaml}</pre>
          ) : (
            <p className="py-16 text-center text-sm text-muted-foreground">Choose a template and click Generate.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
