import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/oit-data-model.json";
import { humanize, inferPrimaryKey, LAKEBASE_LANES, parseEnd, toErModel } from "./adapter";

type Obj = Record<string, unknown>;

/** This app's GET /api/data-model without the additive ER fields (what an older or partial backend returns). */
function v1Payload(): unknown {
  const d = JSON.parse(JSON.stringify(fixture)) as Obj;
  delete d.domains;
  delete d.relationships;
  delete d.architecture;
  for (const t of (d.lakebase as { tables: Obj[] }).tables) { delete t.domain; delete t.primary_key; delete t.primary_key_source; }
  return d;
}

/** A neutral, hand-written payload with Unity Catalog layers and one Lakebase table (no declared ER fields). */
const MINIMAL = {
  catalog: "demo",
  schemas: [
    { name: "sales", layer: "gold", comment: "Curated sales facts; one row per order.", tables: [
      { name: "orders", row_count: 120, columns: [{ name: "order_id", type: "STRING", comment: "Order" }, { name: "customer_id", type: "STRING" }, { name: "amount", type: "DOUBLE" }] },
      { name: "customers", row_count: 40, columns: [{ name: "customer_id", type: "STRING" }, { name: "region", type: "STRING" }] },
    ] },
    { name: "ops", layer: "bronze", comment: "Raw operational events.", tables: [
      { name: "raw_events", row_count: 900, columns: [{ name: "event_time", type: "TIMESTAMP" }, { name: "order_id", type: "STRING" }] },
    ] },
  ],
  lakebase: { schema: "app_state", tables: [{ name: "order_review", row_count: 6, primary_key: ["order_id", "reviewer"],
    columns: [{ name: "order_id", type: "TEXT", nullable: false }, { name: "reviewer", type: "TEXT", nullable: false }, { name: "verdict", type: "TEXT", nullable: true }] }] },
};

describe("toErModel — this app's full payload", () => {
  const m = toErModel(fixture);
  const lb = fixture.lakebase.tables;

  it("reads every Lakebase table into the operational lanes with declared keys and plain names", () => {
    expect(m.tables).toHaveLength(lb.length);
    expect(m.tables).toHaveLength(15);
    expect(m.tables.filter((t) => t.store === "lakebase")).toHaveLength(fixture.totals.lakebase_tables);
    expect(m.tables.every((t) => t.schema === "oit" && t.id === `oit.${t.name}`)).toBe(true);
    expect(m.lanes.map((l) => l.id)).toEqual(LAKEBASE_LANES.map((l) => l.id));
    expect(m.lanes.every((l) => l.storage === "Lakebase · oit (lakebase)")).toBe(true);
    const pos = m.tables.find((t) => t.id === "oit.inventory_position")!;
    expect(pos).toMatchObject({ name: "inventory_position", label: "Inventory position (site × material)", lane: "lb_inventory", store: "lakebase",
      domain: "inventory", primaryKey: ["site_id", "material_id"], pkSource: "declared" });
    expect(pos.columns.filter((c) => c.pk).map((c) => c.name)).toEqual(["site_id", "material_id"]);
    expect(pos.rowCount).toBe(lb.find((t) => t.name === "inventory_position")!.row_count);
    const sr = m.tables.find((t) => t.id === "oit.site_responsibility")!;
    expect(sr.primaryKey).toEqual(["site_id", "category", "responsibility"]);
    const thr = m.tables.find((t) => t.id === "oit.inventory_threshold")!;
    expect(thr.columns.find((c) => c.name === "updated_by")!.nullable).toBe(true);
    expect(thr.columns.find((c) => c.name === "reorder_point")).toMatchObject({ type: "DOUBLE", nullable: false, pk: false });
    expect(m.tables.find((t) => t.name === "activity_event")!.lane).toBe("lb_control");
    expect(m.tables.find((t) => t.name === "app_setting")!.label).toBe("App settings");
  });

  it("takes the declared domains, relationships (composite ends included) and architecture as-is", () => {
    expect(m.derived).toEqual({ domains: false, relationships: false, architecture: false, primaryKeys: false });
    expect(m.domains.map((d) => d.id)).toEqual(fixture.domains.map((d) => d.id));
    expect(m.domains.map((d) => d.id)).toEqual(["network", "inventory", "alerts", "replenishment", "routing", "governance"]);
    const placed = m.domains.flatMap((d) => d.tables);
    expect(placed).toHaveLength(15);
    expect(new Set(placed).size).toBe(15);
    expect([...placed].sort()).toEqual(m.tables.map((t) => t.id).sort());
    for (const d of m.domains) for (const id of d.tables) expect(m.tables.find((t) => t.id === id)!.domain).toBe(d.id);

    expect(m.relationships).toHaveLength(fixture.relationships.length);
    expect(m.relationships).toHaveLength(16);
    const thr = m.relationships.find((r) => r.from.table === "oit.inventory_threshold")!;
    expect(thr).toMatchObject({ from: { columns: ["site_id", "material_id"] }, to: { table: "oit.inventory_position", columns: ["site_id", "material_id"] }, label: "thresholds of" });
    expect(m.relationships.filter((r) => r.from.columns.length === 2).map((r) => r.from.table)).toEqual(
      ["oit.inventory_threshold", "oit.inventory_movement", "oit.inventory_alert", "oit.replenishment_request"]);
    expect(m.relationships.find((r) => r.id === "rel-09")).toMatchObject({ from: { table: "oit.inventory_alert", columns: ["request_id"] }, to: { table: "oit.replenishment_request" } });

    expect(m.architecture.nodes.filter((n) => n.zone === "outside").map((n) => n.id)).toEqual(["erp", "mes", "wms", "inbox"]);
    expect(m.architecture.nodes.filter((n) => n.zone === "inside").map((n) => n.id)).toEqual(["lakebase", "uc", "alerts", "app"]);
    expect(m.architecture.edges).toHaveLength(fixture.architecture.edges.length);
    const erp = m.architecture.nodes.find((n) => n.id === "erp")!;
    expect(erp).toMatchObject({ zone: "outside", col: 0, mono: "ERP", kind: "external" });
    expect(erp.targets).toEqual(["oit.material", "oit.supplier", "oit.replenishment_request"]);
    expect(m.architecture.nodes.find((n) => n.id === "inbox")!.mono).toBe("@");
    // one Lakebase node over the split lanes keeps lane "lakebase" (it drills into every domain)
    expect(m.architecture.nodes.find((n) => n.id === "lakebase")!.lane).toBe("lakebase");
    expect(m.title).toBe(fixture.architecture.title);
    expect(m.boundaryNote).toMatch(/Lakebase is the operational store/);
    expect(m.legendProducts).toEqual(["lakebase", "unity-catalog", "databricks-sql", "lakeflow-jobs", "databricks-apps"]);
  });
});

describe("toErModel — degraded payloads never crash", () => {
  it("v1 payload (no domains / relationships / architecture / keys): derives them and says so", () => {
    const m = toErModel(v1Payload());
    expect(m.tables).toHaveLength(15);
    expect(m.derived).toEqual({ domains: true, relationships: true, architecture: true, primaryKeys: true });
    expect(m.domains.map((d) => d.id)).toEqual(["layer:lb_reference", "layer:lb_inventory", "layer:lb_workflow", "layer:lb_control"]);
    expect(m.domains.flatMap((d) => d.tables).sort()).toEqual(m.tables.map((t) => t.id).sort());
    // keys inferred from the leading *_id column; tables without one have no key
    expect(m.tables.find((t) => t.name === "material")!).toMatchObject({ primaryKey: ["material_id"], pkSource: "derived" });
    expect(m.tables.find((t) => t.name === "app_setting")!.primaryKey).toEqual([]);
    // FKs by key names: a *_id column that is another table's single-column key
    const rel = (from: string, to: string) => m.relationships.some((r) => r.from.table === from && r.to.table === to);
    expect(rel("oit.replenishment_request", "oit.supplier")).toBe(true);
    expect(rel("oit.notification", "oit.inventory_alert")).toBe(true);
    expect(m.relationships.every((r) => r.kind === "derived")).toBe(true);
    // a Lakebase-only payload derives a Lakebase architecture: the app plus one node per lane
    expect(m.architecture.nodes.map((n) => n.id)).toEqual(["app", ...LAKEBASE_LANES.map((l) => l.id)]);
    expect(m.architecture.edges[0]).toMatchObject({ from: "app", to: "lb_reference" });
  });

  it("minimal payload with Unity Catalog layers: medallion lanes, derived domains, inferred keys and the derived FKs", () => {
    const m = toErModel(MINIMAL);
    expect(m.tables.map((t) => t.id)).toEqual(["sales.orders", "sales.customers", "ops.raw_events", "app_state.order_review"]);
    expect(m.lanes.map((l) => l.id)).toEqual(["bronze", "gold", "lakebase"]);
    expect(m.lanes.find((l) => l.id === "gold")!.meaning).toBe("Curated sales facts;");
    expect(m.tables.find((t) => t.name === "orders")!.primaryKey).toEqual(["order_id"]);
    expect(m.tables.find((t) => t.name === "raw_events")!.primaryKey).toEqual([]);
    expect(m.tables.find((t) => t.name === "order_review")!).toMatchObject({ primaryKey: ["order_id", "reviewer"], pkSource: "api", lane: "lakebase" });
    expect(m.relationships.map((r) => `${r.from.table}.${r.from.columns} → ${r.to.table}`)).toEqual([
      "sales.orders.customer_id → sales.customers", "ops.raw_events.order_id → sales.orders", "app_state.order_review.order_id → sales.orders"]);
    expect(m.domains.map((d) => d.name)).toEqual(["Gold · sales", "Bronze · ops", "Lakebase · app_state"]);
    expect(m.architecture.nodes.map((n) => n.id)).toEqual(["bronze", "gold", "lakebase"]);
    expect(m.legendProducts).toBeUndefined();
  });

  it("garbage, envelopes and the flat spec shape", () => {
    for (const bad of [null, undefined, "x", 42, [], { schemas: 5 }, { lakebase: "nope" }]) {
      const m = toErModel(bad);
      expect(m.tables).toEqual([]);
      expect(m.domains).toEqual([]);
    }
    expect(toErModel({ data: MINIMAL, source: "synthetic" }).tables).toHaveLength(4);
    const flat = toErModel({ schemas: { silver_crm: "Conformed customers." }, tables: { "silver_crm.dim_customer": { comment: "Customers", columns: [{ name: "customer_id", type: "STRING" }] } } });
    expect(flat.tables[0]).toMatchObject({ id: "silver_crm.dim_customer", lane: "silver", primaryKey: ["customer_id"], label: "Customer" });
    // a Lakebase table list with no schema defaults to this app's schema
    expect(toErModel({ lakebase: [{ name: "site", columns: [{ name: "site_id", type: "TEXT" }] }] }).tables[0].id).toBe("oit.site");
    // relationships naming unknown tables or columns are dropped, not drawn
    const r = toErModel({ ...MINIMAL, relationships: [{ from: "sales.orders.nope", to: "sales.customers.customer_id", label: "x" },
      ["sales.orders.customer_id", "missing.table.id", "y"], { from_table: "sales.orders", from_columns: ["customer_id"], to_table: "sales.customers", to_columns: ["customer_id"], label: "ok" }] });
    expect(r.relationships.map((x) => x.label)).toEqual(["ok"]);
    expect(r.derived.relationships).toBe(false);
    // the same against this app's payload: an unresolvable composite end is dropped, the rest stay
    const oit = JSON.parse(JSON.stringify(fixture)) as Obj;
    (oit.relationships as Obj[]).push({ from: "oit.inventory_threshold.(site_id,nope)", to: "oit.inventory_position.(site_id,material_id)", label: "bad" });
    expect(toErModel(oit).relationships).toHaveLength(16);
  });

  it("missing fields: tables without columns, domains naming unknown tables, nodes without ids", () => {
    const m = toErModel({
      lakebase: { schema: "ops", tables: [{ name: "tickets", columns: [{ name: "ticket_id", type: "TEXT" }, { name: "customer_id", type: "TEXT" }] }, { name: "notes" }, { columns: [] }] },
      domains: [{ id: "support", name: "Support", tables: ["ops.tickets", "ops.missing"] }],
      architecture: { nodes: [{ label: "no id" }, { id: "svc", kind: "nonsense" }], edges: [{ from: "svc", to: "ghost" }] },
    });
    expect(m.tables.map((t) => t.id)).toEqual(["ops.tickets", "ops.notes"]);
    expect(m.tables.find((t) => t.name === "notes")!).toMatchObject({ columns: [], primaryKey: [], pkSource: null });
    expect(m.domains.find((d) => d.id === "support")!.tables).toEqual(["ops.tickets"]);
    expect(m.domains.flatMap((d) => d.tables).sort()).toEqual(["ops.notes", "ops.tickets"]);
    expect(m.derived.domains).toBe(true);
    expect(m.architecture.nodes.map((n) => [n.id, n.kind])).toEqual([["svc", "service"]]);
    expect(m.architecture.edges).toEqual([]);
  });
});

describe("adapter helpers", () => {
  it("parses ends (composite, spaced, short), infers keys and humanizes names", () => {
    expect(parseEnd("oit.inventory_threshold.(site_id,material_id)")).toEqual({ table: "oit.inventory_threshold", columns: ["site_id", "material_id"] });
    expect(parseEnd("oit.site_responsibility.(site_id, category, responsibility)")).toEqual({ table: "oit.site_responsibility", columns: ["site_id", "category", "responsibility"] });
    expect(parseEnd("oit.material.default_supplier_id")).toEqual({ table: "oit.material", columns: ["default_supplier_id"] });
    expect(parseEnd("supplier.supplier_id", new Set(["oit.supplier"]))).toEqual({ table: "oit.supplier", columns: ["supplier_id"] });
    expect(parseEnd("supplier.supplier_id", new Set(["oit.supplier", "erp.supplier"]))).toEqual({ table: "supplier", columns: ["supplier_id"] });
    expect(parseEnd("orders")).toEqual({ table: "orders", columns: [] });
    expect(inferPrimaryKey([{ name: "order_id" }, { name: "customer_id" }])).toEqual(["order_id"]);
    expect(inferPrimaryKey([{ name: "event_time" }, { name: "order_id" }])).toEqual([]);
    expect(inferPrimaryKey([])).toEqual([]);
    expect(humanize("fact_order_lines")).toBe("Order lines");
    expect(humanize("dim_customer")).toBe("Customer");
    expect(humanize("raw_events")).toBe("Events");
    expect(humanize("inventory_movement")).toBe("Inventory movement");
  });
});
