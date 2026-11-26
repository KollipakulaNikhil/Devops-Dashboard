"use client";

import { CheckCircle2, CircleDashed, Loader2, MinusCircle, TriangleAlert, XCircle } from "lucide-react";
import type { CheckStatus, Severity } from "@/lib/api";
import { scoreTone } from "@/lib/utils";
import { Badge } from "./ui";

export function CheckStatusBadge({ status }: { status: CheckStatus | null | undefined }) {
  switch (status) {
    case "PASSED":
      return <Badge tone="success"><CheckCircle2 className="h-3 w-3" />Passed</Badge>;
    case "FAILED":
      return <Badge tone="danger"><XCircle className="h-3 w-3" />Failed</Badge>;
    case "ERROR":
      return <Badge tone="danger"><TriangleAlert className="h-3 w-3" />Error</Badge>;
    case "RUNNING":
      return <Badge tone="info"><Loader2 className="h-3 w-3 animate-spin" />Running</Badge>;
    case "QUEUED":
      return <Badge tone="info"><CircleDashed className="h-3 w-3" />Queued</Badge>;
    case "SKIPPED":
      return <Badge><MinusCircle className="h-3 w-3" />Skipped</Badge>;
    default:
      return <Badge><CircleDashed className="h-3 w-3" />No report</Badge>;
  }
}

export function CheckStatusIcon({ status }: { status: CheckStatus }) {
  const cls = "h-4 w-4 shrink-0";
  if (status === "PASSED") return <CheckCircle2 className={`${cls} text-success`} />;
  if (status === "FAILED") return <XCircle className={`${cls} text-danger`} />;
  if (status === "ERROR") return <TriangleAlert className={`${cls} text-danger`} />;
  if (status === "RUNNING" || status === "QUEUED") return <Loader2 className={`${cls} animate-spin text-info`} />;
  return <MinusCircle className={`${cls} text-muted-foreground`} />;
}

const SEVERITY_TONE: Record<Severity, "danger" | "warning" | "info" | "muted"> = {
  CRITICAL: "danger",
  HIGH: "danger",
  MEDIUM: "warning",
  LOW: "info",
  INFO: "muted",
};

export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <Badge tone={SEVERITY_TONE[severity]} className={severity === "CRITICAL" ? "font-bold" : undefined}>
      {severity.toLowerCase()}
    </Badge>
  );
}

export function ScoreBadge({ score, label = "" }: { score: number | null | undefined; label?: string }) {
  return (
    <Badge tone={scoreTone(score)} className="tabular-nums">
      {label}
      {score ?? "–"}
    </Badge>
  );
}

export function HealthDot({ health }: { health: string }) {
  const color = health === "healthy" ? "bg-success" : health === "degraded" ? "bg-warning" : health === "critical" ? "bg-danger" : "bg-muted-foreground/40";
  return <span className={`inline-block h-2 w-2 rounded-full ${color}`} aria-label={health} title={health} />;
}

export function DeploymentStateBadge({ state }: { state: string }) {
  const tone = state === "success" ? "success" : state === "failure" || state === "error" ? "danger" : state === "in_progress" || state === "pending" ? "info" : "muted";
  return <Badge tone={tone}>{state.replace("_", " ")}</Badge>;
}
