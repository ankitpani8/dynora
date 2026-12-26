import { describe, expect, it } from "vitest";
import { mergeSettings, rebalance } from "./index";
import type { Holding, HoldingClass, Ledger } from "./types";

const hold = (id: string, cls: HoldingClass, value: number, extra: Partial<Holding> = {}): Holding => ({
  id, name: id, cls, place: "", mode: "value", value, units: null, priceSeriesId: null, rate: null, liq: null, payout: false, sip: null, sipSource: "cash",
  paidBy: null, includeInNW: true, estimate: false, private: false, notes: "", owners: [{ personId: "a", share: 1 }], history: [], ...extra });
// Balanced: 45 equity, 30 debt, 15 gold, 5 cash, 5 international. No spending, so no emergency reserve.
const ledger = (holdings: Holding[], income = 1000, linked: string[] = []): Ledger => ({
  people: [{ id: "a", name: "A", relation: "", color: "", risk: "balanced", income, expenses: 0, notes: "" }], holdings, prices: [],
  goals: linked.length ? [{ id: "g", personId: "a", name: "G", target: 1, date: "2030-01", notes: "", linked }] : [], settings: mergeSettings(null), today: "2026-12-26" });
const level = [hold("d", "debt_fund", 300000), hold("g", "gold", 100000), hold("c", "cash", 50000), hold("i", "intl_equity", 50000)];

describe("yearly rebalance", () => {
  it("leaves a mix inside the band alone", () => {
    expect(rebalance(ledger([hold("e", "equity_fund", 480000), ...level]), "a").state).toBe("fine");
  });
  it("sells what is over, keeps the tax back and buys what is short", () => {
    const r = rebalance(ledger([hold("e", "equity_fund", 1500000), ...level]), "a", { e: 750000 });
    // Rs 20 lakh in all: equity should be 9 lakh, so 6 lakh goes, half of it profit: (300000 - 125000) x 12.5% x 1.04
    expect(r.state).toBe("sell");
    expect(r.sales.map((s) => [s.holding.id, s.amount, s.gain])).toEqual([["e", 600000, 300000]]);
    expect(r.tax).toEqual({ min: 22750, max: 22750 });
    expect(r.buys.map((b) => b.bucket)).toEqual(["debt", "gold", "cash", "intl"]);
    const spent = r.buys.reduce((t, b) => t + b.amount, 0);
    expect(spent).toBeLessThanOrEqual(600000 - 22750);
    expect(spent).toBeGreaterThan(600000 - 22750 - 2000);
  });
  it("gives a range while the price paid is unknown", () => {
    const r = rebalance(ledger([hold("e", "equity_fund", 1500000), ...level]), "a");
    expect(r.tax).toEqual({ min: 0, max: 61750 });
  });
  it("lets new money do the work when a year of it is enough", () => {
    expect(rebalance(ledger([hold("e", "equity_fund", 600000), ...level], 100000), "a").state).toBe("wait");
  });
  it("never touches goal savings, locked money or stocks before funds", () => {
    const r = rebalance(ledger([hold("e", "equity_fund", 900000), hold("s", "equity_stock", 900000), hold("goal", "equity_fund", 900000), hold("p", "ppf", 100000)], 1000, ["goal"]), "a");
    expect(r.sales[0].holding.id).toBe("e");
    expect(r.sales.some((s) => s.holding.id === "goal" || s.holding.id === "p")).toBe(false);
    const locked = rebalance(ledger([hold("p", "ppf", 900000), hold("e", "equity_fund", 100000)]), "a");
    expect(locked.state).toBe("locked");
  });
  it("fills the emergency money before moving anything", () => {
    const l = ledger([hold("e", "equity_fund", 1500000), hold("g", "gold", 100000)], 50000);
    l.people[0].expenses = 50000;
    expect(rebalance(l, "a").state).toBe("first");
  });
  it("waits while a goal in the next years is short, or spending exceeds income", () => {
    const l = ledger([hold("e", "equity_fund", 1500000), ...level]);
    l.goals = [{ id: "g", personId: "a", name: "House", target: 5000000, date: "2027-08", notes: "", linked: [] }];
    expect(rebalance(l, "a").state).toBe("first");
    expect(rebalance(ledger([hold("e", "equity_fund", 1500000), ...level], -1000), "a").state).toBe("first");
  });
  it("ignores signal tilts: they are no reason to pay tax", () => {
    const l = ledger([hold("e", "equity_fund", 480000), ...level]);
    l.settings.views = { equity: -10, debt: 0, gold: 10, cash: 0, intl: 0 };
    expect(rebalance(l, "a").state).toBe("fine");
  });
});
