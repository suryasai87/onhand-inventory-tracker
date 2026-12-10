import { Menu, Moon, ShieldCheck, Sun, UserRound } from "lucide-react";
import { Link } from "react-router-dom";
import { SourcePill } from "../components/SourcePill";
import { useAppState } from "../context/AppState";
import { useApi } from "../hooks/useApi";
import type { Health } from "../lib/types";
import { LogoMark } from "./Logo";

function initialsOf(name: string | null | undefined, email: string): string {
  const base = (name && name.trim()) || email.split("@")[0];
  return base.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((s) => s[0]!.toUpperCase()).join("");
}

/** Fixed top bar: brand, store tier (from /api/health), theme toggle, signed-in user + Admin badge. */
export function Navbar({ onMenu }: { onMenu: () => void }) {
  const { theme, toggleTheme, me } = useAppState();
  const health = useApi<Health>("/health", { pollMs: 30000 });
  const h = health.data;
  const degraded = h && h.status === "degraded"
    ? [h.lakebase?.ok === false ? `Lakebase: ${h.lakebase.error ?? "unavailable"}` : null, h.migrations?.error, h.dispatcher?.last_error ? `Email dispatcher: ${h.dispatcher.last_error}` : null].filter(Boolean).join(" · ") || "The backend reports a degraded state"
    : null;
  return (
    <header className="fixed inset-x-0 top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-background/85 px-3 backdrop-blur-md md:px-4" data-testid="navbar">
      <button type="button" onClick={onMenu} className="rounded-md p-1.5 hover:bg-accent md:hidden" aria-label="Open navigation"><Menu size={18} /></button>
      <Link to="/" className="flex min-w-0 items-center gap-2.5" aria-label="On-hand Inventory Tracker — Control Tower">
        <LogoMark />
        <span className="hidden truncate text-ui-md font-extrabold tracking-tight sm:inline">On-hand Inventory Tracker</span>
      </Link>
      <span className="hidden whitespace-nowrap rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-ui-2xs font-semibold text-muted-foreground lg:inline"
        title="Synthetic HLS manufacturing network — no real company, site, material or person.">
        Synthetic demo data
      </span>
      <div className="ml-auto flex items-center gap-2">
        {h && <span className="hidden md:inline-flex" data-testid="navbar-source"><SourcePill source={h.tier} degraded_reason={degraded} /></span>}
        <button type="button" onClick={toggleTheme} className="grid h-8 w-8 place-items-center rounded-lg border border-border hover:bg-accent"
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} data-testid="theme-toggle">
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
        </button>
        {me ? (
          <span className="flex items-center gap-2 rounded-full border border-border bg-card/70 py-0.5 pl-0.5 pr-2.5" data-testid="user-chip"
            title={`${me.display_name ? `${me.display_name} · ` : ""}${me.email}${me.is_admin ? ` · admin (${me.admin_source ?? "granted"})` : ""}`}>
            <span className="grid h-7 w-7 place-items-center rounded-full bg-primary/20 text-ui-2xs font-bold text-primary">{initialsOf(me.display_name, me.email) || <UserRound size={14} />}</span>
            <span className="hidden max-w-[200px] truncate text-ui-xs font-medium xl:inline">{me.display_name || me.email}</span>
            {me.is_admin && <span className="inline-flex items-center gap-0.5 rounded bg-primary/15 px-1.5 text-ui-2xs font-bold text-primary" data-testid="admin-badge"><ShieldCheck size={11} />Admin</span>}
          </span>
        ) : (
          <span className="grid h-8 w-8 place-items-center rounded-full border border-border text-muted-foreground" title="Signed-in user unavailable"><UserRound size={15} /></span>
        )}
      </div>
    </header>
  );
}
