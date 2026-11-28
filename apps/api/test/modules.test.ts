import { describe, expect, it } from "vitest";
import { automatedGate, resolvePolicy } from "../src/services/scoring.js";
import { DAY, dora, median, weekStart, weeksBetween } from "../src/services/metrics.js";
import { csvCell, toCsv } from "../src/services/csv.js";
import { buildCommand, parseJsonLines } from "../src/services/ssh.js";
import { parseDispatchInputs } from "../src/routes/pipelines.js";
import { failedStage, renderTemplate } from "../src/services/pipelines.js";
import { numberPatch } from "../src/services/ai-review.js";
import { fingerprint, isDefaultBranchScan, markIntroduced } from "../src/services/security.js";
import { newestPer } from "../src/services/check-overview.js";
import { canSeeRepo, externalMayCall, isOwnAccount, repoScope } from "../src/lib/external-access.js";
import { orgAdminRole, permissionsFor } from "../src/lib/rbac.js";
import { buildLogQuery } from "../src/services/observability.js";
import { compare } from "../src/services/scheduler.js";
import { needsApproval } from "../src/services/deploy.js";

const pass = (key: string) => ({ key, mandatory: true, status: "PASSED" as const });

describe("outside collaborators", () => {
  it("allows only the listed read requests", () => {
    for (const url of ["/api/auth/me", "/api/pull-requests?state=OPEN", "/api/pull-requests/abc123/files", "/api/repositories/abc123", "/api/checks/latest?scope=pr", "/api/checks/reports/abc123/"]) {
      expect(externalMayCall("GET", url), url).toBe(true);
    }
    for (const url of ["/api/servers", "/api/security/vulnerabilities", "/api/users", "/api/dashboard", "/api/reports/summary", "/api/repositories/github/status", "/api/auth/socket-token", "/api/notifications", "/api/pull-requests/abc123/../../users"]) {
      expect(externalMayCall("GET", url), url).toBe(false);
    }
    expect(externalMayCall("POST", "/api/pull-requests/abc123/reviews")).toBe(false);
    expect(externalMayCall("POST", "/api/repositories")).toBe(false);
  });

  it("limits them to their repositories and read permissions, whatever role is stored", () => {
    const outsider = { external: true, repoAccess: ["a"], role: "SUPER_ADMIN" as const, externalRole: "VIEWER" as const };
    expect(repoScope(outsider)).toEqual(["a"]);
    expect([canSeeRepo(outsider, "a"), canSeeRepo(outsider, "b")]).toEqual([true, false]);
    expect(permissionsFor(outsider)).toEqual(["projects:read", "prs:read", "checks:read"]);
    expect(repoScope({ external: false, repoAccess: [] })).toBeNull();
  });

  it("lets a collaborator made Developer review and re-run checks, nothing more", () => {
    const developer = { external: true, role: "VIEWER" as const, externalRole: "DEVELOPER" as const };
    expect(permissionsFor(developer)).toEqual(["projects:read", "prs:read", "checks:read", "prs:review", "checks:rerun"]);
    expect(externalMayCall("POST", "/api/pull-requests/abc/reviews", "DEVELOPER")).toBe(true);
    expect(externalMayCall("POST", "/api/pull-requests/abc/rerun-checks", "DEVELOPER")).toBe(true);
    for (const url of ["/api/pull-requests/abc/merge", "/api/pull-requests/abc/close", "/api/pull-requests/abc/ai-review", "/api/pull-requests/abc/reviewers", "/api/repositories/abc/sync", "/api/deployments"]) {
      expect(externalMayCall("POST", url, "DEVELOPER"), url).toBe(false);
    }
    expect(externalMayCall("GET", "/api/servers", "DEVELOPER")).toBe(false);
  });

  it("makes organization admins Super Admin only while GitHub says so", () => {
    const developer = { role: "DEVELOPER" as const, orgAdmin: false, roleBeforeOrgAdmin: null };
    const promoted = orgAdminRole(developer, true);
    expect(promoted).toEqual({ orgAdmin: true, role: "SUPER_ADMIN", roleBeforeOrgAdmin: "DEVELOPER" });
    const again = orgAdminRole({ role: "SUPER_ADMIN", orgAdmin: true, roleBeforeOrgAdmin: "DEVELOPER" }, true);
    expect(again.roleBeforeOrgAdmin).toBe("DEVELOPER");
    expect(orgAdminRole({ role: "SUPER_ADMIN", orgAdmin: true, roleBeforeOrgAdmin: "DEVELOPER" }, false)).toEqual({ orgAdmin: false, role: "DEVELOPER", roleBeforeOrgAdmin: null });
    expect(orgAdminRole(developer, false)).toEqual({});
  });

  it("accepts only the company's GitHub account", () => {
    expect(isOwnAccount("accescoliving", "AccescoLiving")).toBe(true);
    expect(isOwnAccount("someone-else", "AccescoLiving")).toBe(false);
    expect(isOwnAccount(undefined, "AccescoLiving")).toBe(false);
    expect(isOwnAccount("anyone", undefined)).toBe(true);
  });
});

describe("pull request findings", () => {
  const finding = (ruleId: string, extra: object = {}) => ({ category: "DEPENDENCY" as const, tool: "osv-scanner", ruleId, title: ruleId, file: "package-lock.json", advisory: false, ...extra });

  it("marks only tracked findings that the default branch doesn't have", () => {
    const known = new Set([fingerprint(finding("old"))]);
    const out = markIntroduced([finding("old"), finding("new"), finding("style", { category: "STYLE" as const }), finding("ai", { advisory: true })], known);
    expect(out.map((f) => f.introduced)).toEqual([false, true, false, false]);
  });

  it("treats the same image finding on another commit as the same finding", () => {
    const image = (sha: string) => finding("CVE-1", { tool: "trivy-image", file: `accesco-pr-image:${sha} (alpine 3.23.4)` });
    expect(fingerprint(image("a".repeat(40)))).toBe(fingerprint(image("b".repeat(40))));
  });

  it("keeps the newest report per pull request", () => {
    const rows = [{ pr: 2, id: "b" }, { pr: 1, id: "c" }, { pr: 2, id: "a" }];
    expect(newestPer(rows, (r) => String(r.pr)).map((r) => r.id)).toEqual(["b", "c"]);
  });
});

describe("security policy in the merge gate", () => {
  const medium = { severity: "MEDIUM" as const, category: "DEPENDENCY" as const, advisory: false };

  it("default policy blocks HIGH+ but not MEDIUM", () => {
    expect(automatedGate([pass("deps")], [medium]).passed).toBe(true);
    expect(automatedGate([pass("deps")], [{ ...medium, severity: "HIGH" }]).passed).toBe(false);
  });

  it("a stricter project policy blocks MEDIUM", () => {
    const policy = resolvePolicy({ blockSeverity: "MEDIUM" });
    expect(automatedGate([pass("deps")], [medium], policy).passed).toBe(false);
  });

  it("blocks any leaked secret, even LOW", () => {
    const g = automatedGate([pass("secrets")], [{ severity: "LOW", category: "SECRET", advisory: false }]);
    expect(g.passed).toBe(false);
  });

  it("never lets AI findings block", () => {
    const g = automatedGate([pass("lint")], [{ severity: "CRITICAL", category: "SECURITY", advisory: true }], resolvePolicy({ blockSeverity: "LOW" }));
    expect(g.passed).toBe(true);
  });

  it("enforces the minimum quality score", () => {
    const policy = resolvePolicy({ minQualityScore: 80 });
    expect(automatedGate([pass("lint")], [], policy, 79).passed).toBe(false);
    expect(automatedGate([pass("lint")], [], policy, 80).passed).toBe(true);
  });
});

describe("DORA metrics", () => {
  const t = (d: number) => new Date(Date.UTC(2026, 0, 1) + d * DAY);
  const deploy = (day: number, success = true, env = "prod", isRollback = false) => ({
    environmentKey: env,
    repositoryId: "r1",
    finishedAt: t(day),
    success,
    isRollback,
  });

  it("computes frequency, lead time, failure rate and time to restore", () => {
    const deploys = [deploy(1), deploy(3, false), deploy(4), deploy(10, true, "prod", true)];
    const merged = [{ repositoryId: "r1", openedAt: t(0), mergedAt: t(0.5) }];
    const m = dora(deploys, merged, 30);
    expect(m.deploymentFrequency.total).toBe(3);
    expect(m.leadTime.medianMs).toBe(DAY); // opened day 0 -> deployed day 1
    expect(m.changeFailureRate.rate).toBe(2 / 4); // one failure + one rollback
    expect(m.timeToRestore.medianMs).toBe(DAY); // failed day 3 -> success day 4
    expect(m.timeToRestore.band).toBe("high");
  });

  it("returns nulls with no data instead of inventing numbers", () => {
    const m = dora([], [], 30);
    expect(m.leadTime.medianMs).toBeNull();
    expect(m.changeFailureRate.rate).toBeNull();
    expect(m.deploymentFrequency.band).toBeNull();
  });

  it("week helpers", () => {
    expect(weekStart(new Date("2026-11-26T12:00:00Z"))).toBe("2026-11-23"); // Thursday -> Monday
    expect(weeksBetween(new Date("2026-11-01T00:00:00Z"), new Date("2026-11-26T00:00:00Z"))).toHaveLength(5);
    expect(median([5, 1, 3, 2])).toBe(2.5);
  });
});

describe("CSV export", () => {
  it("quotes and neutralises formulas", () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell(-5)).toBe("-5"); // numbers are not formulas
    expect(toCsv(["a"], [[null]])).toBe("a\r\n\r\n");
  });
});

describe("SSH allowlist", () => {
  it("builds only fixed commands", () => {
    expect(buildCommand("restart", "api_1")).toBe("docker restart api_1");
    expect(buildCommand("logs", "web", { tail: 99999 })).toBe("docker logs --timestamps --tail 2000 web 2>&1");
  });

  it("rejects container names that could inject shell", () => {
    for (const bad of ["api; rm -rf /", "$(id)", "a b", "-flag", "", "x`y`"]) {
      expect(() => buildCommand("restart", bad)).toThrow(/Invalid container name/);
    }
  });

  it("parses docker JSON lines", () => {
    expect(parseJsonLines('{"Names":"api"}\nnot json\n{"Names":"web"}')).toEqual([{ Names: "api" }, { Names: "web" }]);
  });
});

describe("pipelines", () => {
  it("reads workflow_dispatch inputs in block and inline style", () => {
    const yaml = `name: x
on:
  push:
  workflow_dispatch:
    inputs:
      environment:
        description: "Target env"
        required: true
        type: choice
        options:
          - staging
          - production
      ref: { description: "Ref", required: false, default: main, type: string }
jobs:
  a: {}`;
    const inputs = parseDispatchInputs(yaml);
    expect(inputs.environment).toMatchObject({ description: "Target env", required: true, type: "choice", options: ["staging", "production"] });
    expect(inputs.ref).toMatchObject({ description: "Ref", required: false, default: "main", type: "string" });
  });

  it("finds the failing stage", () => {
    const jobs = [
      { name: "lint", conclusion: "success", steps: [] },
      { name: "test", conclusion: "failure", steps: [{ name: "Install", number: 1, status: "completed", conclusion: "success" }, { name: "Run tests", number: 2, status: "completed", conclusion: "failure" }] },
    ];
    expect(failedStage(jobs)).toEqual({ job: "test", step: "Run tests", stepNumber: 2 });
  });

  it("renders templates with options", () => {
    const yaml = renderTemplate("node-ci", { packageManager: "pnpm", nodeVersion: "22", branches: ["main", "develop"] });
    expect(yaml).toContain("pnpm install --frozen-lockfile");
    expect(yaml).toContain('branches: ["main", "develop"]');
    expect(renderTemplate("accesco-deploy")).toContain("workflow_dispatch");
  });
});

describe("AI review diff numbering", () => {
  it("labels new-file line numbers and skips removed lines", () => {
    const out = numberPatch("@@ -10,3 +20,3 @@\n context\n-old\n+new\n context2").split("\n");
    expect(out[1]).toBe("   20|  context");
    expect(out[2]).toBe("     | -old");
    expect(out[3]).toBe("   21| +new");
    expect(out[4]).toBe("   22|  context2");
  });
});

describe("vulnerability tracking", () => {
  it("fingerprint ignores line numbers", () => {
    const a = fingerprint({ category: "SECURITY", tool: "semgrep", ruleId: "x", file: "a.ts", title: "t" });
    const b = fingerprint({ category: "SECURITY", tool: "semgrep", ruleId: "x", file: "a.ts", title: "different wording" });
    expect(a).toBe(b);
  });

  it("only default-branch scans update the register", () => {
    const repo = { defaultBranch: "main" };
    expect(isDefaultBranchScan(repo, { final: true, branch: "main" })).toBe(true);
    expect(isDefaultBranchScan(repo, { final: true, branch: "main", prNumber: 4 })).toBe(false);
    expect(isDefaultBranchScan(repo, { final: true, branch: "feature" })).toBe(false);
  });
});

describe("observability", () => {
  it("escapes LogQL label values and text", () => {
    expect(buildLogQuery({ labels: { container: 'a"b', "bad label": "x" }, text: "err" })).toBe('{container="a\\"b"} |= "err"');
  });

  it("alert comparators", () => {
    expect(compare(91, ">", 90)).toBe(true);
    expect(compare(90, ">", 90)).toBe(false);
    expect(compare(1, "bogus", 0)).toBe(false);
  });
});

describe("deploy approvals", () => {
  it("production always needs approval", () => {
    expect(needsApproval({ kind: "PRODUCTION", requiresApproval: false })).toBe(true);
    expect(needsApproval({ kind: "STAGING", requiresApproval: false })).toBe(false);
    expect(needsApproval({ kind: "STAGING", requiresApproval: true })).toBe(true);
  });
});
