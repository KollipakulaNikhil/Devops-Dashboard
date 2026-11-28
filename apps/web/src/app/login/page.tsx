"use client";

import { Github } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Button, Card, ErrorBanner, Select } from "@/components/ui";
import { api, API_URL } from "@/lib/api";
import { useApi } from "@/lib/hooks";

const ERRORS: Record<string, string> = {
  state: "Sign-in session expired. Please try again.",
  oauth: "GitHub did not complete the sign-in.",
  not_member: "Your GitHub account isn't a member of the Accesco organization or a collaborator on a connected repository.",
  github_check: "Couldn't confirm your access with GitHub. Please try again.",
  disabled: "Your platform account has been disabled. Contact an administrator.",
};

const DEV_USERS = [
  ["admin", "Super Admin"],
  ["priya-devops", "DevOps Engineer"],
  ["arjun-lead", "Team Lead"],
  ["sara-sec", "Security Engineer"],
  ["dev-rahul", "Developer"],
  ["viewer", "Viewer"],
] as const;

function LoginForm() {
  const params = useSearchParams();
  const router = useRouter();
  const providers = useApi<{ github: boolean; devBypass: boolean }>("/auth/providers");
  const [devUser, setDevUser] = useState("admin");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const errorCode = params.get("error");
  const next = params.get("next") || "/";

  async function devLogin() {
    setBusy(true);
    setError(null);
    try {
      await api("/auth/dev-login", { method: "POST", json: { login: devUser } });
      router.replace(next.startsWith("/") ? next : "/");
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  return (
    <Card className="w-full max-w-sm p-8">
      <div className="mb-6 flex items-center gap-2.5">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary font-bold text-white">A</div>
        <div>
          <div className="font-semibold">Accesco DevOps</div>
          <div className="text-xs text-muted-foreground">Sign in with your company GitHub account</div>
        </div>
      </div>

      {errorCode && <div className="mb-4"><ErrorBanner error={ERRORS[errorCode] ?? "Sign-in failed."} /></div>}
      {providers.error && (
        <div className="mb-4">
          <ErrorBanner error={`Cannot reach the platform API (${providers.error.message}). Make sure the API server is running on port 4000 and the database is up.`} />
        </div>
      )}

      <Button className="w-full" disabled={!providers.data?.github} onClick={() => (window.location.href = `${API_URL}/api/auth/github`)}>
        <Github className="h-4 w-4" /> Continue with GitHub
      </Button>
      {providers.data && !providers.data.github && (
        <p className="mt-2 text-xs text-muted-foreground">
          GitHub sign-in is not set up yet. An admin must create the Accesco GitHub App and set <code>GITHUB_CLIENT_ID</code> and{" "}
          <code>GITHUB_CLIENT_SECRET</code> in <code>.env</code> (see <code>docs/github-app.md</code>).
          {providers.data.devBypass && " Until then, use the local development sign-in below."}
        </p>
      )}

      {providers.data?.devBypass && (
        <div className="mt-6 border-t pt-6">
          <div className="mb-2 text-xs font-medium text-warning">Local development sign-in</div>
          <div className="flex gap-2">
            <Select className="flex-1" value={devUser} onChange={(e) => setDevUser(e.target.value)} aria-label="Seeded user">
              {DEV_USERS.map(([login, role]) => (
                <option key={login} value={login}>
                  {login} ({role})
                </option>
              ))}
            </Select>
            <Button variant="secondary" loading={busy} onClick={devLogin}>
              Sign in
            </Button>
          </div>
          {error != null && <div className="mt-3"><ErrorBanner error={error} /></div>}
        </div>
      )}
    </Card>
  );
}

export default function LoginPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted p-4">
      <Suspense>
        <LoginForm />
      </Suspense>
    </div>
  );
}
