import { Loader2, Save, Send, ShieldAlert } from "lucide-react";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { Button, EventTimeline, SelectInput, TextArea, TextInput } from "../../components";
import { useAppState } from "../../context/AppState";
import { useToast } from "../../context/Toast";
import { api, ApiError, isForbidden } from "../../lib/api";
import { qty } from "../../lib/format";
import { MODE, MOVEMENT } from "../../lib/status";
import type {
  ActivityEvent, Me, MovementInput, MovementType, Position, ReplenishmentMode, ThresholdInput, WriteResult,
} from "../../lib/types";

export type ThresholdDraft = Record<"safety_stock" | "reorder_point" | "max_level" | "min_order_qty" | "order_multiple" | "lead_time_days", string>;
export type ThresholdErrors = Partial<Record<keyof ThresholdDraft | "reason", string>>;

const toNum = (s: string) => (s.trim() === "" ? NaN : Number(s));

/** Client-side checks that mirror the server: 0 ≤ safety ≤ reorder < max, sane order sizes, a reason. */
export function validateThresholds(d: ThresholdDraft, reason: string): ThresholdErrors {
  const e: ThresholdErrors = {};
  const ss = toNum(d.safety_stock), rop = toNum(d.reorder_point), max = toNum(d.max_level);
  const moq = toNum(d.min_order_qty), mult = toNum(d.order_multiple), lt = toNum(d.lead_time_days);
  if (!Number.isFinite(ss) || ss < 0) e.safety_stock = "Safety stock must be 0 or more";
  if (!Number.isFinite(rop) || rop < 0) e.reorder_point = "Reorder point must be 0 or more";
  else if (Number.isFinite(ss) && rop < ss) e.reorder_point = "Reorder point must be at least the safety stock";
  if (!Number.isFinite(max) || max <= 0) e.max_level = "Max level must be more than 0";
  else if (Number.isFinite(rop) && max <= rop) e.max_level = "Max level must be above the reorder point";
  if (!Number.isFinite(moq) || moq < 0) e.min_order_qty = "Minimum order quantity must be 0 or more";
  if (!Number.isFinite(mult) || mult <= 0) e.order_multiple = "Order multiple must be more than 0";
  if (!Number.isFinite(lt) || lt < 0 || !Number.isInteger(lt)) e.lead_time_days = "Lead time must be a whole number of days, 0 or more";
  if (reason.trim().length < 3) e.reason = "Give a reason (at least 3 characters) — it is recorded in the audit trail";
  return e;
}

/** Can this user change the thresholds? Admins, or the site's alert owner / approver for this category. Advisory — the server decides. */
export function canEditThresholds(me: Me | null, p: Pick<Position, "site_id" | "category">): boolean {
  if (!me) return false;
  if (me.is_admin) return true;
  return me.responsibilities.some((r) => r.site_id === p.site_id && (r.category === null || r.category === p.category)
    && (r.responsibility === "ALERT_OWNER" || r.responsibility === "APPROVER"));
}

export function ThresholdForm({ position, onSaved }: { position: Position; onSaved: () => void }) {
  const { me } = useAppState();
  const toast = useToast();
  const initial = useMemo<ThresholdDraft>(() => ({
    safety_stock: String(position.safety_stock), reorder_point: String(position.reorder_point), max_level: String(position.max_level),
    min_order_qty: String(position.min_order_qty), order_multiple: String(position.order_multiple), lead_time_days: String(position.lead_time_days),
  }), [position]);
  const [draft, setDraft] = useState<ThresholdDraft>(initial);
  const [mode, setMode] = useState<ReplenishmentMode>(position.replenishment_mode);
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [forbidden, setForbidden] = useState<string | null>(null);
  const [events, setEvents] = useState<ActivityEvent[] | null>(null);
  useEffect(() => {
    setDraft(initial);
    setMode(position.replenishment_mode);
  }, [initial, position.replenishment_mode]);

  const errors = validateThresholds(draft, reason);
  const shown: ThresholdErrors = touched ? errors : {};
  const changed = JSON.stringify(draft) !== JSON.stringify(initial) || mode !== position.replenishment_mode;
  const allowed = canEditThresholds(me, position);
  const field = (k: keyof ThresholdDraft) => ({
    value: draft[k],
    onChange: (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [k]: e.target.value })),
    error: shown[k] ?? null,
    type: "number" as const,
    inputMode: "decimal" as const,
    step: "any",
    name: k,
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    setForbidden(null);
    if (Object.keys(errors).length || busy) return;
    const body: ThresholdInput = {
      safety_stock: Number(draft.safety_stock), reorder_point: Number(draft.reorder_point), max_level: Number(draft.max_level),
      min_order_qty: Number(draft.min_order_qty), order_multiple: Number(draft.order_multiple), lead_time_days: Number(draft.lead_time_days),
      replenishment_mode: mode, reason: reason.trim(),
    };
    setBusy(true);
    try {
      const res = await api.put<{ position: Position; events: ActivityEvent[] }>(
        `/thresholds/${encodeURIComponent(position.site_id)}/${encodeURIComponent(position.material_id)}`, body);
      setEvents(res?.events ?? []);
      setReason("");
      setTouched(false);
      toast.success("Thresholds saved", `${position.sku} at ${position.site_code} was re-assessed against the new levels.`);
      onSaved();
    } catch (err) {
      if (isForbidden(err)) setForbidden((err as ApiError).detail);
      else toast.fromError(err, "Thresholds not saved");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate data-testid="threshold-form" className="space-y-3">
      {!allowed && (
        <p className="flex items-start gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-ui-xs text-muted-foreground" data-testid="threshold-permission-note">
          <ShieldAlert size={14} className="mt-0.5 shrink-0 text-warning" />
          Only an admin or this site's alert owner / approver can change thresholds. You can still propose values — the server will check.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <TextInput label={`Safety stock (${position.uom})`} {...field("safety_stock")} min={0} data-testid="th-safety" />
        <TextInput label={`Reorder point (${position.uom})`} {...field("reorder_point")} min={0} data-testid="th-reorder" />
        <TextInput label={`Max level (${position.uom})`} {...field("max_level")} min={0} data-testid="th-max" />
        <TextInput label="Min order qty" {...field("min_order_qty")} min={0} data-testid="th-moq" />
        <TextInput label="Order multiple" {...field("order_multiple")} min={0} data-testid="th-mult" />
        <TextInput label="Lead time (days)" {...field("lead_time_days")} min={0} step="1" inputMode="numeric" data-testid="th-lead" />
      </div>
      <SelectInput label="Replenishment mode" name="replenishment_mode" value={mode} onChange={(e) => setMode(e.target.value as ReplenishmentMode)}
        hint={MODE[mode]?.hint} data-testid="th-mode">
        {(Object.keys(MODE) as ReplenishmentMode[]).map((m) => <option key={m} value={m}>{MODE[m].label}</option>)}
      </SelectInput>
      <TextArea label="Reason (required)" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2}
        placeholder="e.g. New campaign raises daily usage — recorded in the audit trail" error={shown.reason ?? null} data-testid="th-reason" />
      {forbidden && (
        <div role="alert" data-testid="threshold-forbidden" className="rounded-lg border border-warning/45 bg-warning/10 px-3 py-2 text-ui-sm">
          <b className="text-warning">You can't change these thresholds.</b> <span className="text-muted-foreground">{forbidden}</span>
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui-2xs text-muted-foreground">{position.threshold_updated_by ? `Last changed by ${position.threshold_updated_by}` : "Seeded thresholds"}</span>
        <Button type="submit" variant="primary" disabled={busy || !changed} data-testid="th-save" icon={busy ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}>
          Save thresholds
        </Button>
      </div>
      {events && events.length > 0 && <div className="rounded-lg border border-border bg-background/40 p-3"><EventTimeline events={events} testId="threshold-events" /></div>}
    </form>
  );
}

const MOVEMENT_TYPES = Object.keys(MOVEMENT) as MovementType[];

export function MovementForm({ position, onPosted }: { position: Position; onPosted: (r: WriteResult) => void }) {
  const toast = useToast();
  const [type, setType] = useState<MovementType>("GOODS_ISSUE");
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const [result, setResult] = useState<WriteResult | null>(null);
  const n = Number(amount);
  const err = amount.trim() === "" || !Number.isFinite(n) ? "Enter a quantity"
    : type === "CYCLE_COUNT" ? (n < 0 ? "A count cannot be negative" : null)
    : n <= 0 ? "Quantity must be more than 0" : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (err || busy) return;
    const body: MovementInput = { site_id: position.site_id, material_id: position.material_id, movement_type: type, qty: n,
      reference: reference.trim() || null, note: note.trim() || null };
    setBusy(true);
    try {
      const r = await api.post<WriteResult>("/movements", body);
      setResult(r);
      setAmount("");
      setReference("");
      setNote("");
      setTouched(false);
      toast.success(`${MOVEMENT[type].label} posted`, `${qty(n, position.uom)} · ${position.sku} at ${position.site_code}`);
      onPosted(r);
    } catch (e2) {
      toast.fromError(e2, "Movement not posted");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate data-testid="movement-form" className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectInput label="Movement" name="movement_type" value={type} onChange={(e) => setType(e.target.value as MovementType)} hint={MOVEMENT[type].hint} data-testid="mv-type">
          {MOVEMENT_TYPES.map((t) => <option key={t} value={t}>{MOVEMENT[t].label}</option>)}
        </SelectInput>
        <TextInput label={`${MOVEMENT[type].qtyLabel} (${position.uom})`} name="qty" type="number" inputMode="decimal" step="any" min={0}
          value={amount} onChange={(e) => setAmount(e.target.value)} error={touched ? err : null} data-testid="mv-qty" />
        <TextInput label="Reference" name="reference" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Work order, PO or count id" data-testid="mv-ref" />
        <TextInput label="Note" name="note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" data-testid="mv-note" />
      </div>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={busy} data-testid="mv-submit" icon={busy ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}>
          Post movement
        </Button>
      </div>
      {result && (
        <div className="rounded-lg border border-border bg-background/40 p-3" data-testid="movement-result">
          <div className="mb-2 text-ui-xs font-semibold uppercase tracking-wide text-muted-foreground">What the assessment did</div>
          <EventTimeline events={result.events} testId="movement-events" />
        </div>
      )}
    </form>
  );
}
