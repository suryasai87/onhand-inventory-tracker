import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { AppStateProvider } from "../context/AppState";
import { ToastProvider } from "../context/Toast";
import { ROUTES } from "../routes";
import { allReads, ME_ADMIN, ME_USER } from "../test/fixtures";
import { stubFetch } from "../test/render";
import { NAV } from "./nav";

function boot(path: string, me = ME_ADMIN, extra: Record<string, unknown> = {}) {
  stubFetch({ ...allReads(me), ...extra });
  const router = createMemoryRouter(ROUTES, { initialEntries: [path] });
  return render(<ToastProvider><AppStateProvider><RouterProvider router={router} /></AppStateProvider></ToastProvider>);
}

describe("app shell", () => {
  it("lists the pages in the required order, How It Works first, and marks the active page", async () => {
    boot("/how-it-works");
    expect(await screen.findByTestId("how-it-works", {}, { timeout: 5000 })).toBeInTheDocument();
    const order = NAV.flatMap((s) => s.items.map((i) => i.label));
    expect(order).toEqual(["How It Works", "Control Tower", "On-hand Inventory", "Alerts", "Replenishment", "Email Outbox", "Plant-floor Simulator", "Routing & Settings", "Data Model"]);
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs.indexOf("/how-it-works")).toBeLessThan(hrefs.indexOf("/inventory"));
    expect(screen.getByTestId("nav-how-it-works")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("nav-control-tower")).not.toHaveAttribute("aria-current");
  });

  it("navbar: title, signed-in user with the Admin badge, store tier pill, theme + sidebar collapse persisted", async () => {
    boot("/how-it-works");
    expect(within(screen.getByTestId("navbar")).getByText("On-hand Inventory Tracker")).toBeInTheDocument();
    expect(await screen.findByTestId("user-chip")).toHaveTextContent("Dana Admin");
    expect(screen.getByTestId("admin-badge")).toHaveTextContent("Admin");
    expect(await screen.findByTestId("navbar-source")).toHaveTextContent("Lakebase");
    fireEvent.click(screen.getByTestId("theme-toggle"));
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(localStorage.getItem("oit-theme")).toBe("light");
    fireEvent.click(screen.getByTestId("theme-toggle"));
    expect(localStorage.getItem("oit-theme")).toBe("dark");
    fireEvent.click(screen.getByTestId("sidebar-collapse"));
    expect(screen.getByTestId("sidebar")).toHaveAttribute("data-collapsed", "true");
    expect(localStorage.getItem("oit-sidebar-collapsed")).toBe("true");
  });

  it("no Admin badge for a regular user", async () => {
    boot("/how-it-works", ME_USER);
    expect(await screen.findByTestId("user-chip")).toHaveTextContent("Sam Viewer");
    expect(screen.queryByTestId("admin-badge")).not.toBeInTheDocument();
  });

  it("every registered page renders inside the shell (lazy routes + per-route error boundary)", async () => {
    const paths = [...NAV.flatMap((s) => s.items.map((i) => i.path)), "/inventory/S-RAL/M-API-01", "/replenishment/new?alert_id=A-1", "/no-such-page"];
    const missing: string[] = [];
    for (const p of paths) {
      const { unmount } = boot(p);
      try {
        await waitFor(() => {
          expect(document.querySelector("[data-testid=page-skeleton]")).toBeNull();
          expect(document.querySelector("main h1")).not.toBeNull();
          expect(document.querySelector("main [data-testid=error-boundary]")).toBeNull();
        }, { timeout: 6000 });
      } catch {
        missing.push(p);
      }
      unmount();
    }
    expect(missing).toEqual([]);
  }, 60000);

  it("unknown routes show the not-found page", async () => {
    boot("/nope");
    expect(await screen.findByTestId("not-found", {}, { timeout: 5000 })).toHaveTextContent("/nope");
  });
});

describe("ErrorBoundary", () => {
  it("a throwing page renders an error panel instead of blanking the app", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const Boom = () => { throw new Error("kaboom"); };
    render(<div><span>still here</span><ErrorBoundary label="This page"><Boom /></ErrorBoundary></div>);
    expect(screen.getByTestId("error-boundary")).toHaveTextContent("kaboom");
    expect(screen.getByText("still here")).toBeInTheDocument();
    spy.mockRestore();
  });
});
