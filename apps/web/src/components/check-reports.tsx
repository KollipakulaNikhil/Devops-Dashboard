"use client";

import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { CheckStatusBadge, CheckStatusIcon, ScoreBadge, SeverityBadge } from "@/components/status";
import { Card, Empty, ErrorBanner, Spinner } from "@/components/ui";
import type { Finding, LatestReport, Severity } from "@/lib/api";
import { useApi, useRealtime } from "@/lib/hooks";
import { timeAgo } from "@/lib/utils";

const SEVERITIES: Severity[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];
const SHOWN = 100;

/** The latest check report of each open pull request, or of each default branch. */
export function CheckReportList({ scope }: { scope: "pr" | "main" }) {
  const { data, error, loading, reload } = useApi<LatestReport[]>(`/checks/latest?scope=${scope}`);
  const [open, setOpen] = useState<string | null>(null);
  useRealtime("checks:updated", () => void reload());

  if (loading && !data) {
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  }
  if (!data) return <ErrorBanner error={error} />;
  if (!data.length) {
    return (
      <Card>
        <Empty title={scope === "pr" ? "No pull request reports yet" : "No default-branch scans yet"}>
          {scope === "pr"
            ? "A report appears after the checks run on an open pull request. Push a commit to a pull request to run them."
            : "The default branch is scanned every day at 05:00 India time."}
        </Empty>
      </Card>
    );
  }
  return (
    <div className="space-y-3">
      {data.map((r) => {
        const expanded = open === r.reportId;
        const failed = r.checks.filter((c) => c.status === "FAILED" || c.status === "ERROR");
        const counts = SEVERITIES.filter((s) => r.findings[s]);
        return (
          <Card key={r.reportId} className="overflow-hidden">
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? null : r.reportId)}
              className="flex w-full items-start gap-3 px-5 py-3 text-left hover:bg-muted/40"
            >
              {expanded ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0" />}
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">
                  {r.prNumber ? `#${r.prNumber} ${r.pullRequest?.title ?? ""}` : `${r.repository.fullName} (${r.branch})`}
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {r.prNumber ? `${r.repository.fullName}${r.pullRequest ? ` · ${r.pullRequest.authorLogin}` : ""} · ` : ""}
                  <code>{r.headSha.slice(0, 7)}</code> · {timeAgo(r.completedAt)}
                  {failed.length ? ` · failed: ${failed.map((c) => c.key).join(", ")}` : ""}
                </span>
                <span className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                  {r.prNumber ? <span className="text-muted-foreground">{r.hasBaseline ? "New in this PR:" : "Security findings:"}</span> : null}
                  {counts.length ? (
                    counts.map((s) => (
                      <span key={s} className="inline-flex items-center gap-1">
                        <SeverityBadge severity={s} />
                        <span className="tabular-nums">{r.findings[s]}</span>
                      </span>
                    ))
                  ) : (
                    <span className="text-muted-foreground">no security findings</span>
                  )}
                </span>
              </span>
              <CheckStatusBadge status={r.status} />
              <ScoreBadge score={r.qualityScore} />
            </button>
            {expanded && <ReportDetail report={r} />}
          </Card>
        );
      })}
    </div>
  );
}

function ReportDetail({ report }: { report: LatestReport }) {
  const { data, error, loading } = useApi<{ findings: (Finding & { introduced?: boolean })[] }>(`/checks/reports/${report.reportId}`);
  const [all, setAll] = useState(false);
  const isPr = report.prNumber != null;
  const findings = (data?.findings ?? [])
    .filter((f) => !f.advisory && (!isPr || all || f.introduced || f.category === "TEST" || f.category === "QUALITY"))
    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));

  return (
    <div className="border-t">
      <div className="flex flex-wrap gap-x-4 gap-y-1 px-5 py-2 text-xs">
        {report.pullRequest && (
          <Link href={`/pull-requests/${report.pullRequest.id}`} className="font-medium underline">
            Open pull request
          </Link>
        )}
        {report.runUrl && (
          <a href={report.runUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium underline">
            GitHub run <ExternalLink className="h-3 w-3" />
          </a>
        )}
        {isPr && !report.hasBaseline && <span className="text-muted-foreground">The main branch hasn't been scanned yet, so every finding counts as new.</span>}
        {isPr && report.alreadyOnMain > 0 && (
          <label className="inline-flex items-center gap-1.5">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            Also show everything else ({report.alreadyOnMain} security findings already on main)
          </label>
        )}
      </div>
      <ul className="grid gap-x-6 gap-y-1 border-t px-5 py-3 text-sm sm:grid-cols-2">
        {report.checks.map((c) => (
          <li key={c.key} className="flex items-center gap-2">
            <CheckStatusIcon status={c.status} />
            <span className="font-medium">{c.key}</span>
            <span className="truncate text-xs text-muted-foreground">{c.summary ?? c.tool}</span>
          </li>
        ))}
      </ul>
      {loading && !data ? (
        <div className="flex justify-center border-t py-6">
          <Spinner />
        </div>
      ) : error ? (
        <ErrorBanner error={error} />
      ) : findings.length ? (
        <ul className="max-h-[480px] divide-y overflow-y-auto border-t">
          {findings.slice(0, SHOWN).map((f) => (
            <li key={f.id} className="flex items-start gap-3 px-5 py-2.5">
              <SeverityBadge severity={f.severity} />
              <div className="min-w-0 flex-1">
                <div className="text-sm">{f.title}</div>
                <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                  <span>{f.tool}</span>
                  {f.file && (
                    <code className="break-all font-mono">
                      {f.file}
                      {f.line ? `:${f.line}` : ""}
                    </code>
                  )}
                </div>
              </div>
            </li>
          ))}
          {findings.length > SHOWN && <li className="px-5 py-2.5 text-xs text-muted-foreground">{findings.length - SHOWN} more not shown. Open the GitHub run for the full report.</li>}
        </ul>
      ) : (
        <p className="border-t px-5 py-4 text-sm text-muted-foreground">{isPr ? "This pull request adds no findings." : "No findings."}</p>
      )}
    </div>
  );
}
