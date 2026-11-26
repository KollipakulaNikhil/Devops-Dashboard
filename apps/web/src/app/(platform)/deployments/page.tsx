"use client";

import { Check, KeyRound, RefreshCcw, Rocket, RotateCcw, Settings2, ShieldAlert, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Can, useAuth } from "@/components/auth";
import { RejectDialog } from "@/components/deploy";
import { ReleaseStatusBadge } from "@/components/pipeline-status";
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
  Td,
  Textarea,
  Th,
} from "@/components/ui";
import { api, type EnvironmentBoardItem, type ProjectItem, type ReleaseItem, type ServerItem } from "@/lib/api";
import { useApi, useRealtime } from "@/lib/hooks";
import { timeAgo } from "@/lib/utils";

const ORDER = { DEVELOPMENT: 0, STAGING: 1, PRODUCTION: 2 } as const;
const shortRef = (r: string | null | undefined) => (r && /^[0-9a-f]{40}$/.test(r) ? r.slice(0, 7) : (r ?? "–"));

export default function DeploymentsPage() {
  const board = useApi<EnvironmentBoardItem[]>("/deployments/environments");
  const releases = useApi<ReleaseItem[]>("/deployments?take=50");
  const projects = useApi<ProjectItem[]>("/projects");
  const reloadAll = () => {
    void board.reload();
    void releases.reload();
  };
  useRealtime("deploy:updated", reloadAll);

  const [request, setRequest] = useState<{ env: EnvironmentBoardItem; action: ReleaseItem["action"] } | null>(null);
  const [envSettings, setEnvSettings] = useState<EnvironmentBoardItem | null>(null);
  const [projectSettings, setProjectSettings] = useState<ProjectItem | null>(null);

  const pending = (releases.data ?? []).filter((r) => r.status === "PENDING_APPROVAL");
  const byProject = useMemo(() => {
    const m = new Map<string, EnvironmentBoardItem[]>();
    for (const e of board.data ?? []) m.set(e.projectId, [...(m.get(e.projectId) ?? []), e]);
    for (const list of m.values()) list.sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
    return [...m.entries()];
  }, [board.data]);

  return (
    <>
      <PageHeader
        title="Deployments"
        description="Request deployments, rollbacks and restarts. Production always needs approval from someone other than the requester."
      />
      <ErrorBanner error={board.error ?? releases.error} />

      {pending.length > 0 && <ApprovalQueue releases={pending} onDone={reloadAll} />}

      {board.loading && !board.data ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : !byProject.length ? (
        <Card>
          <Empty title="No environments yet" icon={<Rocket className="h-6 w-6" />}>
            Create a project with environments on the <Link href="/projects" className="text-primary hover:underline">Projects</Link> page.
          </Empty>
        </Card>
      ) : (
        <div className="space-y-6">
          {byProject.map(([projectId, envs]) => {
            const project = projects.data?.find((p) => p.id === projectId);
            const workflow = envs[0].project.deployWorkflow;
            return (
              <Card key={projectId}>
                <CardHeader>
                  <div>
                    <CardTitle>
                      <Link href={`/projects/${envs[0].project.key}`} className="hover:underline">
                        {envs[0].project.name}
                      </Link>
                    </CardTitle>
                    <CardDescription>
                      {workflow ? (
                        <>
                          Deploys with <code>{workflow}</code>
                        </>
                      ) : (
                        <span className="text-warning">No deploy workflow configured. Restarts over SSH still work if a server is linked.</span>
                      )}
                    </CardDescription>
                  </div>
                  <Can permission="projects:write">
                    {project && (
                      <Button variant="ghost" size="sm" onClick={() => setProjectSettings(project)}>
                        <Settings2 className="h-3.5 w-3.5" /> Deploy settings
                      </Button>
                    )}
                  </Can>
                </CardHeader>
                <div className="grid gap-px bg-border md:grid-cols-3">
                  {envs.map((e) => (
                    <EnvColumn key={e.id} env={e} onRequest={(action) => setRequest({ env: e, action })} onSettings={() => setEnvSettings(e)} />
                  ))}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Card className="mt-6">
        <CardHeader>
          <div>
            <CardTitle>Release history</CardTitle>
            <CardDescription>Every request, with who asked, who approved and the outcome.</CardDescription>
          </div>
        </CardHeader>
        {!releases.data?.length ? (
          <Empty title="No releases yet" />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Release</Th>
                <Th>Environment</Th>
                <Th>Status</Th>
                <Th>Requested by</Th>
                <Th>Approved by</Th>
                <Th className="text-right">When</Th>
              </tr>
            </thead>
            <tbody>
              {releases.data.map((r) => (
                <tr key={r.id} className="hover:bg-muted/40">
                  <Td>
                    <Link href={`/deployments/${r.id}`} className="font-medium hover:underline">
                      {r.project.name} {r.action === "DEPLOY" ? "" : r.action.toLowerCase()}
                    </Link>
                    <div className="text-xs text-muted-foreground">
                      <code>{r.version ?? shortRef(r.sha ?? r.ref)}</code>
                    </div>
                  </Td>
                  <Td>{r.environment.name}</Td>
                  <Td>
                    <ReleaseStatusBadge status={r.status} />
                    {r.healthStatus === "unhealthy" && (
                      <Badge tone="danger" className="ml-1">
                        unhealthy
                      </Badge>
                    )}
                  </Td>
                  <Td>{r.requestedBy?.login ?? "–"}</Td>
                  <Td>{r.approvedBy?.login ?? (r.environment.kind === "PRODUCTION" ? "–" : <span className="text-xs text-muted-foreground">not required</span>)}</Td>
                  <Td className="text-right text-muted-foreground">{timeAgo(r.createdAt)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      {request && <RequestDialog env={request.env} action={request.action} onClose={() => setRequest(null)} onDone={reloadAll} />}
      {envSettings && <EnvSettingsDialog env={envSettings} onClose={() => setEnvSettings(null)} onDone={reloadAll} />}
      {projectSettings && <ProjectSettingsDialog project={projectSettings} onClose={() => setProjectSettings(null)} onDone={() => { void projects.reload(); reloadAll(); }} />}
    </>
  );
}

function EnvColumn({ env, onRequest, onSettings }: { env: EnvironmentBoardItem; onRequest: (a: ReleaseItem["action"]) => void; onSettings: () => void }) {
  const cur = env.current;
  const busy = env.active && env.active.status !== "PENDING_APPROVAL";
  return (
    <div className="flex flex-col gap-3 bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-medium">{env.name}</span>
          {env.approvalRequired && (
            <Badge tone="warning" title="Needs approval by someone other than the requester">
              <ShieldAlert className="h-3 w-3" /> approval
            </Badge>
          )}
        </div>
        <Can permission="projects:write">
          <button onClick={onSettings} className="rounded p-1 text-muted-foreground hover:bg-muted" aria-label={`${env.name} settings`}>
            <Settings2 className="h-4 w-4" />
          </button>
        </Can>
      </div>
      <div className="text-sm">
        {cur ? (
          <>
            <div>
              Running <code className="rounded bg-muted px-1">{cur.version ?? shortRef(cur.sha ?? cur.ref)}</code>
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              Deployed {timeAgo(cur.finishedAt)}
              {cur.healthStatus && (
                <>
                  {" · "}
                  <span className={cur.healthStatus === "healthy" ? "text-success" : cur.healthStatus === "unhealthy" ? "text-danger" : ""}>{cur.healthStatus}</span>
                </>
              )}
            </div>
          </>
        ) : (
          <span className="text-muted-foreground">Nothing deployed through the platform yet</span>
        )}
        {env.active && (
          <div className="mt-2">
            <Link href={`/deployments/${env.active.id}`}>
              <ReleaseStatusBadge status={env.active.status} />
            </Link>
          </div>
        )}
      </div>
      <Can permission="deployments:request">
        <div className="mt-auto flex flex-wrap gap-2">
          <Button size="sm" onClick={() => onRequest("DEPLOY")} disabled={Boolean(busy)}>
            <Rocket className="h-3.5 w-3.5" /> Deploy
          </Button>
          <Button size="sm" variant="secondary" onClick={() => onRequest("ROLLBACK")} disabled={Boolean(busy) || !cur}>
            <RotateCcw className="h-3.5 w-3.5" /> Rollback
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onRequest("RESTART")} disabled={Boolean(busy)}>
            <RefreshCcw className="h-3.5 w-3.5" /> Restart
          </Button>
        </div>
      </Can>
    </div>
  );
}

function ApprovalQueue({ releases, onDone }: { releases: ReleaseItem[]; onDone: () => void }) {
  const { me, can } = useAuth();
  const [reject, setReject] = useState<ReleaseItem | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function approve(r: ReleaseItem) {
    setBusy(r.id);
    setErr(null);
    try {
      await api(`/deployments/${r.id}/approve`, { method: "POST" });
      onDone();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="mb-6 border-warning/40">
      <CardHeader>
        <div>
          <CardTitle>Waiting for approval</CardTitle>
          <CardDescription>Check what's being deployed before approving. You can't approve your own request.</CardDescription>
        </div>
        <Badge tone="warning">{releases.length}</Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        <ErrorBanner error={err} />
        {releases.map((r) => {
          const mine = r.requestedById === me.user.id;
          return (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
              <div className="min-w-0">
                <Link href={`/deployments/${r.id}`} className="font-medium hover:underline">
                  {r.action.toLowerCase()} {r.project.name} → {r.environment.name}
                </Link>
                <div className="text-xs text-muted-foreground">
                  <code>{shortRef(r.ref)}</code> · requested by {r.requestedBy?.login} {timeAgo(r.createdAt)}
                  {r.notes ? ` · "${r.notes.slice(0, 80)}"` : ""}
                </div>
              </div>
              {can("deployments:approve") && (
                <div className="flex gap-2">
                  {mine ? (
                    <span className="text-xs text-muted-foreground">Your request: another approver must review it.</span>
                  ) : (
                    <>
                      <Button size="sm" variant="secondary" onClick={() => setReject(r)}>
                        <X className="h-3.5 w-3.5" /> Reject
                      </Button>
                      <Button size="sm" variant="success" onClick={() => approve(r)} disabled={busy === r.id}>
                        <Check className="h-3.5 w-3.5" /> Approve
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </CardContent>
      {reject && <RejectDialog release={reject} onClose={() => setReject(null)} onDone={onDone} />}
    </Card>
  );
}

function RequestDialog({ env, action, onClose, onDone }: { env: EnvironmentBoardItem; action: ReleaseItem["action"]; onClose: () => void; onDone: () => void }) {
  const [ref, setRef] = useState(env.branch ?? "main");
  const [notes, setNotes] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<ReleaseItem | null>(null);

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<ReleaseItem>("/deployments", {
        method: "POST",
        json: { projectId: env.projectId, environmentId: env.id, action, ref: action === "DEPLOY" ? ref : undefined, notes: notes || undefined },
      });
      setCreated(r);
      onDone();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  const verb = action === "DEPLOY" ? "Deploy" : action === "ROLLBACK" ? "Roll back" : "Restart";
  return (
    <Dialog
      open
      onClose={onClose}
      title={`${verb} ${env.project.name} · ${env.name}`}
      footer={
        created ? (
          <>
            <Link href={`/deployments/${created.id}`} className="inline-flex h-9 items-center rounded-lg border px-4 text-sm hover:bg-muted">
              View release
            </Link>
            <Button onClick={onClose}>Done</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={busy || (action === "DEPLOY" && !ref.trim())} variant={env.kind === "PRODUCTION" ? "danger" : "primary"}>
              {busy ? "Submitting…" : env.approvalRequired ? "Request approval" : verb}
            </Button>
          </>
        )
      }
    >
      {created ? (
        <p className="text-sm">
          {created.status === "PENDING_APPROVAL"
            ? "Request submitted. Approvers have been notified; it starts once someone other than you approves it."
            : "Started. The deploy workflow reports progress back here."}
        </p>
      ) : (
        <div className="space-y-3">
          <ErrorBanner error={err} />
          {action === "DEPLOY" && (
            <div>
              <Label htmlFor="ref">Branch, tag or commit SHA</Label>
              <Input id="ref" value={ref} onChange={(e) => setRef(e.target.value)} />
            </div>
          )}
          {action === "ROLLBACK" && <p className="text-sm text-muted-foreground">Redeploys the previous successful release of this environment.</p>}
          {action === "RESTART" && (
            <p className="text-sm text-muted-foreground">
              Restarts the running version. Uses SSH (allow-listed <code>docker restart</code>) when a server and container are linked, otherwise the deploy workflow with <code>action=restart</code>.
            </p>
          )}
          <div>
            <Label htmlFor="notes">Notes for approvers (optional)</Label>
            <Textarea id="notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What's in this release, risks, linked tickets…" />
          </div>
          {env.approvalRequired && (
            <p className="flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" /> This environment needs approval from another Team Lead, DevOps Engineer or Super Admin.
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

interface EnvVar {
  id: string;
  key: string;
  value: string | null;
  secretRef: string | null;
  isSecret: boolean;
  updatedAt: string;
}

function EnvSettingsDialog({ env, onClose, onDone }: { env: EnvironmentBoardItem; onClose: () => void; onDone: () => void }) {
  const servers = useApi<{ servers: ServerItem[] }>("/servers");
  const vars = useApi<EnvVar[]>(`/deployments/environments/${env.id}/variables`);
  const [healthUrl, setHealthUrl] = useState(env.healthUrl ?? "");
  const [requiresApproval, setRequiresApproval] = useState(env.requiresApproval);
  const [serverId, setServerId] = useState(env.serverId ?? "");
  const [err, setErr] = useState<unknown>(null);
  const [health, setHealth] = useState<string | null>(null);
  const [nv, setNv] = useState({ key: "", value: "", isSecret: false });

  async function save() {
    setErr(null);
    try {
      await api(`/deployments/environments/${env.id}`, {
        method: "PATCH",
        json: { healthUrl: healthUrl || null, serverId: serverId || null, ...(env.kind === "PRODUCTION" ? {} : { requiresApproval }) },
      });
      onDone();
      onClose();
    } catch (e) {
      setErr(e);
    }
  }

  async function testHealth() {
    setHealth("checking…");
    try {
      await api(`/deployments/environments/${env.id}`, { method: "PATCH", json: { healthUrl: healthUrl || null } });
      const r = await api<{ status: string; detail: string }>(`/deployments/environments/${env.id}/health`, { method: "POST" });
      setHealth(`${r.status}: ${r.detail}`);
    } catch (e) {
      setHealth((e as Error).message);
    }
  }

  async function addVar() {
    setErr(null);
    try {
      await api(`/deployments/environments/${env.id}/variables/${encodeURIComponent(nv.key)}`, {
        method: "PUT",
        json: nv.isSecret ? { isSecret: true, secretRef: nv.value } : { isSecret: false, value: nv.value },
      });
      setNv({ key: "", value: "", isSecret: false });
      void vars.reload();
    } catch (e) {
      setErr(e);
    }
  }

  async function delVar(key: string) {
    await api(`/deployments/environments/${env.id}/variables/${encodeURIComponent(key)}`, { method: "DELETE" });
    void vars.reload();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`${env.project.name} · ${env.name} settings`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button onClick={save}>Save</Button>
        </>
      }
    >
      <div className="max-h-[65vh] space-y-4 overflow-y-auto pr-1">
        <ErrorBanner error={err} />
        <div>
          <Label htmlFor="hu">Health check URL</Label>
          <div className="flex gap-2">
            <Input id="hu" value={healthUrl} onChange={(e) => setHealthUrl(e.target.value)} placeholder="https://staging.example.com/health" />
            <Button variant="secondary" size="sm" className="h-9" onClick={testHealth} disabled={!healthUrl}>
              Test
            </Button>
          </div>
          {health && <p className="mt-1 text-xs text-muted-foreground">{health}</p>}
          <p className="mt-1 text-xs text-muted-foreground">Checked after every successful deployment. 2xx within 10 s is healthy.</p>
        </div>
        <div>
          <Label htmlFor="srv">Server</Label>
          <Select id="srv" value={serverId} onChange={(e) => setServerId(e.target.value)}>
            <option value="">None</option>
            {servers.data?.servers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.host})
              </option>
            ))}
          </Select>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={env.kind === "PRODUCTION" || requiresApproval} disabled={env.kind === "PRODUCTION"} onChange={(e) => setRequiresApproval(e.target.checked)} />
          Require approval {env.kind === "PRODUCTION" && <span className="text-xs text-muted-foreground">(always on for production)</span>}
        </label>

        <div>
          <div className="mb-1 flex items-center gap-1.5 text-sm font-medium">
            <KeyRound className="h-4 w-4" /> Variables and secret references
          </div>
          <p className="mb-2 text-xs text-muted-foreground">
            Secret values are never stored here, only where to find them: <code>github:secrets.NAME</code>, <code>vault:path</code>, <code>aws-sm:name</code>.
          </p>
          <div className="divide-y rounded-lg border">
            {vars.data?.map((v) => (
              <div key={v.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                <code className="font-medium">{v.key}</code>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{v.isSecret ? <Badge tone="primary">secret → {v.secretRef}</Badge> : v.value}</span>
                <Can permission="projects:write">
                  <button onClick={() => delVar(v.key)} className="rounded p-1 text-muted-foreground hover:bg-muted" aria-label={`Delete ${v.key}`}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </Can>
              </div>
            ))}
            {!vars.data?.length && <p className="px-3 py-3 text-xs text-muted-foreground">No variables yet.</p>}
          </div>
          <div className="mt-2 grid grid-cols-[1fr_1.4fr_auto] gap-2">
            <Input placeholder="KEY_NAME" value={nv.key} onChange={(e) => setNv({ ...nv, key: e.target.value.toUpperCase() })} aria-label="Variable name" />
            <Input
              placeholder={nv.isSecret ? "github:secrets.DATABASE_URL" : "value"}
              value={nv.value}
              onChange={(e) => setNv({ ...nv, value: e.target.value })}
              aria-label="Value or secret reference"
            />
            <Button variant="secondary" className="h-9" onClick={addVar} disabled={!nv.key || !nv.value}>
              Add
            </Button>
          </div>
          <label className="mt-1.5 flex items-center gap-2 text-xs">
            <input type="checkbox" checked={nv.isSecret} onChange={(e) => setNv({ ...nv, isSecret: e.target.checked })} /> This is a secret (store a reference, not the value)
          </label>
        </div>
      </div>
    </Dialog>
  );
}

function ProjectSettingsDialog({ project, onClose, onDone }: { project: ProjectItem; onClose: () => void; onDone: () => void }) {
  const [workflow, setWorkflow] = useState(project.deployWorkflow ?? "accesco-deploy.yml");
  const [repoId, setRepoId] = useState(project.deployRepositoryId ?? "");
  const [err, setErr] = useState<unknown>(null);
  async function save() {
    try {
      await api(`/deployments/projects/${project.id}/settings`, { method: "PATCH", json: { deployWorkflow: workflow || null, deployRepositoryId: repoId || null } });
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
      title={`${project.name}: deploy settings`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save</Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={err} />
        <div>
          <Label htmlFor="wf">Deploy workflow file</Label>
          <Input id="wf" value={workflow} onChange={(e) => setWorkflow(e.target.value)} />
          <p className="mt-1 text-xs text-muted-foreground">
            In <code>.github/workflows/</code> on the default branch. Start from <b>Pipelines → Templates → Accesco deploy</b>.
          </p>
        </div>
        <div>
          <Label htmlFor="dr">Repository</Label>
          <Select id="dr" value={repoId} onChange={(e) => setRepoId(e.target.value)}>
            <option value="">First linked repository</option>
            {project.repositories.map((r) => (
              <option key={r.id} value={r.id}>
                {r.fullName}
              </option>
            ))}
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">
          The workflow reports back with the project's ingest token (secret <code>ACCESCO_INGEST_TOKEN</code>) and needs the repository variable <code>ACCESCO_URL</code>.
        </p>
      </div>
    </Dialog>
  );
}
