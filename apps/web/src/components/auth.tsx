"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, type ReactNode } from "react";
import { api, type Me } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { Spinner } from "./ui";

interface AuthValue {
  me: Me;
  can: (permission: string) => boolean;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthValue | null>(null);

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthGate>");
  return ctx;
}

/** Loads the session; redirects to /login if there is none. */
export function AuthGate({ children }: { children: ReactNode }) {
  const { data, error, loading } = useApi<Me>("/auth/me");
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!loading && (error || !data)) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [loading, error, data, router, pathname]);

  if (loading || !data) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const value: AuthValue = {
    me: data,
    can: (p) => data.permissions.includes(p),
    logout: async () => {
      await api("/auth/logout", { method: "POST" });
      router.replace("/login");
    },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function Can({ permission, children, fallback = null }: { permission: string; children: ReactNode; fallback?: ReactNode }) {
  const { can } = useAuth();
  return <>{can(permission) ? children : fallback}</>;
}
