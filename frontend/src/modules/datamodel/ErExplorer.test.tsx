import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import fixture from "./__fixtures__/oit-data-model.json";
import { mockRaster } from "./__fixtures__/raster";
import { toErModel } from "./adapter";
import { ErExplorer } from "./ErExplorer";

const model = toErModel(fixture);
const SLOW = { timeout: 8000 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// the canvas flips data-level before React Flow has rendered the new nodes: wait for the node itself under load
const node = (id: string) => screen.findByTestId(`erd-table-${id}`, {}, SLOW);

async function canvasAt(level: string) {
  await waitFor(() => expect(screen.getByTestId("erd-canvas")).toHaveAttribute("data-level", level), SLOW);
  return screen.getByTestId("erd-canvas");
}

/** The canvas zoom (React Flow writes `translate(…) scale(z)` on its viewport). */
function viewportScale(): number {
  const vp = document.querySelector(".react-flow__viewport") as HTMLElement | null;
  const m = /scale\(([\d.]+)\)/.exec(vp?.style.transform ?? "");
  return m ? Number(m[1]) : NaN;
}

function setup() {
  render(<ErExplorer model={model} filePrefix="oit-data-model" sourceSlot={<span data-testid="src">Lakebase</span>} />);
  return userEvent.setup();
}

describe("ErExplorer — zoom levels", () => {
  it("switches between the four levels with the segmented control", async () => {
    const user = setup();
    let c = await canvasAt("architecture");
    expect(c).toHaveAttribute("data-arch", String(model.architecture.nodes.length));
    expect(screen.getByTestId("erd-arch-erp")).toHaveTextContent("ERP");
    expect(screen.getByTestId("erd-arch-inbox")).toHaveTextContent("Responsible people");
    expect(screen.getByTestId("erd-arch-lakebase")).toHaveTextContent("Lakebase · oit");
    expect(screen.getByTestId("src")).toBeInTheDocument();
    expect(screen.getByTestId("erd-zoom-out")).toBeDisabled();

    await user.click(screen.getByRole("radio", { name: "Domains" }));
    c = await canvasAt("domain");
    expect(c).toHaveAttribute("data-domains", "6");
    expect(screen.getByTestId("erd-domain-inventory")).toHaveTextContent("On-hand inventory");
    for (const l of ["lb_reference", "lb_inventory", "lb_workflow", "lb_control"]) expect(screen.getByTestId(`erd-lane-${l}`)).toBeInTheDocument();
    for (const l of ["bronze", "silver", "gold", "ml"]) expect(screen.queryByTestId(`erd-lane-${l}`)).not.toBeInTheDocument();
    expect(screen.getAllByTestId("erd-logo-lakebase").length).toBeGreaterThan(0);
    expect(screen.getByTestId("erd-ext-erp")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Entities" }));
    c = await canvasAt("entity");
    expect(c).toHaveAttribute("data-tables", "15");
    expect(screen.getByTestId("erd-table-oit.inventory_position")).toHaveTextContent("Inventory position (site × material)");
    expect(screen.getByTestId("erd-table-oit.inventory_position")).not.toHaveTextContent("storage_location");

    await user.click(screen.getByRole("radio", { name: "Columns" }));
    c = await canvasAt("column");
    expect(within(screen.getByTestId("erd-table-oit.inventory_position")).getByText("storage_location")).toBeInTheDocument();
    expect(screen.getByTestId("erd-edges")).toHaveAttribute("data-count", c.getAttribute("data-edges"));
    expect(screen.getByTestId("erd-legend")).toHaveTextContent("Logical foreign key");
    expect(screen.getByTestId("erd-legend")).toHaveTextContent("Databricks SQL");
  });

  it("clicking zooms in (Lakebase → domains → entities → columns) and the breadcrumb / Zoom out go back up", async () => {
    setup();
    await canvasAt("architecture");
    fireEvent.click(screen.getByTestId("erd-arch-lakebase"));
    await canvasAt("domain");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", ""); // one Lakebase node → every domain
    expect(screen.getByTestId("erd-breadcrumb")).toHaveTextContent("ArchitectureDomains");

    fireEvent.click(screen.getByTestId("erd-domain-inventory"));
    await canvasAt("entity");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "inventory");
    expect(screen.getByTestId("erd-breadcrumb")).toHaveTextContent("On-hand inventory");
    expect(screen.getByTestId("erd-focus-summary")).toHaveTextContent("Live stock per site × material");

    fireEvent.click(await node("oit.inventory_threshold"));
    await canvasAt("column");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "inventory › oit.inventory_threshold");
    expect(screen.getByTestId("erd-breadcrumb")).toHaveTextContent("Thresholds (safety · reorder · max)");

    // breadcrumb: back to the domain's entities
    fireEvent.click(within(screen.getByTestId("erd-breadcrumb")).getByRole("button", { name: "On-hand inventory" }));
    await canvasAt("entity");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "inventory");
    // Zoom out: entities → domains (the domain stays highlighted) → architecture
    fireEvent.click(screen.getByTestId("erd-zoom-out"));
    await canvasAt("domain");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "inventory");
    fireEvent.click(within(screen.getByTestId("erd-breadcrumb")).getByRole("button", { name: "Domains" }));
    await waitFor(() => expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", ""));
    fireEvent.click(screen.getByTestId("erd-zoom-out"));
    await canvasAt("architecture");
  });

  it("Fit to screen, then zooming into a domain keeps the focus zoom (an old Fit press is not replayed)", async () => {
    const user = setup();
    await canvasAt("architecture");
    await user.click(screen.getByRole("radio", { name: "Domains" }));
    await canvasAt("domain");
    await sleep(400);
    fireEvent.click(screen.getByTestId("erd-fit"));
    await sleep(700);
    const whole = viewportScale();
    expect(whole).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId("erd-domain-inventory"));
    await canvasAt("entity");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "inventory");
    await sleep(1000);
    // without the fitSeen guard the remounted canvas re-fits the whole level (≈ the domain-level scale)
    expect(viewportScale()).toBeGreaterThan(whole * 1.3);
  }, 20000);

  it("hovering a table traces its relationships (unrelated tables dim)", async () => {
    const user = setup();
    await canvasAt("architecture");
    await user.click(screen.getByRole("radio", { name: "Entities" }));
    await canvasAt("entity");
    const opacity = (id: string) => Number(screen.getByTestId(`erd-table-${id}`).style.opacity || "1");
    expect(opacity("oit.app_admin")).toBe(1);
    fireEvent.mouseEnter(await node("oit.inventory_threshold"));
    await waitFor(() => expect(opacity("oit.app_admin")).toBeLessThan(0.5));
    expect(opacity("oit.inventory_threshold")).toBe(1);
    expect(opacity("oit.inventory_position")).toBe(1);
    fireEvent.mouseLeave(screen.getByTestId("erd-table-oit.inventory_threshold"));
    await waitFor(() => expect(opacity("oit.app_admin")).toBe(1));
  });

  it("a table at the Columns level opens the drawer with columns, types, keys, comments and relationships", async () => {
    setup();
    await canvasAt("architecture");
    fireEvent.click(screen.getByRole("radio", { name: "Columns" }));
    await canvasAt("column");
    fireEvent.click(await node("oit.inventory_threshold"));
    const dialog = await screen.findByTestId("erd-table-drawer");
    const cols = within(dialog).getByRole("table", { name: "Columns of inventory_threshold" });
    expect(cols).toHaveTextContent("reorder_point");
    expect(cols).toHaveTextContent("DOUBLE · not null");
    expect(cols).toHaveTextContent("PK");
    expect(cols).toHaveTextContent("FK → oit.inventory_position.site_id,material_id");
    expect(dialog).toHaveTextContent("site_id, material_id (declared)");
    expect(within(dialog).getByTestId("erd-drawer-relationships")).toHaveTextContent("thresholds of");
    // follow a relationship to the other table
    fireEvent.click(within(dialog).getByRole("button", { name: "inventory_position.(site_id, material_id)" }));
    const pos = await screen.findByRole("table", { name: "Columns of inventory_position" });
    expect(pos).toHaveTextContent("quarantine");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("erd-table-drawer")).not.toBeInTheDocument());
  });

  it("an outside system opens its details (role, what the app reads and writes, the tables it lands in)", async () => {
    setup();
    await canvasAt("architecture");
    fireEvent.click(screen.getByTestId("erd-arch-erp"));
    const dialog = await screen.findByTestId("erd-arch-drawer");
    expect(dialog).toHaveTextContent("System of record for materials, suppliers and purchase orders");
    expect(dialog).toHaveTextContent("outside the boundary");
    expect(dialog).toHaveTextContent("Tracker writes");
    expect(dialog).toHaveTextContent("Lands in");
    for (const t of ["oit.material", "oit.supplier", "oit.replenishment_request"]) expect(dialog).toHaveTextContent(t);
    expect(await canvasAt("architecture")).toBeInTheDocument(); // details, not a zoom
  });
});

describe("ErExplorer — export", () => {
  it("Export SVG and Download PNG save the current level", async () => {
    mockRaster();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const saved: { name: string; blob: Blob }[] = [];
    let last: Blob | null = null;
    Object.assign(URL, { createObjectURL: vi.fn((b: Blob) => { last = b; return "blob:x"; }), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push({ name: this.download, blob: last! }); });
    const user = setup();
    await canvasAt("architecture");
    await user.click(screen.getByRole("radio", { name: "Entities" }));
    await canvasAt("entity");

    await user.click(screen.getByTestId("erd-export-svg"));
    await waitFor(() => expect(screen.getByTestId("erd-export-status")).toHaveTextContent("Downloaded oit-data-model-entities.svg"), SLOW);
    const svg = await saved[0].blob.text();
    expect(saved[0].name).toBe("oit-data-model-entities.svg");
    for (const t of ["inventory_position", "notification", "site_responsibility", "app_admin", "activity_event"]) expect(svg).toContain(t);

    await user.click(screen.getByTestId("erd-export-png"));
    await waitFor(() => expect(screen.getByTestId("erd-export-status")).toHaveTextContent("Downloaded oit-data-model-entities.png"), SLOW);
    expect(saved[1].name).toBe("oit-data-model-entities.png");
    expect(saved[1].blob.type).toBe("image/png");
  });

  it("a failing export says so and the explorer keeps working", async () => {
    vi.stubGlobal("Image", class { onerror: (() => void) | null = null; set src(_v: string) { setTimeout(() => this.onerror?.(), 0); } });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() });
    const user = setup();
    await canvasAt("architecture");
    await user.click(screen.getByTestId("erd-export-png"));
    await waitFor(() => expect(screen.getByTestId("erd-export-status")).toHaveTextContent("Export failed: The SVG could not be rasterised"), SLOW);
    expect(screen.getByTestId("erd-export-png")).not.toBeDisabled();
  });
});
