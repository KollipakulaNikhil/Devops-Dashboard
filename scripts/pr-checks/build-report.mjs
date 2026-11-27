#!/usr/bin/env node
/**
 * Builds the consolidated Accesco PR report from the per-check artifacts in
 * ./results/<key>/ and writes report.json (API payload) + summary.md
 * (GitHub job summary). No dependencies, so it runs on any Node >= 18 runner.
 *
 * Env: REPO, HEAD_SHA, PR_NUMBER, BRANCH, RUN_ID, RUN_URL
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RESULTS = process.argv[2] ?? "results";
const readJson = (p) => {
  try {
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
  } catch {
    return null;
  }
};
// Folder the npm checks ran in, relative to the repository root ("" at the root).
const projectDir = (process.env.PROJECT_DIR ?? "").replace(/^\.(\/|$)/, "").replace(/\/+$/, "");
const rel = (p) => String(p ?? "").replace(/^\/?(github\/workspace|src|repo)\//, "").replace(process.cwd() + "/", "");

/* ------------------------------------------------------------- check statuses */
const results = existsSync(RESULTS)
  ? readdirSync(RESULTS)
      .map((k) => readJson(join(RESULTS, k, "status.json")))
      .filter(Boolean)
  : [];

// A job that crashed before run-check.sh wrote its status (setup failure,
// timeout, cancellation) must still count as an ERROR, not silently vanish.
const MANDATORY_JOBS = new Set(["format", "lint", "tests", "build", "sast", "secrets", "deps"]);
try {
  const needs = JSON.parse(process.env.NEEDS_JSON || "{}");
  for (const [key, job] of Object.entries(needs)) {
    if (results.some((r) => r.key === key)) continue;
    if (job.result === "success" || job.result === "skipped") continue;
    results.push({ key, tool: key, mandatory: MANDATORY_JOBS.has(key), status: "ERROR", summary: `Job ${job.result} before reporting a result` });
  }
} catch {
  /* NEEDS_JSON absent when run locally */
}

const findings = [];
const add = (f) => findings.push({ ...f, file: f.file ? rel(f.file) : undefined, line: Number.isInteger(f.line) ? f.line : undefined });

/* ------------------------------------------------------------- ESLint */
for (const file of readJson(join(RESULTS, "lint", "eslint.json")) ?? []) {
  for (const m of file.messages ?? []) {
    add({
      category: "QUALITY",
      severity: m.severity === 2 ? "MEDIUM" : "LOW",
      tool: "eslint",
      ruleId: m.ruleId ?? "parse-error",
      title: m.message.slice(0, 500),
      file: file.filePath,
      line: m.line,
    });
  }
}

/* ------------------------------------------------------------- Prettier */
const prettierLog = join(RESULTS, "format", "output.log");
if (existsSync(prettierLog)) {
  for (const line of readFileSync(prettierLog, "utf8").split("\n")) {
    const m = line.match(/^\[warn\]\s+(.+)$/);
    if (m && !/Code style issues/.test(m[1])) {
      add({ category: "STYLE", severity: "LOW", tool: "prettier", ruleId: "format", title: "File is not formatted", file: projectDir ? `${projectDir}/${m[1].trim()}` : m[1].trim() });
    }
  }
}

/* ------------------------------------------------------------- Semgrep */
const semgrepSev = { ERROR: "HIGH", WARNING: "MEDIUM", INFO: "LOW" };
for (const r of readJson(join(RESULTS, "sast", "semgrep.json"))?.results ?? []) {
  add({
    category: "SECURITY",
    severity: semgrepSev[r.extra?.severity] ?? "MEDIUM",
    tool: "semgrep",
    ruleId: r.check_id,
    title: (r.extra?.message ?? r.check_id).split("\n")[0].slice(0, 500),
    message: r.extra?.message?.slice(0, 4000),
    file: r.path,
    line: r.start?.line,
  });
}

/* ------------------------------------------------------------- Gitleaks */
for (const r of readJson(join(RESULTS, "secrets", "gitleaks.json")) ?? []) {
  add({
    category: "SECRET",
    severity: "CRITICAL",
    tool: "gitleaks",
    ruleId: r.RuleID,
    // Never include the secret value itself in the report.
    title: `${r.Description ?? r.RuleID} detected`,
    message: `Commit ${String(r.Commit ?? "").slice(0, 7)} by ${r.Author ?? "unknown"}. Rotate the credential, then remove it from history.`,
    file: r.File,
    line: r.StartLine,
  });
}

/* ------------------------------------------------------------- OSV-Scanner */
const cvssToSeverity = (score) => {
  const s = Number(score);
  if (!Number.isFinite(s) || s === 0) return "MEDIUM";
  if (s >= 9) return "CRITICAL";
  if (s >= 7) return "HIGH";
  if (s >= 4) return "MEDIUM";
  return "LOW";
};
for (const src of readJson(join(RESULTS, "deps", "osv.json"))?.results ?? []) {
  for (const pkg of src.packages ?? []) {
    for (const group of pkg.groups ?? [{ ids: (pkg.vulnerabilities ?? []).map((v) => v.id) }]) {
      const vuln = (pkg.vulnerabilities ?? []).find((v) => group.ids?.includes(v.id));
      add({
        category: "DEPENDENCY",
        severity: cvssToSeverity(group.max_severity),
        tool: "osv-scanner",
        ruleId: group.ids?.[0],
        title: `${pkg.package?.name}@${pkg.package?.version}: ${vuln?.summary ?? group.ids?.join(", ")}`.slice(0, 500),
        message: `Aliases: ${(group.aliases ?? group.ids ?? []).join(", ")}`,
        file: src.source?.path,
      });
    }
  }
}

/* ------------------------------------------------------------- Trivy (fs/image/license) */
for (const [key, label] of [
  ["image", "trivy-image"],
  ["license", "trivy-license"],
]) {
  for (const target of readJson(join(RESULTS, key, "trivy.json"))?.Results ?? []) {
    for (const v of target.Vulnerabilities ?? []) {
      add({
        category: "DEPENDENCY",
        severity: ["CRITICAL", "HIGH", "MEDIUM", "LOW"].includes(v.Severity) ? v.Severity : "INFO",
        tool: label,
        ruleId: v.VulnerabilityID,
        title: `${v.PkgName}@${v.InstalledVersion}: ${v.Title ?? v.VulnerabilityID}`.slice(0, 500),
        message: v.FixedVersion ? `Fixed in ${v.FixedVersion}` : "No fix available yet",
        file: target.Target,
      });
    }
    for (const l of target.Licenses ?? []) {
      add({
        category: "LICENSE",
        severity: ["CRITICAL", "HIGH", "MEDIUM", "LOW"].includes(l.Severity) ? l.Severity : "LOW",
        tool: label,
        ruleId: l.Name,
        title: `${l.PkgName ?? l.FilePath}: ${l.Name} (${l.Category})`,
        file: l.FilePath ?? target.Target,
      });
    }
  }
}

/* ------------------------------------------------------------- Duplication (jscpd) */
const dup = readJson(join(RESULTS, "duplication", "jscpd-report.json"));
for (const d of (dup?.duplicates ?? []).slice(0, 50)) {
  add({
    category: "QUALITY",
    severity: "LOW",
    tool: "jscpd",
    ruleId: "duplicate-code",
    title: `${d.lines} duplicated lines with ${rel(d.secondFile?.name)}:${d.secondFile?.start}`,
    file: d.firstFile?.name,
    line: d.firstFile?.start,
  });
}
const dupResult = results.find((r) => r.key === "duplication");
if (dupResult && dup?.statistics?.total) {
  dupResult.metrics = { percentage: dup.statistics.total.percentage };
  dupResult.summary = `${dup.statistics.total.percentage}% duplicated lines`;
}

/* ------------------------------------------------------------- AI review (advisory) */
for (const f of readJson(join(RESULTS, "ai-review", "findings.json")) ?? []) {
  add({ ...f, category: "AI_SUGGESTION", severity: "INFO", tool: "ai-review", advisory: true });
}

/* ------------------------------------------------------------- Coverage */
const cov =
  readJson(join(RESULTS, "tests", "coverage-summary.json"))?.total?.lines?.pct ??
  readJson(join(RESULTS, "tests", "coverage", "coverage-summary.json"))?.total?.lines?.pct;
const coverage = typeof cov === "number" ? Math.round(cov * 10) / 10 : null;
const testsResult = results.find((r) => r.key === "tests");
if (testsResult && coverage != null) testsResult.metrics = { ...(testsResult.metrics ?? {}), coverage };

/* ------------------------------------------------------------- Summaries per check */
const byTool = (tools) => findings.filter((f) => tools.includes(f.tool)).length;
const summaries = { lint: ["eslint"], format: ["prettier"], sast: ["semgrep"], secrets: ["gitleaks"], deps: ["osv-scanner"], image: ["trivy-image"], license: ["trivy-license"] };
for (const r of results) {
  const tools = summaries[r.key];
  if (tools && r.status !== "SKIPPED") {
    const n = byTool(tools);
    r.summary = n ? `${n} finding(s)` : r.status === "PASSED" ? "No issues" : r.summary;
  }
}

/* ------------------------------------------------------------- Output */
const dedup = [...new Map(findings.map((f) => [`${f.tool}|${f.ruleId}|${f.file}|${f.line}|${f.title}`, f])).values()].slice(0, 2000);

const report = {
  repository: process.env.REPO,
  headSha: process.env.HEAD_SHA,
  prNumber: process.env.PR_NUMBER ? Number(process.env.PR_NUMBER) : undefined,
  branch: process.env.BRANCH || undefined,
  workflowRunId: process.env.RUN_ID ? Number(process.env.RUN_ID) : undefined,
  runUrl: process.env.RUN_URL || undefined,
  coverage,
  final: true,
  results,
  findings: dedup,
};
writeFileSync("report.json", JSON.stringify(report, null, 2));

const icon = { PASSED: "✅", FAILED: "❌", ERROR: "⚠️", SKIPPED: "⏭️" };
const count = (s) => dedup.filter((f) => f.severity === s && !f.advisory).length;
const mandatoryFailed = results.filter((r) => r.mandatory && (r.status === "FAILED" || r.status === "ERROR"));
const blockingSecurity = dedup.filter((f) => ["SECURITY", "SECRET", "DEPENDENCY"].includes(f.category) && ["CRITICAL", "HIGH"].includes(f.severity) && !f.advisory);
const md = [
  "## Accesco consolidated PR report",
  "",
  `**Coverage:** ${coverage ?? "n/a"}% · **Findings:** critical ${count("CRITICAL")}, high ${count("HIGH")}, medium ${count("MEDIUM")}, low ${count("LOW")}`,
  "",
  "| Check | Tool | Required | Result | Summary |",
  "|---|---|---|---|---|",
  ...results
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((r) => `| ${r.key} | ${r.tool} | ${r.mandatory ? "yes" : "no"} | ${icon[r.status] ?? ""} ${r.status} | ${String(r.summary ?? "").replace(/\|/g, "\\|")} |`),
  "",
  mandatoryFailed.length || blockingSecurity.length
    ? `**Blocked:** ${[...mandatoryFailed.map((r) => `${r.key} failed`), ...(blockingSecurity.length ? [`${blockingSecurity.length} critical/high security finding(s)`] : [])].join(", ")}`
    : "Automated checks passed. **A human reviewer still needs to approve this PR.**",
  "",
];
if (blockingSecurity.length) {
  md.push("<details><summary>Blocking security findings</summary>", "", ...blockingSecurity.slice(0, 30).map((f) => `- **${f.severity}** \`${f.tool}\` ${f.title}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ""})` : ""}`), "", "</details>");
}
writeFileSync("summary.md", md.join("\n"));

const gatePassed = !mandatoryFailed.length && !blockingSecurity.length;
writeFileSync("gate.txt", gatePassed ? "passed" : "failed");
console.log(`Report: ${results.length} checks, ${dedup.length} findings, gate ${gatePassed ? "passed" : "failed"}`);
