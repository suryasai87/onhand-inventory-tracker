import { Loader2, Pencil, UserPlus } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { Button, Card, DataTable, EmptyState, ErrorState, Modal, SkeletonCard, StatusChip, TextInput } from "../../components";
import type { Column } from "../../components";
import { useAppState } from "../../context/AppState";
import { useToast } from "../../context/Toast";
import type { ApiState } from "../../hooks/useApi";
import { api } from "../../lib/api";
import type { Contact, ContactInput, RoutingResponse } from "../../lib/types";

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function WorkspaceBadge({ value }: { value: boolean | null }) {
  if (value === null) return <StatusChip label="Not checked" tone="neutral" title="Workspace membership has not been checked yet" testId="ws-badge" />;
  return value
    ? <StatusChip label="Workspace user" tone="success" title="Can receive real email from the Databricks SQL alert" testId="ws-badge" />
    : <StatusChip label="Not a workspace user" tone="warning" title="Emails to this contact are simulated in the outbox (or redirected)" testId="ws-badge" />;
}

export function ContactsTab({ res }: { res: ApiState<RoutingResponse> }) {
  const { isAdmin } = useAppState();
  const [editing, setEditing] = useState<Contact | "new" | null>(null);
  const d = res.data;
  if (res.error && !d) return <ErrorState title="Contacts could not load" error={res.error} onRetry={res.refetch} />;
  if (!d) return <SkeletonCard lines={6} />;
  const cols: Column<Contact>[] = [
    { key: "full_name", header: "Name", render: (c) => <span className={c.active ? "" : "text-muted-foreground line-through"}><b className="font-semibold">{c.full_name}</b></span> },
    { key: "title", header: "Title", render: (c) => <span className="text-ui-xs">{c.title}</span> },
    { key: "email", header: "Email", mono: true, render: (c) => <span className="text-ui-xs">{c.email}</span> },
    { key: "phone", header: "Phone", mono: true, render: (c) => <span className="text-ui-xs">{c.phone ?? "—"}</span> },
    { key: "is_workspace_user", header: "Delivery", sortValue: (c) => (c.is_workspace_user === null ? 1 : c.is_workspace_user ? 0 : 2), render: (c) => <WorkspaceBadge value={c.is_workspace_user} /> },
    { key: "active", header: "Active", render: (c) => (c.active ? "Yes" : "No") },
    ...(isAdmin ? [{ key: "edit", header: "", sortable: false, render: (c: Contact) => (
      <Button size="sm" variant="ghost" onClick={() => setEditing(c)} icon={<Pencil size={12} />} aria-label={`Edit ${c.full_name}`} data-testid="contact-edit">Edit</Button>) } satisfies Column<Contact>] : []),
  ];
  return (
    <Card title="Contacts" subtitle="The people the responsibility matrix routes email to. Only workspace users receive real email; everyone else is simulated (or redirected)." testId="contacts"
      actions={isAdmin ? <Button variant="primary" onClick={() => setEditing("new")} icon={<UserPlus size={14} />} data-testid="contact-add">Add contact</Button> : undefined}>
      <DataTable columns={cols} rows={d.contacts} rowKey={(c) => c.contact_id} maxHeight={560} caption="Contacts" testId="contacts-table"
        empty={<EmptyState compact title="No contacts yet" message={isAdmin ? "Add the planners and approvers who should receive email." : undefined} />} />
      {isAdmin && <ContactDialog contact={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); res.refetch(); }} />}
    </Card>
  );
}

function ContactDialog({ contact, onClose, onSaved }: { contact: Contact | "new" | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const isNew = contact === "new";
  const [f, setF] = useState<ContactInput>({ full_name: "", email: "", title: "", phone: "", active: true });
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!contact) return;
    setF(contact === "new" ? { full_name: "", email: "", title: "", phone: "", active: true }
      : { full_name: contact.full_name, email: contact.email, title: contact.title, phone: contact.phone ?? "", active: contact.active });
    setTouched(false);
    setError(null);
  }, [contact]);
  const errs = {
    full_name: f.full_name.trim() ? null : "Name is required",
    email: EMAIL_RE.test(f.email.trim()) ? null : "Enter a valid email address",
    title: f.title.trim() ? null : "Title is required",
  };
  const invalid = Object.values(errs).some(Boolean);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (invalid || busy || !contact) return;
    const body: ContactInput = { full_name: f.full_name.trim(), email: f.email.trim(), title: f.title.trim(), phone: f.phone?.trim() || null, active: f.active };
    setBusy(true);
    setError(null);
    try {
      if (contact === "new") await api.post<{ contact: Contact }>("/contacts", body);
      else await api.put<{ contact: Contact }>(`/contacts/${encodeURIComponent(contact.contact_id)}`, body);
      toast.success(isNew ? "Contact added" : "Contact saved", body.full_name);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={!!contact} onClose={onClose} title={isNew ? "Add contact" : "Edit contact"} busy={busy} testId="contact-dialog">
      <form onSubmit={submit} noValidate className="space-y-3">
        <TextInput label="Full name" value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} error={touched ? errs.full_name : null} data-autofocus="" data-testid="contact-name" />
        <TextInput label="Email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} error={touched ? errs.email : null} data-testid="contact-email" />
        <TextInput label="Title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} error={touched ? errs.title : null} placeholder="e.g. Materials planner" data-testid="contact-title" />
        <TextInput label="Phone" value={f.phone ?? ""} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="Optional" />
        <label className="flex items-center gap-2 text-ui-sm">
          <input type="checkbox" checked={f.active !== false} onChange={(e) => setF({ ...f, active: e.target.checked })} className="h-4 w-4 accent-[hsl(var(--primary))]" />
          Active (can be routed to)
        </label>
        {error && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive">{error}</div>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy} data-testid="contact-save" icon={busy ? <Loader2 size={14} className="animate-spin" /> : undefined}>{isNew ? "Add contact" : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
}
