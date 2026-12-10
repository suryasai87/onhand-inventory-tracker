import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/oit-data-model.json";
import { toErModel } from "./adapter";
import { DIMS, clearPoint, curve, endMarker, focusOf, gridOf, layoutEr, neighbours, type Rect } from "./layout";
import { LEVELS } from "./types";

const model = toErModel(fixture);
const inside = (a: Rect, b: Rect) => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.w <= b.x + b.w + 0.5 && a.y + a.h <= b.y + b.h + 0.5;
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const pairs = <T,>(xs: T[]) => xs.flatMap((a, i) => xs.slice(i + 1).map((b) => [a, b] as const));

describe("deterministic layout", () => {
  it("the same model always produces the identical drawing at every level (no randomness, no measuring)", () => {
    for (const level of LEVELS) {
      const a = JSON.stringify(layoutEr(model, level));
      const b = JSON.stringify(layoutEr(toErModel(JSON.parse(JSON.stringify(fixture))), level));
      expect(a, level).toBe(b);
    }
    // and is pinned to the declared grid: architecture positions follow (col, row) × DIMS exactly
    const arch = layoutEr(model, "architecture");
    const A = DIMS.arch;
    const x0 = A.extW + A.toBoundary + DIMS.boundaryPad + 8, y0 = DIMS.boundaryHeadH + 10;
    const at = (id: string) => arch.arch.find((b) => b.node.id === id)!;
    expect([at("lakebase").x, at("lakebase").y]).toEqual([x0, y0]);
    expect([at("uc").x, at("uc").y]).toEqual([x0 + (A.nodeW + A.gapX), y0]);
    expect([at("alerts").x, at("alerts").y]).toEqual([x0 + 2 * (A.nodeW + A.gapX), y0]);
    expect([at("app").x, at("app").y]).toEqual([x0, y0 + (A.nodeH + A.gapY)]);
    expect(at("erp").x).toBe(0);
    expect(at("mes").y).toBeGreaterThan(at("erp").y);
  });

  it("shares one lanes × domain-columns grid: first-fit columns whose lane spans never collide", () => {
    const g = gridOf(model);
    expect(g.lanes.map((l) => l.id)).toEqual(["lb_reference", "lb_inventory", "lb_workflow", "lb_control"]);
    expect(g.spans.get("network")).toEqual([0, 0]);
    expect(g.spans.get("routing")).toEqual([0, 0]);
    expect(g.spans.get("inventory")).toEqual([1, 1]);
    expect(g.spans.get("alerts")).toEqual([2, 2]);
    expect(g.spans.get("governance")).toEqual([3, 3]);
    expect(g.ncols).toBe(2);
    for (const [a, b] of pairs([...g.colOf.keys()])) {
      if (g.colOf.get(a) !== g.colOf.get(b)) continue;
      const [a0, a1] = g.spans.get(a)!, [b0, b1] = g.spans.get(b)!;
      expect(a0 <= b1 && b0 <= a1, `${a} and ${b} share a column`).toBe(false);
    }
    expect(g.cell("inventory", "lb_inventory").map((t) => t.name)).toEqual(["inventory_position", "inventory_threshold", "inventory_movement"]);
  });
});

describe("Domains / Entities / Columns", () => {
  it("domain boxes: one per domain, inside the boundary, spanning exactly their lanes, never overlapping", () => {
    const L = layoutEr(model, "domain");
    expect(L.domains.map((d) => d.domain.id)).toEqual(model.domains.map((d) => d.id));
    for (const d of L.domains) {
      expect(inside(d, L.boundary), d.domain.id).toBe(true);
      const top = L.lanes[d.rowFrom], bottom = L.lanes[d.rowTo];
      expect(d.y).toBeGreaterThanOrEqual(top.y);
      expect(d.y + d.h).toBeLessThanOrEqual(bottom.y + bottom.h);
      expect(d.segments.map((s) => s.tables.length).reduce((n, x) => n + x, 0)).toBe(d.tables.length);
    }
    for (const [a, b] of pairs(L.domains)) expect(overlap(a, b), `${a.domain.id} vs ${b.domain.id}`).toBe(false);
    expect(L.edges.filter((e) => e.kind === "domain").every((e) => e.count >= 1 && e.markers.length === 2)).toBe(true);
    expect(L.externals.map((x) => x.node.id)).toEqual(["erp", "mes", "wms", "inbox"]);
    for (const x of L.externals) expect(overlap(x, L.boundary), x.node.id).toBe(false);
  });

  it("entities sit in their lane band and their domain's grid column (the zoom from a domain box lands on its entities)", () => {
    const D = layoutEr(model, "domain");
    for (const level of ["entity", "column"] as const) {
      const L = layoutEr(model, level);
      expect(L.tables).toHaveLength(15);
      for (const t of L.tables) {
        const lane = L.lanes.find((l) => l.lane.id === t.table.lane)!;
        expect(inside(t, lane), `${level} ${t.table.id}`).toBe(true);
        expect(t.col).toBe(D.domains.find((d) => d.domain.id === t.table.domain)!.col);
      }
      for (const [a, b] of pairs(L.tables)) expect(overlap(a, b), `${level} ${a.table.id} vs ${b.table.id}`).toBe(false);
      const fk = L.edges.filter((e) => e.kind === "fk");
      expect(fk).toHaveLength(16);
      expect(fk.every((e) => e.markers.length === 2 && e.d.startsWith("M"))).toBe(true);
      const ext = L.edges.filter((e) => e.kind === "external");
      expect(ext).toHaveLength(model.architecture.nodes.reduce((n, x) => n + x.targets.length, 0));
      expect(ext.every((e) => e.dashed)).toBe(true);
    }
    // column detail: heights follow the column count
    const C = layoutEr(model, "column");
    const thr = C.tables.find((t) => t.table.id === "oit.inventory_threshold")!;
    expect(thr.h).toBe(42 + thr.table.columns.length * 19 + 8);
  });

  it("architecture: systems of record outside the boundary, components inside on their grid, arrowed flows", () => {
    const L = layoutEr(model, "architecture");
    const out = L.arch.filter((b) => b.node.zone === "outside");
    const inn = L.arch.filter((b) => b.node.zone === "inside");
    expect(out.map((b) => b.node.id)).toEqual(["erp", "mes", "wms", "inbox"]);
    for (const b of out) expect(b.x + b.w).toBeLessThan(L.boundary.x);
    for (const b of inn) expect(inside(b, L.boundary), b.node.id).toBe(true);
    for (const [a, b] of pairs(L.arch)) expect(overlap(a, b), `${a.node.id} vs ${b.node.id}`).toBe(false);
    const byId = new Map(L.arch.map((b) => [b.node.id, b]));
    expect(byId.get("uc")!.x).toBeGreaterThan(byId.get("lakebase")!.x);
    expect(byId.get("alerts")!.x).toBeGreaterThan(byId.get("uc")!.x);
    expect(L.edges).toHaveLength(model.architecture.edges.length);
    expect(L.edges.every((e) => e.markers.length === 1 && e.markers[0].fill && e.showLabel)).toBe(true);
    // flows that start at a system of record are drawn as external links; flows inside the boundary as arrows
    expect(L.edges.filter((e) => e.kind === "external").map((e) => e.id)).toEqual(["arch-erp-lakebase", "arch-mes-lakebase", "arch-wms-lakebase"]);
    expect(L.edges.find((e) => e.id === "arch-lakebase-uc")!).toMatchObject({ kind: "arch" });
    expect(L.edges.find((e) => e.id === "arch-lakebase-uc")!.d).toMatch(/^M[\d.]+,[\d.]+ C/);
  });
});

describe("focus and hover", () => {
  it("zoom targets: a lane's domains, a domain's entities, a table with room around it", () => {
    const D = layoutEr(model, "domain");
    const lane = focusOf(D, { lane: "lb_inventory" });
    expect(lane.keys!.has("l:lb_inventory") && lane.keys!.has("d:inventory") && !lane.keys!.has("d:network")).toBe(true);
    expect(lane.rect).not.toBeNull();
    expect(focusOf(D, { domain: "inventory" }).rect).toBeNull(); // zooming out keeps the whole level, highlighted
    const E = layoutEr(model, "entity");
    const dom = focusOf(E, { domain: "inventory" });
    const inv = E.tables.filter((t) => t.table.domain === "inventory");
    expect(inv.map((t) => t.table.name)).toEqual(["inventory_position", "inventory_threshold", "inventory_movement"]);
    for (const t of inv) { expect(dom.keys!.has(t.key)).toBe(true); expect(inside(t, dom.rect!)).toBe(true); }
    const C = layoutEr(model, "column");
    const t = focusOf(C, { domain: "inventory", table: "oit.inventory_threshold" });
    const box = C.tables.find((x) => x.table.id === "oit.inventory_threshold")!;
    expect(inside(box, t.rect!)).toBe(true);
    expect(t.keys!.has("t:oit.inventory_position")).toBe(true); // its neighbours stay bright
    expect(t.keys!.has("t:oit.app_admin")).toBe(false);
    expect(focusOf(C, {})).toEqual({ keys: null, rect: null });
  });

  it("hover traces a table's relationships: its FK neighbours and edges, nothing else", () => {
    const E = layoutEr(model, "entity");
    const n = neighbours(E, "t:oit.inventory_position");
    expect([...n.nodes].filter((k) => k.startsWith("t:")).sort()).toEqual([
      "t:oit.inventory_alert", "t:oit.inventory_movement", "t:oit.inventory_position", "t:oit.inventory_threshold",
      "t:oit.material", "t:oit.replenishment_request", "t:oit.site"]);
    expect([...n.nodes].filter((k) => k.startsWith("x:")).sort()).toEqual(["x:wms"]); // the WMS lands in it (dashed link)
    expect(n.edges.size).toBe(E.edges.filter((e) => e.from === "t:oit.inventory_position" || e.to === "t:oit.inventory_position").length);
    expect(neighbours(E, "t:oit.app_admin").edges.size).toBe(0);
  });
});

describe("geometry", () => {
  it("curves leave and enter perpendicular; markers tell one from many; labels avoid boxes", () => {
    const c = curve({ x: 0, y: 0 }, "r", { x: 200, y: 100 }, "l");
    expect(c.p[1].y).toBe(0);
    expect(c.p[1].x).toBeGreaterThan(0);
    expect(c.p[2].x).toBeLessThan(200);
    expect(c.at(0)).toEqual({ x: 0, y: 0 });
    expect(endMarker({ x: 0, y: 0 }, "r", true).d.match(/M/g)).toHaveLength(3);
    expect(endMarker({ x: 0, y: 0 }, "r", false).d.match(/M/g)).toHaveLength(1);
    const mid = c.at(0.5);
    const p = clearPoint(c, [{ x: mid.x - 20, y: mid.y - 20, w: 40, h: 40 }]);
    expect(Math.hypot(p.x - mid.x, p.y - mid.y)).toBeGreaterThan(20);
  });
});
