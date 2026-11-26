"use client";

import { ArrowLeft, ExternalLink, RotateCcw, Square, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Can } from "@/components/auth";
import { RunStatusBadge, RunStatusIcon } from "@/components/pipeline-status";
import { Button, Card, CardContent, CardHeader, CardTitle, ErrorBanner, Input, PageHeader, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { cn, duration, timeAgo } from "@/lib/utils";

interface Step {
  name: string;
  number: number;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
}
interface Job {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
  htmlUrl: string;
  runnerName: string | null;
  steps: Step[];
}
interface RunDetail {
  run: {
    id: number;
    name: string;
    displayTitle: string;
    event: string;
    branch: string;
    headSha: string;
    status: string;
    conclusion: string | null;
    attempt: number;
    htmlUrl: string;
    actorLogin: string;
    startedAt: string;
    updatedAt: string;
  };
  jobs: Job[];
  failedStage: { job: string; step: string | null; stepNumber: number | null } | null;
}

const span = (a: string | null, b: string | null) => (a && b ? new Date(b).getTime() - new Date(a).getTime() : null);

export default function RunPage() {
  const { repoId, runId } = useParams<{ repoId: string; runId: string }>();
  const { data, error, loading, reload } = useApi<RunDetail>(`/pipelines/repositories/${repoId}/runs/${runId}`);
  const [jobId, setJobId] = useState<number | null>(null);
  const [actionErr, setActionErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Poll while the run is in progress.
  useEffect(() => {
    if (!data || data.run.status === "completed") return;
    const t = setInterval(() => void reload(), 10_000);
    return () => clearInterval(t);
  }, [data, reload]);

  // Open the failed job by default, otherwise the first.
  useEffect(() => {
    if (!data || jobId) return;
    setJobId((data.jobs.find((j) => j.conclusion === "failure") ?? data.jobs[0])?.id ?? null);
  }, [data, jobId]);

  async function act(kind: "rerun" | "rerun-failed" | "cancel") {
    setBusy(kind);
    setActionErr(null);
    try {
      if (kind === "cancel") await api(`/pipelines/repositories/${repoId}/runs/${runId}/cancel`, { method: "POST" });
      else await api(`/pipelines/repositories/${repoId}/runs/${runId}/rerun`, { method: "POST", json: { failedOnly: kind === "rerun-failed" } });
      setTimeout(() => void reload(), 3000);
    } catch (e) {
      setActionErr(e);
    } finally {
      setBusy(null);
    }
  }

  if (loading && !data) {
    return (
      <div className="flex justify-center py-24">
        <Spinner />
      </div>
    );
  }
  if (!data) return <ErrorBanner error={error ?? "Run not found"} />;
  const { run, jobs, failedStage } = data;
  const job = jobs.find((j) => j.id === jobId);
  const running = run.status !== "completed";

  return (
    <>
      <Link href={`/pipelines?repositoryId=${repoId}`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Pipelines
      </Link>
      <PageHeader
        title={`${run.name} #${run.attempt > 1 ? `${run.id} (attempt ${run.attempt})` : run.id}`}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <RunStatusBadge status={run.status} conclusion={run.conclusion} />
            <span>{run.displayTitle}</span>
            <span>·</span>
            <code className="text-xs">{run.branch}</code>
            <span>·</span>
            <code className="text-xs">{run.headSha.slice(0, 7)}</code>
            <span>· {run.event} by {run.actorLogin} · {timeAgo(run.startedAt)}</span>
          </span>
        }
        actions={
          <>
            <a href={run.htmlUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg border bg-card px-3 text-sm hover:bg-muted">
              <ExternalLink className="h-4 w-4" /> GitHub
            </a>
            <Can permission="pipelines:write">
              {running ? (
                <Button variant="danger" onClick={() => act("cancel")} disabled={busy != null}>
                  <Square className="h-4 w-4" /> Cancel
                </Button>
              ) : (
                <>
                  {run.conclusion === "failure" && (
                    <Button variant="secondary" onClick={() => act("rerun-failed")} disabled={busy != null}>
                      <RotateCcw className="h-4 w-4" /> Re-run failed jobs
                    </Button>
                  )}
                  <Button onClick={() => act("rerun")} disabled={busy != null}>
                    <RotateCcw className="h-4 w-4" /> Re-run all
                  </Button>
                </>
              )}
            </Can>
          </>
        }
      />
      <ErrorBanner error={actionErr} />
      {failedStage && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Failed at <b>{failedStage.job}</b>
            {failedStage.step && (
              <>
                {" "}→ step {failedStage.stepNumber}: <b>{failedStage.step}</b>
              </>
            )}
          </span>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
        <Card className="h-fit">
          <CardHeader>
            <CardTitle>Jobs</CardTitle>
          </CardHeader>
          <div className="py-1">
            {jobs.map((j) => (
              <button
                key={j.id}
                onClick={() => setJobId(j.id)}
                className={cn("flex w-full items-center gap-2 px-4 py-2 text-left text-sm hover:bg-muted/50", j.id === jobId && "bg-muted font-medium")}
              >
                <RunStatusIcon status={j.status} conclusion={j.conclusion} />
                <span className="min-w-0 flex-1 truncate">{j.name}</span>
                <span className="text-xs tabular-nums text-muted-foreground">{duration(span(j.startedAt, j.completedAt))}</span>
              </button>
            ))}
          </div>
        </Card>
        {job ? <JobPanel key={job.id} job={job} repoId={repoId} /> : <Card><CardContent>No jobs.</CardContent></Card>}
      </div>
    </>
  );
}

function JobPanel({ job, repoId }: { job: Job; repoId: string }) {
  const [log, setLog] = useState<{ log: string; truncated: boolean } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const done = job.status === "completed";
  const failedStep = job.steps.find((s) => s.conclusion === "failure");

  async function loadLog() {
    setLoading(true);
    setErr(null);
    try {
      setLog(await api(`/pipelines/repositories/${repoId}/jobs/${job.id}/logs`));
    } catch (e) {
      setErr(e);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (done && job.conclusion !== "skipped") void loadLog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, done]);

  const lines = useMemo(() => {
    if (!log) return [];
    // GitHub log lines start with an ISO timestamp; strip it for readability.
    const all = log.log.split("\n").map((l) => l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /, ""));
    if (!filter) return all;
    const f = filter.toLowerCase();
    return all.filter((l) => l.toLowerCase().includes(f));
  }, [log, filter]);

  return (
    <div className="min-w-0 space-y-4">
      <Card>
        <CardHeader>
          <div>
            <CardTitle>{job.name}</CardTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {job.runnerName ? `Runner ${job.runnerName} · ` : ""}
              {duration(span(job.startedAt, job.completedAt))}
            </p>
          </div>
          <a href={job.htmlUrl} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline">
            Open on GitHub
          </a>
        </CardHeader>
        <ol className="py-1">
          {job.steps.map((s) => (
            <li key={s.number} className={cn("flex items-center gap-2 px-5 py-1.5 text-sm", s === failedStep && "bg-danger/5 font-medium text-danger")}>
              <RunStatusIcon status={s.status} conclusion={s.conclusion} />
              <span className="w-6 text-xs tabular-nums text-muted-foreground">{s.number}</span>
              <span className="min-w-0 flex-1 truncate">{s.name}</span>
              <span className="text-xs tabular-nums text-muted-foreground">{duration(span(s.startedAt, s.completedAt))}</span>
            </li>
          ))}
        </ol>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Log</CardTitle>
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter lines…" className="h-8 w-56" aria-label="Filter log lines" />
        </CardHeader>
        <CardContent>
          <ErrorBanner error={err} />
          {!done ? (
            <p className="text-sm text-muted-foreground">Logs are available once the job finishes.</p>
          ) : loading ? (
            <div className="flex justify-center py-8">
              <Spinner />
            </div>
          ) : log ? (
            <>
              {log.truncated && <p className="mb-2 text-xs text-warning">Log is large; showing the last 400 KB. Open on GitHub for the full log.</p>}
              <pre className="max-h-[600px] overflow-auto rounded-lg bg-[oklch(0.18_0.01_260)] p-4 font-mono text-[11px] leading-relaxed text-[oklch(0.9_0_0)]">
                {lines.map((l, i) => (
                  <div key={i} className={cn(/##\[error\]|\berror\b|failed/i.test(l) && "text-[oklch(0.75_0.16_25)]", /##\[warning\]/i.test(l) && "text-[oklch(0.82_0.14_75)]", l.startsWith("##[group]") && "font-semibold text-[oklch(0.8_0.1_235)]")}>
                    {l.replace(/^##\[(group|endgroup|error|warning)\]/, "") || " "}
                  </div>
                ))}
              </pre>
            </>
          ) : job.conclusion === "skipped" ? (
            <p className="text-sm text-muted-foreground">This job was skipped.</p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
