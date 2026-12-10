import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { allReads, OVERVIEW } from "../../test/fixtures";
import { renderWithApp, stubFetch } from "../../test/render";
import ControlTower from "./ControlTower";

describe("Control Tower", () => {
  it("renders KPIs, dispatch strip, site cards, hot list, categories and activity from /api/overview", async () => {
    stubFetch(allReads());
    renderWithApp(<ControlTower />);
    expect(await screen.findByTestId("kpis")).toBeInTheDocument();
    expect(within(screen.getByTestId("kpi-below")).getByTestId("kpi-value")).toHaveTextContent("3");
    expect(within(screen.getByTestId("kpi-stockouts")).getByTestId("kpi-value")).toHaveTextContent("1");
    expect(within(screen.getByTestId("kpi-var")).getByTestId("kpi-value")).toHaveTextContent("$116.0k");
    expect(screen.getByTestId("kpi-emails")).toHaveTextContent("4 simulated · 1 pending");
    expect(screen.getByTestId("dispatch-strip")).toHaveAttribute("data-ready", "true");
    expect(screen.getByTestId("dispatch-strip")).toHaveTextContent("Databricks SQL Alert");
    expect(screen.getAllByTestId("site-card")).toHaveLength(2);
    expect(screen.getByTestId("hot-list")).toHaveTextContent("API-7781");
    expect(screen.getAllByTestId("activity-event")).toHaveLength(OVERVIEW.activity.length);
    expect(screen.getByTestId("by-category")).toHaveTextContent("Excipient");
    expect(screen.getAllByTestId("source-pill")[0]).toHaveAttribute("data-source", "lakebase");
  });

  it("site card → inventory filtered by site; Raise replenishment → the pre-filled form", async () => {
    stubFetch(allReads());
    renderWithApp(<ControlTower />);
    fireEvent.click((await screen.findAllByTestId("site-card"))[1]);
    expect(screen.getByTestId("location")).toHaveTextContent("/inventory?site_id=S-COR");
  });

  it("Raise replenishment on a hot-list row opens the form with site and material", async () => {
    stubFetch(allReads());
    renderWithApp(<ControlTower />);
    fireEvent.click((await screen.findAllByTestId("raise-from-hotlist"))[0]);
    expect(screen.getByTestId("location")).toHaveTextContent("/replenishment/new?site_id=S-RAL&material_id=M-API-01");
  });

  it("empty hot list says every position is above its reorder point", async () => {
    stubFetch({ ...allReads(), "/api/overview": { ...OVERVIEW, hot_list: [], activity: [] } });
    renderWithApp(<ControlTower />);
    expect(await screen.findByText("No breaches — every position is above its reorder point")).toBeInTheDocument();
    expect(screen.getByText("No activity yet")).toBeInTheDocument();
  });

  it("shows the degraded source pill with its reason", async () => {
    stubFetch({ ...allReads(), "/api/overview": { ...OVERVIEW, source: "synthetic", degraded_reason: "Lakebase unreachable" } });
    renderWithApp(<ControlTower />);
    const pill = (await screen.findAllByTestId("source-pill"))[0];
    expect(pill).toHaveAttribute("data-source", "synthetic");
    expect(pill).toHaveTextContent("Synthetic");
    expect(pill).toHaveAttribute("title", expect.stringContaining("Lakebase unreachable"));
  });

  it("error state with retry when the backend is unreachable", async () => {
    const { calls } = stubFetch({ ...allReads(), "/api/overview": { __reject: true } });
    renderWithApp(<ControlTower />);
    expect(await screen.findByTestId("error-state")).toHaveTextContent("unreachable");
    const before = calls.filter((c) => c.url.startsWith("/api/overview")).length;
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await waitFor(() => expect(calls.filter((c) => c.url.startsWith("/api/overview")).length).toBeGreaterThan(before));
  });
});
