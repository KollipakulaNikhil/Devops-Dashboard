"use client";

import {
  Activity,
  BarChart3,
  Bell,
  Boxes,
  FolderGit2,
  GitPullRequest,
  LayoutDashboard,
  LogOut,
  Moon,
  Rocket,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  Users,
  Workflow,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "./auth";
import { NotificationBell } from "./notification-bell";
import { Avatar } from "./ui";

interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  phase?: number; // not yet built: shown disabled with its delivery phase
  permission?: string;
}

const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: "Engineering",
    items: [
      { href: "/", label: "Overview", icon: LayoutDashboard },
      { href: "/projects", label: "Projects", icon: Boxes },
      { href: "/repositories", label: "Repositories", icon: FolderGit2 },
      { href: "/pull-requests", label: "Pull requests", icon: GitPullRequest },
    ],
  },
  {
    section: "Delivery",
    items: [
      { href: "/pipelines", label: "CI/CD pipelines", icon: Workflow, permission: "pipelines:read" },
      { href: "/deployments", label: "Deployments", icon: Rocket, permission: "deployments:read" },
    ],
  },
  {
    section: "Operations",
    items: [
      { href: "/servers", label: "Servers", icon: Server, permission: "servers:read" },
      { href: "/logs", label: "Logs & monitoring", icon: ScrollText, permission: "monitoring:read" },
      { href: "/security", label: "Security", icon: ShieldCheck, permission: "security:read" },
    ],
  },
  {
    section: "Organization",
    items: [
      { href: "/team", label: "Team & access", icon: Users, permission: "users:read" },
      { href: "/activity", label: "Activity", icon: Activity },
      { href: "/notifications", label: "Notifications", icon: Bell },
      { href: "/reports", label: "Reports", icon: BarChart3, permission: "reports:read" },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

const EXTERNAL_NAV: typeof NAV = [
  {
    section: "Engineering",
    items: [
      { href: "/pull-requests", label: "Pull requests", icon: GitPullRequest },
      { href: "/repositories", label: "Repositories", icon: FolderGit2 },
      { href: "/reports", label: "Check reports", icon: BarChart3 },
    ],
  },
];

function useTheme() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem("accesco-theme");
    } catch {}
    const initial = stored ? stored === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
    setDark(initial);
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  return {
    dark,
    toggle: () =>
      setDark((d) => {
        try {
          localStorage.setItem("accesco-theme", d ? "light" : "dark");
        } catch {}
        return !d;
      }),
  };
}

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { me, can, logout } = useAuth();
  const theme = useTheme();
  const external = me.user.external;
  const nav = external ? EXTERNAL_NAV : NAV;

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col bg-sidebar text-sidebar-foreground md:flex">
        <div className="flex h-14 items-center gap-2 px-5">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary text-xs font-bold text-white">A</div>
          <div className="leading-tight">
            <div className="text-sm font-semibold text-white">Accesco</div>
            <div className="text-[10px] uppercase tracking-widest text-sidebar-foreground/60">DevOps platform</div>
          </div>
        </div>
        <nav className="flex-1 overflow-y-auto px-3 pb-4">
          {nav.map((group) => (
            <div key={group.section} className="mt-4">
              <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-widest text-sidebar-foreground/50">{group.section}</div>
              {group.items
                .filter((i) => !i.permission || can(i.permission))
                .map((item) => {
                  const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                  const Icon = item.icon;
                  if (item.phase) {
                    return (
                      <div key={item.href} className="flex cursor-not-allowed items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-sidebar-foreground/40" title={`Planned for phase ${item.phase}`}>
                        <Icon className="h-4 w-4" />
                        <span className="flex-1">{item.label}</span>
                        <span className="rounded bg-white/5 px-1.5 text-[10px]">P{item.phase}</span>
                      </div>
                    );
                  }
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={cn(
                        "flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors",
                        active ? "bg-white/10 font-medium text-white" : "hover:bg-white/5 hover:text-white",
                      )}
                    >
                      <Icon className="h-4 w-4" />
                      {item.label}
                    </Link>
                  );
                })}
            </div>
          ))}
        </nav>
        <div className="border-t border-white/10 p-3">
          <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5">
            <Avatar src={me.user.avatarUrl} name={me.user.login} size={28} />
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate text-sm font-medium text-white">{me.user.name ?? me.user.login}</div>
              <div className="truncate text-[11px] text-sidebar-foreground/60">{me.roleLabel}</div>
            </div>
            {!external && <NotificationBell />}
            <button onClick={theme.toggle} className="rounded p-1 hover:bg-white/10" aria-label="Toggle theme">
              {theme.dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button onClick={logout} className="rounded p-1 hover:bg-white/10" aria-label="Sign out">
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile top bar */}
        <header className="flex h-14 items-center gap-3 overflow-x-auto border-b bg-card px-4 md:hidden">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-xs font-bold text-white">A</div>
          {!external && <div className="shrink-0 text-foreground"><NotificationBell placement="down" /></div>}
          {nav.flatMap((g) => g.items)
            .filter((i) => !i.phase && (!i.permission || can(i.permission)))
            .map((i) => (
              <Link key={i.href} href={i.href} className={cn("shrink-0 text-sm", pathname === i.href ? "font-semibold" : "text-muted-foreground")}>
                {i.label}
              </Link>
            ))}
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 md:px-8 md:py-8">{children}</main>
      </div>
    </div>
  );
}
