import { Card, DataTable, EmptyState, ErrorState, SkeletonCard, SourcePill } from "../../components";
import type { Column } from "../../components";
import { useApi } from "../../hooks/useApi";
import { ago, dateTime } from "../../lib/format";
import type { AuditResponse, AuditRow } from "../../lib/types";

const show = (v: unknown): string => (v === null || v === undefined ? "∅" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** "field: before → after" for every key whose value changed (or every key of a create / delete). */
export function diffLines(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string[] {
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
  return keys.filter((k) => show(before?.[k]) !== show(after?.[k])).map((k) => `${k}: ${show(before?.[k])} → ${show(after?.[k])}`);
}

export function AuditTab() {
  const res = useApi<AuditResponse>("/audit?limit=200");
  const d = res.data;
  if (res.error && !d) return <ErrorState title="The audit trail could not load" error={res.error} onRetry={res.refetch} />;
  if (!d) return <SkeletonCard lines={8} />;
  const cols: Column<AuditRow>[] = [
    { key: "at", header: "When", render: (r) => <span className="whitespace-nowrap text-ui-xs" title={dateTime(r.at)}>{ago(r.at)}</span> },
    { key: "actor", header: "Who", render: (r) => <span className="block max-w-[14rem] truncate font-mono text-ui-xs">{r.actor}</span> },
    { key: "action", header: "Action", render: (r) => <span className="font-mono text-ui-xs font-semibold">{r.action}</span> },
    { key: "entity", header: "Record", render: (r) => <span className="text-ui-xs">{r.entity}{r.entity_id ? <span className="block font-mono text-ui-2xs text-muted-foreground">{r.entity_id}</span> : null}</span> },
    { key: "reason", header: "Reason", render: (r) => <span className="block max-w-[18rem] text-ui-xs">{r.reason ?? "—"}</span> },
    { key: "change", header: "Change", sortable: false, render: (r) => {
      const lines = diffLines(r.before, r.after);
      if (!lines.length) return <span className="text-muted-foreground">—</span>;
      return (
        <span className="block max-w-[26rem] font-mono text-ui-2xs leading-relaxed" title={lines.join("\n")}>
          {lines.slice(0, 4).map((l) => <span key={l} className="block truncate">{l}</span>)}
          {lines.length > 4 && <span className="text-muted-foreground">+{lines.length - 4} more</span>}
        </span>
      );
    } },
  ];
  return (
    <Card title="Audit trail" subtitle="Every change made through the app — who, what, why, and the values before and after. Newest first, last 200." testId="audit"
      actions={<SourcePill source={res.source} as_of={res.as_of} degraded_reason={res.degraded_reason} />}>
      <DataTable columns={cols} rows={d.rows} rowKey={(r) => r.event_id} maxHeight="calc(100vh - 320px)" dense caption="Audit trail" testId="audit-table"
        empty={<EmptyState compact title="No changes recorded yet" message="Threshold edits, routing changes, approvals and admin grants appear here." />} />
    </Card>
  );
}
