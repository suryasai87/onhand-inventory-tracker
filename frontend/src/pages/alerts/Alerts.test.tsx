import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { alert, ALERTS_RESPONSE, allReads, err } from "../../test/fixtures";
import { renderWithApp, stubFetch } from "../../test/render";
import Alerts from "./Alerts";

describe("Alerts", () => {
  it("tabs with counts; cards with severity, owner, per-email delivery chips and the linked request", async () => {
    const { calls } = stubFetch(allReads());
    renderWithApp(<Alerts />, { route: "/alerts" });
    const cards = await screen.findAllByTestId("alert-card");
    expect(cards).toHaveLength(2);
    expect(calls.some((c) => c.url === "/api/alerts?status=OPEN")).toBe(true);
    expect(screen.getByTestId("tab-OPEN")).toHaveTextContent("Open2");
    expect(screen.getByTestId("tab-RESOLVED")).toHaveTextContent("12");
    expect(screen.getByTestId("tab-all")).toHaveTextContent("15");
    const chips = within(cards[0]).getAllByTestId("delivery-chip");
    expect(chips.map((c) => c.getAttribute("data-status"))).toEqual(["SENT", "SIMULATED"]);
    expect(chips[0]).toHaveTextContent("dana.admin@example.com");
    expect(within(cards[1]).getByTestId("delivery-chip")).toHaveClass("pulse-soft"); // DISPATCHING is live
    expect(within(cards[1]).getByTestId("request-ref")).toHaveTextContent("RR-10062");
    fireEvent.click(within(cards[0]).getByTestId("alert-raise"));
    expect(screen.getByTestId("location")).toHaveTextContent("/replenishment/new?alert_id=A-1");
  });

  it("switching tabs re-queries with that status", async () => {
    const { calls } = stubFetch(allReads());
    renderWithApp(<Alerts />, { route: "/alerts" });
    await screen.findAllByTestId("alert-card");
    fireEvent.click(screen.getByTestId("tab-RESOLVED"));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/alerts?status=RESOLVED")).toBe(true));
  });

  it("?focus=AL-… scrolls to and highlights that alert", async () => {
    stubFetch(allReads());
    renderWithApp(<Alerts />, { route: "/alerts?focus=AL-2052" });
    const cards = await screen.findAllByTestId("alert-card");
    const focused = cards.find((c) => c.getAttribute("data-alert") === "AL-2052")!;
    await waitFor(() => expect(focused).toHaveAttribute("data-focused", "true"));
    expect(focused.className).toContain("outline-primary");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("a focused alert that is not open switches to All", async () => {
    const { calls } = stubFetch(allReads());
    renderWithApp(<Alerts />, { route: "/alerts?focus=AL-1999" });
    await screen.findAllByTestId("alert-card");
    await waitFor(() => expect(calls.some((c) => c.url === "/api/alerts?status=all")).toBe(true));
  });

  it("acknowledge posts the optional note", async () => {
    const { writes } = stubFetch({ ...allReads(), "POST /api/alerts/": { alert: alert({ status: "ACKNOWLEDGED" }) } });
    renderWithApp(<Alerts />, { route: "/alerts" });
    fireEvent.click((await screen.findAllByTestId("alert-ack"))[0]);
    const dialog = await screen.findByTestId("ack-dialog");
    fireEvent.change(within(dialog).getByTestId("ack-dialog-reason"), { target: { value: "On it" } });
    fireEvent.click(within(dialog).getByTestId("ack-dialog-confirm"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ url: "/api/alerts/A-1/acknowledge", body: { note: "On it" } });
    expect(await screen.findByTestId("toast-success")).toHaveTextContent("AL-2051 acknowledged");
  });

  it("a server error on acknowledge stays in the dialog", async () => {
    stubFetch({ ...allReads(), "POST /api/alerts/": err(503, "Lakebase is unavailable — nothing was saved", "unavailable") });
    renderWithApp(<Alerts />, { route: "/alerts" });
    fireEvent.click((await screen.findAllByTestId("alert-ack"))[0]);
    const dialog = await screen.findByTestId("ack-dialog");
    fireEvent.click(within(dialog).getByTestId("ack-dialog-confirm"));
    expect(await within(dialog).findByTestId("ack-dialog-error")).toHaveTextContent("Lakebase is unavailable");
  });

  it("empty and error states", async () => {
    stubFetch({ ...allReads(), "/api/alerts": { ...ALERTS_RESPONSE, rows: [] } });
    const { unmount } = renderWithApp(<Alerts />, { route: "/alerts" });
    expect(await screen.findByText("No open alerts")).toBeInTheDocument();
    unmount();
    stubFetch({ ...allReads(), "/api/alerts": { __reject: true } });
    renderWithApp(<Alerts />, { route: "/alerts" });
    expect(await screen.findByTestId("error-state")).toHaveTextContent("Alerts could not load");
  });
});
