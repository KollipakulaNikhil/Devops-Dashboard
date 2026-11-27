"use client";

import { Download, EyeOff, RotateCcw, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Can, useAuth } from "@/components/auth";
import { CheckReportList } from "@/components/check-reports";
import { StackedDailyBars, StatTile } from "@/components/charts";
import { SeverityBadge } from "@/components/status";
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
  Textarea,
  Th,
} from "@/components/ui";
import { api, type RepositoryItem, type SecurityPolicy, type Severity, type VulnerabilityItem } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { timeAgo } from "@/lib/utils";

type Tab = "overview" | "register" | "pulls" | "policies" | "access";
const SEVS: Severity[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"] as Severity[];

interface Overview {
  open: Record<string, number>;
  byCategory: Record<string, number>;
  byRepo: ({ repositoryId: string; fullName: string; total: number } & Record<string, number | string>)[];
  trend: { week: string; opened: number; fixed: number }[];
  openPrFindings: Record<string, number>;
  coverage: { scannedRepositories: number; repositories: number };
}

type Vuln = VulnerabilityItem & { repository: { id: string; fullName: string; htmlUrl: string; defaultBranch: string } };

export default function SecurityPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>("overview");
  return (
    <>
      <PageHeader
        title="Security"
        description="Problems on default branches and in open pull requests, the policy that blocks merges, and who has access. Scans come from the Accesco PR checks workflow."
      />
      <div className="mb-4">
        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            { value: "overview", label: "Overview" },
            { value: "register", label: "Main branch" },
            { value: "pulls", label: "Pull requests" },
            { value: "policies", label: "Merge policy" },
            ...(can("audit:read") ? [{ value: "access" as const, label: "Access review" }] : []),
          ]}
        />
      </div>
      {tab === "overview" && <OverviewView onOpen={() => setTab("register")} />}
      {tab === "register" && (
        <div className="space-y-6">
          <section className="space-y-2">
            <h2 className="text-sm font-semibold">Latest scan of each main branch</h2>
            <CheckReportList scope="main" />
          </section>
          <section className="space-y-2">
            <h2 className="text-sm font-semibold">Vulnerabilities on main</h2>
            <Register />
          </section>
        </div>
      )}
      {tab === "pulls" && <CheckReportList scope="pr" />}
      {tab === "policies" && <Policies />}
      {tab === "access" && <Access />}
    </>
  );
}

function OverviewView({ onOpen }: { onOpen: () => void }) {
  const { data, error, loading } = useApi<Overview>("/security/overview");
  if (loading && !data) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (!data) return <ErrorBanner error={error} />;
  const prTotal = Object.values(data.openPrFindings).reduce((a, b) => a + b, 0);
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatTile label="Critical" value={data.open.CRITICAL ?? 0} tone={data.open.CRITICAL ? "danger" : "success"} />
        <StatTile label="High" value={data.open.HIGH ?? 0} tone={data.open.HIGH ? "danger" : "success"} />
        <StatTile label="Medium" value={data.open.MEDIUM ?? 0} tone={data.open.MEDIUM ? "warning" : undefined} />
        <StatTile label="Low / info" value={(data.open.LOW ?? 0) + (data.open.INFO ?? 0)} />
        <StatTile
          label="Scan coverage"
          value={`${data.coverage.scannedRepositories}/${data.coverage.repositories}`}
          hint="Repositories with a default-branch scan"
          tone={data.coverage.scannedRepositories < data.coverage.repositories ? "warning" : "success"}
        />
      </div>
      {data.coverage.scannedRepositories < data.coverage.repositories && (
        <p className="rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          Some repositories have never been scanned on their default branch. Add the <b>Accesco PR checks</b> workflow (Pipelines → Templates); it scans main every day at 05:00 India time.
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <div>
              <CardTitle>Found vs fixed per week</CardTitle>
              <CardDescription>Default-branch vulnerabilities</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            {data.trend.length ? (
              <StackedDailyBars
                data={data.trend}
                xKey="week"
                weekly
                series={[
                  { key: "opened", label: "Found", color: "var(--chart-4)" },
                  { key: "fixed", label: "Fixed", color: "var(--chart-3)" },
                ]}
              />
            ) : (
              <p className="py-10 text-center text-sm text-muted-foreground">No scans yet.</p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <div>
              <CardTitle>By category</CardTitle>
              <CardDescription>Open only</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {Object.entries(data.byCategory).map(([k, v]) => (
              <div key={k} className="flex justify-between">
                <span className="capitalize">{k.toLowerCase()}</span>
                <span className="tabular-nums font-medium">{v}</span>
              </div>
            ))}
            <div className="border-t pt-2 text-xs text-muted-foreground">
              {prTotal ? `${prTotal} more finding(s) in open pull requests, not yet merged.` : "No security findings in open pull requests."}
            </div>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Repositories</CardTitle>
          <Button variant="secondary" size="sm" onClick={onOpen}>
            View all vulnerabilities
          </Button>
        </CardHeader>
        {!data.byRepo.length ? (
          <Empty title="No open vulnerabilities" icon={<ShieldCheck className="h-6 w-6" />} />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Repository</Th>
                {["CRITICAL", "HIGH", "MEDIUM", "LOW"].map((s) => (
                  <Th key={s} className="text-right capitalize">
                    {s.toLowerCase()}
                  </Th>
                ))}
                <Th className="text-right">Total</Th>
              </tr>
            </thead>
            <tbody>
              {data.byRepo.map((r) => (
                <tr key={r.repositoryId}>
                  <Td className="font-medium">{r.fullName}</Td>
                  {["CRITICAL", "HIGH", "MEDIUM", "LOW"].map((s) => (
                    <Td key={s} className={`text-right tabular-nums ${(s === "CRITICAL" || s === "HIGH") && Number(r[s]) ? "font-semibold text-danger" : ""}`}>
                      {r[s] as number}
                    </Td>
                  ))}
                  <Td className="text-right tabular-nums">{r.total}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}

function Register() {
  const repos = useApi<RepositoryItem[]>("/repositories");
  const [f, setF] = useState({ status: "OPEN", severity: "", category: "", repositoryId: "", q: "" });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();
  const { data, error, loading, reload } = useApi<Vuln[]>(`/security/vulnerabilities?${qs}`);
  const [ignoring, setIgnoring] = useState<Vuln | null>(null);
  const [err, setErr] = useState<unknown>(null);

  async function reopen(v: Vuln) {
    try {
      await api(`/security/vulnerabilities/${v.id}/reopen`, { method: "POST" });
      void reload();
    } catch (e) {
      setErr(e);
    }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} className="w-32" aria-label="Status">
          <option value="">Any status</option>
          <option value="OPEN">Open</option>
          <option value="FIXED">Fixed</option>
          <option value="IGNORED">Ignored</option>
        </Select>
        <Select value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })} className="w-36" aria-label="Severity">
          <option value="">Any severity</option>
          {SEVS.map((s) => (
            <option key={s} value={s}>
              {s.toLowerCase()}
            </option>
          ))}
        </Select>
        <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} className="w-36" aria-label="Category">
          <option value="">Any category</option>
          <option value="SECURITY">Code (SAST)</option>
          <option value="SECRET">Secrets</option>
          <option value="DEPENDENCY">Dependencies</option>
          <option value="LICENSE">Licenses</option>
        </Select>
        <Select value={f.repositoryId} onChange={(e) => setF({ ...f, repositoryId: e.target.value })} className="w-56" aria-label="Repository">
          <option value="">All repositories</option>
          {repos.data?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.fullName}
            </option>
          ))}
        </Select>
        <Input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Search title, rule, file" className="w-56" aria-label="Search" />
        <a href={`/api/security/vulnerabilities.csv?${qs}`} className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg border bg-card px-3 text-xs hover:bg-muted">
          <Download className="h-3.5 w-3.5" /> Export CSV
        </a>
      </div>
      <ErrorBanner error={error ?? err} />
      <Card>
        {loading && !data ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : !data?.length ? (
          <Empty title="Nothing matches" icon={<ShieldCheck className="h-6 w-6" />} />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Finding</Th>
                <Th>Severity</Th>
                <Th>Repository</Th>
                <Th>Status</Th>
                <Th className="text-right">First seen</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {data.map((v) => (
                <tr key={v.id} className="align-top">
                  <Td>
                    <div className="font-medium">{v.title}</div>
                    <div className="text-xs text-muted-foreground">
                      {v.tool}
                      {v.ruleId ? ` · ${v.ruleId}` : ""}
                      {v.file && (
                        <>
                          {" · "}
                          <a href={`${v.repository.htmlUrl}/blob/${v.repository.defaultBranch}/${v.file}`} target="_blank" rel="noreferrer" className="font-mono hover:underline">
                            {v.file}
                          </a>
                        </>
                      )}
                    </div>
                    {v.status === "IGNORED" && v.ignoreReason && <div className="mt-1 text-xs italic text-muted-foreground">Ignored: {v.ignoreReason}</div>}
                  </Td>
                  <Td>
                    <SeverityBadge severity={v.severity} />
                  </Td>
                  <Td className="text-muted-foreground">{v.repository.fullName.split("/")[1]}</Td>
                  <Td>
                    <Badge tone={v.status === "OPEN" ? "danger" : v.status === "FIXED" ? "success" : "muted"}>{v.status.toLowerCase()}</Badge>
                    {v.fixedAt && <div className="mt-0.5 text-[11px] text-muted-foreground">fixed {timeAgo(v.fixedAt)}</div>}
                  </Td>
                  <Td className="text-right text-muted-foreground">{timeAgo(v.firstSeenAt)}</Td>
                  <Td className="text-right">
                    <Can permission="security:write">
                      {v.status === "OPEN" ? (
                        <Button variant="ghost" size="sm" onClick={() => setIgnoring(v)}>
                          <EyeOff className="h-3.5 w-3.5" /> Ignore
                        </Button>
                      ) : v.status === "IGNORED" ? (
                        <Button variant="ghost" size="sm" onClick={() => reopen(v)}>
                          <RotateCcw className="h-3.5 w-3.5" /> Reopen
                        </Button>
                      ) : null}
                    </Can>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {ignoring && <IgnoreDialog vuln={ignoring} onClose={() => setIgnoring(null)} onDone={() => void reload()} />}
    </>
  );
}

function IgnoreDialog({ vuln, onClose, onDone }: { vuln: Vuln; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<unknown>(null);
  async function submit() {
    try {
      await api(`/security/vulnerabilities/${vuln.id}/ignore`, { method: "POST", json: { reason } });
      onDone();
      onClose();
    } catch (e) {
      setErr(e);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title="Ignore vulnerability"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={reason.trim().length < 5}>
            Ignore
          </Button>
        </>
      }
    >
      <ErrorBanner error={err} />
      <p className="mb-3 text-sm">
        <b>{vuln.title}</b> in {vuln.repository.fullName}. Ignoring keeps it out of the open count; it still appears in exports and the audit log records who ignored it and why.
      </p>
      <Label htmlFor="ir">Reason</Label>
      <Textarea id="ir" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="False positive: test fixture, not shipped…" />
    </Dialog>
  );
}

interface PolicyRow {
  id: string;
  key: string;
  name: string;
  custom: boolean;
  securityPolicy: SecurityPolicy;
}

function Policies() {
  const { data, error, loading, reload } = useApi<{ default: SecurityPolicy; projects: PolicyRow[] }>("/security/policies");
  const [editing, setEditing] = useState<PolicyRow | null>(null);
  if (loading && !data) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (!data) return <ErrorBanner error={error} />;
  const describe = (p: SecurityPolicy) =>
    `Blocks ${p.blockSeverity.toLowerCase()}+ ${p.blockCategories.map((c) => c.toLowerCase()).join(", ")}${p.blockOnAnySecret ? "; any secret" : ""}${p.minQualityScore ? `; quality below ${p.minQualityScore}` : ""}`;
  return (
    <>
      <p className="mb-4 text-sm text-muted-foreground">
        The policy decides when the automated gate fails a pull request. It never approves or merges anything; reviewers still do. AI review findings are advisory and never block.
      </p>
      <Card>
        <Table>
          <thead>
            <tr>
              <Th>Project</Th>
              <Th>Policy</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {data.projects.map((p) => (
              <tr key={p.id}>
                <Td className="font-medium">{p.name}</Td>
                <Td>
                  {p.custom ? <Badge tone="primary" className="mr-2">custom</Badge> : <Badge className="mr-2">default</Badge>}
                  <span className="text-sm text-muted-foreground">{describe(p.securityPolicy)}</span>
                </Td>
                <Td className="text-right">
                  <Can permission="security:write">
                    <Button variant="ghost" size="sm" onClick={() => setEditing(p)}>
                      Edit
                    </Button>
                  </Can>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>
      {editing && <PolicyDialog row={editing} onClose={() => setEditing(null)} onDone={() => void reload()} />}
    </>
  );
}

function PolicyDialog({ row, onClose, onDone }: { row: PolicyRow; onClose: () => void; onDone: () => void }) {
  const [p, setP] = useState<SecurityPolicy>(row.securityPolicy);
  const [err, setErr] = useState<unknown>(null);
  const toggle = (c: string) => setP({ ...p, blockCategories: p.blockCategories.includes(c) ? p.blockCategories.filter((x) => x !== c) : [...p.blockCategories, c] });
  async function save() {
    try {
      await api(`/security/policies/${row.id}`, { method: "PUT", json: p });
      onDone();
      onClose();
    } catch (e) {
      setErr(e);
    }
  }
  async function reset() {
    await api(`/security/policies/${row.id}`, { method: "DELETE" });
    onDone();
    onClose();
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title={`${row.name}: merge policy`}
      footer={
        <>
          {row.custom && (
            <Button variant="ghost" onClick={reset} className="mr-auto">
              Reset to default
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save</Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={err} />
        <div>
          <Label htmlFor="bs">Block findings at or above</Label>
          <Select id="bs" value={p.blockSeverity} onChange={(e) => setP({ ...p, blockSeverity: e.target.value as SecurityPolicy["blockSeverity"] })}>
            <option value="CRITICAL">Critical</option>
            <option value="HIGH">High</option>
            <option value="MEDIUM">Medium</option>
            <option value="LOW">Low</option>
          </Select>
        </div>
        <div>
          <Label>In these categories</Label>
          <div className="flex flex-wrap gap-3 text-sm">
            {["SECURITY", "SECRET", "DEPENDENCY", "LICENSE", "QUALITY", "TEST"].map((c) => (
              <label key={c} className="flex items-center gap-1.5">
                <input type="checkbox" checked={p.blockCategories.includes(c)} onChange={() => toggle(c)} />
                <span className="capitalize">{c.toLowerCase()}</span>
              </label>
            ))}
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={p.blockOnAnySecret} onChange={(e) => setP({ ...p, blockOnAnySecret: e.target.checked })} />
          Block on any detected secret, whatever its severity
        </label>
        <div>
          <Label htmlFor="mq">Minimum quality score (0 = off)</Label>
          <Input id="mq" inputMode="numeric" value={String(p.minQualityScore)} onChange={(e) => setP({ ...p, minQualityScore: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
        </div>
      </div>
    </Dialog>
  );
}

interface AccessData {
  users: { id: string; login: string; name: string | null; role: string; roleLabel: string; active: boolean; lastLoginAt: string | null; hasGithubToken: boolean; localOnly: boolean; stale: boolean }[];
  privileged: number;
  events: { id: string; action: string; target: string | null; createdAt: string; ip: string | null; user: { login: string } | null }[];
}

function Access() {
  const { data, error, loading } = useApi<AccessData>("/security/access");
  if (loading && !data) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (!data) return <ErrorBanner error={error} />;
  const stale = data.users.filter((u) => u.stale);
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <StatTile label="Active users" value={data.users.filter((u) => u.active).length} />
        <StatTile label="Admins + DevOps" value={data.privileged} hint="Can change servers, roles and deploys" tone={data.privileged > 5 ? "warning" : undefined} />
        <StatTile label="No sign-in for 90 days" value={stale.length} tone={stale.length ? "warning" : "success"} hint="Consider deactivating" />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Users and roles</CardTitle>
              <CardDescription>Change roles on the Team page.</CardDescription>
            </div>
          </CardHeader>
          <Table>
            <thead>
              <tr>
                <Th>User</Th>
                <Th>Role</Th>
                <Th className="text-right">Last sign-in</Th>
              </tr>
            </thead>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id} className={!u.active ? "opacity-50" : ""}>
                  <Td>
                    <div className="font-medium">{u.login}</div>
                    <div className="text-xs text-muted-foreground">
                      {!u.active ? "deactivated" : u.localOnly ? "local account" : u.hasGithubToken ? "GitHub linked" : "GitHub (no token)"}
                    </div>
                  </Td>
                  <Td>{u.roleLabel}</Td>
                  <Td className="text-right">
                    {u.stale ? <Badge tone="warning">{u.lastLoginAt ? timeAgo(u.lastLoginAt) : "never"}</Badge> : <span className="text-muted-foreground">{timeAgo(u.lastLoginAt)}</span>}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Sensitive actions</CardTitle>
              <CardDescription>Role changes, approvals, SSH, policy and ignore decisions</CardDescription>
            </div>
          </CardHeader>
          <div className="max-h-[560px] divide-y overflow-y-auto">
            {!data.events.length && <p className="px-5 py-6 text-sm text-muted-foreground">Nothing recorded yet.</p>}
            {data.events.map((e) => (
              <div key={e.id} className="px-5 py-2.5 text-sm">
                <div>
                  <b>{e.user?.login ?? "system"}</b> <code className="text-xs">{e.action}</code> {e.target && <span className="text-muted-foreground">{e.target}</span>}
                </div>
                <div className="text-xs text-muted-foreground">
                  {new Date(e.createdAt).toLocaleString()}
                  {e.ip ? ` · ${e.ip}` : ""}
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
