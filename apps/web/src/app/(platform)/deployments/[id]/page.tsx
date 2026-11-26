"use client";

import { ArrowLeft, Check, ExternalLink, Square, X } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useAuth } from "@/components/auth";
import { RejectDialog, UserChip } from "@/components/deploy";
import { ReleaseStatusBadge } from "@/components/pipeline-status";
import { Button, Card, CardContent, CardHeader, CardTitle, ErrorBanner, PageHeader, Spinner } from "@/components/ui";
import { api, type ReleaseItem } from "@/lib/api";
import { useApi, useRealtime } from "@/lib/hooks";
import { duration, timeAgo } from "@/lib/utils";

interface ReleaseDetail extends ReleaseItem {
  repository: { id: string; fullName: string; htmlUrl: string } | null;
  rollbackOf: ReleaseItem | null;
  canApprove: boolean;
}

export default function ReleasePage() {
  const { id } = useParams<{ id: string }>();
  const { me, can } = useAuth();
  const { data: r, error, loading, reload } = useApi<ReleaseDetail>(`/deployments/${id}`);
  useRealtime<{ id: string }>("deploy:updated", (p) => p.id === id && void reload());
  const [err, setErr] = useState<unknown>(null);
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);

  async function act(path: "approve" | "cancel") {
    setBusy(true);
    setErr(null);
    try {
      await api(`/deployments/${id}/${path}`, { method: "POST" });
      await reload();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  if (loading && !r) {
    return (
      <div className="flex justify-center py-24">
        <Spinner />
      </div>
    );
  }
  if (!r) return <ErrorBanner error={error ?? "Release not found"} />;

  const active = ["PENDING_APPROVAL", "QUEUED", "IN_PROGRESS"].includes(r.status);
  const mine = r.requestedById === me.user.id;
  const ref = r.sha ?? r.ref;
  const commitUrl = r.repository && r.sha ? `${r.repository.htmlUrl}/commit/${r.sha}` : null;

  const timeline: { label: string; at: string | null; who?: ReleaseItem["requestedBy"]; detail?: string }[] = [
    { label: "Requested", at: r.createdAt, who: r.requestedBy, detail: r.notes ?? undefined },
    ...(r.approvedAt ? [{ label: r.status === "REJECTED" ? "Rejected" : "Approved", at: r.approvedAt, who: r.approvedBy, detail: r.rejectedReason ?? undefined }] : []),
    ...(r.startedAt ? [{ label: "Started", at: r.startedAt }] : []),
    ...(r.finishedAt ? [{ label: r.status === "SUCCESS" ? "Succeeded" : r.status === "CANCELLED" ? "Cancelled" : r.status === "REJECTED" ? "Closed" : "Failed", at: r.finishedAt, detail: r.healthDetail ?? undefined }] : []),
  ];

  return (
    <>
      <Link href="/deployments" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Deployments
      </Link>
      <PageHeader
        title={`${r.action === "DEPLOY" ? "Deploy" : r.action === "ROLLBACK" ? "Rollback" : "Restart"} ${r.project.name} → ${r.environment.name}`}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <ReleaseStatusBadge status={r.status} />
            <span>
              ref{" "}
              {commitUrl ? (
                <a href={commitUrl} target="_blank" rel="noreferrer" className="font-mono text-xs text-primary hover:underline">
                  {ref.slice(0, 7)}
                </a>
              ) : (
                <code className="text-xs">{ref}</code>
              )}
            </span>
            {r.version && <span>· version <code className="text-xs">{r.version}</code></span>}
            {r.repository && <span>· {r.repository.fullName}</span>}
          </span>
        }
        actions={
          <>
            {r.runUrl && (
              <a href={r.runUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg border bg-card px-3 text-sm hover:bg-muted">
                <ExternalLink className="h-4 w-4" /> Workflow run
              </a>
            )}
            {r.status === "PENDING_APPROVAL" && can("deployments:approve") && !mine && (
              <>
                <Button variant="secondary" onClick={() => setRejecting(true)} disabled={busy}>
                  <X className="h-4 w-4" /> Reject
                </Button>
                <Button variant="success" onClick={() => act("approve")} disabled={busy}>
                  <Check className="h-4 w-4" /> Approve and deploy
                </Button>
              </>
            )}
            {active && (mine || can("deployments:approve")) && (
              <Button variant="ghost" onClick={() => act("cancel")} disabled={busy}>
                <Square className="h-4 w-4" /> Cancel
              </Button>
            )}
          </>
        }
      />
      <ErrorBanner error={err} />
      {r.status === "PENDING_APPROVAL" && mine && (
        <p className="mb-4 rounded-lg bg-warning/10 px-4 py-3 text-sm text-warning">Waiting for another approver. You can't approve your own request.</p>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Timeline</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="relative space-y-5 border-l pl-5">
              {timeline.map((t, i) => (
                <li key={i}>
                  <span className="absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full bg-primary" />
                  <div className="text-sm font-medium">
                    {t.label} {t.who && <span className="font-normal text-muted-foreground">by <UserChip user={t.who} /></span>}
                  </div>
                  <div className="text-xs text-muted-foreground">{t.at ? `${new Date(t.at).toLocaleString()} (${timeAgo(t.at)})` : ""}</div>
                  {t.detail && <p className="mt-1 whitespace-pre-wrap text-sm">{t.detail}</p>}
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Details</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="space-y-2 text-sm">
              <Row k="Environment" v={r.environment.name} />
              <Row k="Duration" v={duration(r.startedAt && r.finishedAt ? new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime() : null)} />
              <Row k="Health" v={r.healthStatus ?? "–"} />
              {r.rollbackOf && (
                <Row
                  k="Rolled back"
                  v={
                    <Link href={`/deployments/${r.rollbackOf.id}`} className="text-primary hover:underline">
                      {(r.rollbackOf.sha ?? r.rollbackOf.ref).slice(0, 7)}
                    </Link>
                  }
                />
              )}
            </dl>
          </CardContent>
        </Card>
      </div>
      {rejecting && <RejectDialog release={r} onClose={() => setRejecting(false)} onDone={() => void reload()} />}
    </>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="text-right">{v}</dd>
    </div>
  );
}
