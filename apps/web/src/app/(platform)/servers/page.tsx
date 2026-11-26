"use client";

import { Plus, Server } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Can } from "@/components/auth";
import { Meter } from "@/components/charts";
import { ServerForm, StatusBadge, formatUptime, usageTone } from "@/components/servers";
import { Badge, Button, Card, Empty, ErrorBanner, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";
import type { ServerItem } from "@/lib/api";
import { useApi, useRealtime } from "@/lib/hooks";
import { timeAgo } from "@/lib/utils";

function Usage({ value }: { value: number | null }) {
  return (
    <div className="w-28">
      <div className="mb-1 text-xs tabular-nums">{value == null ? "–" : `${value.toFixed(0)}%`}</div>
      <Meter value={value == null ? null : value / 100} tone={usageTone(value)} />
    </div>
  );
}

export default function ServersPage() {
  const { data, error, loading, reload } = useApi<{ prometheus: boolean; ssh: boolean; servers: ServerItem[] }>("/servers");
  useRealtime("server:updated", () => void reload());
  const [adding, setAdding] = useState(false);

  return (
    <>
      <PageHeader
        title="Servers"
        description="Hosts running Accesco applications. Metrics come from Prometheus (node-exporter, cAdvisor); operations run over allow-listed SSH."
        actions={
          <Can permission="servers:write">
            <Button onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" /> Add server
            </Button>
          </Can>
        }
      />
      {data && (!data.prometheus || !data.ssh) && (
        <div className="mb-4 rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          {!data.prometheus && (
            <p>
              Live metrics are off: set <code>PROMETHEUS_URL</code> on the API (run <code>docker compose --profile observability up -d</code> for a ready-made stack).
            </p>
          )}
          {!data.ssh && (
            <p>
              SSH operations are off: set <code>SSH_PRIVATE_KEY_PATH</code> to a key the servers trust.
            </p>
          )}
        </div>
      )}
      <ErrorBanner error={error} />
      <Card>
        {loading && !data ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : !data?.servers.length ? (
          <Empty title="No servers registered" icon={<Server className="h-6 w-6" />}>
            Add the VPS or VMs your apps run on to see their health here.
          </Empty>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Server</Th>
                <Th>Status</Th>
                <Th>CPU</Th>
                <Th>Memory</Th>
                <Th>Disk</Th>
                <Th>Uptime</Th>
                <Th>Apps</Th>
              </tr>
            </thead>
            <tbody>
              {data.servers.map((s) => (
                <tr key={s.id} className="hover:bg-muted/40">
                  <Td>
                    <Link href={`/servers/${s.id}`} className="font-medium hover:underline">
                      {s.name}
                    </Link>
                    <div className="text-xs text-muted-foreground">
                      {s.host}
                      {s.environment ? ` · ${s.environment}` : ""}
                    </div>
                  </Td>
                  <Td>
                    <StatusBadge status={s.status} />
                    {s.lastSeenAt && <div className="mt-0.5 text-[11px] text-muted-foreground">seen {timeAgo(s.lastSeenAt)}</div>}
                  </Td>
                  <Td>
                    <Usage value={s.metrics?.cpu ?? null} />
                  </Td>
                  <Td>
                    <Usage value={s.metrics?.memory ?? null} />
                  </Td>
                  <Td>
                    <Usage value={s.metrics?.disk ?? null} />
                  </Td>
                  <Td className="tabular-nums">{formatUptime(s.metrics?.uptime ?? null)}</Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      {s.apps.map((a) => (
                        <Badge key={a.projectId}>{a.project.name}</Badge>
                      ))}
                      {!s.apps.length && <span className="text-xs text-muted-foreground">–</span>}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {adding && <ServerForm onClose={() => setAdding(false)} onSaved={() => void reload()} />}
    </>
  );
}
