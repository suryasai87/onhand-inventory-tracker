import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { allReads, RESOURCES } from "../../test/fixtures";
import { renderWithApp, stubFetch } from "../../test/render";
import HowItWorks from "./HowItWorks";

describe("How It Works", () => {
  it("draws the three-lane flow, the numbered steps legend and the Where it runs links", async () => {
    stubFetch(allReads());
    renderWithApp(<HowItWorks />);
    for (const t of ["Plant-floor movements", "Inventory positions", "Threshold assessment", "Alert opened", "Email outbox", "Unity Catalog",
      "Databricks SQL Alert", "Site planner's inbox", "Replenishment request", "Approver", "ERP purchase order", "Goods receipt"]) {
      expect(screen.getByText(t)).toBeInTheDocument();
    }
    const steps = screen.getAllByTestId("step-card");
    expect(steps.length).toBeGreaterThanOrEqual(6);
    expect(steps.length).toBeLessThanOrEqual(8);
    expect(document.querySelectorAll("animateMotion").length).toBeGreaterThan(10);
    const panel = await screen.findByTestId("where-it-runs");
    expect(panel).toHaveTextContent("opening one uses your own permissions");
    const links = within(panel).getAllByTestId("resource-link");
    expect(links).toHaveLength(RESOURCES.groups.flatMap((g) => g.items).filter((i) => i.url).length);
    for (const a of links) {
      expect(a).toHaveAttribute("target", "_blank");
      expect(a).toHaveAttribute("rel", "noreferrer");
    }
    expect(within(panel).getByText("oit")).toBeInTheDocument(); // a value without a url renders as text
  });

  it("renders no Where it runs panel when the endpoint is empty or fails", async () => {
    const { calls } = stubFetch({ ...allReads(), "/api/platform/resources": { groups: [] } });
    const { unmount } = renderWithApp(<HowItWorks />);
    await waitFor(() => expect(calls.some((c) => c.url.startsWith("/api/platform/resources"))).toBe(true));
    expect(screen.queryByTestId("where-it-runs")).not.toBeInTheDocument();
    unmount();
    stubFetch({ ...allReads(), "/api/platform/resources": { __status: 500, __body: { detail: "boom", code: "error" } } });
    renderWithApp(<HowItWorks />);
    await waitFor(() => expect(screen.getByTestId("how-it-works")).toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId("where-it-runs")).not.toBeInTheDocument();
    expect(screen.queryByTestId("error-state")).not.toBeInTheDocument();
  });
});
