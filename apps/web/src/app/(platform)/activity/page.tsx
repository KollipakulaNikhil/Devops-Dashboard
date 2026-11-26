"use client";

import { useState } from "react";
import { useAuth } from "@/components/auth";
import { Card, Empty, ErrorBanner, PageHeader, Spinner, Tabs } from "@/components/ui";
import type { ActivityEvent } from "@/lib/api";
import { useApi, useRealtime } from "@/lib/hooks";
import { timeAgo } from "@/lib/utils";

const DOT = { info: "bg-info", success: "bg-success", warning: "bg-warning", error: "bg-danger" } as const;

export default function ActivityPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<"feed" | "audit">("feed");
  const feed = useApi<ActivityEvent[]>("/activity?limit=100");
  const audit = useApi<{ id: string; action: string; target: string | null; createdAt: string; ip: string | null; user: { login: string } | null }[]>(tab === "audit" ? "/activity/audit" : null);
  useRealtime<ActivityEvent>("activity", (e) => feed.setData((d) => (d ? [e, ...d] : d)));

  return (
    <>
      <PageHeader title="Activity" description="Team activity across repositories, and the platform audit log." />
      {can("audit:read") && (
        <div className="mb-4">
          <Tabs value={tab} onChange={setTab} tabs={[{ value: "feed", label: "Activity feed" }, { value: "audit", label: "Audit log" }]} />
        </div>
      )}
      {tab === "feed" ? (
        <Card>
          <ErrorBanner error={feed.error} />
          {feed.loading && !feed.data ? <div className="flex justify-center py-12"><Spinner /></div> : !feed.data?.length ? <Empty title="No activity yet" /> : (
            <ul className="divide-y">
              {feed.data.map((a) => (
                <li key={a.id} className="flex gap-3 px-5 py-3">
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[a.severity]}`} />
                  <div className="min-w-0 flex-1 text-sm">{a.url ? <a href={a.url} className="hover:underline">{a.title}</a> : a.title}</div>
                  <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(a.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : (
        <Card>
          <ErrorBanner error={audit.error} />
          {audit.loading ? <div className="flex justify-center py-12"><Spinner /></div> : !audit.data?.length ? <Empty title="No audit entries" /> : (
            <ul className="divide-y">
              {audit.data.map((a) => (
                <li key={a.id} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{a.action}</code>
                  <span className="min-w-0 flex-1 truncate">{a.user?.login ?? "system"}{a.target ? ` → ${a.target}` : ""}</span>
                  <span className="text-xs text-muted-foreground">{a.ip ?? ""} · {timeAgo(a.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </>
  );
}
