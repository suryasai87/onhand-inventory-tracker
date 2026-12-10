import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useApi } from "../hooks/useApi";
import { stubFetch } from "../test/render";
import { api, ApiError, withQuery } from "./api";
import { cover, money, qty } from "./format";

describe("api", () => {
  it("writes throw ApiError with the server's {detail, code} (and FastAPI validation lists)", async () => {
    stubFetch({ "POST /api/x": { __status: 409, __body: { detail: "stale version", code: "stale_version" } },
      "POST /api/y": { __status: 422, __body: { detail: [{ loc: ["body", "qty"], msg: "must be > 0" }] } }, "POST /api/z": { __reject: true } });
    await expect(api.post("/x", {})).rejects.toMatchObject({ status: 409, detail: "stale version", code: "stale_version" });
    await expect(api.post("/y", {})).rejects.toMatchObject({ status: 422, detail: "qty: must be > 0" });
    const e = (await api.post("/z", {}).catch((x: unknown) => x)) as ApiError;
    expect(e).toBeInstanceOf(ApiError);
    expect(e.code).toBe("network");
  });
  it("withQuery skips empty values", () => {
    expect(withQuery("/positions", { site_id: "S1", status: "", q: null })).toBe("/positions?site_id=S1");
  });
  it("formatters", () => {
    expect(money(116000)).toBe("$116.0k");
    expect(money(950)).toBe("$950");
    expect(qty(1250, "kg")).toBe("1,250 kg");
    expect(cover(4.25)).toBe("4.3 d");
    expect(cover(null)).toBe("—");
  });
});

function Probe({ path, pollMs }: { path: string | null; pollMs?: number }) {
  const r = useApi<{ source: string; n: number }>(path, { pollMs });
  return <div data-testid="probe" data-loading={String(r.loading)} data-source={r.source ?? ""}>{r.error ? `error:${r.error.detail}` : r.data ? `n=${r.data.n}` : "none"}</div>;
}

describe("useApi", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("unwraps the envelope source, polls silently and keeps the last good data when a poll fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    stubFetch({ "/api/live": () => (++n === 3 ? { __reject: true } : { source: "lakebase", as_of: null, n }) });
    render(<Probe path="/live" pollMs={5000} />);
    await vi.waitFor(() => expect(screen.getByTestId("probe")).toHaveTextContent("n=1"));
    expect(screen.getByTestId("probe")).toHaveAttribute("data-source", "lakebase");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await vi.waitFor(() => expect(screen.getByTestId("probe")).toHaveTextContent("n=2"));
    expect(screen.getByTestId("probe")).toHaveAttribute("data-loading", "false");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); // the 3rd call fails
    expect(screen.getByTestId("probe")).toHaveTextContent("n=2");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await vi.waitFor(() => expect(screen.getByTestId("probe")).toHaveTextContent("n=4"));
  });

  it("null path skips the request; errors surface on first load", async () => {
    const { calls } = stubFetch({ "/api/bad": { __status: 500, __body: { detail: "boom", code: "error" } } });
    const { rerender } = render(<Probe path={null} />);
    expect(calls).toHaveLength(0);
    rerender(<Probe path="/bad" />);
    expect(await screen.findByText("error:boom")).toBeInTheDocument();
  });
});
