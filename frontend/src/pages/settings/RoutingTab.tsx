import { ChevronDown, ChevronRight, Lock } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { Card, EmptyState, ErrorState, ReasonDialog, SELECT, SkeletonCard } from "../../components";
import { useAppState } from "../../context/AppState";
import { useToast } from "../../context/Toast";
import type { ApiState } from "../../hooks/useApi";
import { api } from "../../lib/api";
import { ago } from "../../lib/format";
import { RESPONSIBILITIES, RESPONSIBILITY } from "../../lib/status";
import type { Assignment, AssignmentInput, Contact, Responsibility, RoutingResponse, Site } from "../../lib/types";

type Change = { site: Site; category: string | null; responsibility: Responsibility; contact: Contact } | null;
const keyOf = (site: string, category: string | null, r: Responsibility) => `${site}|${category ?? ""}|${r}`;

export function RoutingTab({ res }: { res: ApiState<RoutingResponse> }) {
  const { isAdmin, meLoaded } = useAppState();
  const toast = useToast();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [change, setChange] = useState<Change>(null);
  const d = res.data;
  const byKey = useMemo(() => new Map((d?.assignments ?? []).map((a) => [keyOf(a.site_id, a.category, a.responsibility), a])), [d]);
  const contacts = useMemo(() => new Map((d?.contacts ?? []).map((c) => [c.contact_id, c])), [d]);

  if (res.error && !d) return <ErrorState title="The responsibility matrix could not load" error={res.error} onRetry={res.refetch} />;
  if (!d) return <SkeletonCard lines={8} />;
  if (!d.sites.length) return <EmptyState title="No sites yet" message="Seed the demo network to see the responsibility matrix." />;

  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const ask = (site: Site, category: string | null, responsibility: Responsibility, contactId: string) => {
    const contact = contacts.get(contactId);
    if (contact) setChange({ site, category, responsibility, contact });
  };
  const save = async (reason: string) => {
    if (!change) return;
    const body: AssignmentInput = { site_id: change.site.site_id, category: change.category, responsibility: change.responsibility, contact_id: change.contact.contact_id, reason };
    await api.put<RoutingResponse>("/routing", body);
    toast.success("Routing updated", `${RESPONSIBILITY[change.responsibility].label} for ${change.site.site_code}${change.category ? ` · ${change.category}` : ""} is now ${change.contact.full_name}.`);
    setChange(null);
    res.refetch();
  };

  const cell = (site: Site, category: string | null, r: Responsibility) => {
    const a: Assignment | undefined = byKey.get(keyOf(site.site_id, category, r));
    const fallback = category ? byKey.get(keyOf(site.site_id, null, r)) : undefined;
    const current = a ? contacts.get(a.contact_id) : undefined;
    const inherited = fallback ? contacts.get(fallback.contact_id) : undefined;
    const label = `${RESPONSIBILITY[r].label} for ${site.site_code}${category ? ` · ${category}` : ""}`;
    if (!isAdmin) {
      return (
        <td key={r} className="px-3 py-2 align-top text-ui-xs" data-testid="routing-cell">
          {current ? <span title={current.email}><b className="font-semibold">{current.full_name}</b><span className="block text-ui-2xs text-muted-foreground">{current.title}</span></span>
            : category && inherited ? <span className="text-muted-foreground">site default · {inherited.full_name}</span>
            : <span className="text-muted-foreground">unassigned</span>}
        </td>
      );
    }
    return (
      <td key={r} className="px-3 py-2 align-top" data-testid="routing-cell">
        <select aria-label={label} name={keyOf(site.site_id, category, r)} value={a?.contact_id ?? ""} className={`${SELECT} py-1.5 text-ui-xs`}
          onChange={(e) => { if (e.target.value) ask(site, category, r, e.target.value); }} data-testid="routing-select">
          <option value="" disabled={!!a}>{category ? `Site default${inherited ? ` · ${inherited.full_name}` : ""}` : "Unassigned"}</option>
          {d.contacts.filter((c) => c.active || c.contact_id === a?.contact_id).map((c) => <option key={c.contact_id} value={c.contact_id}>{c.full_name} · {c.title}</option>)}
        </select>
        {a?.updated_by && <span className="mt-0.5 block truncate text-ui-2xs text-muted-foreground" title={`${a.updated_by} ${a.updated_at ?? ""}`}>changed {ago(a.updated_at)} by {a.updated_by}</span>}
      </td>
    );
  };

  return (
    <Card title="Responsibility matrix" subtitle="Per site: who owns the alert email, who approves replenishment, who is escalated to. Expand a site for per-category overrides — an override beats the site default."
      actions={!isAdmin && meLoaded ? <span className="inline-flex items-center gap-1 text-ui-xs text-muted-foreground" data-testid="routing-readonly"><Lock size={12} /> Read-only — admins edit</span> : undefined}
      testId="routing-matrix">
      <div className="overflow-x-auto rounded-lg border border-border/80">
        <table className="w-full min-w-[760px] border-collapse text-ui-sm">
          <caption className="sr-only">Responsibility matrix</caption>
          <thead className="bg-card/95">
            <tr>
              <th scope="col" className="border-b border-border px-3 py-2 text-left text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Site</th>
              {RESPONSIBILITIES.map((r) => (
                <th key={r} scope="col" title={RESPONSIBILITY[r].hint} className="border-b border-border px-3 py-2 text-left text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">{RESPONSIBILITY[r].label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.sites.map((s) => {
              const expanded = open.has(s.site_id);
              const overrides = d.assignments.filter((a) => a.site_id === s.site_id && a.category !== null).length;
              return (
                <Fragment key={s.site_id}>
                  <tr className="border-b border-border/60" data-testid="routing-row" data-site={s.site_id}>
                    <th scope="row" className="px-3 py-2 text-left align-top font-normal">
                      <button type="button" onClick={() => toggle(s.site_id)} aria-expanded={expanded} className="flex items-start gap-1.5 text-left" data-testid="routing-expand">
                        {expanded ? <ChevronDown size={14} className="mt-0.5 shrink-0" /> : <ChevronRight size={14} className="mt-0.5 shrink-0" />}
                        <span><b className="font-semibold">{s.name}</b><span className="block text-ui-2xs text-muted-foreground"><span className="font-mono">{s.site_code}</span> · {s.site_type}{overrides ? ` · ${overrides} override${overrides === 1 ? "" : "s"}` : ""}</span></span>
                      </button>
                    </th>
                    {RESPONSIBILITIES.map((r) => cell(s, null, r))}
                  </tr>
                  {expanded && d.categories.map((c) => (
                    <tr key={`${s.site_id}-${c}`} className="border-b border-border/40 bg-background/30" data-testid="routing-override-row">
                      <th scope="row" className="py-1.5 pl-9 pr-3 text-left align-top text-ui-xs font-medium text-muted-foreground">{c}</th>
                      {RESPONSIBILITIES.map((r) => cell(s, c, r))}
                    </tr>
                  ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <ReasonDialog open={!!change} title="Change routing" testId="routing-dialog"
        summary={change && <span><b>{RESPONSIBILITY[change.responsibility].label}</b> for <b>{change.site.name}</b>{change.category ? <> · <b>{change.category}</b></> : " (every category)"} → <b>{change.contact.full_name}</b> <span className="text-muted-foreground">({change.contact.email})</span></span>}
        confirmLabel="Save routing" onCancel={() => setChange(null)} onSubmit={save} />
    </Card>
  );
}
