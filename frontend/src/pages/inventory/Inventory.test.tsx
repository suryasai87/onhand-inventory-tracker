import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { allReads, POSITIONS_RESPONSE } from "../../test/fixtures";
import { renderWithApp, stubFetch } from "../../test/render";
import Inventory from "./Inventory";

describe("On-hand Inventory", () => {
  it("lists every position with gauge, status and filter options", async () => {
    stubFetch(allReads());
    renderWithApp(<Inventory />, { route: "/inventory" });
    const table = await screen.findByTestId("positions-table");
    expect(within(table).getAllByTestId("data-row")).toHaveLength(5);
    expect(within(table).getAllByTestId("stock-gauge")).toHaveLength(5);
    expect(within(table).getAllByTestId("stock-chip").map((c) => c.textContent)).toEqual(["Stockout", "Critical", "Low", "OK", "Overstock"]);
    expect(screen.getByTestId("positions-count")).toHaveTextContent("5 positions · 3 below threshold");
    expect(within(screen.getByTestId("filter-site")).getByRole("option", { name: /Cork Sterile/ })).toBeInTheDocument();
    expect(within(screen.getByTestId("filter-category")).getByRole("option", { name: "MRO spare" })).toBeInTheDocument();
  });

  it("filters go to the API as query parameters (site from the URL, status, debounced search)", async () => {
    const { calls } = stubFetch(allReads());
    renderWithApp(<Inventory />, { route: "/inventory?site_id=S-RAL" });
    await screen.findByTestId("positions-table");
    expect(calls.some((c) => c.url === "/api/positions?site_id=S-RAL")).toBe(true);
    fireEvent.change(screen.getByTestId("filter-status"), { target: { value: "breached" } });
    await waitFor(() => expect(calls.some((c) => c.url === "/api/positions?site_id=S-RAL&status=breached")).toBe(true));
    fireEvent.change(screen.getByTestId("filter-q"), { target: { value: "metformin" } });
    await waitFor(() => expect(calls.some((c) => c.url === "/api/positions?site_id=S-RAL&status=breached&q=metformin")).toBe(true), { timeout: 2000 });
  });

  it("row click opens the position detail", async () => {
    stubFetch(allReads());
    renderWithApp(<Inventory />, { route: "/inventory" });
    const rows = within(await screen.findByTestId("positions-table")).getAllByTestId("data-row");
    fireEvent.click(rows[1]);
    expect(screen.getByTestId("location")).toHaveTextContent("/inventory/S-RAL/M-API-01");
  });

  it("empty and filtered-empty states", async () => {
    stubFetch({ ...allReads(), "/api/positions": { ...POSITIONS_RESPONSE, rows: [] } });
    const { unmount } = renderWithApp(<Inventory />, { route: "/inventory" });
    expect(await screen.findByText("No inventory positions yet")).toBeInTheDocument();
    unmount();
    stubFetch({ ...allReads(), "/api/positions": { ...POSITIONS_RESPONSE, rows: [] } });
    renderWithApp(<Inventory />, { route: "/inventory?status=STOCKOUT" });
    expect(await screen.findByText("No positions match these filters")).toBeInTheDocument();
  });

  it("error state", async () => {
    stubFetch({ ...allReads(), "/api/positions": { __reject: true } });
    renderWithApp(<Inventory />, { route: "/inventory" });
    expect(await screen.findByTestId("error-state")).toHaveTextContent("Positions could not load");
  });
});
