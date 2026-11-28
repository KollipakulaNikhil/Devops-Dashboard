"use client";

import { FolderGit2, Globe, Lock, Search } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { CheckStatusBadge, ScoreBadge } from "@/components/status";
import { Badge, Card, Empty, ErrorBanner, Input, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";
import type { RepositoryItem } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { useAuth } from "@/components/auth";
import { timeAgo } from "@/lib/utils";

export default function RepositoriesPage() {
  const { me } = useAuth();
  const [q, setQ] = useState("");
  const { data, error, loading } = useApi<RepositoryItem[]>(`/repositories${q ? `?q=${encodeURIComponent(q)}` : ""}`);

  return (
    <>
      <PageHeader
        title="Repositories"
        description={me.user.external ? "Repositories you collaborate on." : <>Repositories visible to the Accesco GitHub App. Import more from <Link href="/settings" className="text-primary hover:underline">Settings</Link>.</>}
      />
      <div className="relative mb-4 w-full max-w-xs">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input className="pl-8" placeholder="Filter repositories…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter repositories" />
      </div>
      <ErrorBanner error={error} />
      <Card>
        {loading && !data ? (
          <div className="flex justify-center py-16"><Spinner /></div>
        ) : !data?.length ? (
          <Empty title="No repositories" icon={<FolderGit2 className="h-6 w-6" />}>Install the GitHub App on the Accesco organization and import repositories.</Empty>
        ) : (
          <Table>
            <thead>
              <tr><Th>Repository</Th><Th>Project</Th><Th>Health</Th><Th>Last check</Th><Th className="text-right">Open PRs</Th><Th className="text-right">Last push</Th></tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id} className="hover:bg-muted/40">
                  <Td>
                    <div className="flex items-center gap-2">
                      {r.private ? <Lock className="h-3.5 w-3.5 text-muted-foreground" aria-label="private" /> : <Globe className="h-3.5 w-3.5 text-muted-foreground" aria-label="public" />}
                      <Link href={`/repositories/${r.id}`} className="font-medium hover:underline">{r.fullName}</Link>
                      {r.archived && <Badge>archived</Badge>}
                    </div>
                    <div className="mt-0.5 pl-5 text-xs text-muted-foreground">{r.language ?? "–"} · {r.defaultBranch}</div>
                  </Td>
                  <Td>{r.project ? <Link href={`/projects/${r.project.key}`} className="hover:underline">{r.project.name}</Link> : me.user.external ? "–" : <span className="text-xs text-warning">Unassigned</span>}</Td>
                  <Td><ScoreBadge score={r.healthScore} /></Td>
                  <Td><CheckStatusBadge status={r.lastCheck} /></Td>
                  <Td className="text-right tabular-nums">{r._count.pullRequests}</Td>
                  <Td className="text-right text-xs text-muted-foreground">{timeAgo(r.pushedAt)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
