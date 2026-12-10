import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { allReads, DRAFT, err, EVENTS, request } from "../../test/fixtures";
import { renderWithApp, stubFetch } from "../../test/render";
import RaiseRequest from "./RaiseRequest";

describe("Raise replenishment", () => {
  it("email deep link (?alert_id=) loads the pre-filled draft", async () => {
    const { calls } = stubFetch(allReads());
    renderWithApp(<RaiseRequest />, { route: "/replenishment/new?alert_id=A-1" });
    expect(await screen.findByTestId("draft-qty")).toHaveValue(800);
    expect(screen.getByTestId("draft-needby")).toHaveValue("2026-12-30");
    expect(screen.getByTestId("draft-context")).toHaveTextContent("Northwind Fine Chemicals");
    expect(within(screen.getByTestId("draft-context")).getByTestId("alert-ref")).toHaveTextContent("AL-2051");
    expect(calls.some((c) => c.url === "/api/requests/draft?alert_id=A-1")).toBe(true);
  });

  it("Submit for approval posts submit=true with the alert and navigates to the new request", async () => {
    const { writes } = stubFetch({ ...allReads(), "POST /api/requests": { request: request({ request_no: "RR-10070", status: "SUBMITTED" }), events: EVENTS } });
    renderWithApp(<RaiseRequest />, { route: "/replenishment/new?site_id=S-RAL&material_id=M-API-01" });
    fireEvent.change(await screen.findByTestId("draft-qty"), { target: { value: "850" } });
    fireEvent.change(screen.getByTestId("draft-note"), { target: { value: "Campaign" } });
    fireEvent.click(screen.getByTestId("draft-submit"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ site_id: "S-RAL", material_id: "M-API-01", qty: 850, need_by_date: "2026-12-30", note: "Campaign", alert_id: "A-1", submit: true });
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/replenishment?focus=RR-10070"));
  });

  it("Save draft posts submit=false; invalid quantity is blocked", async () => {
    const { writes } = stubFetch({ ...allReads(), "POST /api/requests": { request: request({ request_no: "RR-10071" }), events: [] } });
    renderWithApp(<RaiseRequest />, { route: "/replenishment/new?site_id=S-RAL&material_id=M-API-01" });
    fireEvent.change(await screen.findByTestId("draft-qty"), { target: { value: "0" } });
    fireEvent.click(screen.getByTestId("draft-save"));
    expect(await screen.findByText("Quantity must be more than 0")).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
    fireEvent.change(screen.getByTestId("draft-qty"), { target: { value: "210" } });
    expect(screen.getByTestId("draft-warnings")).toHaveTextContent("Not a multiple of 50 kg");
    fireEvent.click(screen.getByTestId("draft-save"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toMatchObject({ qty: 210, submit: false });
  });

  it("an existing open request shows a banner linking to it instead of the form", async () => {
    stubFetch({ ...allReads(), "/api/requests/draft": { ...DRAFT, existing_open_request: { request_id: "R-2", request_no: "RR-10062", status: "SUBMITTED", qty: 600 } } });
    renderWithApp(<RaiseRequest />, { route: "/replenishment/new?alert_id=A-2" });
    const banner = await screen.findByTestId("existing-request-banner");
    expect(banner).toHaveTextContent("RR-10062");
    expect(screen.queryByTestId("draft-form")).not.toBeInTheDocument();
    expect(within(banner).getByTestId("existing-request-link")).toHaveAttribute("href", "/replenishment?focus=RR-10062");
  });

  it("a 409 on create refetches the draft (which then shows the open request)", async () => {
    let n = 0;
    const { calls } = stubFetch({ ...allReads(), "POST /api/requests": err(409, "A request is already open for this position", "already_open"),
      "/api/requests/draft": () => (n++ === 0 ? DRAFT : { ...DRAFT, existing_open_request: { request_id: "R-9", request_no: "RR-10099", status: "DRAFT", qty: 800 } }) });
    renderWithApp(<RaiseRequest />, { route: "/replenishment/new?alert_id=A-1" });
    fireEvent.click(await screen.findByTestId("draft-submit"));
    expect(await screen.findByTestId("toast-error")).toHaveTextContent("A request is already open");
    expect(await screen.findByTestId("existing-request-banner")).toHaveTextContent("RR-10099");
    expect(calls.filter((c) => c.url.startsWith("/api/requests/draft")).length).toBe(2);
  });

  it("without a position it offers a site → material picker", async () => {
    stubFetch(allReads());
    renderWithApp(<RaiseRequest />, { route: "/replenishment/new" });
    const picker = await screen.findByTestId("position-picker");
    fireEvent.change(within(picker).getByTestId("pick-site"), { target: { value: "S-COR" } });
    fireEvent.change(within(picker).getByTestId("pick-material"), { target: { value: "M-CON-04" } });
    fireEvent.click(within(picker).getByTestId("pick-go"));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/replenishment/new?site_id=S-COR&material_id=M-CON-04"));
  });

  it("error state", async () => {
    stubFetch({ ...allReads(), "/api/requests/draft": { __reject: true } });
    renderWithApp(<RaiseRequest />, { route: "/replenishment/new?alert_id=A-1" });
    expect(await screen.findByTestId("error-state")).toBeInTheDocument();
  });
});
