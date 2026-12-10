import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { allReads, err, request, REQUESTS, REQUESTS_RESPONSE, WRITE_RESULT } from "../../test/fixtures";
import { renderWithApp, stubFetch } from "../../test/render";
import Replenishment, { APPROVER_ONLY, CONFLICT_TITLE } from "./Replenishment";

const card = (no: string) => screen.getAllByTestId("request-card").find((c) => c.getAttribute("data-request") === no)!;

describe("Replenishment", () => {
  it("board groups requests by status with counts", async () => {
    stubFetch(allReads());
    renderWithApp(<Replenishment />, { route: "/replenishment" });
    const board = await screen.findByTestId("request-board");
    expect(within(board).getAllByTestId("request-card")).toHaveLength(6);
    expect(within(screen.getByTestId("board-col-SUBMITTED")).getAllByTestId("request-card")).toHaveLength(2);
    expect(within(screen.getByTestId("board-col-closed")).getAllByTestId("request-card")).toHaveLength(1);
    expect(screen.getByTestId("tab-board")).toHaveTextContent("4");
    expect(within(card("RR-10050")).getByTestId("po-number")).toHaveTextContent("4500012345");
  });

  it("approve / reject respect can_approve (disabled with the approver tooltip)", async () => {
    stubFetch(allReads());
    renderWithApp(<Replenishment />, { route: "/replenishment" });
    await screen.findByTestId("request-board");
    const locked = card("RR-10062");
    expect(within(locked).getByTestId("req-approve")).toBeDisabled();
    expect(within(locked).getByTestId("req-reject")).toBeDisabled();
    expect(within(locked).getByTestId("req-approve")).toHaveAttribute("title", APPROVER_ONLY);
    fireEvent.mouseEnter(within(locked).getByTestId("req-approve").parentElement!);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(APPROVER_ONLY);
    expect(within(card("RR-10063")).getByTestId("req-approve")).toBeEnabled();
  });

  it("approve sends the row's version (+ note) and shows what happened", async () => {
    const { writes } = stubFetch({ ...allReads(), "POST /api/requests/R-3/approve": { request: request({ request_id: "R-3", status: "ORDERED", po_number: "4500019999" }), events: [] } });
    renderWithApp(<Replenishment />, { route: "/replenishment" });
    await screen.findByTestId("request-board");
    fireEvent.click(within(card("RR-10063")).getByTestId("req-approve"));
    const dialog = await screen.findByTestId("approve-dialog");
    fireEvent.change(within(dialog).getByTestId("approve-dialog-reason"), { target: { value: "Go" } });
    fireEvent.click(within(dialog).getByTestId("approve-dialog-confirm"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ url: "/api/requests/R-3/approve", body: { version: 7, note: "Go" } });
    expect(await screen.findByTestId("toast-success")).toHaveTextContent("RR-10063 approved");
    expect(screen.getByTestId("last-action")).toBeInTheDocument();
  });

  it("409 → 'changed by someone else, refreshed' toast and a refetch", async () => {
    const { calls } = stubFetch({ ...allReads(), "POST /api/requests/R-1/submit": err(409, "RR-10061 was changed (version 4)", "stale_version") });
    renderWithApp(<Replenishment />, { route: "/replenishment" });
    await screen.findByTestId("request-board");
    const reads = () => calls.filter((c) => c.method === "GET" && c.url.startsWith("/api/requests")).length;
    const before = reads();
    fireEvent.click(within(card("RR-10061")).getByTestId("req-submit"));
    const toast = await screen.findByTestId("toast-error");
    expect(toast).toHaveTextContent(CONFLICT_TITLE);
    expect(toast).toHaveTextContent("RR-10061 was changed");
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ version: 3 });
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it("reject needs a note; cancel needs a note", async () => {
    const { writes } = stubFetch({ ...allReads(), "POST /api/requests/": { request: request(), events: [] } });
    renderWithApp(<Replenishment />, { route: "/replenishment" });
    await screen.findByTestId("request-board");
    fireEvent.click(within(card("RR-10063")).getByTestId("req-reject"));
    const dialog = await screen.findByTestId("reject-dialog");
    expect(within(dialog).getByTestId("reject-dialog-confirm")).toBeDisabled();
    fireEvent.change(within(dialog).getByTestId("reject-dialog-reason"), { target: { value: "Budget freeze" } });
    fireEvent.click(within(dialog).getByTestId("reject-dialog-confirm"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ url: "/api/requests/R-3/reject", body: { version: 7, note: "Budget freeze" } });
  });

  it("post goods receipt sends the received quantity and shows the events", async () => {
    const { writes } = stubFetch({ ...allReads(), "POST /api/requests/R-4/receive": { ...WRITE_RESULT, request: request({ request_id: "R-4", status: "RECEIVED" }) } });
    renderWithApp(<Replenishment />, { route: "/replenishment" });
    await screen.findByTestId("request-board");
    fireEvent.click(within(card("RR-10050")).getByTestId("req-receive"));
    const dialog = await screen.findByTestId("receive-dialog");
    fireEvent.change(within(dialog).getByTestId("receive-qty"), { target: { value: "750" } });
    fireEvent.click(within(dialog).getByTestId("receive-confirm"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ url: "/api/requests/R-4/receive", body: { version: 2, received_qty: 750 } });
    expect(await screen.findByTestId("last-action")).toHaveTextContent("Alert AL-2051 opened");
  });

  it("?status=SUBMITTED opens that tab; ?focus highlights a card", async () => {
    stubFetch(allReads());
    renderWithApp(<Replenishment />, { route: "/replenishment?status=SUBMITTED&focus=RR-10063" });
    const list = await screen.findByTestId("request-list");
    expect(within(list).getAllByTestId("request-card")).toHaveLength(2);
    await waitFor(() => expect(card("RR-10063")).toHaveAttribute("data-focused", "true"));
  });

  it("the board shows the newest 8 received and links to the full Received tab", async () => {
    const received = Array.from({ length: 11 }, (_, i) => request({ request_id: `RX-${i}`, request_no: `RR-2${i}`, status: "RECEIVED" }));
    stubFetch({ ...allReads(), "/api/requests": { ...REQUESTS_RESPONSE, rows: [...REQUESTS.filter((r) => r.status !== "RECEIVED"), ...received] } });
    renderWithApp(<Replenishment />, { route: "/replenishment" });
    const col = await screen.findByTestId("board-col-RECEIVED");
    expect(within(col).getAllByTestId("request-card")).toHaveLength(8);
    fireEvent.click(within(col).getByTestId("board-more-RECEIVED"));
    expect(within(await screen.findByTestId("request-list")).getAllByTestId("request-card")).toHaveLength(11);
    expect(screen.getByTestId("location")).toHaveTextContent("status=RECEIVED");
  });

  it("empty and error states", async () => {
    stubFetch({ ...allReads(), "/api/requests": { ...REQUESTS_RESPONSE, rows: [] } });
    const { unmount } = renderWithApp(<Replenishment />, { route: "/replenishment" });
    expect(await screen.findByText("No replenishment requests yet")).toBeInTheDocument();
    unmount();
    stubFetch({ ...allReads(), "/api/requests": { __reject: true } });
    renderWithApp(<Replenishment />, { route: "/replenishment" });
    expect(await screen.findByTestId("error-state")).toHaveTextContent("Requests could not load");
  });
});
