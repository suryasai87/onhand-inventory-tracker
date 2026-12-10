import { Settings2 } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { PageHeader, SkeletonCard, Tabs } from "../../components";
import type { TabDef } from "../../components";
import { useAppState } from "../../context/AppState";
import { useApi } from "../../hooks/useApi";
import type { RoutingResponse } from "../../lib/types";
import { AdminsTab } from "./AdminsTab";
import { AuditTab } from "./AuditTab";
import { ContactsTab } from "./ContactsTab";
import { DeliveryTab } from "./DeliveryTab";
import { RoutingTab } from "./RoutingTab";

type TabKey = "routing" | "contacts" | "delivery" | "admins" | "audit";

export default function Settings() {
  const { isAdmin, meLoaded } = useAppState();
  const [params, setParams] = useSearchParams();
  const requested = (params.get("tab") ?? "routing") as TabKey;
  const tabs: TabDef<TabKey>[] = [
    { value: "routing", label: "Responsibility matrix" },
    { value: "contacts", label: "Contacts" },
    { value: "delivery", label: "Email delivery" },
    // while /api/me is loading, a deep link to ?tab=admins keeps its tab (and shows a skeleton) instead of flashing away
    ...(isAdmin || (!meLoaded && requested === "admins") ? [{ value: "admins" as const, label: "App admins" }] : []),
    { value: "audit", label: "Audit" },
  ];
  const tab: TabKey = tabs.some((t) => t.value === requested) ? requested : "routing";
  // routing + contacts share one read (contacts are part of GET /api/routing)
  const routing = useApi<RoutingResponse>(tab === "routing" || tab === "contacts" ? "/routing" : null);
  const setTab = (t: TabKey) => {
    const next = new URLSearchParams(params);
    next.set("tab", t);
    setParams(next, { replace: true });
  };
  const meta = tab === "routing" || tab === "contacts" ? routing : null;
  return (
    <div data-testid="settings-page">
      <PageHeader title="Routing & Settings" icon={<Settings2 size={18} />} meta={meta}
        why={isAdmin || !meLoaded
          ? "Who gets which email for every site and material category, the contacts behind them, how email is delivered, who administers the app — and the audit trail of every change."
          : "Who gets which email for every site and material category, and how email is delivered. Only app admins can change these settings."} />
      <Tabs value={tab} tabs={tabs} onChange={setTab} label="Settings sections" />
      <div role="tabpanel" aria-label={tabs.find((t) => t.value === tab)?.label as string}>
        {tab === "routing" && <RoutingTab res={routing} />}
        {tab === "contacts" && <ContactsTab res={routing} />}
        {tab === "delivery" && <DeliveryTab />}
        {tab === "admins" && (isAdmin ? <AdminsTab /> : <SkeletonCard lines={5} />)}
        {tab === "audit" && <AuditTab />}
      </div>
    </div>
  );
}
