/**
 * Demo data so the platform is explorable before a GitHub App is connected.
 * Safe to re-run: it wipes demo tables first. Do not run against production.
 */
import { PrismaClient, type CheckStatus, type FindingCategory, type Role, type Severity } from "@prisma/client";
import { automatedGate, qualityScore } from "../src/services/scoring.js";

const prisma = new PrismaClient();

// Deterministic PRNG so the demo looks the same every run.
let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms);
const sha = () => Array.from({ length: 40 }, () => "0123456789abcdef"[Math.floor(rand() * 16)]).join("");

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to seed demo data in production");
  // The seed wipes whole tables. Never run it on a database connected to GitHub.
  const real = (await prisma.installation.count()) + (await prisma.user.count({ where: { githubId: { not: null } } }));
  if (real > 0 && process.env.SEED_FORCE !== "true") {
    throw new Error("Refusing to seed: this database has real GitHub data (installations or GitHub users) that seeding would delete.");
  }

  await prisma.$transaction([
    prisma.finding.deleteMany(),
    prisma.checkResult.deleteMany(),
    prisma.checkReport.deleteMany(),
    prisma.pullRequestReview.deleteMany(),
    prisma.pullRequest.deleteMany(),
    prisma.commit.deleteMany(),
    prisma.workflowRun.deleteMany(),
    prisma.deployment.deleteMany(),
    prisma.repository.deleteMany(),
    prisma.environment.deleteMany(),
    prisma.projectMember.deleteMany(),
    prisma.project.deleteMany(),
    prisma.teamMember.deleteMany(),
    prisma.team.deleteMany(),
    prisma.activityEvent.deleteMany(),
    prisma.auditLog.deleteMany(),
    prisma.user.deleteMany({ where: { githubId: null } }),
  ]);

  const people: [string, string, Role][] = [
    ["admin", "Platform Admin", "SUPER_ADMIN"],
    ["priya-devops", "Priya Nair", "DEVOPS_ENGINEER"],
    ["arjun-lead", "Arjun Mehta", "TEAM_LEAD"],
    ["sara-sec", "Sara Khan", "SECURITY_ENGINEER"],
    ["dev-rahul", "Rahul Verma", "DEVELOPER"],
    ["dev-ananya", "Ananya Rao", "DEVELOPER"],
    ["dev-kiran", "Kiran Das", "DEVELOPER"],
    ["viewer", "Read Only", "VIEWER"],
  ];
  const users = await Promise.all(
    people.map(([login, name, role]) =>
      prisma.user.create({
        data: { login, name, role, avatarUrl: `https://api.dicebear.com/9.x/initials/svg?seed=${encodeURIComponent(name)}`, lastLoginAt: ago(rand() * 5 * DAY) },
      }),
    ),
  );
  const byLogin = Object.fromEntries(users.map((u) => [u.login, u]));
  const devs = ["dev-rahul", "dev-ananya", "dev-kiran", "arjun-lead"];

  const team = await prisma.team.create({
    data: {
      name: "Core Platform",
      description: "Owns customer-facing services",
      members: { create: users.filter((u) => u.role !== "VIEWER").map((u) => ({ userId: u.id, isLead: u.login === "arjun-lead" })) },
    },
  });

  const projectDefs = [
    { key: "storefront", name: "Storefront", repos: [["storefront-web", "TypeScript"], ["storefront-api", "TypeScript"]] },
    { key: "payments", name: "Payments", repos: [["payments-service", "TypeScript"]] },
    { key: "mobile", name: "Mobile App", repos: [["mobile-app", "Kotlin"]] },
    { key: "internal-tools", name: "Internal Tools", repos: [["admin-console", "TypeScript"], ["infra", "HCL"]] },
  ] as const;

  let ghId = 1000;
  const repositories = [];
  for (const def of projectDefs) {
    const project = await prisma.project.create({
      data: {
        key: def.key,
        name: def.name,
        description: `${def.name} services and applications`,
        ownerId: byLogin["arjun-lead"]!.id,
        teamId: team.id,
        environments: {
          create: [
            { kind: "DEVELOPMENT", name: "Development", branch: "develop", url: `https://dev.${def.key}.accesco.local` },
            { kind: "STAGING", name: "Staging", branch: "main", url: `https://staging.${def.key}.accesco.local` },
            { kind: "PRODUCTION", name: "Production", branch: "main", url: `https://${def.key}.accesco.com`, requiresApproval: true },
          ],
        },
        members: { create: devs.map((login) => ({ userId: byLogin[login]!.id, role: login === "arjun-lead" ? "TEAM_LEAD" : "DEVELOPER" })) },
      },
    });
    for (const [name, language] of def.repos) {
      repositories.push(
        await prisma.repository.create({
          data: {
            githubId: ++ghId,
            owner: "accesco",
            name,
            fullName: `accesco/${name}`,
            description: `${name} repository`,
            language,
            htmlUrl: `https://github.com/accesco/${name}`,
            pushedAt: ago(rand() * 3 * DAY),
            projectId: project.id,
          },
        }),
      );
    }
  }

  const titles = [
    "Add order history pagination",
    "Fix race condition in checkout",
    "Upgrade to Node 24 base image",
    "Refactor auth middleware",
    "Add retry to payment webhook handler",
    "Cache product catalog responses",
    "Remove deprecated v1 endpoints",
    "Add dark mode to admin console",
    "Terraform: add staging RDS replica",
    "Improve error messages on signup form",
    "Bump lodash to 4.17.21",
    "Add rate limiting to public API",
  ];

  const checkDefs: [string, string, boolean][] = [
    ["format", "prettier", true],
    ["lint", "eslint", true],
    ["sast", "semgrep", true],
    ["secrets", "gitleaks", true],
    ["deps", "osv-scanner", true],
    ["tests", "vitest", true],
    ["build", "npm", true],
    ["image", "trivy", false],
    ["license", "trivy", false],
  ];

  const findingPool: { category: FindingCategory; severity: Severity; tool: string; ruleId: string; title: string; file: string }[] = [
    { category: "SECURITY", severity: "HIGH", tool: "semgrep", ruleId: "javascript.express.security.audit.xss.direct-response-write", title: "Unescaped user input written to response", file: "src/routes/search.ts" },
    { category: "SECRET", severity: "CRITICAL", tool: "gitleaks", ruleId: "aws-access-token", title: "AWS access key committed", file: "config/dev.env" },
    { category: "DEPENDENCY", severity: "HIGH", tool: "osv-scanner", ruleId: "GHSA-c2qf-rxjj-qqgw", title: "semver ReDoS vulnerability (semver@5.7.1)", file: "package-lock.json" },
    { category: "DEPENDENCY", severity: "MEDIUM", tool: "osv-scanner", ruleId: "GHSA-952p-6rrq-rcjv", title: "micromatch ReDoS (micromatch@4.0.5)", file: "package-lock.json" },
    { category: "QUALITY", severity: "LOW", tool: "eslint", ruleId: "@typescript-eslint/no-unused-vars", title: "'tmp' is assigned a value but never used", file: "src/services/cart.ts" },
    { category: "QUALITY", severity: "MEDIUM", tool: "eslint", ruleId: "complexity", title: "Function has a complexity of 24 (max 15)", file: "src/services/pricing.ts" },
    { category: "STYLE", severity: "LOW", tool: "prettier", ruleId: "format", title: "File is not formatted", file: "src/index.ts" },
    { category: "AI_SUGGESTION", severity: "INFO", tool: "ai-review", ruleId: "ai.error-handling", title: "Consider handling the rejected promise from fetchInventory()", file: "src/services/inventory.ts" },
  ];

  let prGh = 50_000;
  let reviewGh = 90_000;
  for (const [i, title] of titles.entries()) {
    const repo = repositories[i % repositories.length]!;
    const author = pick(devs.filter((d) => d !== "arjun-lead"));
    const openedAt = ago((0.2 + rand() * 6) * DAY);
    const state = i < 9 ? "OPEN" : "MERGED";
    const headSha = sha();
    const pr = await prisma.pullRequest.create({
      data: {
        githubId: BigInt(++prGh),
        number: 100 + i,
        repositoryId: repo.id,
        title,
        body: `This PR ${title.toLowerCase()}.\n\n- [x] Tests added\n- [x] Docs updated`,
        state,
        draft: i === 7,
        authorLogin: author,
        authorAvatarUrl: byLogin[author]!.avatarUrl,
        headRef: `feature/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30)}`,
        headSha,
        baseRef: "main",
        htmlUrl: `${repo.htmlUrl}/pull/${100 + i}`,
        additions: Math.floor(rand() * 600),
        deletions: Math.floor(rand() * 200),
        changedFiles: 1 + Math.floor(rand() * 20),
        mergeable: i !== 3,
        mergeableState: i === 3 ? "dirty" : "clean",
        requestedReviewers: ["arjun-lead"],
        labels: i % 3 === 0 ? ["enhancement"] : ["bug"],
        openedAt,
        mergedAt: state === "MERGED" ? new Date(openedAt.getTime() + DAY) : null,
        closedAt: state === "MERGED" ? new Date(openedAt.getTime() + DAY) : null,
      },
    });

    if (i % 2 === 0 || state === "MERGED") {
      const at = new Date(openedAt.getTime() + (1 + rand() * 8) * 3_600_000);
      await prisma.pullRequestReview.create({
        data: { githubId: BigInt(++reviewGh), pullRequestId: pr.id, reviewerLogin: "arjun-lead", state: i === 4 ? "CHANGES_REQUESTED" : "APPROVED", body: i === 4 ? "Please add a test for the retry path." : "LGTM", submittedAt: at },
      });
      await prisma.pullRequest.update({ where: { id: pr.id }, data: { firstReviewAt: at } });
    }

    // Consolidated PR report: a few PRs fail specific checks.
    const failing = new Set<string>(i === 1 ? ["tests"] : i === 5 ? ["secrets", "sast"] : i === 10 ? ["deps"] : i === 6 ? ["lint"] : []);
    const running = i === 2;
    const results = checkDefs.map(([key, tool, mandatory]) => ({
      key,
      tool,
      mandatory,
      status: (running && (key === "tests" || key === "build") ? "RUNNING" : failing.has(key) ? "FAILED" : "PASSED") as CheckStatus,
      durationMs: Math.floor(5_000 + rand() * 120_000),
      summary: failing.has(key) ? `${key} check failed` : "No issues",
      log: failing.has(key) && key === "tests" ? "FAIL src/checkout.test.ts > applies discount\n  AssertionError: expected 90 to be 81\n    at src/checkout.test.ts:42:18" : undefined,
    }));
    const findings = findingPool
      .filter((f) =>
        f.category === "AI_SUGGESTION" ||
        (failing.has("secrets") && f.category === "SECRET") ||
        (failing.has("sast") && f.category === "SECURITY") ||
        (failing.has("deps") && f.category === "DEPENDENCY") ||
        (failing.has("lint") && f.category === "QUALITY") ||
        (rand() < 0.15 && (f.severity === "LOW" || f.severity === "MEDIUM") && f.category !== "DEPENDENCY"),
      )
      .map((f) => ({ ...f, line: 1 + Math.floor(rand() * 200), advisory: f.category === "AI_SUGGESTION", message: f.title }));
    const coverage = 55 + rand() * 40;
    const gate = automatedGate(results, findings);
    await prisma.checkReport.create({
      data: {
        repositoryId: repo.id,
        prNumber: pr.number,
        headSha,
        branch: pr.headRef,
        workflowRunId: BigInt(7_000_000 + i),
        runUrl: `${repo.htmlUrl}/actions/runs/${7_000_000 + i}`,
        status: running ? "RUNNING" : gate.passed ? "PASSED" : "FAILED",
        qualityScore: qualityScore(results, findings, coverage),
        coverage,
        mergeEligible: !running && gate.passed,
        summary: gate.reasons.join("; ") || "All automated checks passed",
        createdAt: new Date(openedAt.getTime() + 600_000),
        completedAt: running ? null : new Date(openedAt.getTime() + 900_000),
        results: { create: results },
        findings: { create: findings },
      },
    });
  }

  // 14 days of CI runs and deployments.
  let runGh = 8_000_000;
  let depGh = 300;
  for (let d = 13; d >= 0; d--) {
    for (const repo of repositories) {
      const n = Math.floor(rand() * 4);
      for (let k = 0; k < n; k++) {
        const startedAt = ago(d * DAY + rand() * DAY);
        const conclusion = rand() < 0.86 ? "success" : "failure";
        const inProgress = d === 0 && k === 0 && rand() < 0.3;
        await prisma.workflowRun.create({
          data: {
            githubId: BigInt(++runGh),
            repositoryId: repo.id,
            name: pick(["Accesco PR checks", "CI", "Build & Deploy"]),
            event: pick(["pull_request", "push"]),
            branch: pick(["main", "develop", "feature/x"]),
            headSha: sha(),
            status: inProgress ? "in_progress" : "completed",
            conclusion: inProgress ? null : conclusion,
            htmlUrl: `${repo.htmlUrl}/actions/runs/${runGh}`,
            actorLogin: pick(devs),
            startedAt,
            completedAt: inProgress ? null : new Date(startedAt.getTime() + 180_000 + rand() * 600_000),
          },
        });
      }
      if (rand() < 0.35) {
        await prisma.deployment.create({
          data: {
            githubId: BigInt(++depGh),
            repositoryId: repo.id,
            environment: pick(["development", "staging", "production"]),
            ref: "main",
            sha: sha(),
            state: rand() < 0.9 ? "success" : "failure",
            creatorLogin: "priya-devops",
            createdAt: ago(d * DAY + rand() * DAY),
          },
        });
      }
    }
  }

  for (const repo of repositories) {
    for (let c = 0; c < 8; c++) {
      await prisma.commit.create({
        data: {
          repositoryId: repo.id,
          sha: sha(),
          branch: repo.defaultBranch,
          message: pick(["fix: handle null cart", "feat: add metrics endpoint", "chore: bump deps", "refactor: extract pricing module", "docs: update README"]),
          authorLogin: pick(devs),
          committedAt: ago(c * 0.5 * DAY + rand() * DAY),
          url: `${repo.htmlUrl}/commit/${sha()}`,
        },
      });
    }
  }

  const events: [string, string, string][] = [
    ["checks.failed", "Checks failed on accesco/payments-service#105: Mandatory check \"secrets\" failed", "error"],
    ["pr.opened", "dev-ananya opened accesco/storefront-web#108: Add rate limiting to public API", "info"],
    ["pr.review.approved", "arjun-lead approved accesco/storefront-api#102", "success"],
    ["pipeline.failed", "Pipeline \"CI\" failed on accesco/mobile-app (develop)", "error"],
    ["deployment.success", "Deployment of accesco/storefront-web@4f2a91c to production succeeded", "success"],
    ["pr.review_requested", "Review requested from arjun-lead on accesco/admin-console#106", "warning"],
    ["checks.passed", "Checks passed on accesco/infra#104 (score 96)", "success"],
  ];
  for (const [k, [type, title, severity]] of events.entries()) {
    await prisma.activityEvent.create({
      data: { type, title, severity, repoFullName: title.match(/accesco\/[\w-]+/)?.[0], createdAt: ago(k * 47 * 60_000) },
    });
  }

  console.log(`Seeded ${users.length} users, ${projectDefs.length} projects, ${repositories.length} repositories, ${titles.length} pull requests.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
