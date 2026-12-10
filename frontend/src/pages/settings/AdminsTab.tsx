import { Loader2, Trash2, UserPlus } from "lucide-react";
import { FormEvent, KeyboardEvent, useId, useState } from "react";
import { Button, Card, EmptyState, ErrorState, INPUT, ReasonDialog, SkeletonCard, StatusChip, TextArea } from "../../components";
import type { Tone } from "../../components";
import { useToast } from "../../context/Toast";
import { useApi, useDebounced } from "../../hooks/useApi";
import { api, withQuery } from "../../lib/api";
import { ago, dateTime } from "../../lib/format";
import type { AdminRow, AdminsResponse, WorkspaceUsersResponse } from "../../lib/types";
import { EMAIL_RE } from "./ContactsTab";

const SOURCE: Record<AdminRow["source"], { label: string; tone: Tone; hint: string }> = {
  deployer: { label: "Deployer", tone: "primary", hint: "Deployed the app — always an admin" },
  bootstrap: { label: "Bootstrap", tone: "info", hint: "Named in the app configuration — always an admin" },
  granted: { label: "Granted", tone: "neutral", hint: "Granted in the app by another admin" },
};

export function AdminsTab() {
  const toast = useToast();
  const res = useApi<AdminsResponse>("/admins");
  const [removing, setRemoving] = useState<AdminRow | null>(null);
  const d = res.data;
  if (res.error && !d) return <ErrorState title="App admins could not load" error={res.error} onRetry={res.refetch} />;
  if (!d) return <SkeletonCard lines={5} />;
  const remove = async (reason: string) => {
    if (!removing) return;
    await api.del<AdminsResponse>(withQuery(`/admins/${encodeURIComponent(removing.email)}`, { reason }));
    toast.success("Admin removed", removing.email);
    setRemoving(null);
    res.refetch();
  };
  return (
    <div className="grid gap-4 xl:grid-cols-5">
      <Card className="xl:col-span-3" title="App admins" subtitle="Admins change routing, contacts, thresholds anywhere, delivery settings and demo data." testId="admins">
        {d.admins.length === 0 ? <EmptyState compact title="No admins listed" /> : (
          <ul className="divide-y divide-border/60" data-testid="admin-list">
            {d.admins.map((a) => (
              <li key={a.email} className={`flex flex-wrap items-center gap-3 py-2.5 ${a.removable ? "" : "opacity-70"}`} data-testid="admin-row" data-removable={a.removable ? "true" : "false"}>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-ui-sm">{a.email}</div>
                  <div className="text-ui-2xs text-muted-foreground">
                    {a.granted_by ? <span title={dateTime(a.granted_at)}>granted by {a.granted_by} {ago(a.granted_at)}</span> : SOURCE[a.source]?.hint}
                    {a.reason ? ` — “${a.reason}”` : ""}
                  </div>
                </div>
                <StatusChip label={SOURCE[a.source]?.label ?? a.source} tone={SOURCE[a.source]?.tone ?? "neutral"} title={SOURCE[a.source]?.hint} testId="admin-source" />
                <Button size="sm" variant="ghost" disabled={!a.removable} onClick={() => setRemoving(a)} data-testid="admin-remove" icon={<Trash2 size={12} />}
                  title={a.removable ? `Remove ${a.email}` : "Deployer, bootstrap and the last admin cannot be removed"} aria-label={`Remove ${a.email}`}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card className="xl:col-span-2" title="Add admin" icon={<UserPlus size={15} />} subtitle="Search the workspace directory, or type any email address." testId="add-admin">
        <AddAdmin onAdded={res.refetch} />
      </Card>
      <ReasonDialog open={!!removing} title={`Remove ${removing?.email ?? ""} as admin?`} danger confirmLabel="Remove admin" testId="remove-admin-dialog"
        summary="They keep their normal access; they can no longer change routing, delivery settings or demo data." onCancel={() => setRemoving(null)} onSubmit={remove} />
    </div>
  );
}

function AddAdmin({ onAdded }: { onAdded: () => void }) {
  const toast = useToast();
  const listId = useId();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const dq = useDebounced(q.trim(), 300);
  const dir = useApi<WorkspaceUsersResponse>(dq.length >= 2 ? withQuery("/directory/workspace-users", { q: dq }) : null);
  const users = dq.length >= 2 ? dir.data?.users ?? [] : [];
  const emailErr = EMAIL_RE.test(q.trim()) ? null : "Pick a user or type a full email address";
  const reasonErr = reason.trim().length >= 3 ? null : "Give a reason (at least 3 characters)";

  const pick = (email: string) => { setQ(email); setOpen(false); setActive(-1); };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!users.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((i) => Math.min(users.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === "Enter" && open && active >= 0) { e.preventDefault(); pick(users[active].email); }
    else if (e.key === "Escape") setOpen(false);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (emailErr || reasonErr || busy) return;
    setBusy(true);
    try {
      await api.post<AdminsResponse>("/admins", { email: q.trim().toLowerCase(), reason: reason.trim() });
      toast.success("Admin added", q.trim());
      setQ("");
      setReason("");
      setTouched(false);
      onAdded();
    } catch (err) {
      toast.fromError(err, "Admin not added");
    } finally {
      setBusy(false);
    }
  };
  const showList = open && users.length > 0;
  return (
    <form onSubmit={submit} noValidate className="space-y-3" data-testid="add-admin-form">
      <div className="relative">
        <label htmlFor={`${listId}-input`} className="mb-1 block text-ui-xs font-semibold uppercase tracking-wide text-muted-foreground">User</label>
        <input id={`${listId}-input`} role="combobox" aria-expanded={showList} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined} autoComplete="off" spellCheck={false}
          value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(-1); }} onKeyDown={onKey} onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)} placeholder="Name or email" className={INPUT}
          aria-invalid={touched && !!emailErr} data-testid="admin-search" />
        {dq.length >= 2 && dir.loading && <Loader2 size={14} className="absolute right-3 top-[34px] animate-spin text-muted-foreground" aria-label="Searching" />}
        {showList && (
          <ul id={listId} role="listbox" className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-2xl" data-testid="admin-suggestions">
            {users.map((u, i) => (
              <li key={u.email} id={`${listId}-${i}`} role="option" aria-selected={i === active}
                onMouseDown={(e) => { e.preventDefault(); pick(u.email); }}
                className={`cursor-pointer rounded-md px-2.5 py-1.5 text-ui-sm ${i === active ? "bg-accent" : "hover:bg-accent/60"}`}>
                <span className="block font-medium">{u.display_name ?? u.email}</span>
                {u.display_name && <span className="block font-mono text-ui-2xs text-muted-foreground">{u.email}</span>}
              </li>
            ))}
          </ul>
        )}
        {touched && emailErr && <p role="alert" className="mt-1 text-ui-2xs font-semibold text-destructive">{emailErr}</p>}
        {dq.length >= 2 && dir.data?.source === "none" && (
          <p className="mt-1 text-ui-2xs text-muted-foreground" data-testid="directory-unavailable">Directory search is unavailable{dir.data.reason ? ` (${dir.data.reason})` : ""} — type the full email address.</p>
        )}
      </div>
      <TextArea label="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} error={touched ? reasonErr : null} data-testid="admin-reason" />
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={busy} data-testid="admin-add" icon={busy ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={14} />}>Add admin</Button>
      </div>
    </form>
  );
}
