// On-hand Inventory Tracker adapter: GET /api/data-model payload (the er-data-model payload shape) → ErModel. Tolerant by design: the
// full payload carries domains, relationships, primary keys and the architecture; an older or partial payload still
// produces a model, with the missing parts derived client-side (and flagged in `derived` so the UI can say so).
// Never throws.
//
// This app has no Unity Catalog medallion tables — every table lives in Lakebase (schema `oit`) and is exposed
// read-only through a UC catalog. A Lakebase-only payload is therefore split into operational lanes (reference data
// → inventory state → alerts & replenishment → control & audit) instead of one Lakebase lane under empty bronze /
// silver / gold lanes. Payloads that do carry Unity Catalog layers keep the medallion lanes.
import { MEDALLION_LANES, fallbackLane } from "./config";
import type {
  ErArchEdge, ErArchNode, ErColumn, ErDomain, ErEnd, ErFact, ErLane, ErModel, ErRelationship, ErTable,
} from "./types";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : d);
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/** Lanes for a Lakebase-only payload (this app). Every lane is Lakebase, exposed read-only through Unity Catalog. */
export const LAKEBASE_LANES: ErLane[] = [
  { id: "lb_reference", title: "Reference data", tag: "master data", hue: 214, sat: 30, products: ["lakebase", "unity-catalog"],
    meaning: "Sites, materials, suppliers and the people the emails are routed to", storage: "Lakebase Postgres" },
  { id: "lb_inventory", title: "Inventory state", tag: "operational", hue: 187, sat: 70, products: ["lakebase", "unity-catalog"],
    meaning: "Site × material positions, their thresholds and the movement ledger", storage: "Lakebase Postgres" },
  { id: "lb_workflow", title: "Alerts & replenishment", tag: "workflow", hue: 22, sat: 80, products: ["lakebase", "unity-catalog"],
    meaning: "Threshold alerts, replenishment requests and the email outbox the SQL alerts read", storage: "Lakebase Postgres" },
  { id: "lb_control", title: "Control & audit", tag: "governance", hue: 262, sat: 40, products: ["lakebase"],
    meaning: "App settings, admins, the activity feed and the audit trail of every change", storage: "Lakebase Postgres" },
];

/** Table → lane for this app's Lakebase schema (a table may also carry its own `lane` / `layer`). */
export const LAKEBASE_LANE_OF: Record<string, string> = {
  site: "lb_reference", material: "lb_reference", supplier: "lb_reference", contact: "lb_reference", site_responsibility: "lb_reference",
  inventory_position: "lb_inventory", inventory_threshold: "lb_inventory", inventory_movement: "lb_inventory",
  inventory_alert: "lb_workflow", replenishment_request: "lb_workflow", notification: "lb_workflow",
  app_setting: "lb_control", audit_event: "lb_control", app_admin: "lb_control", activity_event: "lb_control",
};

/** Plain-language names for this app's tables where the table name alone reads badly (everything else is humanized). */
export const TABLE_LABELS: Record<string, string> = {
  site: "Manufacturing site",
  material: "Material master",
  supplier: "Supplier",
  contact: "Contact (email recipient)",
  site_responsibility: "Responsibility matrix",
  inventory_position: "Inventory position (site × material)",
  inventory_threshold: "Thresholds (safety · reorder · max)",
  inventory_movement: "Stock movement ledger",
  inventory_alert: "Threshold alert",
  replenishment_request: "Replenishment request",
  notification: "Email outbox",
  activity_event: "Activity feed",
  audit_event: "Audit event",
  app_setting: "App settings",
  app_admin: "App admins",
};

export function humanize(name: string): string {
  const s = name.replace(/^(raw|dim|fact)_/, "").replace(/_/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : name;
}

const KNOWN_LANES = [...MEDALLION_LANES.filter((l) => l.id !== "lakebase"), ...LAKEBASE_LANES, ...MEDALLION_LANES.filter((l) => l.id === "lakebase")];
const LANE_ORDER = KNOWN_LANES.map((l) => l.id);
const isLakebaseLane = (id: string) => id === "lakebase" || LAKEBASE_LANES.some((l) => l.id === id);

/** Lane of a Lakebase table in a Lakebase-only payload: its own lane / layer when it names one, else the table map. */
function lakebaseLaneOf(name: string, o: Obj): string {
  for (const v of [str(o.lane), str(o.layer)]) if (v && LAKEBASE_LANES.some((l) => l.id === v)) return v;
  return LAKEBASE_LANE_OF[name] ?? "lakebase";
}

export function laneOf(schema: string, layer?: string): string {
  const l = `${layer || ""} ${schema}`.toLowerCase();
  if (/lakebase/.test(l)) return "lakebase";
  for (const id of ["bronze", "silver", "gold"]) if (l.includes(id)) return id;
  if (/(^|\s)ml/.test(l) || l.includes("explainab")) return "ml";
  return (layer || schema.split("_")[0] || "other").toLowerCase();
}

const firstSentence = (s: string) => {
  const m = /^(.+?[.;])(\s|$)/.exec(s.trim());
  return (m ? m[1] : s).trim();
};

/** `*_id` leading column → key (the same rule as the backend's infer_primary_key). */
export function inferPrimaryKey(columns: { name: string }[]): string[] {
  const c = columns[0]?.name ?? "";
  return /^[a-z0-9_]*_id$/.test(c) ? [c] : [];
}

/** "schema.table.col" | "schema.table.(a,b)" | "table.col" → end (table resolved against the known ids). */
export function parseEnd(s: string, known?: Set<string>): ErEnd {
  const raw = String(s ?? "").trim();
  let table: string;
  let columns: string[];
  const m = /^(.+)\.\(([^)]*)\)$/.exec(raw);
  if (m) {
    table = m[1];
    columns = m[2].split(",").map((c) => c.trim()).filter(Boolean);
  } else {
    const i = raw.lastIndexOf(".");
    table = i > 0 ? raw.slice(0, i) : raw;
    columns = i > 0 ? [raw.slice(i + 1)] : [];
  }
  if (known && !known.has(table)) {
    const hit = [...known].filter((k) => k.endsWith(`.${table}`));
    if (hit.length === 1) table = hit[0];
  }
  return { table, columns };
}

interface RawTable { o: Obj; schema: string; layer: string; store: "uc" | "lakebase" }

function collectTables(p: Obj): { raw: RawTable[]; schemaComment: Map<string, string>; schemaFull: Map<string, string>; lbSchema: string; lbTier: string } {
  const raw: RawTable[] = [];
  const schemaComment = new Map<string, string>();
  const schemaFull = new Map<string, string>();
  const schemas = p.schemas;
  let nested = false;
  if (Array.isArray(schemas)) {
    for (const s of schemas) {
      const so = obj(s);
      const name = str(so.name) || str(so.schema) || str(so.layer);
      if (!name) continue;
      if (str(so.comment)) schemaComment.set(name, str(so.comment));
      if (str(so.full_name)) schemaFull.set(name, str(so.full_name));
      if (Array.isArray(so.tables)) {
        nested = true;
        for (const t of so.tables) raw.push({ o: obj(t), schema: name, layer: str(so.layer) || str(obj(t).layer), store: "uc" });
      }
    }
  } else if (schemas && typeof schemas === "object") {
    for (const [k, v] of Object.entries(schemas as Obj)) schemaComment.set(k, typeof v === "string" ? v : str(obj(v).comment));
  }
  if (!nested) {
    const flat: [string | undefined, unknown][] = Array.isArray(p.tables) ? p.tables.map((t) => [undefined, t])
      : Object.entries(obj(p.tables));
    for (const [key, t] of flat) {
      const o = obj(t);
      const id = str(o.table) || key || "";
      const schema = str(o.schema) || (id.includes(".") ? id.split(".").slice(-2, -1)[0] : "");
      if (!schema) continue;
      raw.push({ o: key && !str(o.table) ? { ...o, table: key } : o, schema, layer: str(o.layer), store: "uc" });
    }
  }
  const lb = p.lakebase;
  const lbo = obj(lb);
  const lbSchema = Array.isArray(lb) ? "oit" : str(lbo.schema, "oit");
  for (const t of Array.isArray(lb) ? lb : arr(lbo.tables)) raw.push({ o: obj(t), schema: lbSchema, layer: "lakebase", store: "lakebase" });
  return { raw, schemaComment, schemaFull, lbSchema, lbTier: str(lbo.tier) };
}

function toTable(r: RawTable, derivedPk: { v: boolean }, lakebaseOnly: boolean): ErTable | null {
  const o = r.o;
  const full = str(o.full_name);
  const tableField = str(o.table);
  let name = str(o.name) || (tableField.includes(".") ? tableField.split(".").pop()! : tableField) || (full ? full.split(".").pop()! : "");
  if (name.includes(".")) name = name.split(".").pop()!;
  if (!name) return null;
  const id = r.store === "uc" && tableField.includes(".") ? tableField : `${r.schema}.${name}`;
  const columns: ErColumn[] = arr(o.columns).map((c) => {
    const co = obj(c);
    return { name: str(co.name) || str(co.column), type: str(co.type) || str(co.data_type) || "?", comment: str(co.comment),
      pk: co.primary_key === true, nullable: typeof co.nullable === "boolean" ? co.nullable : null };
  }).filter((c) => c.name);
  let pk = arr(o.primary_key).map(String).filter((c) => columns.some((x) => x.name === c));
  let pkSource: ErTable["pkSource"] = null;
  if (pk.length) pkSource = o.primary_key_source === "declared" || o.primary_key_source === "inferred" ? o.primary_key_source : "api";
  else if (columns.some((c) => c.pk)) { pk = columns.filter((c) => c.pk).map((c) => c.name); pkSource = "api"; }
  else { pk = inferPrimaryKey(columns); pkSource = pk.length ? "derived" : null; if (pk.length) derivedPk.v = true; }
  for (const c of columns) c.pk = pk.includes(c.name);
  return {
    id, name, label: TABLE_LABELS[name] ?? humanize(name), schema: r.schema, fullName: full || id,
    lane: r.store === "lakebase" ? (lakebaseOnly ? lakebaseLaneOf(name, o) : "lakebase") : laneOf(r.schema, r.layer), domain: str(o.domain), store: r.store,
    comment: str(o.comment), rowCount: num(o.row_count) ?? num(o.rows), primaryKey: pk, pkSource,
    producer: str(o.producer) || null, columns,
  };
}

/**
 * FKs by key names (fallback only): a `*_id` column points at the table that owns that key. When several tables lead
 * with the same `*_id`, the owner is the one named after it (`customer_id` → `dim_customer`), else the single `dim_`.
 */
function deriveRelationships(tables: ErTable[]): ErRelationship[] {
  const owners = new Map<string, ErTable[]>();
  for (const t of tables) if (t.primaryKey.length === 1) owners.set(t.primaryKey[0], [...(owners.get(t.primaryKey[0]) ?? []), t]);
  const canonical = (col: string): ErTable | undefined => {
    const list = owners.get(col) ?? [];
    if (list.length <= 1) return list[0];
    const stem = col.replace(/_id$/, "");
    const named = list.find((o) => o.name.replace(/^(dim|fact|raw)_/, "") === stem);
    if (named) return named;
    const dims = list.filter((o) => o.name.startsWith("dim_"));
    return dims.length === 1 ? dims[0] : undefined;
  };
  const out: ErRelationship[] = [];
  for (const t of tables) {
    for (const c of t.columns) {
      if (!/_id$/.test(c.name)) continue;
      const owner = canonical(c.name);
      if (!owner || owner.id === t.id) continue;
      out.push({ id: `drel-${out.length + 1}`, from: { table: t.id, columns: [c.name] }, to: { table: owner.id, columns: [c.name] },
        label: c.name, kind: "derived" });
    }
  }
  return out;
}

function deriveArchitecture(tables: ErTable[], lanes: ErLane[]): { nodes: ErArchNode[]; edges: ErArchEdge[] } {
  const uc = lanes.filter((l) => l.id !== "lakebase");
  const count = (id: string) => tables.filter((t) => t.lane === id);
  const node = (l: ErLane, col: number, row: number, kind: ErArchNode["kind"]): ErArchNode => {
    const ts = count(l.id);
    const rows = ts.every((t) => t.rowCount !== null) ? ts.reduce((n, t) => n + (t.rowCount ?? 0), 0) : null;
    return { id: l.id, label: l.title, sub: l.tag, kind, zone: "inside", col, row, lane: l.id, products: l.products, logo: null,
      mono: l.title.slice(0, 2), summary: l.meaning, facts: [{ label: "Tables", value: String(ts.length) }], items: [],
      tables: ts.length, rows, targets: [] };
  };
  const nodes = uc.map((l, i) => node(l, i + 1, 0, "layer"));
  const lb = lanes.find((l) => l.id === "lakebase");
  const edges: ErArchEdge[] = uc.slice(1).map((l, i) => ({ id: `darch-${uc[i].id}-${l.id}`, from: uc[i].id, to: l.id, label: "feeds", kind: "flow" }));
  if (lb) {
    const anchor = uc.find((l) => l.id === "gold") ?? uc[uc.length - 1];
    nodes.push(node(lb, anchor ? uc.indexOf(anchor) + 1 : 1, 1, "store"));
    if (anchor) edges.push({ id: `darch-lakebase-${anchor.id}`, from: "lakebase", to: anchor.id, label: "operational state", kind: "publish" });
  }
  return { nodes, edges };
}

/** Lakebase-only fallback: one store node per lane, chained in lane order, plus the app that writes them. */
function deriveLakebaseArchitecture(tables: ErTable[], lanes: ErLane[]): { nodes: ErArchNode[]; edges: ErArchEdge[] } {
  const nodes: ErArchNode[] = lanes.map((l, i) => {
    const ts = tables.filter((t) => t.lane === l.id);
    const rows = ts.every((t) => t.rowCount !== null) ? ts.reduce((n, t) => n + (t.rowCount ?? 0), 0) : null;
    return { id: l.id, label: l.title, sub: l.tag, kind: "store", zone: "inside", col: i + 2, row: 0, lane: l.id, products: l.products, logo: null,
      mono: l.title.slice(0, 2), summary: l.meaning, facts: [{ label: "Tables", value: String(ts.length) }], items: [], tables: ts.length, rows, targets: [] };
  });
  nodes.unshift({ id: "app", label: "The app", sub: "Databricks Apps", kind: "service", zone: "inside", col: 1, row: 0, lane: null, products: ["databricks-apps"],
    logo: null, mono: "AP", summary: "Reads and writes the Lakebase tables", facts: [], items: [], tables: null, rows: null, targets: [] });
  const edges: ErArchEdge[] = lanes.length ? [{ id: `darch-app-${lanes[0].id}`, from: "app", to: lanes[0].id, label: "reads · writes", kind: "flow" }] : [];
  lanes.slice(1).forEach((l, i) => edges.push({ id: `darch-${lanes[i].id}-${l.id}`, from: lanes[i].id, to: l.id, label: "", kind: "flow" }));
  return { nodes, edges };
}

/** Normalise the /api/data-model payload (envelope `data`, or the envelope itself) into the generic ErModel. */
export function toErModel(payload: unknown): ErModel {
  let p = obj(payload);
  if (!("schemas" in p) && !("tables" in p) && "data" in p) p = obj(p.data);
  const { raw, schemaComment, schemaFull, lbSchema, lbTier } = collectTables(p);
  const lakebaseOnly = raw.length > 0 && raw.every((r) => r.store === "lakebase");
  const derivedPk = { v: false };
  const seen = new Set<string>();
  const tables: ErTable[] = [];
  for (const r of raw) {
    const t = toTable(r, derivedPk, lakebaseOnly);
    if (t && !seen.has(t.id)) { seen.add(t.id); tables.push(t); }
  }
  const known = new Set(tables.map((t) => t.id));
  const byId = new Map(tables.map((t) => [t.id, t]));

  // lanes (in medallion order, then anything unknown)
  const laneIds = [...new Set(tables.map((t) => t.lane))].sort((a, b) => {
    const ia = LANE_ORDER.indexOf(a), ib = LANE_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  const lanes: ErLane[] = laneIds.map((id) => {
    const base = KNOWN_LANES.find((l) => l.id === id) ?? fallbackLane(id);
    const schema = tables.find((t) => t.lane === id)?.schema ?? "";
    const comment = isLakebaseLane(id) && id !== "lakebase" ? undefined : schemaComment.get(schema);
    const storage = isLakebaseLane(id) ? `Lakebase · ${lbSchema}${lbTier ? ` (${lbTier})` : ""}` : schemaFull.get(schema) || schema || base.storage;
    return { ...base, meaning: comment ? firstSentence(comment) : base.meaning, storage };
  });

  // domains: declared by the payload, else derived one per layer
  let derivedDomains = false;
  let domains: ErDomain[] = [];
  const placed = new Set<string>();
  for (const d of arr(p.domains)) {
    const o = obj(d);
    const id = str(o.id) || str(o.name);
    if (!id || domains.some((x) => x.id === id)) continue;
    const ts = arr(o.tables).map(String).filter((t) => known.has(t) && !placed.has(t));
    ts.forEach((t) => placed.add(t));
    domains.push({ id, name: str(o.name) || id, summary: str(o.summary) || str(o.comment), tables: ts });
  }
  // tables the payload did not place: their own `domain` field if it names a domain, else a per-layer domain
  for (const t of tables) {
    if (placed.has(t.id)) continue;
    let d = domains.find((x) => x.id === t.domain);
    if (!d) {
      derivedDomains = true;
      const lane = lanes.find((l) => l.id === t.lane)!;
      const id = `layer:${t.lane}`;
      d = domains.find((x) => x.id === id);
      if (!d) {
        d = { id, name: t.lane === "lakebase" ? `Lakebase · ${lbSchema}` : `${lane.title} · ${t.schema}`, summary: lane.meaning, tables: [] };
        domains.push(d);
      }
    }
    d.tables.push(t.id);
    placed.add(t.id);
  }
  domains = domains.filter((d) => d.tables.length > 0);
  for (const d of domains) for (const t of d.tables) byId.get(t)!.domain = d.id;

  // relationships: declared, else derived by key names
  const cols = new Map(tables.map((t) => [t.id, new Set(t.columns.map((c) => c.name))]));
  const okEnd = (e: ErEnd) => known.has(e.table) && e.columns.length > 0 && e.columns.every((c) => cols.get(e.table)!.has(c));
  let relationships: ErRelationship[] = arr(p.relationships).map((x, i): ErRelationship | null => {
    if (Array.isArray(x)) {
      const [f, t, label] = x.map((v) => str(v));
      return { id: `rel-${i + 1}`, from: parseEnd(f, known), to: parseEnd(t, known), label, kind: "" };
    }
    const o = obj(x);
    const from = str(o.from_table) ? { table: str(o.from_table), columns: arr(o.from_columns).map(String) } : parseEnd(str(o.from), known);
    const to = str(o.to_table) ? { table: str(o.to_table), columns: arr(o.to_columns).map(String) } : parseEnd(str(o.to), known);
    return { id: str(o.id) || `rel-${i + 1}`, from, to, label: str(o.label), kind: str(o.kind) };
  }).filter((r): r is ErRelationship => !!r && okEnd(r.from) && okEnd(r.to));
  const derivedRels = !Array.isArray(p.relationships);
  if (derivedRels) relationships = deriveRelationships(tables);

  // architecture: declared, else one node per layer
  const a = obj(p.architecture);
  let nodes: ErArchNode[] = arr(a.nodes).map((n, i): ErArchNode | null => {
    const o = obj(n);
    const id = str(o.id);
    if (!id) return null;
    const kind = (["external", "layer", "store", "service", "consumer"].includes(str(o.kind)) ? str(o.kind) : "service") as ErArchNode["kind"];
    const zone = str(o.zone) === "outside" || kind === "external" ? "outside" : "inside";
    const label = str(o.label) || id;
    const facts: ErFact[] = arr(o.facts).map((f) => ({ label: str(obj(f).label), value: str(obj(f).value) })).filter((f) => f.label && f.value);
    const lane = str(o.lane);
    return {
      id, label, sub: str(o.vendor) || str(o.sub) || str(o.schema), kind, zone,
      col: num(o.col) ?? (zone === "outside" ? 0 : i + 1), row: num(o.row) ?? 0,
      // a Lakebase-only payload may draw Lakebase as one node (lane "lakebase"): it drills into every Lakebase lane
      lane: lane && (laneIds.includes(lane) || (lakebaseOnly && lane === "lakebase")) ? lane : null,
      products: arr(o.products).map(String), logo: str(o.logo) || null,
      mono: str(o.mono) || label.replace(/[^A-Za-z ]/g, "").split(/\s+/).map((w) => w[0] ?? "").join("").slice(0, 2).toUpperCase(),
      summary: str(o.summary), facts, items: arr(o.items).map((v) => str(v)).filter(Boolean),
      tables: num(o.tables), rows: num(o.rows), targets: arr(o.targets).map(String).filter((t) => known.has(t)),
    };
  }).filter((n): n is ErArchNode => !!n);
  const nodeIds = new Set(nodes.map((n) => n.id));
  let edges: ErArchEdge[] = arr(a.edges).map((e, i) => {
    const o = obj(e);
    return { id: str(o.id) || `arch-${i + 1}`, from: str(o.from), to: str(o.to), label: str(o.label), kind: str(o.kind) || "flow" };
  }).filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to) && e.from !== e.to);
  const derivedArch = nodes.length === 0;
  if (derivedArch) ({ nodes, edges } = lakebaseOnly ? deriveLakebaseArchitecture(tables, lanes) : deriveArchitecture(tables, lanes));

  const note = str(a.note) || str(a.boundary_note) || str(p.boundary_note);
  const foot = str(a.footnote) || str(p.footnote);
  return {
    title: str(a.title) || "Data model — architecture to columns",
    boundary: str(a.boundary) || "Databricks",
    boundaryNote: note || (lakebaseOnly ? "Lakebase is the operational store · Unity Catalog exposes it read-only"
      : "Unity Catalog governs every layer · the app writes only its own state"),
    tables, domains, relationships, lanes, architecture: { nodes, edges },
    derived: { domains: derivedDomains, relationships: derivedRels, architecture: derivedArch, primaryKeys: derivedPk.v },
    footnote: foot || (lakebaseOnly ? "Synthetic, fictional manufacturing network · relationships are the declared Lakebase keys"
      : "Synthetic, fictional data · logical foreign keys are documented, not enforced"),
    ...(lakebaseOnly ? { legendProducts: ["lakebase", "unity-catalog", "databricks-sql", "lakeflow-jobs", "databricks-apps"] } : {}),
  };
}
