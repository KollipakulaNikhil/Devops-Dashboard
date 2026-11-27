import { describe, expect, it } from "vitest";
import { automatedGate, latestReviewPerReviewer, mergeReadiness, qualityScore } from "../src/services/scoring.js";

const pass = (key: string, mandatory = true) => ({ key, mandatory, status: "PASSED" as const });
const fail = (key: string, mandatory = true) => ({ key, mandatory, status: "FAILED" as const });

describe("qualityScore", () => {
  it("is 100 for a clean report", () => {
    expect(qualityScore([pass("lint"), pass("tests")], [], 90)).toBe(100);
  });

  it("penalises failures, findings and low coverage, clamped at 0", () => {
    const score = qualityScore([fail("tests")], [{ severity: "HIGH", category: "SECURITY", advisory: false }], 50);
    expect(score).toBe(100 - 15 - 10 - 10);
    const many = Array.from({ length: 10 }, () => ({ severity: "CRITICAL" as const, category: "SECRET" as const, advisory: false }));
    expect(qualityScore([], many)).toBe(0);
  });

  it("ignores advisory (AI) findings", () => {
    expect(qualityScore([pass("lint")], [{ severity: "HIGH", category: "AI_SUGGESTION", advisory: true }])).toBe(100);
  });
});

describe("automatedGate", () => {
  it("passes when all mandatory checks pass", () => {
    expect(automatedGate([pass("lint"), fail("image", false)], []).passed).toBe(true);
  });

  it("blocks on failed mandatory check, running checks, missing report, and high security findings", () => {
    expect(automatedGate([fail("tests")], []).passed).toBe(false);
    expect(automatedGate([{ key: "tests", mandatory: true, status: "RUNNING" }], []).passed).toBe(false);
    expect(automatedGate([], []).reasons).toContain("No check report received yet");
    expect(automatedGate([pass("lint")], [{ severity: "HIGH", category: "DEPENDENCY", advisory: false }]).passed).toBe(false);
    expect(automatedGate([pass("lint")], [{ severity: "MEDIUM", category: "SECURITY", advisory: false }]).passed).toBe(true);
  });

  it("stays closed when only a local security scan exists", () => {
    const gate = automatedGate([pass("secrets"), { key: "local-scan", mandatory: false, status: "SKIPPED" }], []);
    expect(gate.passed).toBe(false);
    expect(gate.reasons.join()).toContain("local security scan");
  });
});

describe("mergeReadiness", () => {
  const gate = { passed: true, reasons: [] };

  it("never treats passing checks as approval", () => {
    const r = mergeReadiness({ gate, state: "OPEN", draft: false, mergeableState: "clean", latestReviews: [] });
    expect(r.passed).toBe(false);
    expect(r.reasons).toContain("Needs 1 more human approval(s)");
  });

  it("is ready with checks passed + human approval and no conflicts", () => {
    const r = mergeReadiness({ gate, state: "OPEN", draft: false, mergeableState: "clean", latestReviews: [{ reviewerLogin: "lead", state: "APPROVED" }] });
    expect(r.passed).toBe(true);
  });

  it("blocks on conflicts, drafts and requested changes", () => {
    const r = mergeReadiness({
      gate,
      state: "OPEN",
      draft: true,
      mergeableState: "dirty",
      latestReviews: [
        { reviewerLogin: "a", state: "APPROVED" },
        { reviewerLogin: "b", state: "CHANGES_REQUESTED" },
      ],
    });
    expect(r.reasons).toEqual(expect.arrayContaining(["Pull request is a draft", "Merge conflicts with base branch", "Changes requested by a reviewer"]));
  });
});

describe("latestReviewPerReviewer", () => {
  it("keeps the latest decisive review per reviewer", () => {
    const t = (m: number) => new Date(2026, 0, 1, 0, m);
    const out = latestReviewPerReviewer([
      { reviewerLogin: "a", state: "CHANGES_REQUESTED", submittedAt: t(1) },
      { reviewerLogin: "a", state: "APPROVED", submittedAt: t(5) },
      { reviewerLogin: "a", state: "COMMENTED", submittedAt: t(9) },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.state).toBe("APPROVED");
  });
});
