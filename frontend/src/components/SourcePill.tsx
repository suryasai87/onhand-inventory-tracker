import { Database, Layers, TriangleAlert } from "lucide-react";
import { ReactNode } from "react";
import { dateTime } from "../lib/format";
import type { Source } from "../lib/types";
import { Tooltip } from "./Tooltip";

/** What a page needs to say where its data came from — `useApi()` results satisfy it directly. */
export interface SourceMeta {
  source?: Source | null;
  as_of?: string | null;
  degraded_reason?: string | null;
}

const MAP: Record<Source, { label: string; cls: string; icon: ReactNode; explain: string }> = {
  lakebase: { label: "Lakebase", cls: "bg-success/10 border-success/35 text-success", icon: <Database size={13} />,
    explain: "Read live from the Lakebase (Postgres) operational store — the same rows every write updates." },
  warehouse: { label: "Warehouse (UC over Lakebase)", cls: "bg-info/10 border-info/35 text-info", icon: <Layers size={13} />,
    explain: "Read through the SQL warehouse from the Unity Catalog catalog registered over Lakebase (read-only path)." },
  synthetic: { label: "Synthetic", cls: "bg-warning/10 border-warning/40 text-warning", icon: <TriangleAlert size={13} />,
    explain: "Lakebase and the warehouse were unavailable, so the app is showing its labelled synthetic network. Writes are not saved." },
};

/** Which tier served the page: green Lakebase, blue warehouse (UC over Lakebase), amber synthetic (with the reason). */
export function SourcePill({ source, as_of, degraded_reason }: SourceMeta) {
  if (!source || !(source in MAP)) return null;
  const m = MAP[source];
  return (
    <Tooltip side="bottom" width={320} content={
      <span className="block space-y-1.5">
        <span className="block font-semibold">{m.label}</span>
        <span className="block text-muted-foreground">{m.explain}</span>
        {as_of && <span className="block font-mono">as of {dateTime(as_of)}</span>}
        {degraded_reason && <span className="block text-warning" data-testid="source-degraded-reason">Why degraded: {degraded_reason}</span>}
      </span>
    }>
      <span tabIndex={0} data-testid="source-pill" data-source={source} aria-label={`Data source: ${m.label}${degraded_reason ? ` — ${degraded_reason}` : ""}`}
        title={degraded_reason ? `${m.label}: ${degraded_reason}` : undefined}
        className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-ui-xs font-semibold ${m.cls}`}>
        {m.icon}
        {m.label}
      </span>
    </Tooltip>
  );
}
