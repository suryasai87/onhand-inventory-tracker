import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { allReads, ME_USER, notification, NOTIFICATION_DETAIL, NOTIFICATIONS_RESPONSE } from "../../test/fixtures";
import { renderWithApp, stubFetch } from "../../test/render";
import Outbox from "./Outbox";

describe("Email Outbox", () => {
  it("lists every email with kind, recipient → delivered_to, live status, channel and job-run link", async () => {
    stubFetch(allReads());
    renderWithApp(<Outbox />, { route: "/notifications" });
    const table = await screen.findByTestId("outbox-table");
    const rows = within(table).getAllByTestId("data-row");
    expect(rows).toHaveLength(4);
    expect(within(rows[0]).getByTestId("redirected")).toHaveTextContent("dana.admin@example.com");
    expect(within(table).getAllByTestId("channel-badge").map((b) => b.textContent)).toEqual(expect.arrayContaining(["Databricks SQL Alert", "Outbox"]));
    const run = within(table).getByTestId("run-link");
    expect(run).toHaveAttribute("href", "https://workspace.example.com/jobs/1/runs/918273");
    expect(run).toHaveAttribute("target", "_blank");
    const pending = within(table).getAllByTestId("notification-status-chip").find((c) => c.textContent === "Pending")!;
    expect(pending).toHaveClass("pulse-soft");
    expect(screen.getByTestId("outbox-counts")).toHaveTextContent("Failed1");
  });

  it("row click renders body_html inside a sandboxed iframe without scripts", async () => {
    stubFetch(allReads());
    renderWithApp(<Outbox />, { route: "/notifications" });
    fireEvent.click(within(await screen.findByTestId("outbox-table")).getAllByTestId("data-row")[0]);
    const frame = await screen.findByTestId("email-preview");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame).toHaveAttribute("sandbox");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-scripts");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(frame.getAttribute("srcdoc")).toBe(NOTIFICATION_DETAIL.body_html);
    expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined();
    expect(screen.getByTestId("email-drawer")).toHaveTextContent("redirected");
  });

  it("Send test email to me posts and confirms", async () => {
    const { writes } = stubFetch({ ...allReads(), "POST /api/notifications/test": { notification: notification({ kind: "TEST", status: "PENDING" }) } });
    renderWithApp(<Outbox />, { route: "/notifications" });
    fireEvent.click(await screen.findByTestId("send-test"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].url).toBe("/api/notifications/test");
    expect(await screen.findByTestId("toast-success")).toHaveTextContent("Test email queued");
  });

  it("admins can retry FAILED emails; others cannot see Retry", async () => {
    const { writes } = stubFetch({ ...allReads(), "POST /api/notifications/N-4/retry": { notification: notification({ notification_id: "N-4", status: "PENDING" }) } });
    const { unmount } = renderWithApp(<Outbox />, { route: "/notifications" });
    const retry = await screen.findByTestId("retry");
    fireEvent.click(retry);
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].url).toBe("/api/notifications/N-4/retry");
    unmount();
    const { calls } = stubFetch(allReads(ME_USER));
    renderWithApp(<Outbox />, { route: "/notifications" });
    await screen.findByTestId("outbox-table");
    await waitFor(() => expect(calls.some((c) => c.url === "/api/me")).toBe(true));
    await new Promise((r) => setTimeout(r, 30)); // /api/me answered → isAdmin is settled
    expect(screen.queryByTestId("retry")).not.toBeInTheDocument();
  });

  it("status filter narrows the table", async () => {
    stubFetch(allReads());
    renderWithApp(<Outbox />, { route: "/notifications" });
    await screen.findByTestId("outbox-table");
    fireEvent.change(screen.getByTestId("outbox-status"), { target: { value: "SIMULATED" } });
    expect(within(screen.getByTestId("outbox-table")).getAllByTestId("data-row")).toHaveLength(1);
  });

  it("empty and error states", async () => {
    stubFetch({ ...allReads(), "/api/notifications": { ...NOTIFICATIONS_RESPONSE, rows: [] } });
    const { unmount } = renderWithApp(<Outbox />, { route: "/notifications" });
    expect(await screen.findByText("No emails yet")).toBeInTheDocument();
    unmount();
    stubFetch({ ...allReads(), "/api/notifications": { __reject: true } });
    renderWithApp(<Outbox />, { route: "/notifications" });
    expect(await screen.findByTestId("error-state")).toHaveTextContent("The outbox could not load");
  });
});
