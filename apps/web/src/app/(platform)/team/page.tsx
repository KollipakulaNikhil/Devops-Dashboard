"use client";

import { useState } from "react";
import { useAuth } from "@/components/auth";
import { TeamsCard } from "@/components/teams";
import { Avatar, Badge, Card, CardHeader, CardTitle, ErrorBanner, PageHeader, Select, Spinner, Table, Td, Th } from "@/components/ui";
import { api, type Role, type UserItem } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { timeAgo } from "@/lib/utils";

const ROLES: [Role, string][] = [
  ["SUPER_ADMIN", "Super Admin"],
  ["DEVOPS_ENGINEER", "DevOps Engineer"],
  ["TEAM_LEAD", "Team Lead"],
  ["SECURITY_ENGINEER", "Security Engineer"],
  ["DEVELOPER", "Developer"],
  ["VIEWER", "Viewer"],
];

export default function TeamPage() {
  const { can, me } = useAuth();
  const users = useApi<UserItem[]>("/users");
  const roles = useApi<{ role: Role; label: string; permissions: string[] }[]>("/users/roles");
  const [err, setErr] = useState<unknown>(null);

  async function update(id: string, data: Partial<UserItem>) {
    setErr(null);
    try {
      await api(`/users/${id}`, { method: "PATCH", json: data });
      users.reload();
    } catch (e) {
      setErr(e);
    }
  }

  return (
    <>
      <PageHeader title="Team & access" description="Platform roles are separate from GitHub repository permissions. GitHub still enforces its own access on every action." />
      <div className="mb-4"><ErrorBanner error={err ?? users.error} /></div>
      <Card>
        <CardHeader><CardTitle>Users</CardTitle></CardHeader>
        {users.loading && !users.data ? <div className="flex justify-center py-12"><Spinner /></div> : (
          <Table>
            <thead><tr><Th>User</Th><Th>Role</Th><Th>Status</Th><Th className="text-right">Last sign-in</Th></tr></thead>
            <tbody>
              {users.data?.map((u) => (
                <tr key={u.id}>
                  <Td>
                    <div className="flex items-center gap-2.5">
                      <Avatar src={u.avatarUrl} name={u.login} size={28} />
                      <div><div className="font-medium">{u.name ?? u.login}</div><div className="text-xs text-muted-foreground">@{u.login}</div></div>
                    </div>
                  </Td>
                  <Td>
                    {u.external ? (
                      <div className="flex items-center gap-2">
                        {can("users:admin") && u.id !== me.user.id ? (
                          <Select value={u.externalRole} onChange={(e) => update(u.id, { role: e.target.value as Role })} aria-label={`Role for ${u.login}`}>
                            {ROLES.filter(([r]) => r === "VIEWER" || r === "DEVELOPER").map(([r, l]) => <option key={r} value={r}>{l}</option>)}
                          </Select>
                        ) : <Badge tone="primary">{ROLES.find(([r]) => r === u.externalRole)?.[1]}</Badge>}
                        <Badge>Outside collaborator</Badge>
                      </div>
                    ) : u.orgAdmin ? (
                      <div className="flex items-center gap-2"><Badge tone="primary">Super Admin</Badge><Badge>GitHub org admin</Badge></div>
                    ) : can("users:admin") && u.id !== me.user.id ? (
                      <Select value={u.role} onChange={(e) => update(u.id, { role: e.target.value as Role })} aria-label={`Role for ${u.login}`}>
                        {ROLES.map(([r, l]) => <option key={r} value={r}>{l}</option>)}
                      </Select>
                    ) : <Badge tone="primary">{ROLES.find(([r]) => r === u.role)?.[1]}</Badge>}
                  </Td>
                  <Td>
                    {can("users:admin") && u.id !== me.user.id ? (
                      <button onClick={() => update(u.id, { active: !u.active })}><Badge tone={u.active ? "success" : "muted"}>{u.active ? "active" : "disabled"}</Badge></button>
                    ) : <Badge tone={u.active ? "success" : "muted"}>{u.active ? "active" : "disabled"}</Badge>}
                  </Td>
                  <Td className="text-right text-xs text-muted-foreground">{timeAgo(u.lastLoginAt)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <TeamsCard users={users.data ?? []} />

      <Card className="mt-4">
        <CardHeader><CardTitle>Role permissions</CardTitle></CardHeader>
        <div className="grid gap-px bg-border md:grid-cols-3">
          {roles.data?.map((r) => (
            <div key={r.role} className="bg-card p-4">
              <div className="mb-2 text-sm font-medium">{r.label}</div>
              <div className="flex flex-wrap gap-1">{r.permissions.map((p) => <Badge key={p}>{p}</Badge>)}</div>
            </div>
          ))}
        </div>
      </Card>
    </>
  );
}
