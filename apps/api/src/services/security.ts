import type { FindingCategory, Repository } from "@prisma/client";
import { sha256 } from "../lib/crypto.js";
import { prisma } from "../lib/prisma.js";
import { recordActivity } from "../lib/realtime.js";
import { notify } from "./notify.js";
import type { ReportInput } from "./checks.js";

/** Categories tracked as vulnerabilities over time (Module 9). */
export const TRACKED: FindingCategory[] = ["SECURITY", "SECRET", "DEPENDENCY", "LICENSE"];

type Finding = ReportInput["findings"][number];

/**
 * Stable identity of a finding across scans. Line numbers are left out on
 * purpose: code moves, the issue doesn't.
 */
export function fingerprint(f: Pick<Finding, "category" | "tool" | "title"> & { ruleId?: string | null; file?: string | null }) {
  // The scanned image is tagged with the commit, which would give every image finding a new identity per commit.
  const file = (f.file ?? "").replace(/^(accesco-pr-image):[0-9a-f]{7,40}/, "$1");
  return sha256([f.category, f.tool, f.ruleId ?? "", file, f.ruleId ? "" : f.title].join("|")).slice(0, 40);
}

/**
 * Marks what a pull request adds: tracked findings that the default-branch
 * register doesn't already hold. Ignored vulnerabilities count as known.
 */
export function markIntroduced<T extends Parameters<typeof fingerprint>[0] & { advisory: boolean }>(findings: T[], known: ReadonlySet<string>) {
  return findings.map((f) => ({ ...f, introduced: TRACKED.includes(f.category) && !f.advisory && !known.has(fingerprint(f)) }));
}

/** Fingerprints already on the default branch of a repository. */
export async function knownFingerprints(repositoryId: string) {
  const rows = await prisma.vulnerability.findMany({
    where: { repositoryId, status: { in: ["OPEN", "IGNORED"] } },
    select: { fingerprint: true },
  });
  return new Set(rows.map((r) => r.fingerprint));
}

/**
 * Only scans of the default branch (push / schedule) update the
 * vulnerability register. PR findings belong to the PR until merged.
 */
export function isDefaultBranchScan(repository: Pick<Repository, "defaultBranch">, input: Pick<ReportInput, "prNumber" | "branch" | "final">) {
  return input.final && !input.prNumber && input.branch === repository.defaultBranch;
}

export async function trackVulnerabilities(repository: Repository, input: ReportInput) {
  if (!isDefaultBranchScan(repository, input)) return { created: 0, fixed: 0, reopened: 0 };

  const tracked = input.findings.filter((f) => TRACKED.includes(f.category) && !f.advisory);
  const seen = new Map<string, Finding>();
  for (const f of tracked) seen.set(fingerprint(f), f);

  const existing = await prisma.vulnerability.findMany({ where: { repositoryId: repository.id } });
  const byFp = new Map(existing.map((v) => [v.fingerprint, v]));
  const now = new Date();
  let created = 0;
  let reopened = 0;
  const newCritical: string[] = [];

  for (const [fp, f] of seen) {
    const v = byFp.get(fp);
    if (!v) {
      await prisma.vulnerability.create({
        data: {
          repositoryId: repository.id,
          fingerprint: fp,
          category: f.category,
          severity: f.severity,
          tool: f.tool,
          ruleId: f.ruleId,
          title: f.title.slice(0, 500),
          file: f.file,
        },
      });
      created++;
      if (f.severity === "CRITICAL") newCritical.push(f.title);
    } else {
      const reopen = v.status === "FIXED";
      await prisma.vulnerability.update({
        where: { id: v.id },
        data: { lastSeenAt: now, severity: f.severity, ...(reopen ? { status: "OPEN", fixedAt: null } : {}) },
      });
      if (reopen) reopened++;
    }
  }

  // A tool that actually ran (not skipped / crashed) and no longer reports a
  // finding means it was fixed.
  const ranTools = new Set(input.results.filter((r) => r.status === "PASSED" || r.status === "FAILED").map((r) => r.tool));
  const gone = existing.filter((v) => v.status === "OPEN" && !seen.has(v.fingerprint) && ranTools.has(v.tool));
  if (gone.length) {
    await prisma.vulnerability.updateMany({ where: { id: { in: gone.map((v) => v.id) } }, data: { status: "FIXED", fixedAt: now } });
  }

  if (created || gone.length || reopened) {
    await recordActivity({
      type: "security.scan",
      title: `Security scan of ${repository.fullName}: ${created} new, ${gone.length} fixed${reopened ? `, ${reopened} reopened` : ""}`,
      repoFullName: repository.fullName,
      url: "/security",
      severity: newCritical.length ? "error" : created ? "warning" : "success",
    });
  }
  if (newCritical.length) {
    await notify({
      type: "security.critical",
      title: `${newCritical.length} new critical vulnerabilit${newCritical.length === 1 ? "y" : "ies"} in ${repository.fullName}`,
      body: newCritical.slice(0, 10).join("\n"),
      url: "/security",
      roles: ["SUPER_ADMIN", "SECURITY_ENGINEER", "DEVOPS_ENGINEER"],
    });
  }
  return { created, fixed: gone.length, reopened };
}
