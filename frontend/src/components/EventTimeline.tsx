import { motion } from "framer-motion";
import { ago } from "../lib/format";
import { EVENT_TONE } from "../lib/status";
import type { ActivityEvent } from "../lib/types";
import { TONE_BG } from "./StatusChip";

/** What a write did ("Alert AL-2051 opened (CRITICAL)", "Email queued for …", "RR-10061 drafted"), oldest first. */
export function EventTimeline({ events, showTime = true, testId = "event-timeline", empty = "Nothing else happened — no threshold was crossed." }: {
  events: ActivityEvent[];
  showTime?: boolean;
  testId?: string;
  empty?: string;
}) {
  if (!events.length) return <p className="text-ui-xs text-muted-foreground" data-testid={`${testId}-empty`}>{empty}</p>;
  return (
    <ol className="relative space-y-2.5 border-l border-border pl-4" data-testid={testId}>
      {events.map((e, i) => (
        <motion.li key={`${e.at}-${e.kind}-${i}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: "easeOut", delay: i * 0.06 }}
          className="relative" data-testid="timeline-event" data-kind={e.kind}>
          <span className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-card ${TONE_BG[EVENT_TONE[e.severity] ?? "info"]}`} aria-hidden />
          <div className="text-ui-sm font-semibold leading-snug">{e.title}</div>
          {(e.detail || (showTime && e.at)) && (
            <div className="text-ui-xs text-muted-foreground">
              {e.detail}{e.detail && showTime && e.at ? " · " : ""}{showTime && e.at ? ago(e.at) : ""}{e.actor ? ` · ${e.actor}` : ""}
            </div>
          )}
        </motion.li>
      ))}
    </ol>
  );
}
