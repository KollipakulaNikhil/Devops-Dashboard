"use client";

import { Bell, CheckCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, Card, CardDescription, CardHeader, CardTitle, Empty, ErrorBanner, PageHeader, Spinner, Tabs } from "@/components/ui";
import { api, type NotificationItem } from "@/lib/api";
import { useApi, useRealtime } from "@/lib/hooks";
import { cn, timeAgo } from "@/lib/utils";

interface Prefs {
  emailConfigured: boolean;
  hasEmail: boolean;
  types: { type: string; label: string; inApp: boolean; email: boolean }[];
}

export default function NotificationsPage() {
  const [tab, setTab] = useState<"inbox" | "settings">("inbox");
  return (
    <>
      <PageHeader title="Notifications" description="Reviews, failed checks, deployment approvals, outages and critical vulnerabilities." />
      <div className="mb-4">
        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            { value: "inbox", label: "Inbox" },
            { value: "settings", label: "Preferences" },
          ]}
        />
      </div>
      {tab === "inbox" ? <Inbox /> : <Preferences />}
    </>
  );
}

function Inbox() {
  const [unread, setUnread] = useState(false);
  const { data, error, loading, reload } = useApi<{ items: NotificationItem[]; unreadCount: number }>(`/notifications?take=200${unread ? "&unread=true" : ""}`);
  useRealtime("notification", () => void reload());

  async function markRead(ids?: string[]) {
    await api("/notifications/read", { method: "POST", json: ids ? { ids } : {} });
    void reload();
  }

  return (
    <>
      <div className="mb-4 flex items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={unread} onChange={(e) => setUnread(e.target.checked)} /> Unread only
        </label>
        {Boolean(data?.unreadCount) && (
          <Button variant="secondary" size="sm" onClick={() => markRead()}>
            <CheckCheck className="h-3.5 w-3.5" /> Mark all read ({data!.unreadCount})
          </Button>
        )}
      </div>
      <ErrorBanner error={error} />
      <Card>
        {loading && !data ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : !data?.items.length ? (
          <Empty title="You're all caught up" icon={<Bell className="h-6 w-6" />} />
        ) : (
          <ul className="divide-y">
            {data.items.map((n) => {
              const body = (
                <>
                  <div className="flex items-start justify-between gap-3">
                    <span className={cn("text-sm", !n.readAt && "font-semibold")}>{n.title}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(n.createdAt)}</span>
                  </div>
                  {n.body && <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{n.body}</p>}
                </>
              );
              return (
                <li key={n.id} className={cn("relative px-5 py-3 hover:bg-muted/40", !n.readAt && "bg-primary/5")}>
                  {!n.readAt && <span className="absolute left-2 top-4 h-1.5 w-1.5 rounded-full bg-primary" aria-label="unread" />}
                  {n.url ? (
                    <Link href={n.url} onClick={() => !n.readAt && void markRead([n.id])} className="block">
                      {body}
                    </Link>
                  ) : (
                    <button onClick={() => !n.readAt && void markRead([n.id])} className="block w-full text-left">
                      {body}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}

function Preferences() {
  const { data, error, loading, reload } = useApi<Prefs>("/notifications/preferences");
  const [err, setErr] = useState<unknown>(null);

  async function set(type: string, inApp: boolean, email: boolean) {
    setErr(null);
    try {
      await api(`/notifications/preferences/${encodeURIComponent(type)}`, { method: "PUT", json: { inApp, email } });
      void reload();
    } catch (e) {
      setErr(e);
    }
  }

  if (loading && !data) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (!data) return <ErrorBanner error={error} />;
  const emailOk = data.emailConfigured && data.hasEmail;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>What to tell you about</CardTitle>
          <CardDescription>
            {!data.emailConfigured
              ? "Email is not set up on this platform (SMTP_URL), so only in-app notifications are sent."
              : !data.hasEmail
                ? "Your account has no email address. Make your GitHub email visible, or ask an admin."
                : "In-app notifications appear under the bell. Email goes to your account address."}
          </CardDescription>
        </div>
      </CardHeader>
      <ErrorBanner error={err} />
      <table className="w-full text-sm">
        <thead>
          <tr className="border-y text-left text-xs text-muted-foreground">
            <th className="px-5 py-2 font-medium">Event</th>
            <th className="w-24 px-5 py-2 text-center font-medium">In-app</th>
            <th className="w-24 px-5 py-2 text-center font-medium">Email</th>
          </tr>
        </thead>
        <tbody>
          {data.types.map((t) => (
            <tr key={t.type} className="border-b last:border-0">
              <td className="px-5 py-2.5">{t.label}</td>
              <td className="px-5 py-2.5 text-center">
                <input type="checkbox" checked={t.inApp} onChange={(e) => set(t.type, e.target.checked, t.email)} aria-label={`${t.label} in-app`} />
              </td>
              <td className="px-5 py-2.5 text-center">
                <input type="checkbox" checked={t.email} disabled={!emailOk} onChange={(e) => set(t.type, t.inApp, e.target.checked)} aria-label={`${t.label} email`} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
