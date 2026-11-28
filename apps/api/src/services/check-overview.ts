import type { Severity } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { knownFingerprints, markIntroduced, TRACKED } from "./security.js";

const LIMIT = 100;

/** Newest finished report per key, from rows already sorted newest first. */
export function newestPer<T>(rows: T[], key: (row: T) => string) {
  const seen = new Map<string, T>();
  for (const row of rows) if (!seen.has(key(row))) seen.set(key(row), row);
  return [...seen.values()];
}

const countBySeverity = (findings: { severity: Severity }[]) =>
  findings.reduce<Partial<Record<Severity, number>>>((acc, f) => ({ ...acc, [f.severity]: (acc[f.severity] ?? 0) + 1 }), {});

/**
 * The latest report of every open pull request ("pr"), or of every default
 * branch ("main").
 */
export async function latestReports(scope: "pr" | "main", repositoryIds: string[] | null = null) {
  const rows = await prisma.checkReport.findMany({
    where: {
      completedAt: { not: null },
      prNumber: scope === "pr" ? { not: null } : null,
      ...(repositoryIds ? { repositoryId: { in: repositoryIds } } : {}),
    },
    orderBy: { completedAt: "desc" },
    take: 2000,
    select: { id: true, repositoryId: true, prNumber: true, branch: true, repository: { select: { defaultBranch: true } } },
  });
  let latest = newestPer(
    scope === "main" ? rows.filter((r) => r.branch === r.repository.defaultBranch) : rows,
    (r) => `${r.repositoryId}#${r.prNumber ?? ""}`,
  );

  // A report can arrive before the pull request is synced, so an unknown PR is still listed.
  const prs =
    scope === "pr" && latest.length
      ? await prisma.pullRequest.findMany({
          where: { OR: latest.map((r) => ({ repositoryId: r.repositoryId, number: r.prNumber! })) },
          select: { id: true, repositoryId: true, number: true, title: true, authorLogin: true, state: true },
        })
      : [];
  const prOf = new Map(prs.map((p) => [`${p.repositoryId}#${p.number}`, p]));
  latest = latest.filter((r) => (prOf.get(`${r.repositoryId}#${r.prNumber}`)?.state ?? "OPEN") === "OPEN").slice(0, LIMIT);

  const reports = await prisma.checkReport.findMany({
    where: { id: { in: latest.map((r) => r.id) } },
    orderBy: { completedAt: "desc" },
    include: {
      repository: { select: { id: true, fullName: true, defaultBranch: true } },
      results: { orderBy: { key: "asc" }, select: { key: true, tool: true, status: true, mandatory: true, summary: true } },
      findings: { select: { category: true, severity: true, tool: true, ruleId: true, title: true, file: true, advisory: true } },
    },
  });

  const known = new Map<string, Set<string>>();
  const baselines = new Set<string>();
  if (scope === "pr") {
    for (const id of new Set(reports.map((r) => r.repositoryId))) {
      known.set(id, await knownFingerprints(id));
      const repo = reports.find((r) => r.repositoryId === id)!.repository;
      const scan = await prisma.checkReport.findFirst({ where: { repositoryId: id, prNumber: null, branch: repo.defaultBranch }, select: { id: true } });
      if (scan) baselines.add(id);
    }
  }

  return reports.map((r) => {
    const tracked = r.findings.filter((f) => TRACKED.includes(f.category) && !f.advisory);
    const marked = scope === "pr" ? markIntroduced(tracked, known.get(r.repositoryId)!) : [];
    const pr = prOf.get(`${r.repositoryId}#${r.prNumber}`);
    return {
      reportId: r.id,
      repository: { id: r.repository.id, fullName: r.repository.fullName },
      prNumber: r.prNumber,
      pullRequest: pr ? { id: pr.id, title: pr.title, authorLogin: pr.authorLogin } : null,
      headSha: r.headSha,
      branch: r.branch,
      status: r.status,
      qualityScore: r.qualityScore,
      completedAt: r.completedAt,
      runUrl: r.runUrl,
      checks: r.results,
      hasBaseline: scope === "pr" ? baselines.has(r.repositoryId) : true,
      /** PR: findings it adds. Main: every security finding. */
      findings: countBySeverity(scope === "pr" ? marked.filter((f) => f.introduced) : tracked),
      alreadyOnMain: marked.filter((f) => !f.introduced).length,
    };
  });
}
