import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useApi } from "../hooks/useApi";
import type { Me } from "../lib/types";

export type Theme = "dark" | "light";

export interface AppState {
  theme: Theme;
  toggleTheme: () => void;
  /** Signed-in user from /api/me (null while loading or when unavailable). */
  me: Me | null;
  meLoaded: boolean;
  isAdmin: boolean;
  refetchMe: () => void;
}

const Ctx = createContext<AppState | null>(null);

export const STORAGE = { theme: "oit-theme", sidebar: "oit-sidebar-collapsed" } as const;

const read = (k: string): string | null => {
  try { return localStorage.getItem(k); } catch { return null; }
};
const write = (k: string, v: string) => {
  try { localStorage.setItem(k, v); } catch { /* private mode */ }
};

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => (read(STORAGE.theme) === "light" ? "light" : "dark"));
  useEffect(() => {
    const el = document.documentElement;
    el.classList.toggle("dark", theme === "dark");
    el.classList.toggle("light", theme === "light");
    write(STORAGE.theme, theme);
  }, [theme]);
  const toggleTheme = useCallback(() => setTheme((t) => (t === "dark" ? "light" : "dark")), []);
  const me = useApi<Me>("/me");
  const value = useMemo<AppState>(() => ({
    theme, toggleTheme, me: me.data, meLoaded: !me.loading, isAdmin: me.data?.is_admin === true, refetchMe: me.refetch,
  }), [theme, toggleTheme, me.data, me.loading, me.refetch]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAppState(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAppState must be used inside <AppStateProvider>");
  return v;
}
