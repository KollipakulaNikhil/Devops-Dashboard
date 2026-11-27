#!/usr/bin/env node
/**
 * Runs the security checks of accesco-pr-checks.yml on this machine, using the
 * scanners' Docker images, and uploads the report to a local platform.
 *
 *   npm run checks:local -- <path-to-repo> [--pr <number>] [--only secrets,deps,sast,license]
 *
 * Env:
 *   ACCESCO_INGEST_TOKEN  project ingest token; without it nothing is uploaded
 *   ACCESCO_URL           platform URL (default http://localhost:4000)
 *
 * The repository is mounted read-only. Format, lint, tests and build are not run
 * here, so a local report never makes a pull request merge-eligible.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { pr: { type: "string" }, only: { type: "string" } },
});

function fail(message) {
  console.error(message);
  process.exit(2);
}

const CHECKS = {
  secrets: {
    tool: "gitleaks",
    mandatory: true,
    image: "ghcr.io/gitleaks/gitleaks:v8.28.0",
    output: "gitleaks.json",
    command: ["git", "/src", "--redact", "--no-banner", "--report-format", "json", "--report-path", "/out/gitleaks.json", "--exit-code", "1"],
  },
  deps: {
    tool: "osv-scanner",
    mandatory: true,
    image: "ghcr.io/google/osv-scanner:v2.2.2",
    output: "osv.json",
    command: ["scan", "source", "-r", "--format", "json", "--output", "/out/osv.json", "/src"],
    notApplicable: 128, // no lockfiles found
  },
  sast: {
    tool: "semgrep",
    mandatory: true,
    image: "semgrep/semgrep:1.136.0",
    output: "semgrep.json",
    command: ["semgrep", "scan", "--config", "p/default", "--metrics=off", "--jobs", "1", "--exclude", "results", "--json", "--output", "/out/semgrep.json", "."],
    // Like CI: report everything, fail only on ERROR-severity findings.
    passed: (json) => !(json.results ?? []).some((r) => r.extra?.severity === "ERROR"),
  },
  license: {
    tool: "trivy",
    mandatory: false,
    image: "aquasec/trivy:0.76.2",
    output: "trivy.json",
    command: ["fs", "--quiet", "--scanners", "license", "--severity", "CRITICAL,HIGH", "--exit-code", "1", "--format", "json", "--output", "/out/trivy.json", "/src"],
  },
};

const repoDir = resolve(positionals[0] ?? fail("Usage: npm run checks:local -- <path-to-repo> [--pr <number>] [--only secrets,deps,sast,license]"));
if (!existsSync(join(repoDir, ".git"))) fail(`Not a git repository: ${repoDir}`);

const selected = args.only ? args.only.split(",").map((s) => s.trim()) : Object.keys(CHECKS);
const unknown = selected.filter((k) => !Object.hasOwn(CHECKS, k));
if (unknown.length) fail(`Unknown check(s): ${unknown.join(", ")}. Available: ${Object.keys(CHECKS).join(", ")}`);
if (args.pr && !/^[1-9]\d*$/.test(args.pr)) fail("--pr must be a pull request number");

const run = (cmd, argv, options = {}) => spawnSync(cmd, argv, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
const git = (...argv) => {
  const r = run("git", ["-C", repoDir, ...argv]);
  if (r.status !== 0) fail(`git ${argv.join(" ")} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
};

if (run("docker", ["info"]).status !== 0) fail("Docker is not running. Start Docker Desktop and try again.");

const remote = git("remote", "get-url", "origin");
const repository = remote.match(/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1] ?? fail("The origin remote is not a GitHub repository");
const headSha = git("rev-parse", "HEAD");
const branch = git("rev-parse", "--abbrev-ref", "HEAD");
const dirty = git("status", "--porcelain") !== "";

const outDir = join(tmpdir(), "accesco-checks", `${repository.replace("/", "-")}-${headSha.slice(0, 12)}`);
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

console.log(`Checking ${repository} @ ${headSha.slice(0, 7)} (${branch})`);
if (dirty) console.log("Uncommitted changes are present: the report is not treated as a branch scan, so the Security register is left unchanged.");

for (const key of selected) {
  const check = CHECKS[key];
  const resultDir = join(outDir, "results", key);
  mkdirSync(resultDir, { recursive: true });
  console.log(`\n▶ ${key} (${check.tool})`);

  const started = Date.now();
  const r = run("docker", [
    "run", "--rm",
    "--mount", `type=bind,source=${repoDir},target=/src,readonly`,
    "--mount", `type=bind,source=${resultDir},target=/out`,
    "--workdir", "/src",
    // The mounted repository is owned by another user inside the container.
    "--env", "GIT_CONFIG_COUNT=1", "--env", "GIT_CONFIG_KEY_0=safe.directory", "--env", "GIT_CONFIG_VALUE_0=*",
    check.image,
    ...check.command,
  ]);
  const log = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  writeFileSync(join(resultDir, "output.log"), log);

  let json;
  try {
    json = JSON.parse(readFileSync(join(resultDir, check.output), "utf8"));
  } catch {
    json = undefined;
  }

  // A scanner that produced no report must be ERROR, never FAILED: the platform
  // treats findings missing from a completed scan as fixed.
  let status;
  if (check.notApplicable != null && r.status === check.notApplicable) status = "SKIPPED";
  else if (json === undefined || (r.status !== 0 && r.status !== 1)) status = "ERROR";
  else if (check.passed) status = r.status === 0 && check.passed(json) ? "PASSED" : "FAILED";
  else status = r.status === 0 ? "PASSED" : "FAILED";

  const summary = { PASSED: "No issues", FAILED: `${check.tool} reported problems`, SKIPPED: "Not applicable to this repository", ERROR: `${check.tool} did not complete (exit ${r.status})` }[status];
  writeFileSync(
    join(resultDir, "status.json"),
    JSON.stringify({ key, tool: check.tool, mandatory: check.mandatory, status, durationMs: Date.now() - started, summary, log: status === "PASSED" ? undefined : log.slice(-15000) || undefined }, null, 2),
  );
  console.log(`  ${status} in ${Math.round((Date.now() - started) / 1000)}s`);
  if (status === "ERROR") console.log(log.trim().split("\n").slice(-12).join("\n"));
}

const built = run(process.execPath, [join(here, "build-report.mjs"), "results"], {
  cwd: outDir,
  stdio: "inherit",
  env: { ...process.env, REPO: repository, HEAD_SHA: headSha, PR_NUMBER: args.pr ?? "", BRANCH: dirty || branch === "HEAD" ? "" : branch, RUN_ID: "", RUN_URL: "", NEEDS_JSON: "" },
});
if (built.status !== 0) fail("Could not build the report");

const report = JSON.parse(readFileSync(join(outDir, "report.json"), "utf8"));
report.local = true;
writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(`Report: ${join(outDir, "report.json")}`);

const token = process.env.ACCESCO_INGEST_TOKEN;
if (!token) {
  console.log("ACCESCO_INGEST_TOKEN is not set, so the report was not uploaded.");
} else {
  const base = (process.env.ACCESCO_URL || "http://localhost:4000").replace(/\/+$/, "");
  try {
    const res = await fetch(`${base}/api/checks/report`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(report),
    });
    console.log(res.ok ? `Uploaded to ${base}: ${await res.text()}` : `Upload failed (HTTP ${res.status}): ${await res.text()}`);
    if (!res.ok) process.exitCode = 2;
  } catch (e) {
    console.error(`Could not reach ${base}. Is the API running (npm run dev:api)? ${e.cause?.code ?? e.message}`);
    process.exitCode = 2;
  }
}

const incomplete = report.results.some((r) => r.mandatory && (r.status === "FAILED" || r.status === "ERROR"));
const gate = readFileSync(join(outDir, "gate.txt"), "utf8");
console.log(incomplete || gate !== "passed" ? "\nSecurity checks FAILED." : "\nSecurity checks passed.");
process.exitCode ||= incomplete || gate !== "passed" ? 1 : 0;
