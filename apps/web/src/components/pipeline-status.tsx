"use client";

import { CheckCircle2, CircleDashed, Loader2, MinusCircle, XCircle } from "lucide-react";
import type { ReleaseStatus } from "@/lib/api";
import { Badge } from "./ui";

/** GitHub Actions run / job / step status, with icon + text (never color alone). */
export function RunStatusBadge({ status, conclusion }: { status: string | null; conclusion: string | null }) {
  if (status !== "completed") {
    return status === "in_progress" ? (
      <Badge tone="info"><Loader2 className="h-3 w-3 animate-spin" />Running</Badge>
    ) : (
      <Badge tone="info"><CircleDashed className="h-3 w-3" />{status === "waiting" ? "Waiting" : "Queued"}</Badge>
    );
  }
  switch (conclusion) {
    case "success":
      return <Badge tone="success"><CheckCircle2 className="h-3 w-3" />Success</Badge>;
    case "failure":
    case "timed_out":
    case "startup_failure":
      return <Badge tone="danger"><XCircle className="h-3 w-3" />{conclusion === "failure" ? "Failed" : conclusion.replace(/_/g, " ")}</Badge>;
    case "cancelled":
      return <Badge><MinusCircle className="h-3 w-3" />Cancelled</Badge>;
    case "skipped":
      return <Badge><MinusCircle className="h-3 w-3" />Skipped</Badge>;
    default:
      return <Badge>{conclusion ?? "unknown"}</Badge>;
  }
}

export function RunStatusIcon({ status, conclusion }: { status: string | null; conclusion: string | null }) {
  const cls = "h-4 w-4 shrink-0";
  if (status !== "completed") return <Loader2 className={`${cls} animate-spin text-info`} aria-label="running" />;
  if (conclusion === "success") return <CheckCircle2 className={`${cls} text-success`} aria-label="success" />;
  if (conclusion === "failure" || conclusion === "timed_out") return <XCircle className={`${cls} text-danger`} aria-label="failed" />;
  return <MinusCircle className={`${cls} text-muted-foreground`} aria-label={conclusion ?? "skipped"} />;
}

const RELEASE: Record<ReleaseStatus, { label: string; tone: "success" | "danger" | "info" | "warning" | "muted" }> = {
  PENDING_APPROVAL: { label: "Waiting for approval", tone: "warning" },
  REJECTED: { label: "Rejected", tone: "muted" },
  QUEUED: { label: "Queued", tone: "info" },
  IN_PROGRESS: { label: "Deploying", tone: "info" },
  SUCCESS: { label: "Succeeded", tone: "success" },
  FAILURE: { label: "Failed", tone: "danger" },
  CANCELLED: { label: "Cancelled", tone: "muted" },
};

export function ReleaseStatusBadge({ status }: { status: ReleaseStatus }) {
  const s = RELEASE[status];
  const Icon = status === "SUCCESS" ? CheckCircle2 : status === "FAILURE" ? XCircle : status === "IN_PROGRESS" ? Loader2 : status === "QUEUED" || status === "PENDING_APPROVAL" ? CircleDashed : MinusCircle;
  return (
    <Badge tone={s.tone}>
      <Icon className={`h-3 w-3 ${status === "IN_PROGRESS" ? "animate-spin" : ""}`} />
      {s.label}
    </Badge>
  );
}
