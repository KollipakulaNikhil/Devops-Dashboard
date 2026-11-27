import { z } from "zod";
import type { CheckReport, CheckResult, Finding, Repository } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { emit, recordActivity } from "../lib/realtime.js";
import { config } from "../config.js";
import { automatedGate, LOCAL_SCAN_KEY, qualityScore, resolvePolicy } from "./scoring.js";
import { octokitForRepo } from "./sync.js";
import { notify } from "./notify.js";
import { trackVulnerabilities } from "./security.js";

const checkStatus = z.enum(["QUEUED", "RUNNING", "PASSED", "FAILED", "SKIPPED", "ERROR"]);

/** Payload uploaded by .github/workflows/accesco-pr-checks.yml (see scripts/build-report.mjs). */
export const reportSchema = z.object({
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  headSha: z.string().regex(/^[0-9a-f]{7,40}$/),
  prNumber: z.number().int().positive().optional(),
  branch: z.string().optional(),
  workflowRunId: z.union([z.number(), z.string()]).optional(),
  runUrl: z.string().url().optional(),
  coverage: z.number().min(0).max(100).nullable().optional(),
  final: z.boolean().default(true),
  /** Set by scripts/pr-checks/run-local.mjs: security checks only, run on a developer machine. */
  local: z.boolean().default(false),
  results: z
    .array(
      z.object({
        key: z.string().max(40),
        tool: z.string().max(40),
        mandatory: z.boolean().default(true),
        status: checkStatus,
        durationMs: z.number().int().nonnegative().optional(),
        summary: z.string().max(2000).optional(),
        log: z.string().max(20000).optional(),
        metrics: z.record(z.unknown()).optional(),
      }),
    )
    .max(50),
  findings: z
    .array(
      z.object({
        category: z.enum(["SECURITY", "SECRET", "DEPENDENCY", "QUALITY", "STYLE", "TEST", "LICENSE", "AI_SUGGESTION"]),
        severity: z.enum(["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"]),
        tool: z.string().max(40),
        ruleId: z.string().max(200).optional(),
        title: z.string().max(500),
        message: z.string().max(4000).optional(),
        file: z.string().max(500).optional(),
        line: z.number().int().optional(),
        advisory: z.boolean().optional(),
      }),
    )
    .max(2000)
    .default([]),
});

export type ReportInput = z.infer<typeof reportSchema>;

/** Stored with a local scan so that the merge gate stays closed until CI reports. */
const LOCAL_SCAN_RESULT: ReportInput["results"][number] = {
  key: LOCAL_SCAN_KEY,
  tool: "local",
  mandatory: false,
  status: "SKIPPED",
  summary: "Security checks only. Format, lint, tests and build were not run.",
};

export async function ingestReport(repository: Repository, input: ReportInput) {
  // AI findings are always advisory regardless of what the uploader says.
  const findings = input.findings.map((f) => ({ ...f, advisory: f.category === "AI_SUGGESTION" ? true : (f.advisory ?? false) }));
  const score = qualityScore(input.results, findings, input.coverage);
  const project = repository.projectId
    ? await prisma.project.findUnique({ where: { id: repository.projectId }, select: { securityPolicy: true } })
    : null;
  const gate = automatedGate(input.results, findings, resolvePolicy(project?.securityPolicy), score);
  const anyFailed = input.results.some((r) => r.mandatory && (r.status === "FAILED" || r.status === "ERROR"));
  const status = !input.final ? "RUNNING" : anyFailed || !gate.passed ? "FAILED" : "PASSED";

  const report = await prisma.$transaction(async (tx) => {
    const base = {
      prNumber: input.prNumber ?? null,
      branch: input.branch ?? null,
      workflowRunId: input.workflowRunId != null ? BigInt(input.workflowRunId) : null,
      runUrl: input.runUrl ?? null,
      status,
      qualityScore: score,
      coverage: input.coverage ?? null,
      mergeEligible: !input.local && input.final && gate.passed,
      summary: gate.reasons.join("; ") || (input.local ? "Local security scan passed" : "All automated checks passed"),
      completedAt: input.final ? new Date() : null,
    } as const;
    const r = await tx.checkReport.upsert({
      where: { repositoryId_headSha: { repositoryId: repository.id, headSha: input.headSha } },
      create: { repositoryId: repository.id, headSha: input.headSha, ...base },
      update: base,
    });
    // A re-run for the same SHA replaces the previous results.
    await tx.checkResult.deleteMany({ where: { reportId: r.id } });
    // Keep on-demand AI review suggestions (tool "claude"); they are not part of the CI upload.
    await tx.finding.deleteMany({ where: { reportId: r.id, NOT: { tool: "claude", category: "AI_SUGGESTION" } } });
    await tx.checkResult.createMany({
      data: [...input.results, ...(input.local ? [LOCAL_SCAN_RESULT] : [])].map((x) => ({ ...x, reportId: r.id, metrics: x.metrics as object | undefined })),
    });
    await tx.finding.createMany({ data: findings.map((f) => ({ ...f, reportId: r.id })) });
    return r;
  });

  const pr = input.prNumber
    ? await prisma.pullRequest.findUnique({
        where: { repositoryId_number: { repositoryId: repository.id, number: input.prNumber } },
      })
    : null;

  emit("checks:updated", { reportId: report.id, repository: repository.fullName, prNumber: input.prNumber, status });
  if (pr) emit("checks:updated", { reportId: report.id, status }, `pr:${pr.id}`);

  if (input.final) {
    await recordActivity({
      type: status === "PASSED" ? "checks.passed" : "checks.failed",
      title:
        status === "PASSED"
          ? `Checks passed on ${repository.fullName}${input.prNumber ? `#${input.prNumber}` : ""} (score ${score})`
          : `Checks failed on ${repository.fullName}${input.prNumber ? `#${input.prNumber}` : ""}: ${gate.reasons[0] ?? "see report"}`,
      repoFullName: repository.fullName,
      url: pr ? `${config.WEB_URL}/pull-requests/${pr.id}` : input.runUrl,
      severity: status === "PASSED" ? "success" : "error",
      actorLogin: pr?.authorLogin,
    });
    // A local scan is never reported to GitHub: it must not satisfy a required status check.
    if (!input.local) {
      await publishCheckRun(repository, report.id).catch((err) => console.warn("Could not publish check run:", err.message));
    }
    if (status === "FAILED" && pr) {
      await notify({
        type: "pr.checks_failed",
        title: `Checks failed on ${repository.fullName}#${pr.number}: ${pr.title}`,
        body: gate.reasons.join("\n"),
        url: `/pull-requests/${pr.id}`,
        logins: [pr.authorLogin],
      });
    }
    await trackVulnerabilities(repository, { ...input, findings }).catch((err) =>
      console.warn("Vulnerability tracking failed:", (err as Error).message),
    );
  }
  return { report, score, gate };
}

/**
 * Publish the consolidated report back to GitHub as the "Accesco PR Report"
 * check run. Make this check *required* in the branch ruleset to block merges
 * when mandatory checks fail. It is never an approval.
 */
export async function publishCheckRun(repository: Repository, reportId: string) {
  if (!config.githubAppConfigured || !repository.installationId) return;
  const report = await prisma.checkReport.findUniqueOrThrow({
    where: { id: reportId },
    include: { results: true, findings: true },
  });
  const { octokit, owner, repo } = await octokitForRepo(repository.id);
  await octokit.rest.checks.create({
    owner,
    repo,
    name: "Accesco PR Report",
    head_sha: report.headSha,
    status: "completed",
    conclusion: report.mergeEligible ? "success" : "failure",
    details_url: report.prNumber ? `${config.WEB_URL}/pull-requests` : undefined,
    output: {
      title: report.mergeEligible
        ? `Quality score ${report.qualityScore}/100. Ready for human review`
        : `Quality score ${report.qualityScore}/100. Blocked`,
      summary: renderMarkdown(report),
      annotations: report.findings
        .filter((f) => f.file && f.line && !f.advisory)
        .slice(0, 50)
        .map((f) => ({
          path: f.file!,
          start_line: f.line!,
          end_line: f.line!,
          annotation_level: f.severity === "CRITICAL" || f.severity === "HIGH" ? "failure" : "warning",
          title: `[${f.tool}] ${f.title}`.slice(0, 255),
          message: (f.message ?? f.title).slice(0, 64000),
        })) as never,
    },
  });
}

const ICON: Record<string, string> = { PASSED: "✅", FAILED: "❌", ERROR: "⚠️", SKIPPED: "⏭️", RUNNING: "⏳", QUEUED: "⏳" };

export function renderMarkdown(report: CheckReport & { results: CheckResult[]; findings: Finding[] }): string {
  const counts = (["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const).map(
    (s) => `${s.toLowerCase()}: ${report.findings.filter((f) => f.severity === s && !f.advisory).length}`,
  );
  const lines = [
    `### Accesco consolidated PR report`,
    ``,
    `**Quality score:** ${report.qualityScore ?? "–"}/100 · **Coverage:** ${report.coverage != null ? `${report.coverage.toFixed(1)}%` : "n/a"} · **Findings:** ${counts.join(", ")}`,
    ``,
    `| Check | Tool | Required | Result | Summary |`,
    `|---|---|---|---|---|`,
    ...report.results.map(
      (r) => `| ${r.key} | ${r.tool} | ${r.mandatory ? "yes" : "no"} | ${ICON[r.status] ?? ""} ${r.status} | ${(r.summary ?? "").replace(/\|/g, "\\|")} |`,
    ),
    ``,
    report.mergeEligible
      ? `Automated checks passed. **A human reviewer still needs to approve this PR.**`
      : `**Blocked:** ${report.summary}`,
  ];
  return lines.join("\n");
}
