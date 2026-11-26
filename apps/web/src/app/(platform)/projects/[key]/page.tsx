"use client";

import { ArrowLeft, KeyRound, Lock, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Can } from "@/components/auth";
import { CheckStatusBadge, ScoreBadge } from "@/components/status";
import { Avatar, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Dialog, Empty, ErrorBanner, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";
import { api, type CheckStatus, type Role } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { timeAgo } from "@/lib/utils";

interface ProjectDetail {
  id: string;
  key: string;
  name: string;
  description: string | null;
  status: string;
  integrations: Record<string, boolean>;
  hasIngestToken: boolean;
  owner: { login: string; name: string | null; avatarUrl: string | null } | null;
  team: { name: string } | null;
  environments: { id: string; kind: string; name: string; url: string | null; branch: string | null; requiresApproval: boolean }[];
  members: { role: Role; user: { id: string; login: string; name: string | null; avatarUrl: string | null; role: Role } }[];
  repositories: {
    id: string;
    fullName: string;
    defaultBranch: string;
    language: string | null;
    htmlUrl: string;
    pullRequests: { id: string; number: number; title: string; authorLogin: string; openedAt: string }[];
    workflowRuns: { id: string; name: string; branch: string | null; conclusion: string | null; status: string; startedAt: string; htmlUrl: string }[];
    commits: { id: string; sha: string; message: string; authorLogin: string | null; committedAt: string; url: string }[];
    checkReports: { qualityScore: number | null; status: CheckStatus; createdAt: string }[];
  }[];
}

const INTEGRATIONS: [string, string][] = [
  ["prChecks", "Automated PR checks"],
  ["sonarqube", "SonarQube analysis"],
  ["aiReview", "AI-assisted review (advisory)"],
];

export default function ProjectPage() {
  const { key } = useParams<{ key: string }>();
  const { data: p, error, loading, reload } = useApi<ProjectDetail>(`/projects/${key}`);
  const [token, setToken] = useState<string | null>(null);
  const [msg, setMsg] = useState<unknown>(null);

  if (loading && !p) return <div className="flex justify-center py-24"><Spinner /></div>;
  if (error) return <ErrorBanner error={error} />;
  if (!p) return null;

  async function toggle(k: string, v: boolean) {
    await api(`/projects/${p!.id}`, { method: "PATCH", json: { integrations: { ...p!.integrations, [k]: v } } });
    reload();
  }
  async function rotate() {
    try {
      const r = await api<{ token: string }>(`/projects/${p!.id}/ingest-token`, { method: "POST" });
      setToken(r.token);
      reload();
    } catch (e) {
      setMsg(e);
    }
  }
  async function protect(repoId: string) {
    setMsg(null);
    try {
      await api(`/projects/${p!.id}/repositories/${repoId}/protect`, { method: "POST", json: { approvals: 1 } });
      setMsg("Merge policy ruleset applied on GitHub.");
    } catch (e) {
      setMsg(e);
    }
  }

  const commits = p.repositories.flatMap((r) => r.commits.map((c) => ({ ...c, repo: r.fullName }))).sort((a, b) => b.committedAt.localeCompare(a.committedAt)).slice(0, 10);
  const runs = p.repositories.flatMap((r) => r.workflowRuns.map((w) => ({ ...w, repo: r.fullName }))).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 10);

  return (
    <>
      <Link href="/projects" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> Projects</Link>
      <PageHeader
        title={p.name}
        description={<>{p.description} {p.team && <>· {p.team.name}</>} {p.owner && <>· owner {p.owner.login}</>}</>}
      />
      {msg != null && <div className="mb-4">{typeof msg === "string" ? <div className="rounded-lg border border-success/30 bg-success/10 px-4 py-3 text-sm text-success">{msg}</div> : <ErrorBanner error={msg} />}</div>}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <CardHeader><CardTitle>Repositories</CardTitle></CardHeader>
            {p.repositories.length ? (
              <Table>
                <thead><tr><Th>Repository</Th><Th>Latest checks</Th><Th className="text-right">Open PRs</Th><Th /></tr></thead>
                <tbody>
                  {p.repositories.map((r) => (
                    <tr key={r.id}>
                      <Td>
                        <Link href={`/repositories/${r.id}`} className="font-medium hover:underline">{r.fullName}</Link>
                        <div className="text-xs text-muted-foreground">{r.language ?? "–"} · {r.defaultBranch}</div>
                      </Td>
                      <Td><div className="flex gap-1.5"><CheckStatusBadge status={r.checkReports[0]?.status} /><ScoreBadge score={r.checkReports[0]?.qualityScore} /></div></Td>
                      <Td className="text-right tabular-nums">{r.pullRequests.length}</Td>
                      <Td className="text-right">
                        <Can permission="projects:admin">
                          <Button size="sm" variant="secondary" onClick={() => protect(r.id)} title="Require PR, 1 human approval and the Accesco checks on the default branch">
                            <Lock className="h-3.5 w-3.5" /> Apply merge policy
                          </Button>
                        </Can>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : <Empty title="No repositories linked" />}
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader><CardTitle>Recent commits</CardTitle></CardHeader>
              <ul className="divide-y">
                {commits.length ? commits.map((c) => (
                  <li key={c.id} className="px-5 py-2.5 text-sm">
                    <a href={c.url} target="_blank" rel="noreferrer" className="line-clamp-1 hover:underline">{c.message.split("\n")[0]}</a>
                    <div className="text-xs text-muted-foreground"><code>{c.sha.slice(0, 7)}</code> · {c.authorLogin ?? "unknown"} · {c.repo.split("/")[1]} · {timeAgo(c.committedAt)}</div>
                  </li>
                )) : <Empty title="No commits synced" />}
              </ul>
            </Card>
            <Card>
              <CardHeader><CardTitle>Pipeline history</CardTitle></CardHeader>
              <ul className="divide-y">
                {runs.length ? runs.map((w) => (
                  <li key={w.id} className="flex items-center gap-2 px-5 py-2.5 text-sm">
                    <Badge tone={w.conclusion === "success" ? "success" : w.conclusion === "failure" ? "danger" : "info"}>{w.conclusion ?? w.status.replace("_", " ")}</Badge>
                    <a href={w.htmlUrl} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate hover:underline">{w.name}</a>
                    <span className="text-xs text-muted-foreground">{w.branch} · {timeAgo(w.startedAt)}</span>
                  </li>
                )) : <Empty title="No pipeline runs" />}
              </ul>
            </Card>
          </div>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader><div><CardTitle>Environments</CardTitle><CardDescription>Deployment targets for this project</CardDescription></div></CardHeader>
            <ul className="divide-y">
              {p.environments.map((e) => (
                <li key={e.id} className="px-5 py-3 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">{e.name}</span>
                    {e.requiresApproval && <Badge tone="warning"><ShieldCheck className="h-3 w-3" />approval required</Badge>}
                  </div>
                  <div className="text-xs text-muted-foreground">branch {e.branch ?? "–"}{e.url && <> · <a className="hover:underline" href={e.url}>{e.url.replace(/^https?:\/\//, "")}</a></>}</div>
                </li>
              ))}
            </ul>
          </Card>

          <Card>
            <CardHeader><CardTitle>Members</CardTitle></CardHeader>
            <ul className="divide-y">
              {p.members.map((m) => (
                <li key={m.user.id} className="flex items-center gap-2 px-5 py-2.5 text-sm">
                  <Avatar src={m.user.avatarUrl} name={m.user.login} />
                  <span className="flex-1">{m.user.name ?? m.user.login}</span>
                  <Badge>{m.role.replace("_", " ").toLowerCase()}</Badge>
                </li>
              ))}
              {!p.members.length && <Empty title="No members assigned" />}
            </ul>
          </Card>

          <Card>
            <CardHeader><CardTitle>Integrations</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {INTEGRATIONS.map(([k, label]) => (
                <label key={k} className="flex items-center justify-between text-sm">
                  {label}
                  <Can permission="projects:write" fallback={<Badge>{p.integrations[k] ? "on" : "off"}</Badge>}>
                    <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={Boolean(p.integrations[k])} onChange={(e) => toggle(k, e.target.checked)} />
                  </Can>
                </label>
              ))}
              <div className="border-t pt-3">
                <div className="mb-1 flex items-center gap-1.5 text-sm font-medium"><KeyRound className="h-4 w-4" /> CI ingest token</div>
                <p className="mb-2 text-xs text-muted-foreground">
                  {p.hasIngestToken ? "A token is configured." : "No token yet."} The PR checks workflow uses it to upload reports (secret <code>ACCESCO_INGEST_TOKEN</code>).
                </p>
                <Can permission="projects:admin">
                  <Button size="sm" variant="secondary" onClick={rotate}>{p.hasIngestToken ? "Rotate token" : "Generate token"}</Button>
                </Can>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={token !== null} onClose={() => setToken(null)} title="New ingest token" footer={<Button onClick={() => setToken(null)}>Done</Button>}>
        <p className="mb-2 text-sm text-muted-foreground">Copy it now. It will not be shown again. Add it as the <code>ACCESCO_INGEST_TOKEN</code> Actions secret on the repositories (or organization).</p>
        <code className="block break-all rounded-lg bg-muted p-3 font-mono text-xs">{token}</code>
      </Dialog>
    </>
  );
}
