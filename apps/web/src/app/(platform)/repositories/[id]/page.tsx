"use client";

import { ArrowLeft, ExternalLink, GitBranch, RefreshCw, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Can, useAuth } from "@/components/auth";
import { CheckStatusBadge, ScoreBadge } from "@/components/status";
import { Badge, Button, Card, CardHeader, CardTitle, Empty, ErrorBanner, PageHeader, Spinner } from "@/components/ui";
import { api, type CheckStatus } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { timeAgo } from "@/lib/utils";

interface RepoDetail {
  id: string;
  fullName: string;
  description: string | null;
  defaultBranch: string;
  htmlUrl: string;
  language: string | null;
  private: boolean;
  healthScore: number | null;
  project: { key: string; name: string } | null;
  pullRequests: { id: string; number: number; title: string; state: string; authorLogin: string; openedAt: string }[];
  commits: { id: string; sha: string; message: string; authorLogin: string | null; branch: string; committedAt: string; url: string }[];
  workflowRuns: { id: string; name: string; event: string; branch: string | null; conclusion: string | null; status: string; startedAt: string; htmlUrl: string }[];
  checkReports: { id: string; qualityScore: number | null; status: CheckStatus; prNumber: number | null; headSha: string; createdAt: string }[];
}

export default function RepositoryPage() {
  const { can } = useAuth();
  const { id } = useParams<{ id: string }>();
  const { data: r, error, loading, reload } = useApi<RepoDetail>(`/repositories/${id}`);
  const branches = useApi<{ name: string; sha: string; protected: boolean }[]>(`/repositories/${id}/branches`);
  const [syncing, setSyncing] = useState(false);
  const [syncErr, setSyncErr] = useState<unknown>(null);

  async function sync() {
    setSyncing(true);
    setSyncErr(null);
    try {
      await api(`/repositories/${id}/sync`, { method: "POST" });
      reload();
      branches.reload();
    } catch (e) {
      setSyncErr(e);
    } finally {
      setSyncing(false);
    }
  }

  if (loading && !r) return <div className="flex justify-center py-24"><Spinner /></div>;
  if (error) return <ErrorBanner error={error} />;
  if (!r) return null;

  return (
    <>
      <Link href="/repositories" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> Repositories</Link>
      <PageHeader
        title={r.fullName}
        description={<>{r.description ?? "No description"} · {r.language ?? "–"}{can("projects:write") || r.project ? <> · {r.project ? <Link className="text-primary hover:underline" href={`/projects/${r.project.key}`}>{r.project.name}</Link> : "unassigned"}</> : null}</>}
        actions={
          <>
            <ScoreBadge score={r.healthScore} label="health " />
            <Can permission="projects:write"><Button variant="secondary" size="sm" loading={syncing} onClick={sync}><RefreshCw className="h-3.5 w-3.5" /> Sync from GitHub</Button></Can>
            <a href={r.htmlUrl} target="_blank" rel="noreferrer"><Button variant="secondary" size="sm"><ExternalLink className="h-3.5 w-3.5" /> GitHub</Button></a>
          </>
        }
      />
      <div className="mb-4"><ErrorBanner error={syncErr} /></div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader><CardTitle>Pull requests</CardTitle></CardHeader>
          <ul className="divide-y">
            {r.pullRequests.length ? r.pullRequests.map((p) => (
              <li key={p.id} className="flex items-center gap-2 px-5 py-2.5 text-sm">
                <Badge tone={p.state === "OPEN" ? "success" : p.state === "MERGED" ? "primary" : "muted"}>{p.state.toLowerCase()}</Badge>
                <Link href={`/pull-requests/${p.id}`} className="min-w-0 flex-1 truncate hover:underline">#{p.number} {p.title}</Link>
                <span className="text-xs text-muted-foreground">{p.authorLogin} · {timeAgo(p.openedAt)}</span>
              </li>
            )) : <Empty title="No pull requests" />}
          </ul>
        </Card>

        <Card>
          <CardHeader><CardTitle>Branches</CardTitle></CardHeader>
          {branches.loading ? <div className="flex justify-center py-8"><Spinner /></div> : branches.error ? (
            <p className="px-5 py-4 text-xs text-muted-foreground">Live branch data needs the GitHub App ({branches.error.message}).</p>
          ) : (
            <ul className="divide-y">
              {branches.data?.map((b) => (
                <li key={b.name} className="flex items-center gap-2 px-5 py-2 text-sm">
                  <GitBranch className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="flex-1 truncate font-mono text-xs">{b.name}</span>
                  {b.name === r.defaultBranch && <Badge tone="primary">default</Badge>}
                  {b.protected && <Badge tone="success"><ShieldCheck className="h-3 w-3" />protected</Badge>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader><CardTitle>Commit history</CardTitle></CardHeader>
          <ul className="divide-y">
            {r.commits.length ? r.commits.map((c) => (
              <li key={c.id} className="px-5 py-2.5 text-sm">
                <a href={c.url} target="_blank" rel="noreferrer" className="line-clamp-1 hover:underline">{c.message.split("\n")[0]}</a>
                <div className="text-xs text-muted-foreground"><code>{c.sha.slice(0, 7)}</code> · {c.authorLogin ?? "unknown"} · {timeAgo(c.committedAt)}</div>
              </li>
            )) : <Empty title="No commits synced" />}
          </ul>
        </Card>

        {can("pipelines:read") && (
          <Card>
            <CardHeader><CardTitle>Pipeline runs</CardTitle></CardHeader>
            <ul className="divide-y">
              {r.workflowRuns.length ? r.workflowRuns.map((w) => (
                <li key={w.id} className="flex items-center gap-2 px-5 py-2.5 text-sm">
                  <Badge tone={w.conclusion === "success" ? "success" : w.conclusion === "failure" ? "danger" : "info"}>{w.conclusion ?? w.status.replace("_", " ")}</Badge>
                  <a href={w.htmlUrl} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate hover:underline">{w.name}</a>
                  <span className="text-xs text-muted-foreground">{timeAgo(w.startedAt)}</span>
                </li>
              )) : <Empty title="No pipeline runs" />}
            </ul>
          </Card>
        )}

        <Card>
          <CardHeader><CardTitle>Check reports</CardTitle></CardHeader>
          <ul className="divide-y">
            {r.checkReports.length ? r.checkReports.map((c) => (
              <li key={c.id} className="flex items-center gap-2 px-5 py-2.5 text-sm">
                <CheckStatusBadge status={c.status} />
                <ScoreBadge score={c.qualityScore} />
                <span className="flex-1 text-xs text-muted-foreground">{c.prNumber ? `PR #${c.prNumber}` : "branch"} · <code>{c.headSha.slice(0, 7)}</code></span>
                <span className="text-xs text-muted-foreground">{timeAgo(c.createdAt)}</span>
              </li>
            )) : <Empty title="No check reports yet" />}
          </ul>
        </Card>
      </div>
    </>
  );
}
