"use client";

import { Plus, Trash2, UserPlus, Users } from "lucide-react";
import { useState } from "react";
import { Can } from "@/components/auth";
import { Avatar, Badge, Button, Card, CardDescription, CardHeader, CardTitle, Dialog, Empty, ErrorBanner, Input, Label, Select, Textarea } from "@/components/ui";
import { api, type TeamItem, type UserItem } from "@/lib/api";
import { useApi } from "@/lib/hooks";

/** Teams group people for ownership and notifications. Platform roles still decide permissions. */
export function TeamsCard({ users }: { users: UserItem[] }) {
  const { data, error, reload } = useApi<TeamItem[]>("/teams");
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [adding, setAdding] = useState<Record<string, string>>({});

  async function call(fn: () => Promise<unknown>) {
    setErr(null);
    try {
      await fn();
      void reload();
    } catch (e) {
      setErr(e);
    }
  }

  return (
    <Card className="mt-4">
      <CardHeader>
        <div>
          <CardTitle>Teams</CardTitle>
          <CardDescription>Group people by product or squad. Team leads are marked; roles above still control what each person can do.</CardDescription>
        </div>
        <Can permission="teams:write">
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="h-3.5 w-3.5" /> New team
          </Button>
        </Can>
      </CardHeader>
      <ErrorBanner error={error ?? err} />
      {!data?.length ? (
        <Empty title="No teams yet" icon={<Users className="h-6 w-6" />} />
      ) : (
        <div className="grid gap-px bg-border md:grid-cols-2">
          {data.map((t) => {
            const memberIds = new Set(t.members.map((m) => m.userId));
            const candidates = users.filter((u) => u.active && !memberIds.has(u.id));
            return (
              <div key={t.id} className="space-y-3 bg-card p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-medium">{t.name}</div>
                    {t.description && <p className="text-xs text-muted-foreground">{t.description}</p>}
                    {t.projects.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {t.projects.map((p) => (
                          <Badge key={p.id}>{p.name}</Badge>
                        ))}
                      </div>
                    )}
                  </div>
                  <Can permission="teams:write">
                    <button
                      onClick={() => call(() => api(`/teams/${t.id}`, { method: "DELETE" }))}
                      className="rounded p-1 text-muted-foreground hover:bg-muted"
                      aria-label={`Delete team ${t.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </Can>
                </div>
                <ul className="space-y-1.5">
                  {t.members.map((m) => (
                    <li key={m.userId} className="flex items-center gap-2 text-sm">
                      <Avatar src={m.user.avatarUrl} name={m.user.login} size={22} />
                      <span className="min-w-0 flex-1 truncate">{m.user.name ?? m.user.login}</span>
                      {m.isLead && <Badge tone="primary">lead</Badge>}
                      <Can permission="teams:write">
                        <button
                          onClick={() => call(() => api(`/teams/${t.id}/members/${m.userId}`, { method: "PUT", json: { isLead: !m.isLead } }))}
                          className="text-xs text-muted-foreground hover:text-foreground"
                        >
                          {m.isLead ? "Unset lead" : "Make lead"}
                        </button>
                        <button
                          onClick={() => call(() => api(`/teams/${t.id}/members/${m.userId}`, { method: "DELETE" }))}
                          className="rounded p-0.5 text-muted-foreground hover:bg-muted"
                          aria-label={`Remove ${m.user.login}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </Can>
                    </li>
                  ))}
                  {!t.members.length && <li className="text-xs text-muted-foreground">No members.</li>}
                </ul>
                <Can permission="teams:write">
                  {candidates.length > 0 && (
                    <div className="flex gap-2">
                      <Select value={adding[t.id] ?? ""} onChange={(e) => setAdding({ ...adding, [t.id]: e.target.value })} className="h-8 text-xs" aria-label={`Add member to ${t.name}`}>
                        <option value="">Add a member…</option>
                        {candidates.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name ?? u.login}
                          </option>
                        ))}
                      </Select>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={!adding[t.id]}
                        onClick={() =>
                          call(async () => {
                            await api(`/teams/${t.id}/members/${adding[t.id]}`, { method: "PUT", json: { isLead: false } });
                            setAdding({ ...adding, [t.id]: "" });
                          })
                        }
                      >
                        <UserPlus className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )}
                </Can>
              </div>
            );
          })}
        </div>
      )}
      {creating && <CreateTeam onClose={() => setCreating(false)} onDone={() => void reload()} />}
    </Card>
  );
}

function CreateTeam({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [err, setErr] = useState<unknown>(null);
  async function save() {
    try {
      await api("/teams", { method: "POST", json: { name, description: description || null } });
      onDone();
      onClose();
    } catch (e) {
      setErr(e);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title="New team"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={name.trim().length < 2}>
            Create
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={err} />
        <div>
          <Label htmlFor="tn">Name</Label>
          <Input id="tn" value={name} onChange={(e) => setName(e.target.value)} placeholder="Platform" />
        </div>
        <div>
          <Label htmlFor="td">Description</Label>
          <Textarea id="td" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
      </div>
    </Dialog>
  );
}
