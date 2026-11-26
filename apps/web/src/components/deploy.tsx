"use client";

import { useState } from "react";
import { Avatar, Button, Dialog, ErrorBanner, Label, Textarea } from "@/components/ui";
import { api, type ReleaseItem } from "@/lib/api";

export function RejectDialog({ release, onClose, onDone }: { release: ReleaseItem; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<unknown>(null);
  async function submit() {
    try {
      await api(`/deployments/${release.id}/reject`, { method: "POST", json: { reason } });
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
      title="Reject deployment"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={submit} disabled={reason.trim().length < 3}>
            Reject
          </Button>
        </>
      }
    >
      <ErrorBanner error={err} />
      <Label htmlFor="reason">Reason (sent to {release.requestedBy?.login})</Label>
      <Textarea id="reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
    </Dialog>
  );
}

export function UserChip({ user }: { user: { login: string; avatarUrl: string | null } | null }) {
  if (!user) return <span className="text-muted-foreground">–</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Avatar src={user.avatarUrl} name={user.login} size={18} />
      {user.login}
    </span>
  );
}
