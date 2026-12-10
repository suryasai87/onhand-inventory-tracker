import { motion } from "framer-motion";
import { ArrowRight, Factory, Loader2, Mail, PackageMinus, Play } from "lucide-react";
import { FormEvent, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Button, Card, EmptyState, ErrorState, EventTimeline, PageHeader, SELECT, SkeletonCard, StockChip, StockGauge, TextInput,
} from "../../components";
import { useToast } from "../../context/Toast";
import { useApi } from "../../hooks/useApi";
import type { ApiState } from "../../hooks/useApi";
import { api } from "../../lib/api";
import { num, qty } from "../../lib/format";
import type { MovementInput, Position, PositionsResponse, Scenario, ScenariosResponse, StockStatus, WriteResult } from "../../lib/types";

interface RunOutcome { title: string; result: WriteResult; before: Map<string, StockStatus> }

const key = (p: Pick<Position, "site_id" | "material_id">) => `${p.site_id}:${p.material_id}`;
const BREACH: StockStatus[] = ["LOW", "CRITICAL", "STOCKOUT"];

export default function Simulator() {
  const scenarios = useApi<ScenariosResponse>("/scenarios");
  const positions = useApi<PositionsResponse>("/positions");
  const toast = useToast();
  const [running, setRunning] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<RunOutcome | null>(null);
  const statusBefore = useMemo(() => new Map((positions.data?.rows ?? []).map((p) => [key(p), p.status])), [positions.data]);

  const runScenario = async (s: Scenario) => {
    setRunning(s.scenario_id);
    const before = new Map(statusBefore);
    try {
      const result = await api.post<WriteResult>(`/scenarios/${encodeURIComponent(s.scenario_id)}/run`, {});
      setOutcome({ title: s.title, result, before });
      const breached = result.positions.filter((p) => BREACH.includes(p.status)).length;
      toast.success(`Ran “${s.title}”`, `${result.movements.length} goods issues posted · ${breached} position${breached === 1 ? "" : "s"} below threshold`);
      positions.refetch();
    } catch (e) {
      toast.fromError(e, "Scenario not run");
    } finally {
      setRunning(null);
    }
  };

  return (
    <div className="space-y-4" data-testid="simulator-page">
      <PageHeader title="Plant-floor Simulator" icon={<Factory size={18} />} meta={scenarios}
        why="This stands in for MES goods issues and ERP goods receipts: run a production scenario or consume material by hand, and watch the assessment open alerts, queue emails and draft replenishment requests." />
      {outcome && <Outcome o={outcome} onClose={() => setOutcome(null)} />}
      <section aria-label="Scenarios">
        <h2 className="mb-2 text-ui-md font-bold">Production scenarios</h2>
        {scenarios.error && !scenarios.data ? <ErrorState title="Scenarios could not load" error={scenarios.error} onRetry={scenarios.refetch} />
          : !scenarios.data ? <div className="grid gap-3 lg:grid-cols-3"><SkeletonCard lines={4} /><SkeletonCard lines={4} /><SkeletonCard lines={4} /></div>
          : scenarios.data.rows.length === 0 ? <EmptyState title="No scenarios defined" message="Use the manual form below to consume material." />
          : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="scenario-list">
              {scenarios.data.rows.map((s, i) => (
                <motion.article key={s.scenario_id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut", delay: i * 0.05 }}
                  className="glass flex flex-col rounded-xl p-4" data-testid="scenario-card" data-scenario={s.scenario_id}>
                  <div className="text-ui-md font-bold leading-snug">{s.title}</div>
                  <div className="text-ui-xs text-muted-foreground">{s.site_name}</div>
                  <p className="mt-1.5 text-ui-xs leading-relaxed text-muted-foreground">{s.description}</p>
                  <table className="mt-3 w-full text-ui-xs" aria-label={`Bill of materials for ${s.title}`}>
                    <thead><tr className="text-left text-ui-2xs uppercase tracking-wide text-muted-foreground"><th className="pb-1 font-semibold">Material</th><th className="pb-1 text-right font-semibold">Issue</th></tr></thead>
                    <tbody>
                      {s.lines.map((l) => (
                        <tr key={l.material_id} className="border-t border-border/50">
                          <td className="py-1 pr-2"><span className="font-mono">{l.sku}</span> <span className="text-muted-foreground">{l.description}</span></td>
                          <td className="num py-1 text-right">{qty(l.qty, l.uom)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="mt-auto pt-3">
                    <Button variant="cta" onClick={() => runScenario(s)} disabled={!!running} data-testid="run-scenario"
                      icon={running === s.scenario_id ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}>Run scenario</Button>
                  </div>
                </motion.article>
              ))}
            </div>
          )}
      </section>
      <ConsumeForm positions={positions} onDone={(title, result, before) => { setOutcome({ title, result, before }); positions.refetch(); }} statusBefore={statusBefore} />
    </div>
  );
}

function Outcome({ o, onClose }: { o: RunOutcome; onClose: () => void }) {
  const { result } = o;
  const emails = result.events.filter((e) => e.kind.startsWith("email") || e.entity === "notification").length;
  return (
    <Card title={`What “${o.title}” did`} subtitle={`${result.movements.length} movement${result.movements.length === 1 ? "" : "s"} posted to Lakebase and re-assessed`} testId="run-outcome"
      actions={<span className="flex items-center gap-2">
        <Link to="/notifications" className="inline-flex items-center gap-1 text-ui-xs font-semibold text-primary hover:underline" data-testid="see-email"><Mail size={13} /> See the email{emails > 1 ? "s" : ""} <ArrowRight size={12} /></Link>
        <Button size="sm" variant="ghost" onClick={onClose}>Dismiss</Button>
      </span>}>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <h3 className="mb-2 text-ui-xs font-semibold uppercase tracking-wide text-muted-foreground">Events</h3>
          <EventTimeline events={result.events} testId="run-events" />
        </div>
        <div>
          <h3 className="mb-2 text-ui-xs font-semibold uppercase tracking-wide text-muted-foreground">Positions after the run</h3>
          {result.positions.length === 0 ? <p className="text-ui-xs text-muted-foreground">No positions changed.</p> : (
            <ul className="space-y-2" data-testid="run-positions">
              {result.positions.map((p) => {
                const was = o.before.get(key(p));
                const changed = was && was !== p.status;
                return (
                  <li key={key(p)} className="rounded-lg border border-border/70 bg-background/30 p-2.5" data-testid="run-position" data-status={p.status} data-changed={changed ? "true" : "false"}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Link to={`/inventory/${encodeURIComponent(p.site_id)}/${encodeURIComponent(p.material_id)}`} className="min-w-0 truncate text-ui-sm font-semibold hover:underline">
                        <span className="font-mono">{p.sku}</span> <span className="font-normal text-muted-foreground">{p.description}</span>
                      </Link>
                      <span className="flex items-center gap-1.5" data-testid="status-transition">
                        {was && <StockChip status={was} />}{was && <ArrowRight size={12} className="text-muted-foreground" aria-label="became" />}<StockChip status={p.status} />
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-3">
                      <StockGauge usable={p.usable} safety={p.safety_stock} reorder={p.reorder_point} max={p.max_level} status={p.status} uom={p.uom} width={200} compact />
                      <span className="num text-ui-xs text-muted-foreground">usable {qty(p.usable, p.uom)} · ROP {num(p.reorder_point)}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </Card>
  );
}

function ConsumeForm({ positions, onDone, statusBefore }: {
  positions: ApiState<PositionsResponse>;
  onDone: (title: string, r: WriteResult, before: Map<string, StockStatus>) => void;
  statusBefore: Map<string, StockStatus>;
}) {
  const toast = useToast();
  const [site, setSite] = useState("");
  const [material, setMaterial] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const sites = positions.data?.sites ?? [];
  const mats = (positions.data?.rows ?? []).filter((p) => p.site_id === site).sort((a, b) => a.sku.localeCompare(b.sku));
  const chosen = mats.find((p) => p.material_id === material) ?? null;
  const n = Number(amount);
  const err = !site ? "Choose a site" : !material ? "Choose a material" : amount.trim() === "" || !Number.isFinite(n) || n <= 0 ? "Quantity must be more than 0" : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (err || busy || !chosen) return;
    const body: MovementInput = { site_id: site, material_id: material, movement_type: "GOODS_ISSUE", qty: n, reference: "SIM-MANUAL", note: "Plant-floor simulator: manual consumption" };
    setBusy(true);
    const before = new Map(statusBefore);
    try {
      const r = await api.post<WriteResult>("/movements", body);
      toast.success("Goods issue posted", `${qty(n, chosen.uom)} of ${chosen.sku} at ${chosen.site_code}`);
      setAmount("");
      setTouched(false);
      onDone(`Consume ${qty(n, chosen.uom)} of ${chosen.sku}`, r, before);
    } catch (e2) {
      toast.fromError(e2, "Goods issue not posted");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Consume material" icon={<PackageMinus size={15} />} subtitle="A single goods issue, as MES would post it when a work order consumes material." testId="consume-card">
      {positions.error && !positions.data ? <ErrorState compact title="Positions could not load" error={positions.error} onRetry={positions.refetch} /> : (
        <form onSubmit={submit} noValidate className="grid gap-3 md:grid-cols-[1fr_2fr_1fr_auto] md:items-end" data-testid="consume-form">
          <label>
            <span className="mb-1 block text-ui-xs font-semibold uppercase tracking-wide text-muted-foreground">Site</span>
            <select name="site_id" value={site} onChange={(e) => { setSite(e.target.value); setMaterial(""); }} className={SELECT} data-testid="consume-site">
              <option value="">Choose a site…</option>
              {sites.map((s) => <option key={s.site_id} value={s.site_id}>{s.site_code} · {s.name}</option>)}
            </select>
          </label>
          <label>
            <span className="mb-1 block text-ui-xs font-semibold uppercase tracking-wide text-muted-foreground">Material</span>
            <select name="material_id" value={material} onChange={(e) => setMaterial(e.target.value)} className={SELECT} disabled={!site} data-testid="consume-material">
              <option value="">{site ? "Choose a material…" : "Choose a site first"}</option>
              {mats.map((p) => <option key={p.material_id} value={p.material_id}>{p.sku} · {p.description} (usable {num(p.usable)} {p.uom})</option>)}
            </select>
          </label>
          <TextInput label={`Quantity${chosen ? ` (${chosen.uom})` : ""}`} name="qty" type="number" inputMode="decimal" step="any" min={0} value={amount}
            onChange={(e) => setAmount(e.target.value)} data-testid="consume-qty" />
          <Button type="submit" variant="primary" disabled={busy} data-testid="consume-submit" icon={busy ? <Loader2 size={14} className="animate-spin" /> : <PackageMinus size={14} />}>Consume</Button>
          {touched && err && <p role="alert" className="text-ui-xs font-semibold text-destructive md:col-span-4">{err}</p>}
          {chosen && (
            <div className="flex flex-wrap items-center gap-3 md:col-span-4" data-testid="consume-preview">
              <StockChip status={chosen.status} />
              <StockGauge usable={chosen.usable} safety={chosen.safety_stock} reorder={chosen.reorder_point} max={chosen.max_level} status={chosen.status} uom={chosen.uom} width={240} compact />
              <span className="num text-ui-xs text-muted-foreground">usable {qty(chosen.usable, chosen.uom)} · reorder point {qty(chosen.reorder_point, chosen.uom)} · safety {qty(chosen.safety_stock, chosen.uom)}</span>
            </div>
          )}
        </form>
      )}
    </Card>
  );
}
