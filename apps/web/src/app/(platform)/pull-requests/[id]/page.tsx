"use client";

import {
  ArrowLeft,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  ExternalLink,
  FileCode2,
  GitBranch,
  GitMerge,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  UserPlus,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useMemo, useState } from "react";
import { Can, useAuth } from "@/components/auth";
import { CheckStatusBadge, CheckStatusIcon, ScoreBadge, SeverityBadge } from "@/components/status";
import { Avatar, Badge, Button, Card, CardContent, CardHeader, CardTitle, Dialog, Empty, ErrorBanner, Input, Select, Spinner, Tabs, Textarea } from "@/components/ui";
import { api, type Finding, type Integrations, type PrDetail, type PrFile } from "@/lib/api";
import { useApi, useRealtime } from "@/lib/hooks";
import { duration, timeAgo } from "@/lib/utils";

type Tab = "checks" | "findings" | "files" | "reviews" | "history";

export default function PullRequestPage() {
  const { id } = useParams<{ id: string }>();
  const { data: pr, error, loading, reload } = useApi<PrDetail>(`/pull-requests/${id}`);
  const [tab, setTab] = useState<Tab>("checks");
  useRealtime("checks:updated", () => void reload(), `pr:${id}`);
  useRealtime("pr:updated", () => void reload(), `pr:${id}`);

  if (loading && !pr) return <div className="flex justify-center py-24"><Spinner /></div>;
  if (error) return <ErrorBanner error={error} />;
  if (!pr) return null;

  const findings = pr.report?.findings ?? [];
  const blocking = findings.filter((f) => !f.advisory && ["CRITICAL", "HIGH"].includes(f.severity));

  return (
    <>
      <Link href="/pull-requests" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Pull requests
      </Link>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">
            {pr.title} <span className="font-normal text-muted-foreground">#{pr.number}</span>
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <Badge tone={pr.state === "OPEN" ? "success" : pr.state === "MERGED" ? "primary" : "muted"}>{pr.draft ? "draft" : pr.state.toLowerCase()}</Badge>
            <span className="inline-flex items-center gap-1"><Avatar src={pr.authorAvatarUrl} name={pr.authorLogin} size={16} /> {pr.authorLogin}</span>
            <span>wants to merge</span>
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs"><GitBranch className="mr-1 inline h-3 w-3" />{pr.headRef}</code>
            <span>into</span>
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{pr.baseRef}</code>
            <span>· {pr.repository.fullName}</span>
            <span>· opened {timeAgo(pr.openedAt)}</span>
          </div>
        </div>
        <a href={pr.htmlUrl} target="_blank" rel="noreferrer">
          <Button variant="secondary" size="sm"><ExternalLink className="h-3.5 w-3.5" /> View on GitHub</Button>
        </a>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <Tabs<Tab>
            value={tab}
            onChange={setTab}
            tabs={[
              { value: "checks", label: <>Checks <Count n={pr.report?.results.length} /></> },
              { value: "findings", label: <>Findings <Count n={findings.length} danger={blocking.length > 0} /></> },
              { value: "files", label: <>Files <Count n={pr.changedFiles} /></> },
              { value: "reviews", label: <>Reviews <Count n={pr.reviews.length} /></> },
              { value: "history", label: "History" },
            ]}
          />
          {tab === "checks" && <ChecksTab pr={pr} />}
          {tab === "findings" && <FindingsTab findings={findings} />}
          {tab === "files" && <FilesTab id={pr.id} findings={findings} />}
          {tab === "reviews" && <ReviewsTab pr={pr} />}
          {tab === "history" && <HistoryTab pr={pr} />}
        </div>

        <div className="space-y-4">
          <MergePanel pr={pr} onChange={reload} />
          <ReviewPanel pr={pr} onChange={reload} />
          {pr.body && (
            <Card>
              <CardHeader><CardTitle>Description</CardTitle></CardHeader>
              <CardContent><p className="whitespace-pre-wrap text-sm text-muted-foreground">{pr.body}</p></CardContent>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function Count({ n, danger }: { n?: number | null; danger?: boolean }) {
  if (!n) return null;
  return <span className={`ml-1 rounded-full px-1.5 text-[11px] ${danger ? "bg-danger/15 text-danger" : "bg-muted text-muted-foreground"}`}>{n}</span>;
}

/* ------------------------------------------------------------------ merge gate */

function MergePanel({ pr, onChange }: { pr: PrDetail; onChange: () => void }) {
  const { me } = useAuth();
  const [method, setMethod] = useState("squash");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const ai = useApi<Integrations>("/platform/integrations").data?.ai;

  async function run(action: string, path: string, json?: unknown) {
    setBusy(action);
    setErr(null);
    try {
      await api(path, { method: "POST", json: json ?? {} });
      onChange();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(null);
    }
  }

  const r = pr.readiness;
  return (
    <Card className={r.passed ? "border-success/40" : ""}>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2">
            {r.passed ? <CheckCircle2 className="h-4 w-4 text-success" /> : <CircleAlert className="h-4 w-4 text-warning" />}
            {r.passed ? "Eligible to merge" : "Not eligible to merge"}
          </CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">Checks passed + human approval + no conflicts. GitHub rulesets enforce the same rules.</p>
        </div>
        <ScoreBadge score={pr.report?.qualityScore} />
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="space-y-1.5 text-sm">
          <GateRow ok={pr.gate.passed} label="Automated checks" detail={pr.gate.passed ? "All mandatory checks passed" : pr.gate.reasons[0]} />
          <GateRow ok={r.approvals > 0 && !pr.latestReviews.some((x) => x.state === "CHANGES_REQUESTED")} label="Human review" detail={`${r.approvals} approval(s)${pr.latestReviews.some((x) => x.state === "CHANGES_REQUESTED") ? ", changes requested" : ""}`} />
          <GateRow ok={pr.mergeableState !== "dirty"} label="Merge conflicts" detail={pr.mergeableState === "dirty" ? "Conflicts with base branch" : "No conflicts"} />
          <GateRow ok={!pr.draft} label="Ready for review" detail={pr.draft ? "Draft" : "Yes"} />
        </ul>
        {!r.passed && r.reasons.length > 0 && (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">All blockers ({r.reasons.length})</summary>
            <ul className="mt-1 list-disc pl-4">{r.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
          </details>
        )}
        <ErrorBanner error={err} />
        {pr.state === "OPEN" && (
          <div className="flex flex-wrap gap-2 border-t pt-3">
            <Can permission="prs:merge">
              <div className="flex w-full gap-2">
                <Select value={method} onChange={(e) => setMethod(e.target.value)} className="flex-1" aria-label="Merge method">
                  <option value="squash">Squash and merge</option>
                  <option value="merge">Create merge commit</option>
                  <option value="rebase">Rebase and merge</option>
                </Select>
                <Button variant="success" disabled={!r.passed} loading={busy === "merge"} onClick={() => run("merge", `/pull-requests/${pr.id}/merge`, { method })}>
                  <GitMerge className="h-4 w-4" /> Merge
                </Button>
              </div>
            </Can>
            <Can permission="checks:rerun">
              <Button variant="secondary" size="sm" loading={busy === "rerun"} onClick={() => run("rerun", `/pull-requests/${pr.id}/rerun-checks`)}>
                <RefreshCw className="h-3.5 w-3.5" /> Re-run checks
              </Button>
            </Can>
            {!me.user.external && (
              <Can permission="checks:rerun">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy === "ai"}
                  disabled={ai === false}
                  title={ai === false ? "Set ANTHROPIC_API_KEY on the API and enable AI review on the project" : "Ask Claude for advisory suggestions. They never affect the score or the gate."}
                  onClick={async () => {
                    setBusy("ai");
                    setErr(null);
                    setAiNote(null);
                    try {
                      const r = await api<{ findings: unknown[]; skipped: string[] }>(`/pull-requests/${pr.id}/ai-review`, { method: "POST" });
                      setAiNote(`AI review added ${r.findings.length} advisory suggestion(s)${r.skipped.length ? `; skipped ${r.skipped.length} file(s)` : ""}. See the Findings tab.`);
                      onChange();
                    } catch (e) {
                      setErr(e);
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  <Bot className="h-3.5 w-3.5" /> AI review
                </Button>
              </Can>
            )}
            {aiNote && <p className="w-full text-xs text-muted-foreground">{aiNote}</p>}
            <Can permission="prs:merge">
              <Button variant="ghost" size="sm" className="text-danger" loading={busy === "close"} onClick={() => run("close", `/pull-requests/${pr.id}/close`)}>
                Close PR
              </Button>
            </Can>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function GateRow({ ok, label, detail }: { ok: boolean; label: string; detail?: string }) {
  return (
    <li className="flex items-start gap-2">
      {ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />}
      <div>
        <div className="font-medium">{label}</div>
        {detail && <div className="text-xs text-muted-foreground">{detail}</div>}
      </div>
    </li>
  );
}

/* ------------------------------------------------------------------ review actions */

function ReviewPanel({ pr, onChange }: { pr: PrDetail; onChange: () => void }) {
  const { me } = useAuth();
  const [dialog, setDialog] = useState<null | "APPROVE" | "REQUEST_CHANGES" | "COMMENT" | "reviewers">(null);
  const [body, setBody] = useState("");
  const [reviewers, setReviewers] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const own = pr.authorLogin === me.user.login;

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      if (dialog === "reviewers") {
        await api(`/pull-requests/${pr.id}/reviewers`, { method: "POST", json: { reviewers: reviewers.split(",").map((s) => s.trim()).filter(Boolean) } });
      } else {
        await api(`/pull-requests/${pr.id}/reviews`, { method: "POST", json: { event: dialog, body: body || undefined } });
      }
      setDialog(null);
      setBody("");
      onChange();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Review</CardTitle>
        <span className="text-xs text-muted-foreground">
          {pr.reviewResponseMinutes != null ? `first response in ${pr.reviewResponseMinutes < 60 ? `${pr.reviewResponseMinutes}m` : `${Math.round(pr.reviewResponseMinutes / 60)}h`}` : "awaiting first review"}
        </span>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5">
          {pr.requestedReviewers.map((r) => (
            <div key={r} className="flex items-center justify-between text-sm"><span>{r}</span><Badge>requested</Badge></div>
          ))}
          {pr.latestReviews.map((r) => (
            <div key={r.reviewerLogin} className="flex items-center justify-between text-sm">
              <span>{r.reviewerLogin}</span>
              <Badge tone={r.state === "APPROVED" ? "success" : r.state === "CHANGES_REQUESTED" ? "danger" : "muted"}>{r.state.replace("_", " ").toLowerCase()}</Badge>
            </div>
          ))}
          {!pr.requestedReviewers.length && !pr.latestReviews.length && <p className="text-sm text-muted-foreground">No reviewers yet.</p>}
        </div>
        {pr.state === "OPEN" && (
          <Can permission="prs:review">
            <div className="flex flex-wrap gap-2 border-t pt-3">
              <Button size="sm" variant="success" disabled={own} title={own ? "You cannot approve your own PR" : undefined} onClick={() => setDialog("APPROVE")}>Approve</Button>
              <Button size="sm" variant="secondary" onClick={() => setDialog("REQUEST_CHANGES")}>Request changes</Button>
              <Button size="sm" variant="ghost" onClick={() => setDialog("COMMENT")}><MessageSquare className="h-3.5 w-3.5" /> Comment</Button>
              {!me.user.external && <Button size="sm" variant="ghost" onClick={() => setDialog("reviewers")}><UserPlus className="h-3.5 w-3.5" /> Assign</Button>}
            </div>
            {!me.user.hasGithubToken && <p className="text-xs text-warning">Sign in with GitHub to review. Reviews are submitted as you, never by the platform.</p>}
          </Can>
        )}
      </CardContent>

      <Dialog
        open={dialog !== null}
        onClose={() => setDialog(null)}
        title={dialog === "reviewers" ? "Assign reviewers" : dialog === "APPROVE" ? "Approve pull request" : dialog === "REQUEST_CHANGES" ? "Request changes" : "Comment"}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant={dialog === "APPROVE" ? "success" : "primary"} loading={busy} onClick={submit}>Submit</Button>
          </>
        }
      >
        {dialog === "reviewers" ? (
          <Input placeholder="GitHub usernames, comma separated" value={reviewers} onChange={(e) => setReviewers(e.target.value)} />
        ) : (
          <>
            {dialog === "APPROVE" && !pr.gate.passed && (
              <div className="mb-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
                Automated checks have not passed. Your approval will be recorded, but merging stays blocked until checks pass.
              </div>
            )}
            <Textarea placeholder={dialog === "APPROVE" ? "Optional comment" : "Explain what needs to change"} value={body} onChange={(e) => setBody(e.target.value)} />
          </>
        )}
        <div className="mt-3"><ErrorBanner error={err} /></div>
      </Dialog>
    </Card>
  );
}

/* ------------------------------------------------------------------ tabs */

function ChecksTab({ pr }: { pr: PrDetail }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!pr.report) {
    return (
      <Card>
        <Empty title="No check report for the latest commit">
          The Accesco PR checks workflow reports here after it runs on <code className="font-mono">{pr.headSha.slice(0, 7)}</code>. New commits trigger checks automatically.
        </Empty>
      </Card>
    );
  }
  const r = pr.report;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2">Consolidated PR report <CheckStatusBadge status={r.status} /></CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            Commit <code className="font-mono">{pr.headSha.slice(0, 7)}</code> · coverage {r.coverage != null ? `${r.coverage.toFixed(1)}%` : "n/a"} · {timeAgo(r.completedAt ?? r.createdAt)}
          </p>
        </div>
        {r.runUrl && <a href={r.runUrl} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline">Workflow run ↗</a>}
      </CardHeader>
      <ul className="divide-y">
        {r.results.map((c) => (
          <li key={c.id}>
            <button className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-muted/40" onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>
              <CheckStatusIcon status={c.status} />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">
                  {c.key} <span className="font-normal text-muted-foreground">· {c.tool}</span>
                  {!c.mandatory && <Badge className="ml-2">optional</Badge>}
                </div>
                {c.summary && <div className="truncate text-xs text-muted-foreground">{c.summary}</div>}
              </div>
              <span className="text-xs tabular-nums text-muted-foreground">{duration(c.durationMs)}</span>
              {c.log ? open === c.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" /> : <span className="w-4" />}
            </button>
            {open === c.id && c.log && (
              <pre className="mx-5 mb-3 max-h-80 overflow-auto rounded-lg bg-sidebar p-3 font-mono text-xs leading-relaxed text-sidebar-foreground">{c.log}</pre>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

const CATEGORY_LABEL: Record<Finding["category"], string> = {
  SECURITY: "Security (SAST)",
  SECRET: "Secrets",
  DEPENDENCY: "Vulnerable dependencies",
  QUALITY: "Code quality",
  STYLE: "Formatting",
  TEST: "Tests",
  LICENSE: "Licenses",
  AI_SUGGESTION: "AI review suggestions",
};

function FindingsTab({ findings }: { findings: Finding[] }) {
  const groups = useMemo(() => {
    const order: Finding["category"][] = ["SECRET", "SECURITY", "DEPENDENCY", "LICENSE", "QUALITY", "TEST", "STYLE", "AI_SUGGESTION"];
    return order.map((c) => ({ category: c, items: findings.filter((f) => f.category === c) })).filter((g) => g.items.length);
  }, [findings]);
  if (!findings.length) return <Card><Empty title="No findings" icon={<CheckCircle2 className="h-6 w-6 text-success" />}>No security, quality or dependency issues were reported.</Empty></Card>;
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <Card key={g.category}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {g.category === "AI_SUGGESTION" ? <Bot className="h-4 w-4" /> : g.category === "SECRET" || g.category === "SECURITY" ? <ShieldAlert className="h-4 w-4" /> : <FileCode2 className="h-4 w-4" />}
              {CATEGORY_LABEL[g.category]} <span className="font-normal text-muted-foreground">({g.items.length})</span>
            </CardTitle>
            {g.category === "AI_SUGGESTION" && <Badge tone="info">advisory only</Badge>}
          </CardHeader>
          <ul className="divide-y">
            {g.items.map((f) => (
              <li key={f.id} className="flex items-start gap-3 px-5 py-3">
                <SeverityBadge severity={f.severity} />
                <div className="min-w-0 flex-1">
                  <div className="text-sm">{f.title}</div>
                  <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                    <span>{f.tool}</span>
                    {f.ruleId && <code className="font-mono">{f.ruleId}</code>}
                    {f.file && <code className="font-mono">{f.file}{f.line ? `:${f.line}` : ""}</code>}
                  </div>
                  {f.message && f.message !== f.title && <p className="mt-1 text-xs text-muted-foreground">{f.message}</p>}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </div>
  );
}

function FilesTab({ id, findings }: { id: string; findings: Finding[] }) {
  const { data, error, loading } = useApi<PrFile[]>(`/pull-requests/${id}/files`);
  if (loading) return <div className="flex justify-center py-12"><Spinner /></div>;
  if (error) return <ErrorBanner error={error} />;
  if (!data?.length) return <Card><Empty title="No changed files" /></Card>;
  return (
    <div className="space-y-3">
      {data.map((f) => {
        const fileFindings = findings.filter((x) => x.file === f.filename);
        return (
          <Card key={f.filename} className="overflow-hidden">
            <div className="flex items-center gap-2 border-b bg-muted/50 px-4 py-2 text-xs">
              <code className="flex-1 truncate font-mono font-medium">{f.previousFilename ? `${f.previousFilename} → ` : ""}{f.filename}</code>
              {fileFindings.length > 0 && <Badge tone="warning">{fileFindings.length} finding{fileFindings.length > 1 ? "s" : ""}</Badge>}
              <span className="font-mono text-success">+{f.additions}</span>
              <span className="font-mono text-danger">−{f.deletions}</span>
            </div>
            {f.patch ? <Diff patch={f.patch} findings={fileFindings} /> : <p className="px-4 py-3 text-xs text-muted-foreground">Binary or large file. Diff not shown.</p>}
          </Card>
        );
      })}
    </div>
  );
}

function Diff({ patch, findings }: { patch: string; findings: Finding[] }) {
  const lines = useMemo(() => {
    let newLine = 0;
    return patch.split("\n").map((text) => {
      const hunk = text.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
      if (hunk) {
        newLine = Number(hunk[1]) - 1;
        return { text, kind: "hunk" as const, n: null };
      }
      if (text.startsWith("-")) return { text, kind: "del" as const, n: null };
      newLine++;
      return { text, kind: text.startsWith("+") ? ("add" as const) : ("ctx" as const), n: newLine };
    });
  }, [patch]);
  return (
    <div className="overflow-x-auto">
      <table className="w-full font-mono text-xs leading-5">
        <tbody>
          {lines.map((l, i) => {
            const notes = l.n != null ? findings.filter((f) => f.line === l.n) : [];
            return (
              <FragmentRow key={i} l={l} notes={notes} />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function FragmentRow({ l, notes }: { l: { text: string; kind: "hunk" | "add" | "del" | "ctx"; n: number | null }; notes: Finding[] }) {
  return (
    <>
      <tr className={l.kind === "add" ? "diff-add" : l.kind === "del" ? "diff-del" : l.kind === "hunk" ? "diff-hunk" : ""}>
        <td className="w-12 select-none pr-2 text-right text-muted-foreground/70">{l.n ?? ""}</td>
        <td className="whitespace-pre pr-4">{l.text}</td>
      </tr>
      {notes.map((f) => (
        <tr key={f.id}>
          <td />
          <td className="py-1 pr-4 font-sans">
            <div className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-2 py-1.5">
              <SeverityBadge severity={f.severity} />
              <span>{f.title} <span className="text-muted-foreground">({f.tool})</span></span>
            </div>
          </td>
        </tr>
      ))}
    </>
  );
}

function ReviewsTab({ pr }: { pr: PrDetail }) {
  const comments = useApi<{ id: number; kind: string; author: string; avatarUrl: string; body: string; createdAt: string; path: string | null; line: number | null }[]>(`/pull-requests/${pr.id}/comments`);
  const timeline = [
    ...pr.reviews.map((r) => ({ id: `r${r.id}`, at: r.submittedAt, who: r.reviewerLogin, avatar: null as string | null, kind: r.state, body: r.body, path: null as string | null })),
    ...(comments.data ?? []).map((c) => ({ id: `c${c.id}`, at: c.createdAt, who: c.author, avatar: c.avatarUrl, kind: "COMMENT", body: c.body, path: c.path ? `${c.path}${c.line ? `:${c.line}` : ""}` : null })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return (
    <Card>
      {comments.error && <div className="p-4"><ErrorBanner error={comments.error} /></div>}
      {!timeline.length ? (
        <Empty title="No reviews or comments yet" />
      ) : (
        <ul className="divide-y">
          {timeline.map((t) => (
            <li key={t.id} className="flex gap-3 px-5 py-3">
              <Avatar src={t.avatar} name={t.who} size={24} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{t.who}</span>
                  {t.kind !== "COMMENT" && <Badge tone={t.kind === "APPROVED" ? "success" : t.kind === "CHANGES_REQUESTED" ? "danger" : "muted"}>{t.kind.replace("_", " ").toLowerCase()}</Badge>}
                  {t.path && <code className="font-mono text-xs text-muted-foreground">{t.path}</code>}
                  <span className="text-xs text-muted-foreground">{timeAgo(t.at)}</span>
                </div>
                {t.body && <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{t.body}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function HistoryTab({ pr }: { pr: PrDetail }) {
  return (
    <Card>
      <CardHeader><CardTitle>Check runs on this PR</CardTitle></CardHeader>
      {!pr.reportHistory.length ? (
        <Empty title="No check history" />
      ) : (
        <ul className="divide-y">
          {pr.reportHistory.map((h) => (
            <li key={h.id} className="flex items-center gap-3 px-5 py-3 text-sm">
              <CheckStatusBadge status={h.status} />
              <code className="font-mono text-xs">{h.headSha.slice(0, 7)}</code>
              {h.headSha === pr.headSha && <Badge tone="primary">latest</Badge>}
              <ScoreBadge score={h.qualityScore} />
              <span className="ml-auto text-xs text-muted-foreground">{timeAgo(h.createdAt)}</span>
              {h.runUrl && <a href={h.runUrl} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline">run ↗</a>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
