import { qty } from "../lib/format";
import { STOCK_STATUS } from "../lib/status";
import type { StockStatus } from "../lib/types";
import { TONE_BG } from "./StatusChip";

/**
 * Horizontal stock gauge: the bar is usable stock, with markers for safety stock (red), reorder point (amber) and
 * max level (grey). Coloured by status. Scale = the larger of max level and usable, plus headroom.
 */
export function StockGauge({ usable, safety, reorder, max, status, uom, width = 180, compact = false }: {
  usable: number;
  safety: number;
  reorder: number;
  max: number;
  status: StockStatus;
  uom?: string;
  width?: number | string;
  compact?: boolean;
}) {
  const scale = Math.max(1, max, usable, reorder) * 1.08;
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / scale) * 100))}%`;
  const tone = STOCK_STATUS[status]?.tone ?? "neutral";
  const label = `Usable ${qty(usable, uom)}; safety stock ${qty(safety, uom)}; reorder point ${qty(reorder, uom)}; max ${qty(max, uom)} — ${STOCK_STATUS[status]?.label ?? status}`;
  return (
    <div role="img" aria-label={label} title={label} data-testid="stock-gauge" data-status={status} style={{ width }} className="min-w-[120px]">
      <div className={`relative overflow-visible rounded-full bg-muted ${compact ? "h-2" : "h-2.5"}`}>
        <div className={`absolute inset-y-0 left-0 rounded-full ${TONE_BG[tone]}`} style={{ width: pct(usable), opacity: 0.9 }} data-testid="stock-gauge-fill" />
        <span className="absolute -top-1 bottom-[-4px] w-[2px] rounded bg-destructive" style={{ left: pct(safety) }} aria-hidden data-marker="safety" />
        <span className="absolute -top-1 bottom-[-4px] w-[2px] rounded bg-warning" style={{ left: pct(reorder) }} aria-hidden data-marker="reorder" />
        <span className="absolute -top-1 bottom-[-4px] w-[2px] rounded bg-muted-foreground/70" style={{ left: pct(max) }} aria-hidden data-marker="max" />
      </div>
      {!compact && (
        <div className="mt-1 flex justify-between font-mono text-ui-2xs text-muted-foreground">
          <span>{qty(usable, uom)}</span>
          <span>ROP {qty(reorder)}</span>
        </div>
      )}
    </div>
  );
}

/** Legend for the gauge markers. */
export function GaugeLegend() {
  return (
    <span className="inline-flex flex-wrap items-center gap-3 text-ui-2xs text-muted-foreground">
      <span className="inline-flex items-center gap-1"><span className="h-3 w-[2px] rounded bg-destructive" /> safety stock</span>
      <span className="inline-flex items-center gap-1"><span className="h-3 w-[2px] rounded bg-warning" /> reorder point</span>
      <span className="inline-flex items-center gap-1"><span className="h-3 w-[2px] rounded bg-muted-foreground/70" /> max level</span>
    </span>
  );
}
