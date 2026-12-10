import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { allReads, DETAIL, EVENTS, ME_OWNER, ME_USER, POSITIONS, WRITE_RESULT, err } from "../../test/fixtures";
import { renderWithApp, stubFetch } from "../../test/render";
import { canEditThresholds, validateThresholds } from "./PositionForms";
import PositionDetail from "./PositionDetail";

const ROUTE = { route: "/inventory/S-RAL/M-API-01", path: "/inventory/:siteId/:materialId" };
const OK = { safety_stock: "100", reorder_point: "250", max_level: "900", min_order_qty: "200", order_multiple: "50", lead_time_days: "21" };

describe("threshold validation", () => {
  it("requires 0 ≤ safety ≤ reorder < max and a reason", () => {
    expect(validateThresholds(OK, "New campaign")).toEqual({});
    expect(validateThresholds({ ...OK, safety_stock: "-1" }, "ok reason").safety_stock).toBeTruthy();
    expect(validateThresholds({ ...OK, reorder_point: "50" }, "ok reason").reorder_point).toMatch(/at least the safety stock/);
    expect(validateThresholds({ ...OK, max_level: "250" }, "ok reason").max_level).toMatch(/above the reorder point/);
    expect(validateThresholds({ ...OK, lead_time_days: "2.5" }, "ok reason").lead_time_days).toBeTruthy();
    expect(validateThresholds(OK, "").reason).toBeTruthy();
  });
  it("advises who may edit (admins, or the site's owner / approver)", () => {
    expect(canEditThresholds(ME_USER, POSITIONS[0])).toBe(false);
    expect(canEditThresholds(ME_OWNER, POSITIONS[0])).toBe(true);
    expect(canEditThresholds(ME_OWNER, POSITIONS[3])).toBe(false);
  });
});

describe("Position detail", () => {
  it("renders header, KPIs, 60-day chart, routing, movements, alerts and requests", async () => {
    stubFetch(allReads());
    renderWithApp(<PositionDetail />, ROUTE);
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("API-7781 · Metformin HCl API");
    expect(screen.getByTestId("position-kpis")).toHaveTextContent("80 kg");
    expect(screen.getByTestId("history-chart")).toBeInTheDocument();
    expect(screen.getByTestId("position-routing")).toHaveTextContent("Priya Raman");
    expect(screen.getByTestId("position-routing")).toHaveTextContent("Marcus Lee");
    expect(within(screen.getByTestId("position-movements")).getAllByTestId("data-row")).toHaveLength(2);
    expect(screen.getByTestId("position-alerts")).toHaveTextContent("AL-2051");
    expect(screen.getByTestId("position-requests")).toHaveTextContent("RR-10061");
    fireEvent.click(screen.getByTestId("raise-replenishment"));
    expect(screen.getByTestId("location")).toHaveTextContent("/replenishment/new?site_id=S-RAL&material_id=M-API-01&alert_id=A-1");
  });

  it("threshold form blocks invalid values (no PUT) and saves valid ones with the reason", async () => {
    const { writes } = stubFetch({ ...allReads(), "PUT /api/thresholds/": { position: POSITIONS[0], events: [EVENTS[0]] } });
    renderWithApp(<PositionDetail />, ROUTE);
    const form = await screen.findByTestId("threshold-form");
    fireEvent.change(within(form).getByTestId("th-reorder"), { target: { value: "50" } });
    fireEvent.change(within(form).getByTestId("th-reason"), { target: { value: "Testing" } });
    fireEvent.click(within(form).getByTestId("th-save"));
    expect(await within(form).findByText("Reorder point must be at least the safety stock")).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
    fireEvent.change(within(form).getByTestId("th-reorder"), { target: { value: "300" } });
    fireEvent.change(within(form).getByTestId("th-max"), { target: { value: "300" } });
    fireEvent.click(within(form).getByTestId("th-save"));
    expect(await within(form).findByText("Max level must be above the reorder point")).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
    fireEvent.change(within(form).getByTestId("th-max"), { target: { value: "1000" } });
    fireEvent.click(within(form).getByTestId("th-save"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: "PUT", url: "/api/thresholds/S-RAL/M-API-01",
      body: { safety_stock: 100, reorder_point: 300, max_level: 1000, min_order_qty: 200, order_multiple: 50, lead_time_days: 21, replenishment_mode: "SUGGEST", reason: "Testing" } });
    expect(await screen.findByTestId("toast-success")).toHaveTextContent("Thresholds saved");
    expect(await screen.findByTestId("threshold-events")).toHaveTextContent("Alert AL-2051 opened (CRITICAL)");
  });

  it("a 403 on save is explained in the form, not as a crash", async () => {
    stubFetch({ ...allReads(ME_USER), "PUT /api/thresholds/": err(403, "Only an admin or the site's alert owner / approver can change thresholds", "forbidden") });
    renderWithApp(<PositionDetail />, ROUTE);
    const form = await screen.findByTestId("threshold-form");
    expect(within(form).getByTestId("threshold-permission-note")).toBeInTheDocument();
    fireEvent.change(within(form).getByTestId("th-safety"), { target: { value: "120" } });
    fireEvent.change(within(form).getByTestId("th-reason"), { target: { value: "Try it" } });
    fireEvent.click(within(form).getByTestId("th-save"));
    expect(await within(form).findByTestId("threshold-forbidden")).toHaveTextContent("You can't change these thresholds.");
  });

  it("simulate movement posts and shows what the assessment did", async () => {
    const { writes } = stubFetch({ ...allReads(), "POST /api/movements": WRITE_RESULT });
    renderWithApp(<PositionDetail />, ROUTE);
    const form = await screen.findByTestId("movement-form");
    fireEvent.click(within(form).getByTestId("mv-submit"));
    expect(await within(form).findByText("Enter a quantity")).toBeInTheDocument();
    fireEvent.change(within(form).getByTestId("mv-qty"), { target: { value: "25" } });
    fireEvent.change(within(form).getByTestId("mv-ref"), { target: { value: "WO-1" } });
    fireEvent.click(within(form).getByTestId("mv-submit"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ site_id: "S-RAL", material_id: "M-API-01", movement_type: "GOODS_ISSUE", qty: 25, reference: "WO-1", note: null });
    const events = await screen.findByTestId("movement-events");
    expect(within(events).getAllByTestId("timeline-event").map((e) => e.textContent)).toEqual(expect.arrayContaining([
      expect.stringContaining("Alert AL-2051 opened (CRITICAL)"), expect.stringContaining("Email queued for Priya Raman"), expect.stringContaining("Replenishment RR-10061 drafted")]));
  });

  it("404 → not found; other failures → error state", async () => {
    stubFetch({ ...allReads(), "/api/positions/S-RAL/M-API-01": err(404, "not found", "not_found") });
    const { unmount } = renderWithApp(<PositionDetail />, ROUTE);
    expect(await screen.findByText("This position does not exist")).toBeInTheDocument();
    unmount();
    stubFetch({ ...allReads(), "/api/positions/S-RAL/M-API-01": { __reject: true } });
    renderWithApp(<PositionDetail />, ROUTE);
    expect(await screen.findByTestId("error-state")).toBeInTheDocument();
  });

  it("empty history and movements show empty states", async () => {
    stubFetch({ ...allReads(), "/api/positions/S-RAL/M-API-01": { ...DETAIL, history: [], movements: [], alerts: [], requests: [] } });
    renderWithApp(<PositionDetail />, ROUTE);
    expect(await screen.findByText("No history yet")).toBeInTheDocument();
    expect(screen.getByText("No movements yet")).toBeInTheDocument();
    expect(screen.getByText("No alerts for this position")).toBeInTheDocument();
  });
});
