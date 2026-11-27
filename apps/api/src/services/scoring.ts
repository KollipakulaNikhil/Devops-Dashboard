import type { CheckStatus, FindingCategory, Severity } from "@prisma/client";

export interface ScoredResult {
  key: string;
  mandatory: boolean;
  status: CheckStatus;
}

export interface ScoredFinding {
  severity: Severity;
  category: FindingCategory;
  advisory: boolean;
}

export const SEVERITY_PENALTY: Record<Severity, number> = {
  CRITICAL: 25,
  HIGH: 10,
  MEDIUM: 3,
  LOW: 1,
  INFO: 0,
};

/** Result key marking a report that came from a local security-only scan. */
export const LOCAL_SCAN_KEY = "local-scan";
export const FAILED_MANDATORY_PENALTY = 15;
export const FAILED_OPTIONAL_PENALTY = 5;
export const COVERAGE_TARGET = 70;
export const COVERAGE_PENALTY = 10;

/** 0-100 PR quality score. Advisory (AI) findings never affect the score. */
export function qualityScore(results: ScoredResult[], findings: ScoredFinding[], coverage?: number | null): number {
  let score = 100;
  for (const r of results) {
    if (r.status === "FAILED" || r.status === "ERROR") {
      score -= r.mandatory ? FAILED_MANDATORY_PENALTY : FAILED_OPTIONAL_PENALTY;
    }
  }
  for (const f of findings) {
    if (!f.advisory) score -= SEVERITY_PENALTY[f.severity];
  }
  if (coverage != null && coverage < COVERAGE_TARGET) score -= COVERAGE_PENALTY;
  return Math.max(0, Math.min(100, Math.round(score)));
}

const BLOCKING_CATEGORIES: FindingCategory[] = ["SECURITY", "SECRET", "DEPENDENCY"];

export interface Gate {
  passed: boolean;
  reasons: string[];
}

/** Per-project security policy (Module 9). Stored as Project.securityPolicy. */
export interface SecurityPolicy {
  /** Findings at or above this severity in a blocking category block merges. */
  blockSeverity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  /** Categories whose findings can block. */
  blockCategories: FindingCategory[];
  /** Any leaked secret blocks regardless of severity. */
  blockOnAnySecret: boolean;
  /** Optional minimum quality score (0 = off). */
  minQualityScore: number;
}

export const DEFAULT_SECURITY_POLICY: SecurityPolicy = {
  blockSeverity: "HIGH",
  blockCategories: BLOCKING_CATEGORIES,
  blockOnAnySecret: true,
  minQualityScore: 0,
};

const SEVERITY_RANK: Record<Severity, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 };

export function resolvePolicy(raw: unknown): SecurityPolicy {
  const p = (raw && typeof raw === "object" ? raw : {}) as Partial<SecurityPolicy>;
  return { ...DEFAULT_SECURITY_POLICY, ...p };
}

/**
 * Automated gate: are the *checks* in a state that allows merging?
 * This never approves a PR. Human approval is evaluated separately in
 * {@link mergeReadiness}, and GitHub branch protection enforces both.
 * AI (advisory) findings never block.
 */
export function automatedGate(
  results: ScoredResult[],
  findings: ScoredFinding[],
  policy: SecurityPolicy = DEFAULT_SECURITY_POLICY,
  score?: number,
): Gate {
  const reasons: string[] = [];
  const pending = results.filter((r) => r.status === "QUEUED" || r.status === "RUNNING");
  if (pending.length) reasons.push(`${pending.length} check(s) still running`);

  for (const r of results) {
    if (r.mandatory && (r.status === "FAILED" || r.status === "ERROR")) {
      reasons.push(`Mandatory check "${r.key}" failed`);
    }
  }
  const threshold = SEVERITY_RANK[policy.blockSeverity];
  const blocking = findings.filter(
    (f) =>
      !f.advisory &&
      ((policy.blockOnAnySecret && f.category === "SECRET") ||
        (policy.blockCategories.includes(f.category) && SEVERITY_RANK[f.severity] >= threshold)),
  );
  if (blocking.length) {
    reasons.push(`${blocking.length} security finding(s) blocked by policy (${policy.blockSeverity.toLowerCase()} or above)`);
  }
  if (policy.minQualityScore > 0 && score != null && score < policy.minQualityScore) {
    reasons.push(`Quality score ${score} is below the project minimum of ${policy.minQualityScore}`);
  }
  if (!results.length) reasons.push("No check report received yet");
  if (results.some((r) => r.key === LOCAL_SCAN_KEY)) {
    reasons.push("Only a local security scan exists for this commit; the full CI checks are required to merge");
  }

  return { passed: reasons.length === 0, reasons };
}

export interface MergeReadinessInput {
  gate: Gate;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  mergeableState?: string | null;
  /** Latest review state per reviewer. */
  latestReviews: { reviewerLogin: string; state: string }[];
  requiredApprovals?: number;
}

export function mergeReadiness(input: MergeReadinessInput): Gate & { approvals: number } {
  const reasons = [...input.gate.reasons];
  const approvals = input.latestReviews.filter((r) => r.state === "APPROVED").length;
  const required = input.requiredApprovals ?? 1;

  if (input.state !== "OPEN") reasons.push(`Pull request is ${input.state.toLowerCase()}`);
  if (input.draft) reasons.push("Pull request is a draft");
  if (input.mergeableState === "dirty") reasons.push("Merge conflicts with base branch");
  if (input.mergeableState === "behind") reasons.push("Branch is behind base branch");
  if (input.latestReviews.some((r) => r.state === "CHANGES_REQUESTED")) reasons.push("Changes requested by a reviewer");
  if (approvals < required) reasons.push(`Needs ${required - approvals} more human approval(s)`);

  return { passed: reasons.length === 0, reasons, approvals };
}

/** Keep only the latest non-comment review per reviewer, like GitHub does. */
export function latestReviewPerReviewer<T extends { reviewerLogin: string; state: string; submittedAt: Date }>(
  reviews: T[],
): T[] {
  const map = new Map<string, T>();
  for (const r of [...reviews].sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime())) {
    if (r.state === "COMMENTED" || r.state === "PENDING") continue;
    map.set(r.reviewerLogin, r);
  }
  return [...map.values()];
}
