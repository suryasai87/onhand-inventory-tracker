// Static guards over every source file: the effect-expression-body trap, personal identifiers and placeholder
// markers. Patterns are assembled from fragments so this file does not match its own checks.
import { describe, expect, it } from "vitest";

const RAW = import.meta.glob(["../**/*.{ts,tsx,css,json}", "!../**/static.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const files = Object.entries(RAW);
const code = files.filter(([p]) => /\.(ts|tsx)$/.test(p));
const TRAP = /use(Layout)?Effect\(\s*\(\s*\)\s*=>(?!\s*\{)/;

describe("source guards", () => {
  it("scans the whole source tree", () => {
    expect(code.length).toBeGreaterThan(60);
    expect(files.some(([p]) => p.endsWith("index.css"))).toBe(true);
  });

  it("no useEffect / useLayoutEffect with an expression body (the scrollIntoView trap)", () => {
    // An expression-bodied effect returns whatever its call returns; React then treats that value as the cleanup.
    const hits = code.flatMap(([p, src]) => src.split("\n").map((l, i) => [l, i] as const)
      .filter(([l]) => TRAP.test(l)).map(([l, i]) => `${p}:${i + 1}: ${l.trim()}`));
    expect(hits).toEqual([]);
  });

  it("the guard itself catches the trap", () => {
    expect(TRAP.test("useEffect(() => ref.current?.scrollIntoView({ block: 'center' }), [x]);")).toBe(true);
    expect(TRAP.test("useEffect(() => { ref.current?.scrollIntoView(); }, [x]);")).toBe(false);
  });

  it("no personal identifiers or company email domains in any source file", () => {
    const banned = [new RegExp(["sury", "asai"].join(""), "i"), new RegExp(["@data", "bricks\\.com"].join(""), "i")];
    const hits = files.flatMap(([p, src]) => banned.filter((re) => re.test(src)).map((re) => `${p} ${re}`));
    expect(hits).toEqual([]);
  });

  it("no placeholder markers outside test fixtures", () => {
    const marker = new RegExp(`\\b(${["TO", "DO"].join("")}|${["FIX", "ME"].join("")})\\b|${["lor", "em"].join("")}`, "i");
    const hits = files.filter(([p]) => !p.includes("__fixtures__")).filter(([, src]) => marker.test(src)).map(([p]) => p);
    expect(hits).toEqual([]);
  });
});
