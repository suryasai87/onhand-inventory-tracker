import { describe, expect, it, vi } from "vitest";
import fixture from "./__fixtures__/oit-data-model.json";
import { mockRaster } from "./__fixtures__/raster";
import { toErModel } from "./adapter";
import { exportLevel, logosUsed, renderErSvg, svgToPngBlob } from "./exportSvg";
import { layoutEr } from "./layout";
import { LOGO_URL } from "./logos";
import { LEVELS } from "./types";

const model = toErModel(fixture);
const LOGO = "data:image/png;base64,iVBORw0KGgo=";

describe("SVG export", () => {
  it("every level renders a standalone, well-formed SVG with each embedded logo defined once as a <symbol>", () => {
    for (const level of LEVELS) {
      const L = layoutEr(model, level);
      const svg = renderErSvg(L, model, { animated: true, logos: { "unity-catalog": LOGO, databricks: LOGO } });
      const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
      expect(doc.getElementsByTagName("parsererror"), level).toHaveLength(0);
      expect(svg.startsWith("<?xml")).toBe(true);
      expect(/viewBox="0 0 [\d.]+ [\d.]+"/.test(svg)).toBe(true);
      expect(doc.getElementsByTagName("animateMotion").length).toBe(L.edges.length);
      // each logo is embedded once, as a <symbol> (href + xlink:href for editors), and referenced by <use>
      expect(doc.getElementsByTagName("symbol"), level).toHaveLength(2);
      expect(svg.split(LOGO).length - 1).toBe(4);
      expect(doc.getElementsByTagName("use").length).toBeGreaterThan(1);
    }
  });

  it("names every table at the Entities and Columns levels, the systems and domains at the upper levels", () => {
    for (const level of ["entity", "column"] as const) {
      const svg = renderErSvg(layoutEr(model, level), model);
      for (const t of model.tables) expect(svg, `${level} ${t.name}`).toContain(`>${t.name.length > 30 ? t.name.slice(0, 26) : t.name}`);
      expect(svg).not.toContain("animateMotion"); // static unless asked
    }
    const cols = renderErSvg(layoutEr(model, "column"), model);
    for (const c of ["reorder_point", "safety_stock", "default_supplier_id"]) expect(cols).toContain(c);
    const arch = renderErSvg(layoutEr(model, "architecture"), model);
    for (const n of ["ERP", "MES", "WMS", "Responsible people", "Lakebase · oit", "Databricks App", "Unity Catalog"]) expect(arch).toContain(`>${n}`);
    expect(arch).toContain(">Databricks SQL aler…<"); // long titles are fitted to the box with an ellipsis, as on the canvas
    expect(arch).toContain("goods issues"); // edge labels are drawn (and wrap onto two lines when long)
    expect(arch).toContain(model.footnote);
    const dom = renderErSvg(layoutEr(model, "domain"), model);
    for (const d of model.domains) expect(dom).toContain(d.name.split(" ")[0]);
    for (const l of model.lanes) expect(dom).toContain(l.title.split(" ")[0]);
  });

  it("asks only for logos that ship with the module", () => {
    const names = logosUsed(layoutEr(model, "architecture"));
    expect(names).toEqual(expect.arrayContaining(["databricks", "unity-catalog", "lakebase", "databricks-apps"]));
    expect(names.every((n) => n in LOGO_URL)).toBe(true);
    // only Databricks product logos ship with the module (no third-party systems of record)
    expect(Object.keys(LOGO_URL).sort()).toEqual(["databricks", "databricks-apps", "delta-lake", "genie", "lakebase", "mlflow", "unity-catalog"]);
  });
});

describe("PNG export", () => {
  it("rasterises the SVG at 2× its viewBox", async () => {
    const { ctx, sizes } = mockRaster();
    const svg = renderErSvg(layoutEr(model, "domain"), model);
    const [, vw, vh] = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg)!.map(Number);
    const blob = await svgToPngBlob(svg, 2);
    expect(blob.type).toBe("image/png");
    expect(sizes[0]).toEqual([Math.round(vw * 2), Math.round(vh * 2)]);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it("steps the scale down when the browser refuses a canvas that large", async () => {
    const { sizes } = mockRaster([null, null]);
    const blob = await svgToPngBlob(renderErSvg(layoutEr(model, "column"), model), 2);
    expect(blob.type).toBe("image/png");
    expect(sizes).toHaveLength(3);
    expect(sizes[2][0]).toBeLessThan(sizes[0][0]);
  });

  it("exportLevel names the file <prefix>-<level> and downloads it", async () => {
    mockRaster();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const urls: Blob[] = [];
    Object.assign(URL, { createObjectURL: vi.fn((b: Blob) => { urls.push(b); return "blob:x"; }), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const svg = await exportLevel("svg", layoutEr(model, "entity"), model, { prefix: "oit-data-model" });
    expect(svg.filename).toBe("oit-data-model-entities.svg");
    expect(await urls[0].text()).toContain("inventory_position");
    const png = await exportLevel("png", layoutEr(model, "column"), model, { prefix: "oit-data-model" });
    expect(png.filename).toBe("oit-data-model-columns.png");
    expect(urls[1].type).toBe("image/png");
  });
});
