"use client";

import { CheckCircle2, GitMerge, GitPullRequest, GitPullRequestDraft, Search, XCircle } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { CheckStatusBadge, ScoreBadge } from "@/components/status";
import { Avatar, Badge, Card, Empty, ErrorBanner, Input, PageHeader, Select, Spinner, Table, Td, Th } from "@/components/ui";
import type { PrListItem } from "@/lib/api";
import { useApi, useRealtime } from "@/lib/hooks";
import { timeAgo } from "@/lib/utils";

export default function PullRequestsPage() {
  const [state, setState] = useState("OPEN");
  const [q, setQ] = useState("");
  const { data, error, loading, reload } = useApi<PrListItem[]>(`/pull-requests?state=${state}${q ? `&q=${encodeURIComponent(q)}` : ""}`);
  useRealtime("pr:updated", () => void reload());
  useRealtime("checks:updated", () => void reload());

  const ready = data?.filter((p) => p.mergeReady).length ?? 0;
  const failing = data?.filter((p) => p.checks?.status === "FAILED").length ?? 0;

  return (
    <>
      <PageHeader
        title="Pull requests"
        description="Automated checks provide evidence. Authorized reviewers make the approval decision."
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search titles…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search pull requests" />
        </div>
        <Select value={state} onChange={(e) => setState(e.target.value)} aria-label="State">
          <option value="OPEN">Open</option>
          <option value="MERGED">Merged</option>
          <option value="CLOSED">Closed</option>
          <option value="ALL">All</option>
        </Select>
        {data && state === "OPEN" && (
          <div className="ml-auto flex gap-2 text-xs">
            <Badge tone="success"><CheckCircle2 className="h-3 w-3" />{ready} ready to merge</Badge>
            <Badge tone="danger"><XCircle className="h-3 w-3" />{failing} failing checks</Badge>
          </div>
        )}
      </div>

      <ErrorBanner error={error} />
      <Card>
        {loading && !data ? (
          <div className="flex justify-center py-16"><Spinner /></div>
        ) : !data?.length ? (
          <Empty title="No pull requests" icon={<GitPullRequest className="h-6 w-6" />}>
            Pull requests appear here once the GitHub App is installed and repositories are imported.
          </Empty>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Pull request</Th>
                <Th>Checks</Th>
                <Th>Score</Th>
                <Th>Reviews</Th>
                <Th>Merge</Th>
                <Th className="text-right">Opened</Th>
              </tr>
            </thead>
            <tbody>
              {data.map((pr) => (
                <tr key={pr.id} className="hover:bg-muted/40">
                  <Td className="max-w-md">
                    <div className="flex items-start gap-2.5">
                      {pr.state === "MERGED" ? (
                        <GitMerge className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      ) : pr.draft ? (
                        <GitPullRequestDraft className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <GitPullRequest className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                      )}
                      <div className="min-w-0">
                        <Link href={`/pull-requests/${pr.id}`} className="font-medium hover:underline">
                          {pr.title}
                        </Link>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                          <span>{pr.repository.fullName}#{pr.number}</span>
                          <span className="inline-flex items-center gap-1">
                            <Avatar src={pr.authorAvatarUrl} name={pr.authorLogin} size={14} /> {pr.authorLogin}
                          </span>
                          <span className="font-mono">
                            <span className="text-success">+{pr.additions}</span> <span className="text-danger">−{pr.deletions}</span>
                          </span>
                          {pr.draft && <Badge>draft</Badge>}
                          {pr.mergeableState === "dirty" && <Badge tone="danger">conflicts</Badge>}
                        </div>
                      </div>
                    </div>
                  </Td>
                  <Td>
                    <div className="flex flex-col items-start gap-1">
                      <CheckStatusBadge status={pr.checks?.status} />
                      {pr.checks && pr.checks.failed > 0 && <span className="text-xs text-danger">{pr.checks.failed} of {pr.checks.total} failed</span>}
                    </div>
                  </Td>
                  <Td><ScoreBadge score={pr.checks?.qualityScore} /></Td>
                  <Td className="text-xs">
                    {pr.approvals > 0 ? (
                      <span className="text-success">{pr.approvals} approval{pr.approvals > 1 ? "s" : ""}</span>
                    ) : pr.requestedReviewers.length ? (
                      <span className="text-muted-foreground">Awaiting {pr.requestedReviewers.join(", ")}</span>
                    ) : (
                      <span className="text-warning">No reviewer</span>
                    )}
                  </Td>
                  <Td>
                    {pr.state !== "OPEN" ? (
                      <Badge tone={pr.state === "MERGED" ? "primary" : "muted"}>{pr.state.toLowerCase()}</Badge>
                    ) : pr.mergeReady ? (
                      <Badge tone="success">Ready</Badge>
                    ) : (
                      <span title={pr.blockers.join("\n")}><Badge tone="warning">Blocked ({pr.blockers.length})</Badge></span>
                    )}
                  </Td>
                  <Td className="text-right text-xs text-muted-foreground">{timeAgo(pr.openedAt)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
