import { motion } from "framer-motion";
import {
  Bell, BookUser, Boxes, ClipboardCheck, Database, Factory, Gauge, Inbox, Layers, Mail, PackageCheck, Receipt, ShoppingCart,
  Workflow,
} from "lucide-react";
import { Link } from "react-router-dom";
import { Card } from "../../components/Card";
import FlowDiagram, { FlowEdge, FlowNode } from "../../components/FlowDiagram";
import { PageHeader } from "../../components/PageHeader";
import { WhereItRuns } from "./WhereItRuns";

const ASSESS = "hsl(var(--primary))";
const NOTIFY = "hsl(var(--db-orange))";
const LAVA = "hsl(var(--db-lava))";
const REPLENISH = "hsl(var(--success))";
const IC = { size: 15 };

// Three lanes on a 6-column grid (x = 16 + col × 198, w = 172): A assess (left → right), B notify (under the alert,
// left → right), C replenish (from the inbox back right → left), closing the loop into the inventory position.
const COL = (c: number) => 16 + c * 198;
const ROW = [24, 214, 404];
const W = 172;

const NODES: FlowNode[] = [
  // Lane A — plant floor → assessment
  { id: "floor", x: COL(0), y: ROW[0], w: W, step: 1, title: "Plant-floor movements", subtitle: "MES issue · ERP receipt · WMS count", icon: <Factory {...IC} />, accent: ASSESS },
  { id: "position", x: COL(1), y: ROW[0], w: W, step: 2, title: "Inventory positions", subtitle: "Lakebase · on hand · allocated", icon: <Database {...IC} />, accent: ASSESS },
  { id: "assess", x: COL(2), y: ROW[0], w: W, step: 3, title: "Threshold assessment", subtitle: "safety stock · reorder point · max", icon: <Gauge {...IC} />, accent: ASSESS },
  { id: "alert", x: COL(3), y: ROW[0], w: W, step: 4, title: "Alert opened", subtitle: "LOW · CRITICAL · STOCKOUT", icon: <Bell {...IC} />, accent: LAVA },
  // Lane B — notify
  { id: "routing", x: COL(2), y: ROW[1], w: W, title: "Responsibility matrix", subtitle: "site × category → who is emailed", icon: <BookUser {...IC} />, accent: NOTIFY },
  { id: "outbox", x: COL(3), y: ROW[1], w: W, step: 5, title: "Email outbox", subtitle: "Lakebase · one row per email", icon: <Mail {...IC} />, accent: NOTIFY },
  { id: "uc", x: COL(4), y: ROW[1], w: W, step: 6, title: "Unity Catalog", subtitle: "catalog over Lakebase", icon: <Layers {...IC} />, accent: NOTIFY },
  { id: "sqlalert", x: COL(5), y: ROW[1], w: W, step: 7, title: "Databricks SQL Alert", subtitle: "one-time Job run per email", icon: <Workflow {...IC} />, accent: NOTIFY },
  // Lane C — replenish
  { id: "inbox", x: COL(5), y: ROW[2], w: W, step: 8, title: "Site planner's inbox", subtitle: "email with a deep link back", icon: <Inbox {...IC} />, accent: REPLENISH },
  { id: "request", x: COL(4), y: ROW[2], w: W, step: 9, title: "Replenishment request", subtitle: "DRAFT → SUBMITTED", icon: <ShoppingCart {...IC} />, accent: REPLENISH },
  { id: "approver", x: COL(3), y: ROW[2], w: W, step: 10, title: "Approver", subtitle: "approve · reject (emailed)", icon: <ClipboardCheck {...IC} />, accent: REPLENISH },
  { id: "po", x: COL(2), y: ROW[2], w: W, step: 11, title: "ERP purchase order", subtitle: "simulated PO · ORDERED", icon: <Receipt {...IC} />, accent: REPLENISH },
  { id: "receipt", x: COL(1), y: ROW[2], w: W, step: 12, title: "Goods receipt", subtitle: "RECEIVED · on hand rises", icon: <PackageCheck {...IC} />, accent: REPLENISH },
];

const EDGES: FlowEdge[] = [
  { from: "floor", to: "position", color: ASSESS, dots: 2 },
  { from: "position", to: "assess", color: ASSESS, dots: 2 },
  { from: "assess", to: "alert", color: LAVA, dots: 2 },
  { from: "alert", to: "outbox", fromSide: "bottom", toSide: "top", color: NOTIFY, dots: 3, label: "queue email" },
  { from: "routing", to: "outbox", color: NOTIFY, dots: 2, dashed: true },
  { from: "outbox", to: "uc", color: NOTIFY, dots: 2 },
  { from: "uc", to: "sqlalert", color: NOTIFY, dots: 2 },
  { from: "sqlalert", to: "inbox", fromSide: "bottom", toSide: "top", color: REPLENISH, dots: 3, label: "real email" },
  { from: "inbox", to: "request", fromSide: "left", toSide: "right", color: REPLENISH, dots: 2 },
  { from: "request", to: "approver", fromSide: "left", toSide: "right", color: REPLENISH, dots: 2 },
  { from: "approver", to: "po", fromSide: "left", toSide: "right", color: REPLENISH, dots: 2 },
  { from: "po", to: "receipt", fromSide: "left", toSide: "right", color: REPLENISH, dots: 2 },
  { from: "receipt", to: "position", fromSide: "top", toSide: "bottom", color: REPLENISH, dots: 3, label: "recovers · alert resolves" },
];

const STEPS: { n: string; title: string; body: string; tech: string }[] = [
  { n: "1–2", title: "Every movement lands in Lakebase", body: "Goods issues from MES, goods receipts from ERP and WMS cycle counts all post to the site × material position: on hand, allocated, quarantine.",
    tech: "POST /api/movements → one Postgres transaction on the movement ledger + position" },
  { n: "3", title: "Re-assessed against its thresholds", body: "Usable stock (on hand − allocated) is compared with safety stock, the reorder point and the max level; days of cover come from 28-day average daily usage.",
    tech: "Same transaction · status LOW / CRITICAL / STOCKOUT / OK / OVERSTOCK" },
  { n: "4", title: "A breach opens one alert", body: "The first breach opens an alert for the position; a deeper breach escalates it; recovering above the reorder point resolves it.",
    tech: "One open alert per position · escalation when critical and unacknowledged" },
  { n: "Routing", title: "The right person, every time", body: "A responsibility matrix names the alert owner, the approver and the escalation contact per site, with category overrides (e.g. a dedicated API planner).",
    tech: "Category override beats the site default · editable by admins with a reason" },
  { n: "5–7", title: "Real email through Databricks SQL Alerts", body: "The email is queued in the Lakebase outbox. A one-time Databricks job run evaluates an app-owned SQL alert over the outbox view, with the recipient as its subscriber.",
    tech: "Lakebase → Unity Catalog catalog → SQL warehouse → SQL Alert → Jobs run" },
  { n: "Simulated", title: "Simulated when it should be", body: "Recipients who are not workspace users, delivery switched off, or the hourly rate limit: the email is recorded in the outbox as SIMULATED with the reason. Redirect mode sends everything to one demo inbox.",
    tech: "Outbox status PENDING → DISPATCHING → SENT | SIMULATED | FAILED" },
  { n: "8–9", title: "From the inbox to a request", body: "The email's link opens the pre-filled Raise replenishment form. Positions set to auto-submit or suggest create the request for you.",
    tech: "Modes AUTO_SUBMIT · SUGGEST · NOTIFY_ONLY · one open request per position" },
  { n: "10–12", title: "Approve, order, receive", body: "The site approver approves (a simulated ERP purchase order is issued) or rejects. The goods receipt raises on hand, the position recovers and the alert resolves.",
    tech: "DRAFT → SUBMITTED → ORDERED → RECEIVED · optimistic versions (409 on conflict)" },
];

export default function HowItWorks() {
  return (
    <div className="space-y-5" data-testid="how-it-works">
      <PageHeader title="How It Works" icon={<Boxes size={18} />} eyebrow="On-hand Inventory Tracker"
        why="Assess on-hand inventory at every manufacturing site, email the responsible person the moment a position drops below its threshold, and take the replenishment request from draft to goods receipt — all on one Lakebase store."
        actions={<Link to="/simulate" className="rounded-lg bg-db-lava px-3.5 py-2 text-ui-sm font-semibold text-white shadow-[0_0_22px_hsl(var(--db-lava)/0.3)] hover:bg-db-lava/90">Try it in the simulator</Link>} />
      <Card bodyClassName="!p-3" testId="flow-card">
        <div className="mb-2 flex flex-wrap gap-3 px-1 text-ui-2xs font-semibold uppercase tracking-wide">
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-primary" /> A · Assess</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-db-orange" /> B · Notify</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-success" /> C · Replenish</span>
        </div>
        <FlowDiagram nodes={NODES} edges={EDGES} width={1196} height={530} />
      </Card>
      <ol className="grid gap-3 md:grid-cols-2 xl:grid-cols-4" data-testid="steps-legend">
        {STEPS.map((s, i) => (
          <motion.li key={s.n} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut", delay: 0.05 * i }}
            className="glass rounded-xl p-4" data-testid="step-card">
            <div className="font-mono text-ui-xs font-semibold text-primary">{s.n}</div>
            <div className="mt-0.5 text-ui-md font-bold leading-snug">{s.title}</div>
            <p className="mt-1 text-ui-xs leading-relaxed text-muted-foreground">{s.body}</p>
            <p className="mt-2 rounded-md bg-muted/70 px-2 py-1 font-mono text-ui-2xs leading-relaxed text-foreground/85">{s.tech}</p>
          </motion.li>
        ))}
      </ol>
      <WhereItRuns />
    </div>
  );
}
