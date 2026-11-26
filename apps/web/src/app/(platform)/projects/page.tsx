"use client";

import { Boxes, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Can } from "@/components/auth";
import { ScoreBadge } from "@/components/status";
import { Avatar, Badge, Button, Card, Dialog, Empty, ErrorBanner, Input, Label, PageHeader, Spinner, Textarea } from "@/components/ui";
import { api, type ProjectItem, type RepositoryItem } from "@/lib/api";
import { useApi } from "@/lib/hooks";

export default function ProjectsPage() {
  const { data, error, loading, reload } = useApi<ProjectItem[]>("/projects");
  const [open, setOpen] = useState(false);

  return (
    <>
      <PageHeader
        title="Projects"
        description="Group repositories into projects with owners, developers and environments."
        actions={
          <Can permission="projects:write">
            <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> Register project</Button>
          </Can>
        }
      />
      <ErrorBanner error={error} />
      {loading && !data ? (
        <div className="flex justify-center py-16"><Spinner /></div>
      ) : !data?.length ? (
        <Card><Empty title="No projects registered" icon={<Boxes className="h-6 w-6" />}>Import repositories from GitHub, then register a project to group them.</Empty></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.map((p) => (
            <Link key={p.id} href={`/projects/${p.key}`}>
              <Card className="h-full p-5 transition-colors hover:bg-muted/40">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold">{p.name}</div>
                    <code className="text-xs text-muted-foreground">{p.key}</code>
                  </div>
                  <div className="flex items-center gap-2">
                    {p.status !== "ACTIVE" && <Badge>{p.status.toLowerCase()}</Badge>}
                    <ScoreBadge score={p.healthScore} label="health " />
                  </div>
                </div>
                {p.description && <p className="mt-2 line-clamp-2 text-sm text-muted-foreground">{p.description}</p>}
                <div className="mt-4 flex flex-wrap gap-1.5">
                  {p.repositories.map((r) => (
                    <Badge key={r.id} tone="muted">{r.fullName.split("/")[1]}{r._count.pullRequests ? ` · ${r._count.pullRequests} PR` : ""}</Badge>
                  ))}
                  {!p.repositories.length && <span className="text-xs text-warning">No repositories linked</span>}
                </div>
                <div className="mt-4 flex items-center justify-between border-t pt-3 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    {p.owner && <Avatar src={p.owner.avatarUrl} name={p.owner.login} size={18} />}
                    {p.owner?.login ?? "No owner"}
                  </span>
                  <span>{p._count.members} member{p._count.members === 1 ? "" : "s"}{p.team ? ` · ${p.team.name}` : ""}</span>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}
      <CreateProjectDialog open={open} onClose={() => setOpen(false)} onCreated={reload} />
    </>
  );
}

function CreateProjectDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const repos = useApi<RepositoryItem[]>(open ? "/repositories" : null);
  const [form, setForm] = useState({ key: "", name: "", description: "" });
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      await api("/projects", { method: "POST", json: { ...form, description: form.description || undefined, repositoryIds: selected } });
      onCreated();
      onClose();
      setForm({ key: "", name: "", description: "" });
      setSelected([]);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  const unassigned = repos.data?.filter((r) => !r.project) ?? [];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Register project"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={submit} disabled={!form.key || !form.name}>Create</Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="p-name">Name</Label>
            <Input id="p-name" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value, key: f.key || "" }))} placeholder="Payments" />
          </div>
          <div>
            <Label htmlFor="p-key">Key</Label>
            <Input id="p-key" value={form.key} onChange={(e) => setForm((f) => ({ ...f, key: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") }))} placeholder="payments" />
          </div>
        </div>
        <div>
          <Label htmlFor="p-desc">Description</Label>
          <Textarea id="p-desc" className="min-h-16" value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
        </div>
        <div>
          <Label>Repositories</Label>
          <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border p-2">
            {repos.loading ? <Spinner /> : unassigned.length ? unassigned.map((r) => (
              <label key={r.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={selected.includes(r.id)} onChange={(e) => setSelected((s) => (e.target.checked ? [...s, r.id] : s.filter((x) => x !== r.id)))} />
                {r.fullName}
              </label>
            )) : <p className="text-xs text-muted-foreground">No unassigned repositories. Import from GitHub in Settings.</p>}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">Development, Staging and Production environments are created automatically. Production requires deployment approval.</p>
        <ErrorBanner error={err} />
      </div>
    </Dialog>
  );
}
