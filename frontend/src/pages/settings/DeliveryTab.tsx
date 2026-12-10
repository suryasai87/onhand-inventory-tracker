import { ExternalLink, Loader2, Lock, RefreshCcw, RotateCcw, Save, ShieldCheck, Workflow } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import {
  Button, Card, ChannelBadge, ErrorState, EventTimeline, ReasonDialog, SkeletonCard, SourcePill, TextArea, TextInput,
} from "../../components";
import { useAppState } from "../../context/AppState";
import { useToast } from "../../context/Toast";
import { useApi } from "../../hooks/useApi";
import { api } from "../../lib/api";
import { ago, dateTime, num } from "../../lib/format";
import { DELIVERY_MODE } from "../../lib/status";
import type { ActivityEvent, DeliveryMode, DeliverySettings, DeliverySettingsInput } from "../../lib/types";
import { EMAIL_RE } from "./ContactsTab";

const MODES: DeliveryMode[] = ["redirect", "direct", "off"];

interface Form { mode: DeliveryMode; redirect_to: string; rate: string; coalesce: string; sim: boolean; simInterval: string }

const fromSettings = (s: DeliverySettings): Form => ({
  mode: s.mode, redirect_to: s.redirect_to ?? "", rate: String(s.rate_limit_per_hour), coalesce: String(s.coalesce_seconds),
  sim: s.simulator.enabled, simInterval: String(s.simulator.interval_s),
});

export function validateDelivery(f: Form, reason: string) {
  const int = (v: string) => (v.trim() !== "" && Number.isInteger(Number(v)) ? Number(v) : NaN);
  return {
    redirect_to: f.mode === "redirect" && !EMAIL_RE.test(f.redirect_to.trim()) ? "Redirect mode needs an email address to send to" : null,
    rate: !(int(f.rate) >= 1) ? "Rate limit must be a whole number, at least 1" : null,
    coalesce: !(int(f.coalesce) >= 0) ? "Coalesce window must be a whole number of seconds, 0 or more" : null,
    simInterval: !(int(f.simInterval) >= 5) ? "Simulator interval must be at least 5 seconds" : null,
    reason: reason.trim().length < 3 ? "Give a reason (at least 3 characters) — it is recorded in the audit trail" : null,
  };
}

export function DeliveryTab() {
  const { isAdmin, me, meLoaded } = useAppState();
  const toast = useToast();
  const res = useApi<DeliverySettings>("/settings/delivery");
  const [form, setForm] = useState<Form | null>(null);
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [assessing, setAssessing] = useState(false);
  const [assessed, setAssessed] = useState<{ assessed: number; events: ActivityEvent[] } | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const s = res.data;
  useEffect(() => {
    if (s && !busy) setForm(fromSettings(s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s]);

  if (res.error && !s) return <ErrorState title="Delivery settings could not load" error={res.error} onRetry={res.refetch} />;
  if (!s || !form) return <SkeletonCard lines={8} />;

  const errs = validateDelivery(form, reason);
  const shown = touched ? errs : ({} as Partial<typeof errs>);
  const invalid = Object.values(errs).some(Boolean);
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (invalid || busy) return;
    const body: DeliverySettingsInput = {
      mode: form.mode, redirect_to: form.redirect_to.trim() || null, rate_limit_per_hour: Number(form.rate), coalesce_seconds: Number(form.coalesce),
      simulator_enabled: form.sim, simulator_interval_s: Number(form.simInterval), reason: reason.trim(),
    };
    setBusy(true);
    try {
      await api.put<DeliverySettings>("/settings/delivery", body);
      toast.success("Delivery settings saved", DELIVERY_MODE[form.mode].hint);
      setReason("");
      setTouched(false);
      res.refetch();
    } catch (err) {
      toast.fromError(err, "Settings not saved");
    } finally {
      setBusy(false);
    }
  };
  const assess = async () => {
    setAssessing(true);
    try {
      const r = await api.post<{ assessed: number; events: ActivityEvent[] }>("/assess", {});
      setAssessed(r);
      toast.success(`Assessed ${num(r?.assessed ?? 0)} positions`, `${r?.events?.length ?? 0} events`);
    } catch (err) {
      toast.fromError(err, "Assessment did not run");
    } finally {
      setAssessing(false);
    }
  };
  const reset = async (why: string) => {
    await api.post("/demo/reset", { reason: why });
    toast.success("Demo data reset", "The synthetic network, history and outbox were re-seeded.");
    setResetOpen(false);
    res.refetch();
  };

  const disp = s.dispatcher;
  return (
    <div className="grid gap-4 xl:grid-cols-5">
      <Card className="xl:col-span-3" title="Email delivery" subtitle="How the app delivers the emails it queues in the Lakebase outbox." testId="delivery-form-card"
        actions={<span className="flex items-center gap-2"><SourcePill source={res.source} as_of={res.as_of} degraded_reason={res.degraded_reason} />
          {!isAdmin && meLoaded && <span className="inline-flex items-center gap-1 text-ui-xs text-muted-foreground" data-testid="delivery-readonly"><Lock size={12} /> Read-only</span>}</span>}>
        <form onSubmit={save} noValidate className="space-y-4" data-testid="delivery-form">
          <fieldset disabled={!isAdmin || busy} className="space-y-4">
            <legend className="sr-only">Delivery mode</legend>
            <div className="grid gap-2 md:grid-cols-3" role="radiogroup" aria-label="Delivery mode">
              {MODES.map((m) => (
                <label key={m} className={`flex cursor-pointer gap-2 rounded-lg border p-3 text-ui-sm ${form.mode === m ? "border-primary bg-primary/10" : "border-border hover:bg-accent"}`}>
                  <input type="radio" name="mode" value={m} checked={form.mode === m} onChange={() => set({ mode: m })} className="mt-0.5 accent-[hsl(var(--primary))]" data-testid={`mode-${m}`} />
                  <span><b className="font-semibold">{DELIVERY_MODE[m].label}</b><span className="mt-0.5 block text-ui-xs leading-relaxed text-muted-foreground">{DELIVERY_MODE[m].hint}</span></span>
                </label>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <TextInput label="Redirect every email to" type="email" value={form.redirect_to} onChange={(e) => set({ redirect_to: e.target.value })}
                error={shown.redirect_to ?? null} hint={form.mode === "redirect" ? "The email body still says who it was meant for." : "Used only in redirect mode."} data-testid="redirect-to" />
              {isAdmin && me?.email && <Button onClick={() => set({ redirect_to: me.email })} data-testid="use-my-email" className="mb-[18px]">Use my email</Button>}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <TextInput label="Rate limit (emails per hour)" type="number" min={1} step={1} value={form.rate} onChange={(e) => set({ rate: e.target.value })} error={shown.rate ?? null}
                hint="Over the limit, emails are simulated with the reason." data-testid="rate-limit" />
              <TextInput label="Coalesce window (seconds)" type="number" min={0} step={1} value={form.coalesce} onChange={(e) => set({ coalesce: e.target.value })} error={shown.coalesce ?? null}
                hint="Emails to the same person within the window go out as one." data-testid="coalesce" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
              <label className="flex items-center gap-2.5 rounded-lg border border-border p-3 text-ui-sm">
                <input type="checkbox" checked={form.sim} onChange={(e) => set({ sim: e.target.checked })} className="h-4 w-4 accent-[hsl(var(--primary))]" data-testid="sim-enabled" />
                <span><b className="font-semibold">Background plant-floor simulator</b><span className="block text-ui-xs text-muted-foreground">Posts random goods issues so the network keeps moving{s.simulator.last_tick_at ? ` · last tick ${ago(s.simulator.last_tick_at)}` : ""}</span></span>
              </label>
              <TextInput label="Simulator interval (seconds)" type="number" min={5} step={1} value={form.simInterval} onChange={(e) => set({ simInterval: e.target.value })} error={shown.simInterval ?? null} data-testid="sim-interval" />
            </div>
            {isAdmin && (
              <TextArea label="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} error={shown.reason ?? null}
                placeholder="e.g. Demo for the site leads — send everything to my inbox" data-testid="delivery-reason" />
            )}
          </fieldset>
          {isAdmin && (
            <div className="flex justify-end">
              <Button type="submit" variant="primary" disabled={busy} data-testid="delivery-save" icon={busy ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}>Save delivery settings</Button>
            </div>
          )}
        </form>
      </Card>

      <div className="space-y-4 xl:col-span-2">
        <Card title="Dispatcher" icon={<Workflow size={15} />} subtitle="Databricks SQL alerts that send the emails, run by one-time job runs." testId="dispatcher">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-ui-xs">
            <dt className="text-muted-foreground">Ready</dt>
            <dd data-testid="dispatcher-ready"><span className={`font-semibold ${disp.ready ? "text-success" : "text-warning"}`}>{disp.ready ? "Yes — real email can go out" : "No — emails stay in the outbox"}</span></dd>
            <dt className="text-muted-foreground">Channel</dt><dd><ChannelBadge channel={disp.channel} /></dd>
            <dt className="text-muted-foreground">SQL warehouse</dt><dd className="font-mono">{disp.warehouse_id ?? "—"}</dd>
            <dt className="text-muted-foreground">Sent last hour</dt><dd className="num">{num(disp.sent_last_hour)}</dd>
            <dt className="text-muted-foreground">Last dispatch</dt><dd title={dateTime(disp.last_dispatch_at)}>{disp.last_dispatch_at ? ago(disp.last_dispatch_at) : "never"}</dd>
            <dt className="text-muted-foreground">Escalation sweep</dt><dd>every {num(s.sweep.interval_s)} s{s.sweep.last_run_at ? ` · ${ago(s.sweep.last_run_at)}` : ""}{s.sweep.last_result ? ` · ${s.sweep.last_result}` : ""}</dd>
            {disp.last_error && <><dt className="text-muted-foreground">Last error</dt><dd className="break-words text-destructive" data-testid="dispatcher-error">{disp.last_error}</dd></>}
          </dl>
          <h3 className="mb-1.5 mt-4 text-ui-xs font-semibold uppercase tracking-wide text-muted-foreground">SQL alerts</h3>
          {disp.alerts.length === 0 ? <p className="text-ui-xs text-muted-foreground">No SQL alerts are provisioned yet — emails are recorded in the outbox.</p> : (
            <ul className="space-y-1.5" data-testid="sql-alerts">
              {disp.alerts.map((a) => (
                <li key={a.key} className="rounded-md border border-border/70 bg-background/30 px-2.5 py-1.5 text-ui-xs">
                  <div className="font-semibold">{a.title}</div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-ui-2xs text-muted-foreground">
                    <span>alert {a.alert_id ?? "not created"}</span>
                    {a.url && <a href={a.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-primary hover:underline">open <ExternalLink size={10} aria-label="opens in a new tab" /></a>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-ui-2xs text-muted-foreground">Links open in a new tab — opening one uses your own permissions.</p>
        </Card>

        {isAdmin && (
          <Card title="Admin actions" icon={<ShieldCheck size={15} />} testId="admin-actions">
            <div className="flex flex-wrap gap-2">
              <Button onClick={assess} disabled={assessing} data-testid="run-assess" icon={assessing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCcw size={14} />}>Run assessment now</Button>
              <Button variant="danger" onClick={() => setResetOpen(true)} data-testid="reset-demo" icon={<RotateCcw size={14} />}>Reset demo data</Button>
            </div>
            {assessed && <div className="mt-3"><EventTimeline events={assessed.events} testId="assess-events" empty={`Assessed ${num(assessed.assessed)} positions — nothing changed.`} /></div>}
          </Card>
        )}
      </div>
      <ReasonDialog open={resetOpen} title="Reset demo data?" danger confirmLabel="Reset demo data" testId="reset-dialog"
        summary="Re-seeds the synthetic demo network and its history. Anything changed since the last seed is lost — this cannot be undone."
        onCancel={() => setResetOpen(false)} onSubmit={reset} />
    </div>
  );
}
