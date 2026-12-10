import type { LucideIcon } from "lucide-react";
import { Bell, Boxes, Factory, LayoutDashboard, Mail, Settings2, ShoppingCart, Waypoints, Workflow } from "lucide-react";

export interface NavItem { path: string; label: string; icon: LucideIcon; testId: string }
export interface NavSection { id: string; label: string; items: NavItem[] }

/** Sidebar order — How It Works first (the intro), the Control Tower is the home route "/". */
export const NAV: NavSection[] = [
  { id: "overview", label: "Overview", items: [
    { path: "/how-it-works", label: "How It Works", icon: Workflow, testId: "how-it-works" },
    { path: "/", label: "Control Tower", icon: LayoutDashboard, testId: "control-tower" },
  ] },
  { id: "operate", label: "Operate", items: [
    { path: "/inventory", label: "On-hand Inventory", icon: Boxes, testId: "inventory" },
    { path: "/alerts", label: "Alerts", icon: Bell, testId: "alerts" },
    { path: "/replenishment", label: "Replenishment", icon: ShoppingCart, testId: "replenishment" },
    { path: "/notifications", label: "Email Outbox", icon: Mail, testId: "notifications" },
  ] },
  { id: "demo", label: "Demo", items: [
    { path: "/simulate", label: "Plant-floor Simulator", icon: Factory, testId: "simulate" },
  ] },
  { id: "admin", label: "Configure", items: [
    { path: "/settings", label: "Routing & Settings", icon: Settings2, testId: "settings" },
    { path: "/data-model", label: "Data Model", icon: Waypoints, testId: "data-model" },
  ] },
];

export function isActive(itemPath: string, pathname: string): boolean {
  if (itemPath === "/") return pathname === "/";
  return pathname === itemPath || pathname.startsWith(`${itemPath}/`);
}
