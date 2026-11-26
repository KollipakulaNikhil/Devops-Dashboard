"use client";

import { CheckCircle2, CircleAlert, Download, Github } from "lucide-react";
import { useState } from "react";
import { Can } from "@/components/auth";
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, ErrorBanner, PageHeader } from "@/components/ui";
import { api, type Integrations } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { timeAgo } from "@/lib/utils";

interface GithubStatus {
  configured: boolean;
  org: string;
  installUrl: string | null;
  installations: { id: string; githubId: number; accountLogin: string; accountType: string; suspended: boolean; createdAt: string; _count: { repositories: number } }[];
}

export default function SettingsPage() {
  const { data, error, reload } = useApi<GithubStatus>("/repositories/github/status");
  const integrations = useApi<Integrations>("/platform/integrations");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<unknown>(null);

  async function importRepos() {
    setBusy(true);
    setResult(null);
    try {
      const r = await api<{ installations: number; repositories: number }>("/repositories/import", { method: "POST" });
      setResult(`Imported ${r.repositories} repositories from ${r.installations} installation(s).`);
      reload();
    } catch (e) {
      setResult(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Settings" description="Connect Accesco's GitHub organization and manage integrations." />
      <ErrorBanner error={error} />
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2"><Github className="h-4 w-4" /> GitHub organization</CardTitle>
            <CardDescription>The Accesco GitHub App reads repositories, receives webhooks and publishes check results. It never approves or merges on its own.</CardDescription>
          </div>
          {data && (data.configured ? <Badge tone="success"><CheckCircle2 className="h-3 w-3" />App configured</Badge> : <Badge tone="warning"><CircleAlert className="h-3 w-3" />Not configured</Badge>)}
        </CardHeader>
        <CardContent className="space-y-4">
          {data && !data.configured && (
            <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
              Set <code>GITHUB_APP_ID</code>, <code>GITHUB_APP_PRIVATE_KEY</code> and <code>GITHUB_WEBHOOK_SECRET</code> in <code>.env</code>, then restart the API. See <code>docs/github-app.md</code>.
            </div>
          )}
          <div>
            <div className="mb-2 text-sm font-medium">Installations</div>
            {data?.installations.length ? (
              <ul className="divide-y rounded-lg border">
                {data.installations.map((i) => (
                  <li key={i.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <span className="font-medium">{i.accountLogin}</span>
                    <Badge>{i.accountType}</Badge>
                    {i.suspended && <Badge tone="danger">suspended</Badge>}
                    <span className="ml-auto text-xs text-muted-foreground">{i._count.repositories} repositories · installed {timeAgo(i.createdAt)}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted-foreground">The app is not installed on any organization yet.</p>}
          </div>
          <Can permission="integrations:admin">
            <div className="flex flex-wrap gap-2">
              {data?.installUrl && <a href={data.installUrl} target="_blank" rel="noreferrer"><Button variant="secondary"><Github className="h-4 w-4" /> Install on {data.org || "organization"}</Button></a>}
              <Button onClick={importRepos} loading={busy} disabled={!data?.configured}><Download className="h-4 w-4" /> Import repositories</Button>
            </div>
          </Can>
          {result != null && (typeof result === "string" ? <div className="rounded-lg border border-success/30 bg-success/10 px-4 py-3 text-sm text-success">{result}</div> : <ErrorBanner error={result} />)}
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><div><CardTitle>Automated PR checks</CardTitle><CardDescription>How repositories enable the checker engine</CardDescription></div></CardHeader>
        <CardContent>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
            <li>Copy <code>templates/accesco-pr-checks.caller.yml</code> to <code>.github/workflows/</code> in the repository.</li>
            <li>Generate an ingest token on the project page and save it as the <code>ACCESCO_INGEST_TOKEN</code> Actions secret.</li>
            <li>Click <b>Apply merge policy</b> on the project page (or add a ruleset manually) to require the <code>report</code> and <code>Accesco PR Report</code> checks plus one human approval.</li>
          </ol>
        </CardContent>
      </Card>
      <Card className="mt-4">
        <CardHeader><div><CardTitle>Integrations</CardTitle><CardDescription>Optional services. Each is configured with environment variables on the API and restarts with it.</CardDescription></div></CardHeader>
        <ul className="divide-y">
          {([
            ["github", "GitHub App", "GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, GITHUB_WEBHOOK_SECRET"],
            ["ai", "AI review (Claude, advisory only)", "ANTHROPIC_API_KEY, then enable per project"],
            ["email", "Email notifications", "SMTP_URL, SMTP_FROM"],
            ["prometheus", "Metrics (Prometheus)", "PROMETHEUS_URL"],
            ["loki", "Logs (Loki)", "LOKI_URL"],
            ["ssh", "Server operations (SSH)", "SSH_PRIVATE_KEY_PATH"],
          ] as const).map(([k, label, vars]) => {
            const on = integrations.data?.[k];
            return (
              <li key={k} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
                <span className="font-medium">{label}</span>
                {on === undefined ? null : on ? <Badge tone="success"><CheckCircle2 className="h-3 w-3" />connected</Badge> : <Badge><CircleAlert className="h-3 w-3" />not configured</Badge>}
                <code className="ml-auto text-xs text-muted-foreground">{vars}</code>
              </li>
            );
          })}
          {integrations.data?.grafanaUrl && (
            <li className="px-5 py-3 text-sm">
              Grafana: <a href={integrations.data.grafanaUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">{integrations.data.grafanaUrl}</a>
            </li>
          )}
        </ul>
      </Card>
    </>
  );
}
