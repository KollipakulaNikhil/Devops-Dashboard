/**
 * Pure metric calculations for Module 12 (DORA and engineering analytics).
 * Kept free of Prisma so they can be unit-tested.
 */

export interface ProdDeploy {
  environmentKey: string; // one series per environment (project + env)
  repositoryId: string;
  finishedAt: Date;
  success: boolean;
  isRollback: boolean;
  sha?: string | null;
}

export interface MergedPr {
  repositoryId: string;
  openedAt: Date;
  mergedAt: Date;
}

export const DAY = 86_400_000;

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

/** ISO date (UTC) of the Monday starting the week of d. */
export function weekStart(d: Date): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x.toISOString().slice(0, 10);
}

/** Every week start between from and to, so charts have no gaps. */
export function weeksBetween(from: Date, to: Date): string[] {
  const out: string[] = [];
  const cur = new Date(weekStart(from) + "T00:00:00Z");
  while (cur <= to) {
    out.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 7);
  }
  return out;
}

export type DoraBand = "elite" | "high" | "medium" | "low";

/** Bands from the DORA research, simplified. */
export function deployFrequencyBand(perDay: number): DoraBand {
  if (perDay >= 1) return "elite";
  if (perDay >= 1 / 7) return "high";
  if (perDay >= 1 / 30) return "medium";
  return "low";
}
export function leadTimeBand(ms: number | null): DoraBand | null {
  if (ms == null) return null;
  if (ms <= DAY) return "elite";
  if (ms <= 7 * DAY) return "high";
  if (ms <= 30 * DAY) return "medium";
  return "low";
}
export function changeFailureBand(rate: number | null): DoraBand | null {
  if (rate == null) return null;
  if (rate <= 0.05) return "elite";
  if (rate <= 0.1) return "high";
  if (rate <= 0.15) return "medium";
  return "low";
}
export function mttrBand(ms: number | null): DoraBand | null {
  if (ms == null) return null;
  if (ms <= 3600_000) return "elite";
  if (ms <= DAY) return "high";
  if (ms <= 7 * DAY) return "medium";
  return "low";
}

export function dora(deploys: ProdDeploy[], merged: MergedPr[], days: number) {
  const sorted = [...deploys].sort((a, b) => a.finishedAt.getTime() - b.finishedAt.getTime());
  const successes = sorted.filter((d) => d.success);

  // Deployment frequency: successful production deployments per day.
  const perDay = successes.length / days;

  // Lead time for changes: PR opened -> first successful prod deploy of that repo after the merge.
  const leadTimes: number[] = [];
  for (const pr of merged) {
    const d = successes.find((x) => x.repositoryId === pr.repositoryId && x.finishedAt >= pr.mergedAt);
    if (d) leadTimes.push(d.finishedAt.getTime() - pr.openedAt.getTime());
  }
  const leadTime = median(leadTimes);

  // Change failure rate: failed deploys + rollbacks over all completed prod deploys.
  const failures = sorted.filter((d) => !d.success || d.isRollback).length;
  const cfr = sorted.length ? failures / sorted.length : null;

  // Time to restore: failure -> next success in the same environment.
  const restores: number[] = [];
  const byEnv = new Map<string, ProdDeploy[]>();
  for (const d of sorted) byEnv.set(d.environmentKey, [...(byEnv.get(d.environmentKey) ?? []), d]);
  for (const list of byEnv.values()) {
    let failedAt: Date | null = null;
    for (const d of list) {
      if (!d.success && !failedAt) failedAt = d.finishedAt;
      else if (d.success && failedAt) {
        restores.push(d.finishedAt.getTime() - failedAt.getTime());
        failedAt = null;
      }
    }
  }
  const mttr = median(restores);

  return {
    deploymentFrequency: { perDay, total: successes.length, band: successes.length ? deployFrequencyBand(perDay) : null },
    leadTime: { medianMs: leadTime, samples: leadTimes.length, band: leadTimeBand(leadTime) },
    changeFailureRate: { rate: cfr, failures, total: sorted.length, band: changeFailureBand(cfr) },
    timeToRestore: { medianMs: mttr, samples: restores.length, band: mttrBand(mttr) },
  };
}
