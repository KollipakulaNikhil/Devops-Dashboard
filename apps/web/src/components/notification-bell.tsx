"use client";

import { Bell } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, type NotificationItem } from "@/lib/api";
import { useApi, useRealtime } from "@/lib/hooks";
import { cn, timeAgo } from "@/lib/utils";

export function NotificationBell({ placement = "up" }: { placement?: "up" | "down" }) {
  const { data, reload, setData } = useApi<{ items: NotificationItem[]; unreadCount: number }>("/notifications?take=12");
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();

  useRealtime<NotificationItem>("notification", (n) => {
    setData((d) => (d ? { items: [n, ...d.items].slice(0, 12), unreadCount: d.unreadCount + 1 } : d));
  });

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const unread = data?.unreadCount ?? 0;

  async function openItem(n: NotificationItem) {
    setOpen(false);
    if (!n.readAt) {
      await api("/notifications/read", { method: "POST", json: { ids: [n.id] } }).catch(() => undefined);
      void reload();
    }
    if (n.url) router.push(n.url);
  }

  async function markAll() {
    await api("/notifications/read", { method: "POST", json: {} });
    void reload();
  }

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        className="relative rounded p-1 hover:bg-white/10"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={open}
      >
        <Bell className="h-4 w-4" />
        {unread > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-none text-white">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div
          className={cn(
            "absolute z-50 w-80 overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xl",
            placement === "up" ? "bottom-9 left-0" : "right-0 top-9",
          )}
        >
          <div className="flex items-center justify-between border-b px-4 py-2.5">
            <span className="text-sm font-semibold text-foreground">Notifications</span>
            {unread > 0 && (
              <button onClick={markAll} className="text-xs text-primary hover:underline">
                Mark all read
              </button>
            )}
          </div>
          <div className="max-h-96 overflow-y-auto">
            {!data?.items.length ? (
              <p className="px-4 py-8 text-center text-sm text-muted-foreground">You're all caught up.</p>
            ) : (
              data.items.map((n) => (
                <button key={n.id} onClick={() => openItem(n)} className="flex w-full gap-2.5 border-b px-4 py-2.5 text-left last:border-0 hover:bg-muted/50">
                  <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-primary")} aria-label={n.readAt ? undefined : "unread"} />
                  <span className="min-w-0 flex-1">
                    <span className={cn("block text-sm text-foreground", !n.readAt && "font-medium")}>{n.title}</span>
                    {n.body && <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{n.body}</span>}
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">{timeAgo(n.createdAt)}</span>
                  </span>
                </button>
              ))
            )}
          </div>
          <Link href="/notifications" onClick={() => setOpen(false)} className="block border-t px-4 py-2 text-center text-xs text-primary hover:bg-muted/50">
            All notifications and settings
          </Link>
        </div>
      )}
    </div>
  );
}
