import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { allReads, EVENTS, position, SCENARIOS, WRITE_RESULT } from "../../test/fixtures";
import { renderWithApp, stubFetch } from "../../test/render";
import Simulator from "./Simulator";

describe("Plant-floor simulator", () => {
  it("lists scenarios; running one shows the events timeline, status before → after and a link to the email", async () => {
    const after = position({ status: "STOCKOUT", usable: 0, on_hand: 0, allocated: 0 }); // was CRITICAL in the positions list
    const { writes } = stubFetch({ ...allReads(), "POST /api/scenarios/SC-1/run": { ...WRITE_RESULT, positions: [after] } });
    renderWithApp(<Simulator />, { route: "/simulate" });
    expect(screen.getByText(/stands in for MES goods issues and ERP goods receipts/)).toBeInTheDocument();
    const scenario = await screen.findByTestId("scenario-card");
    expect(scenario).toHaveTextContent("Campaign start at Raleigh");
    expect(scenario).toHaveTextContent("120 kg");
    await screen.findByTestId("consume-site"); // positions loaded (statuses before the run)
    await waitFor(() => expect(within(screen.getByTestId("consume-site")).getAllByRole("option").length).toBeGreaterThan(1));
    fireEvent.click(within(scenario).getByTestId("run-scenario"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].url).toBe("/api/scenarios/SC-1/run");
    const outcome = await screen.findByTestId("run-outcome");
    expect(within(outcome).getAllByTestId("timeline-event")).toHaveLength(EVENTS.length);
    const pos = within(outcome).getByTestId("run-position");
    expect(pos).toHaveAttribute("data-changed", "true");
    expect(within(pos).getAllByTestId("stock-chip").map((c) => c.textContent)).toEqual(["Critical", "Stockout"]);
    expect(within(outcome).getByTestId("see-email")).toHaveAttribute("href", "/notifications");
  });

  it("consume material posts a GOODS_ISSUE for the chosen site and material", async () => {
    const { writes } = stubFetch({ ...allReads(), "POST /api/movements": WRITE_RESULT });
    renderWithApp(<Simulator />, { route: "/simulate" });
    const form = await screen.findByTestId("consume-form");
    await waitFor(() => expect(within(form).getAllByRole("option").length).toBeGreaterThan(2));
    fireEvent.click(within(form).getByTestId("consume-submit"));
    expect(await within(form).findByText("Choose a site")).toBeInTheDocument();
    fireEvent.change(within(form).getByTestId("consume-site"), { target: { value: "S-RAL" } });
    fireEvent.change(within(form).getByTestId("consume-material"), { target: { value: "M-API-01" } });
    expect(within(form).getByTestId("consume-preview")).toHaveTextContent("usable 80 kg");
    fireEvent.change(within(form).getByTestId("consume-qty"), { target: { value: "30" } });
    fireEvent.click(within(form).getByTestId("consume-submit"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toMatchObject({ site_id: "S-RAL", material_id: "M-API-01", movement_type: "GOODS_ISSUE", qty: 30 });
    expect(await screen.findByTestId("run-outcome")).toHaveTextContent("Consume 30 kg of API-7781");
  });

  it("empty and error states", async () => {
    stubFetch({ ...allReads(), "/api/scenarios": { ...SCENARIOS, rows: [] } });
    const { unmount } = renderWithApp(<Simulator />, { route: "/simulate" });
    expect(await screen.findByText("No scenarios defined")).toBeInTheDocument();
    unmount();
    stubFetch({ ...allReads(), "/api/scenarios": { __reject: true } });
    renderWithApp(<Simulator />, { route: "/simulate" });
    expect(await screen.findByTestId("error-state")).toHaveTextContent("Scenarios could not load");
  });
});
