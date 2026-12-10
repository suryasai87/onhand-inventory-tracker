import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ADMINS, allReads, DELIVERY, err, ME_ADMIN, ME_USER, ROUTING } from "../../test/fixtures";
import { renderWithApp, stubFetch } from "../../test/render";
import { diffLines } from "./AuditTab";
import { validateDelivery } from "./DeliveryTab";
import Settings from "./Settings";

const meLoaded = async (calls: { url: string }[]) => {
  await waitFor(() => expect(calls.some((c) => c.url === "/api/me")).toBe(true));
  await new Promise((r) => setTimeout(r, 30));
};

describe("Routing & Settings — responsibility matrix", () => {
  it("admins edit a cell through a reason dialog (PUT /api/routing)", async () => {
    const { writes } = stubFetch({ ...allReads(ME_ADMIN), "PUT /api/routing": ROUTING });
    renderWithApp(<Settings />, { route: "/settings" });
    const matrix = await screen.findByTestId("routing-matrix");
    await waitFor(() => expect(within(matrix).getAllByTestId("routing-select").length).toBe(6));
    const ral = within(matrix).getAllByTestId("routing-row").find((r) => r.getAttribute("data-site") === "S-RAL")!;
    const approver = within(ral).getByRole("combobox", { name: "Approver for RAL" });
    expect(approver).toHaveValue("C-02");
    fireEvent.change(approver, { target: { value: "C-03" } });
    const dialog = await screen.findByTestId("routing-dialog");
    expect(dialog).toHaveTextContent("Aoife Byrne");
    expect(within(dialog).getByTestId("routing-dialog-confirm")).toBeDisabled();
    fireEvent.change(within(dialog).getByTestId("routing-dialog-reason"), { target: { value: "Cover while Marcus is out" } });
    fireEvent.click(within(dialog).getByTestId("routing-dialog-confirm"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: "PUT", url: "/api/routing",
      body: { site_id: "S-RAL", category: null, responsibility: "APPROVER", contact_id: "C-03", reason: "Cover while Marcus is out" } });
  });

  it("expanding a site shows per-category overrides", async () => {
    stubFetch(allReads(ME_ADMIN));
    renderWithApp(<Settings />, { route: "/settings" });
    const matrix = await screen.findByTestId("routing-matrix");
    fireEvent.click(within(matrix).getAllByTestId("routing-expand")[0]);
    const rows = within(matrix).getAllByTestId("routing-override-row");
    expect(rows).toHaveLength(2);
    await waitFor(() => expect(within(rows[0]).getByRole("combobox", { name: "Alert owner for RAL · API" })).toHaveValue("C-03"));
    expect(within(rows[1]).getByRole("combobox", { name: "Alert owner for RAL · Excipient" })).toHaveValue("");
  });

  it("non-admins see a read-only matrix, no contact editing, no admin tab", async () => {
    const { calls } = stubFetch(allReads(ME_USER));
    renderWithApp(<Settings />, { route: "/settings" });
    const matrix = await screen.findByTestId("routing-matrix");
    await meLoaded(calls);
    expect(within(matrix).queryAllByTestId("routing-select")).toHaveLength(0);
    expect(within(matrix).getByTestId("routing-readonly")).toBeInTheDocument();
    expect(matrix).toHaveTextContent("Priya Raman");
    expect(screen.queryByTestId("tab-admins")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("tab-contacts"));
    expect(await screen.findByTestId("contacts-table")).toBeInTheDocument();
    expect(screen.queryByTestId("contact-add")).not.toBeInTheDocument();
    expect(screen.queryByTestId("contact-edit")).not.toBeInTheDocument();
  });

  it("error state", async () => {
    stubFetch({ ...allReads(), "/api/routing": { __reject: true } });
    renderWithApp(<Settings />, { route: "/settings" });
    expect(await screen.findByTestId("error-state")).toHaveTextContent("The responsibility matrix could not load");
  });
});

describe("Routing & Settings — contacts", () => {
  it("lists contacts with workspace-user badges; admins add one (validated)", async () => {
    const { writes } = stubFetch({ ...allReads(ME_ADMIN), "POST /api/contacts": { contact: { ...ROUTING.contacts[0], contact_id: "C-09" } } });
    renderWithApp(<Settings />, { route: "/settings?tab=contacts" });
    const table = await screen.findByTestId("contacts-table");
    expect(within(table).getAllByTestId("ws-badge").map((b) => b.textContent)).toEqual(["Workspace user", "Not a workspace user", "Not checked"]);
    fireEvent.click(await screen.findByTestId("contact-add"));
    const dialog = await screen.findByTestId("contact-dialog");
    fireEvent.click(within(dialog).getByTestId("contact-save"));
    expect(await within(dialog).findByText("Enter a valid email address")).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
    fireEvent.change(within(dialog).getByTestId("contact-name"), { target: { value: "Ravi Patel" } });
    fireEvent.change(within(dialog).getByTestId("contact-email"), { target: { value: "ravi.patel@example.com" } });
    fireEvent.change(within(dialog).getByTestId("contact-title"), { target: { value: "QA approver" } });
    fireEvent.click(within(dialog).getByTestId("contact-save"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ full_name: "Ravi Patel", email: "ravi.patel@example.com", title: "QA approver", phone: null, active: true });
  });
});

describe("Routing & Settings — email delivery", () => {
  it("validation: redirect needs an address, numbers are whole, reason required", () => {
    const f = { mode: "redirect" as const, redirect_to: "", rate: "30", coalesce: "60", sim: false, simInterval: "60" };
    expect(validateDelivery(f, "ok reason").redirect_to).toBeTruthy();
    expect(validateDelivery({ ...f, redirect_to: "a@example.com", rate: "0" }, "ok reason").rate).toBeTruthy();
    expect(Object.values(validateDelivery({ ...f, redirect_to: "a@example.com" }, "ok reason")).every((v) => v === null)).toBe(true);
    expect(validateDelivery({ ...f, mode: "off" }, "").reason).toBeTruthy();
  });

  it("admin: Use my email, save with reason, dispatcher panel, run assessment, reset demo with confirm + reason", async () => {
    const { writes } = stubFetch({ ...allReads(ME_ADMIN), "PUT /api/settings/delivery": DELIVERY, "POST /api/assess": { assessed: 55, events: [] }, "POST /api/demo/reset": { ok: true } });
    renderWithApp(<Settings />, { route: "/settings?tab=delivery" });
    const form = await screen.findByTestId("delivery-form");
    expect(screen.getByTestId("dispatcher-ready")).toHaveTextContent("Yes");
    expect(within(screen.getByTestId("sql-alerts")).getByRole("link", { name: /open/ })).toHaveAttribute("target", "_blank");
    fireEvent.change(within(form).getByTestId("redirect-to"), { target: { value: "" } });
    fireEvent.click(await screen.findByTestId("use-my-email"));
    expect(within(form).getByTestId("redirect-to")).toHaveValue("dana.admin@example.com");
    fireEvent.click(within(form).getByTestId("mode-direct"));
    fireEvent.click(within(form).getByTestId("delivery-save"));
    expect(await within(form).findByText(/Give a reason/)).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
    fireEvent.change(within(form).getByTestId("delivery-reason"), { target: { value: "Go live" } });
    fireEvent.click(within(form).getByTestId("delivery-save"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ mode: "direct", redirect_to: "dana.admin@example.com", rate_limit_per_hour: 30, coalesce_seconds: 60, simulator_enabled: false, simulator_interval_s: 60, reason: "Go live" });
    fireEvent.click(screen.getByTestId("run-assess"));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(await screen.findByTestId("assess-events-empty")).toHaveTextContent("Assessed 55 positions");
    fireEvent.click(screen.getByTestId("reset-demo"));
    const dialog = await screen.findByTestId("reset-dialog");
    expect(within(dialog).getByTestId("reset-dialog-confirm")).toBeDisabled();
    fireEvent.change(within(dialog).getByTestId("reset-dialog-reason"), { target: { value: "Fresh demo" } });
    fireEvent.click(within(dialog).getByTestId("reset-dialog-confirm"));
    await waitFor(() => expect(writes()).toHaveLength(3));
    expect(writes()[2]).toMatchObject({ url: "/api/demo/reset", body: { reason: "Fresh demo" } });
  });

  it("non-admin: read-only delivery settings, no save, no admin actions", async () => {
    const { calls } = stubFetch(allReads(ME_USER));
    renderWithApp(<Settings />, { route: "/settings?tab=delivery" });
    await screen.findByTestId("delivery-form");
    await meLoaded(calls);
    expect(screen.getByTestId("delivery-readonly")).toBeInTheDocument();
    expect(screen.queryByTestId("delivery-save")).not.toBeInTheDocument();
    expect(screen.queryByTestId("use-my-email")).not.toBeInTheDocument();
    expect(screen.queryByTestId("admin-actions")).not.toBeInTheDocument();
    expect(screen.getByTestId("mode-redirect")).toBeDisabled();
  });
});

describe("Routing & Settings — app admins", () => {
  it("lists admins with source badges; non-removable rows are greyed; remove needs a reason", async () => {
    const { writes } = stubFetch({ ...allReads(ME_ADMIN), "DELETE /api/admins/": { ...ADMINS, admins: ADMINS.admins.slice(0, 1) } });
    renderWithApp(<Settings />, { route: "/settings?tab=admins" });
    const rows = await screen.findAllByTestId("admin-row");
    expect(rows.map((r) => within(r).getByTestId("admin-source").textContent)).toEqual(["Deployer", "Granted"]);
    expect(within(rows[0]).getByTestId("admin-remove")).toBeDisabled();
    expect(rows[0]).toHaveClass("opacity-70");
    fireEvent.click(within(rows[1]).getByTestId("admin-remove"));
    const dialog = await screen.findByTestId("remove-admin-dialog");
    fireEvent.change(within(dialog).getByTestId("remove-admin-dialog-reason"), { target: { value: "Demo over" } });
    fireEvent.click(within(dialog).getByTestId("remove-admin-dialog-confirm"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: "DELETE", url: "/api/admins/lee.ops%40example.com?reason=Demo+over" });
  });

  it("search-as-you-type (debounced) suggests workspace users; picking one + reason adds them", async () => {
    const { calls, writes } = stubFetch({ ...allReads(ME_ADMIN), "POST /api/admins": ADMINS });
    renderWithApp(<Settings />, { route: "/settings?tab=admins" });
    const input = await screen.findByTestId("admin-search");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "jo" } });
    expect(calls.some((c) => c.url.startsWith("/api/directory/workspace-users"))).toBe(false); // debounced
    const list = await screen.findByTestId("admin-suggestions", {}, { timeout: 2000 });
    expect(calls.filter((c) => c.url.startsWith("/api/directory/workspace-users"))).toHaveLength(1);
    expect(calls.find((c) => c.url.startsWith("/api/directory/workspace-users"))!.url).toBe("/api/directory/workspace-users?q=jo");
    fireEvent.mouseDown(within(list).getByText("Jordan Kim"));
    expect(input).toHaveValue("jordan.kim@example.com");
    fireEvent.click(screen.getByTestId("admin-add"));
    expect(await screen.findByText(/Give a reason/)).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("admin-reason"), { target: { value: "Site lead" } });
    fireEvent.click(screen.getByTestId("admin-add"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ email: "jordan.kim@example.com", reason: "Site lead" });
  });

  it("any typed email is allowed; a 409 shows the server's reason", async () => {
    stubFetch({ ...allReads(ME_ADMIN), "POST /api/admins": err(409, "Already an admin", "conflict") });
    renderWithApp(<Settings />, { route: "/settings?tab=admins" });
    fireEvent.change(await screen.findByTestId("admin-search"), { target: { value: "someone@example.org" } });
    fireEvent.change(screen.getByTestId("admin-reason"), { target: { value: "Needed" } });
    fireEvent.click(screen.getByTestId("admin-add"));
    expect(await screen.findByTestId("toast-error")).toHaveTextContent("Already an admin");
  });
});

describe("Routing & Settings — audit", () => {
  it("renders who / what / why and the before → after change", async () => {
    stubFetch(allReads(ME_ADMIN));
    renderWithApp(<Settings />, { route: "/settings?tab=audit" });
    const table = await screen.findByTestId("audit-table");
    expect(table).toHaveTextContent("threshold.update");
    expect(table).toHaveTextContent("reorder_point: 200 → 250");
    expect(table).not.toHaveTextContent("max_level");
    expect(diffLines(null, { a: 1 })).toEqual(["a: ∅ → 1"]);
  });
});
