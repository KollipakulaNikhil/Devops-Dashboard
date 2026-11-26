"use client";

import { useState } from "react";
import { Badge, Button, Dialog, ErrorBanner, Input, Label, Select } from "@/components/ui";
import { api, type ProjectItem, type ServerItem } from "@/lib/api";
import { useApi } from "@/lib/hooks";

export const usageTone = (v: number | null) => (v == null ? "success" : v >= 90 ? "danger" : v >= 75 ? "warning" : "success");

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={status === "up" ? "success" : status === "down" ? "danger" : "muted"}>{status === "up" ? "Up" : status === "down" ? "Down" : "Unknown"}</Badge>;
}

export function formatUptime(s: number | null) {
  if (s == null) return "–";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return d ? `${d}d ${h}h` : `${h}h ${Math.floor((s % 3600) / 60)}m`;
}

export function formatBytes(b: number | null) {
  if (b == null) return "–";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = b;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}

/** Create or edit a server, including which project containers run on it. */
export function ServerForm({ server, onClose, onSaved }: { server?: ServerItem; onClose: () => void; onSaved: () => void }) {
  const projects = useApi<ProjectItem[]>("/projects");
  const [f, setF] = useState({
    name: server?.name ?? "",
    host: server?.host ?? "",
    sshUser: server?.sshUser ?? "deploy",
    sshPort: String(server?.sshPort ?? 22),
    nodeExporterTarget: server?.nodeExporterTarget ?? "",
    cadvisorTarget: server?.cadvisorTarget ?? "",
    environment: server?.environment ?? "",
  });
  const [apps, setApps] = useState<{ projectId: string; containerName: string }[]>(
    server?.apps.map((a) => ({ projectId: a.projectId, containerName: a.containerName ?? "" })) ?? [],
  );
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  async function save() {
    setBusy(true);
    setErr(null);
    const body = {
      name: f.name,
      host: f.host,
      sshUser: f.sshUser || null,
      sshPort: Number(f.sshPort) || 22,
      nodeExporterTarget: f.nodeExporterTarget || null,
      cadvisorTarget: f.cadvisorTarget || null,
      environment: f.environment || null,
      apps: apps.filter((a) => a.projectId).map((a) => ({ projectId: a.projectId, containerName: a.containerName || null })),
    };
    try {
      if (server) await api(`/servers/${server.id}`, { method: "PATCH", json: body });
      else await api("/servers", { method: "POST", json: body });
      onSaved();
      onClose();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={server ? `Edit ${server.name}` : "Add server"}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || !f.name || !f.host}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </>
      }
    >
      <div className="max-h-[65vh] space-y-3 overflow-y-auto pr-1">
        <ErrorBanner error={err} />
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="sn">Name</Label>
            <Input id="sn" value={f.name} onChange={set("name")} placeholder="prod-vps-1" />
          </div>
          <div>
            <Label htmlFor="se">Environment</Label>
            <Select id="se" value={f.environment} onChange={set("environment")}>
              <option value="">–</option>
              <option value="development">Development</option>
              <option value="staging">Staging</option>
              <option value="production">Production</option>
            </Select>
          </div>
        </div>
        <div className="grid grid-cols-[1fr_120px_80px] gap-3">
          <div>
            <Label htmlFor="sh">Host</Label>
            <Input id="sh" value={f.host} onChange={set("host")} placeholder="203.0.113.10" />
          </div>
          <div>
            <Label htmlFor="su">SSH user</Label>
            <Input id="su" value={f.sshUser} onChange={set("sshUser")} />
          </div>
          <div>
            <Label htmlFor="sp">Port</Label>
            <Input id="sp" value={f.sshPort} onChange={set("sshPort")} inputMode="numeric" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="ne">node-exporter target</Label>
            <Input id="ne" value={f.nodeExporterTarget} onChange={set("nodeExporterTarget")} placeholder="203.0.113.10:9100" />
          </div>
          <div>
            <Label htmlFor="ca">cAdvisor target</Label>
            <Input id="ca" value={f.cadvisorTarget} onChange={set("cadvisorTarget")} placeholder="203.0.113.10:8080" />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">Targets must match the <code>instance</code> label in Prometheus. The SSH host key is pinned on first connection.</p>
        <div>
          <Label>Applications on this server</Label>
          <div className="space-y-2">
            {apps.map((a, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2">
                <Select value={a.projectId} onChange={(e) => setApps(apps.map((x, j) => (j === i ? { ...x, projectId: e.target.value } : x)))} aria-label="Project">
                  <option value="">Project…</option>
                  {projects.data?.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
                <Input value={a.containerName} onChange={(e) => setApps(apps.map((x, j) => (j === i ? { ...x, containerName: e.target.value } : x)))} placeholder="container name" aria-label="Container name" />
                <Button variant="ghost" size="sm" className="h-9" onClick={() => setApps(apps.filter((_, j) => j !== i))}>
                  Remove
                </Button>
              </div>
            ))}
            <Button variant="secondary" size="sm" onClick={() => setApps([...apps, { projectId: "", containerName: "" }])}>
              Add application
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
