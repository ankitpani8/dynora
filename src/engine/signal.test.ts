import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, applySignal, isActive, parseSignal, splitEquity } from "./index";

const TODAY = "2027-01-05";
const row = (p: Record<string, unknown> = {}) => ({
  source: "InvestBot", as_of: "2027-01-01", status: "live", views: { equity: 5, gold: -3 },
  payload: { version: 1, assumptions: { equity: { ret: 10.1, vol: 21.6 } },
    sleeve: { name: "Sleeve", benchmark: "NIFTY 500", max_share_of_equity: 25, paper_months: 14, holdings: ["AAA", "BBB"] } },
  ...p,
});
const both = { tilts: true, assumptions: true };

describe("InvestBot signal", () => {
  it("acts only on a live, recent signal", () => {
    expect(isActive(parseSignal(row()), TODAY)).toBe(true);
    expect(isActive(parseSignal(row({ status: "paper" })), TODAY)).toBe(false);
    expect(isActive(parseSignal(row({ as_of: "2026-11-01" })), TODAY)).toBe(false);
    expect(isActive(null, TODAY)).toBe(false);
  });

  it("treats a row from before migration 0002 as research", () => {
    const s = parseSignal({ source: "InvestBot", as_of: "2027-01-01", views: { equity: 5 } })!;
    expect(s.status).toBe("research");
    expect(applySignal(DEFAULT_SETTINGS, s, both, TODAY).views.equity).toBe(0);
  });

  it("keeps the user's own tilts while the signal is on paper", () => {
    const mine = { ...DEFAULT_SETTINGS, views: { ...DEFAULT_SETTINGS.views, gold: 4 } };
    const out = applySignal(mine, parseSignal(row({ status: "paper" })), both, TODAY);
    expect(out.views).toEqual(mine.views);
    expect(out.signalSource).toContain("paper trading");
  });

  it("applies tilts and assumptions only where opted in, without mutating settings", () => {
    const before = JSON.stringify(DEFAULT_SETTINGS);
    const s = parseSignal(row());
    expect(applySignal(DEFAULT_SETTINGS, s, both, TODAY).views).toMatchObject({ equity: 5, gold: -3, debt: 0 });
    expect(applySignal(DEFAULT_SETTINGS, s, both, TODAY).assumptions.equity).toEqual({ ret: 10.1, vol: 21.6 });
    const off = applySignal(DEFAULT_SETTINGS, s, { tilts: false, assumptions: false }, TODAY);
    expect(off.views.equity).toBe(0);
    expect(off.assumptions.equity).toEqual(DEFAULT_SETTINGS.assumptions.equity);
    expect(JSON.stringify(DEFAULT_SETTINGS)).toBe(before);
  });

  it("clamps tilts and the sleeve, and drops implausible assumptions", () => {
    const s = parseSignal(row({ views: { equity: 90, debt: "x" }, payload: { assumptions: { equity: { ret: 40, vol: 10 } }, sleeve: { max_share_of_equity: 100, holdings: ["A", 3] } } }))!;
    expect(s.views.equity).toBe(10);
    expect(s.views.debt).toBe(0);
    expect(s.assumptions.equity).toBeUndefined();
    expect(s.sleeve).toMatchObject({ maxShare: 25, holdings: ["A"] });
    expect(parseSignal({ nonsense: 1 })).toBeNull();
  });

  it("sends all equity money to the fund unless live and opted in", () => {
    const s = parseSignal(row());
    expect(splitEquity(30000, s, true, TODAY)).toEqual({ sleeve: 7500, fund: 22500 });
    expect(splitEquity(30000, s, false, TODAY)).toEqual({ sleeve: 0, fund: 30000 });
    expect(splitEquity(30000, parseSignal(row({ status: "paper" })), true, TODAY).sleeve).toBe(0);
  });
});
