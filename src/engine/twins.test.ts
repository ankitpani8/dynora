// Digital twins: random households through the real rules engine, looking for results that can't be right.
// CI runs 5,000. TWINS=300000 npx vitest run src/engine/twins.test.ts runs more. TWINS_OUT=file writes cases for InvestBot,
// whose own twins must follow the same rule (tests/fixtures/dynora_rule.json there).
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applySignal, CLASSES, factor, liqOf, LT, mergeSettings, parseSignal, rebalance, recommend, scopeCashflow, simulate, splitEquity, targetWeights, valueOf } from "./index";
import type { Goal, Holding, HoldingClass, Ledger, LongTermBucket, Person, Risk } from "./types";

const env = (globalThis as any).process?.env ?? {};
const N = Number(env.TWINS ?? 5000);
const TODAY = "2026-12-25";

function rng(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every option the app has, empty and extreme values included. */
function household(seed: number): Ledger {
  const r = rng(seed);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
  const money = (top: number) => (r() < 0.1 ? 0 : Math.round(Math.exp(r() * Math.log(top))));
  const people: Person[] = Array.from({ length: 1 + Math.floor(r() * 4) }, (_, i) => ({
    id: "p" + i, name: "P" + i, relation: "", color: "", risk: pick(["conservative", "balanced", "growth"] as Risk[]),
    income: money(1e6), expenses: r() < 0.1 ? null : money(5e5), notes: "",
  }));
  const classes = Object.keys(CLASSES) as HoldingClass[];
  const prices = [{ id: "s", label: "Gold", unit: "gram", price: r() < 0.1 ? null : 1 + money(20000), note: "", history: [] }];
  const holdings: Holding[] = Array.from({ length: Math.floor(r() * 9) }, (_, i) => {
    const units = r() < 0.15;
    return {
      id: "h" + i, name: "H" + i, cls: pick(classes), place: "", mode: units ? "units" : "value", value: units || r() < 0.05 ? null : money(5e7),
      units: units ? r() * 100 : null, priceSeriesId: units ? "s" : null, rate: r() < 0.7 ? null : r() * 15, liq: r() < 0.8 ? null : pick(["instant", "week", "locked", "illiquid"] as const),
      payout: r() < 0.1, sip: r() < 0.7 ? null : money(1e5), sipSource: pick(["cash", "payroll"] as const), paidBy: r() < 0.9 ? null : pick(people).id,
      includeInNW: r() < 0.95, estimate: false, private: r() < 0.1, notes: "", history: [],
      owners: people.filter(() => r() < 0.5).map((p) => ({ personId: p.id, share: r() < 0.7 ? 1 : 0.1 + r() })),
    };
  });
  const goals: Goal[] = Array.from({ length: Math.floor(r() * 4) }, (_, i) => ({
    id: "g" + i, personId: pick(people).id, name: "G" + i, target: money(1e8), date: `${2026 + Math.floor(r() * 15)}-${String(1 + Math.floor(r() * 12)).padStart(2, "0")}`,
    notes: "", linked: holdings.filter(() => r() < 0.15).map((h) => h.id),
  }));
  const any = () => Object.fromEntries(LT.map((b) => [b, r() < 0.2 ? 0 : Math.round(r() * 100)])) as Record<LongTermBucket, number>;
  const settings = mergeSettings(r() < 0.5 ? null : {
    emergencyMonths: Math.floor(r() * 25), inflation: r() * 12, incomeGrowth: r() * 15, targets: { conservative: any(), balanced: any(), growth: any() },
    views: Object.fromEntries(LT.map((b) => [b, Math.round((r() - 0.5) * 40)])) as any,
  });
  return { people, holdings, prices, goals, settings, today: TODAY };
}

describe("digital twins", () => {
  it(`gives ${N.toLocaleString("en-IN")} random households advice that adds up`, () => {
    const wrong: string[] = [];
    let advised = 0;
    for (let i = 0; i < N && wrong.length < 10; i++) {
      const l = household(i + 1);
      for (const p of l.people) {
        const say = (m: string) => wrong.push(`household ${i + 1}, ${p.name}: ${m}`);
        const x = recommend(l, p.id);
        if (x.blocked !== (p.expenses == null)) say("blocked without a reason, or not blocked with one");
        if (x.blocked) continue;
        const spent = x.steps.reduce((s, q) => s + q.amount, 0);
        const numbers = [spent, x.available, x.longTermTotal, x.emergency.need, x.emergency.liquid, ...LT.flatMap((b) => [x.weights[b], x.current[b], x.after[b]])];
        if (!numbers.every(Number.isFinite)) say("a number is missing or infinite");
        if (x.steps.some((q) => q.amount < 0)) say("a negative step");
        if (spent > x.available + 1) say(`told to invest ${spent} with ${x.available} free`);
        if (x.available - spent > 1500) say(`${Math.round(x.available - spent)} of ${Math.round(x.available)} left without a word`);
        if (Math.abs(LT.reduce((s, b) => s + x.weights[b], 0) - 1) > 1e-9 || LT.some((b) => x.weights[b] < 0)) say("target mix doesn't add up to 100%");
        if (LT.some((b) => x.current[b] < 0)) say("negative long-term money");
        if (spent > 0) advised++;
      }
    }
    expect(wrong).toEqual([]);
    expect(advised).toBeGreaterThan(N / 4);
  }, 600_000);

  it("never tells anyone to sell what they can't, or to buy with money the tax will take", () => {
    const wrong: string[] = [];
    let sold = 0;
    for (let i = 0; i < N && wrong.length < 10; i++) {
      const l = household(i + 1);
      const linked = new Set(l.goals.flatMap((g) => g.linked));
      for (const p of l.people) {
        const say = (m: string) => wrong.push(`household ${i + 1}, ${p.name}: ${m}`);
        const paid = i % 2 ? Object.fromEntries(l.holdings.map((h) => [h.id, (h.value ?? 0) * (i % 3)])) : {};
        const x = rebalance(l, p.id, paid), plan = recommend(l, p.id);
        if (x.state !== "sell") { if (x.sales.length || x.buys.length) say("trades without a reason"); continue; }
        sold++;
        if (plan.emergency.need - plan.emergency.liquid >= 500) say("sells while the emergency money is short");
        const raised = x.sales.reduce((s, q) => s + q.amount, 0), spent = x.buys.reduce((s, q) => s + q.amount, 0);
        if (![raised, spent, x.tax.min, x.tax.max, ...LT.map((b) => x.after[b])].every(Number.isFinite)) say("a number is missing or infinite");
        if (x.tax.min < 0 || x.tax.min > x.tax.max) say("the tax range is upside down");
        if (spent + x.tax.max > raised + 1) say(`buys ${spent} and pays ${x.tax.max} with ${raised}`);
        for (const q of x.sales) {
          if (linked.has(q.holding.id) || !["instant", "week"].includes(liqOf(q.holding))) say("sells goal savings or locked money");
          if (q.amount > (valueOf(l, q.holding) ?? 0) * factor(q.holding, new Set([p.id])) + 1) say("sells more than they own");
        }
        if (LT.some((b) => x.after[b] < -1)) say("sells into the emergency money");
        if (LT.some((b) => x.off[b] > 0 && x.after[b] > plan.current[b] + 1)) say("buys more of what is over");
      }
    }
    expect(wrong).toEqual([]);
    expect(sold).toBeGreaterThan(N / 20);
  }, 600_000);

  it("projects them without impossible results", () => {
    for (let i = 0; i < Math.min(N / 50, 1000); i++) {
      const l = household(i + 1);
      const all = new Set(l.people.map((p) => p.id));
      const years = 1 + (i % 25);
      const s = simulate(l, all, { years, monthly: 10000, stepUp: 5, payGoals: i % 2 === 0, real: i % 3 === 0, target: 1e6, paths: ["target", "safe"], custom: {}, runs: 20 });
      for (const q of Object.values(s.paths)) for (let k = 0; k < s.points; k++) {
        expect(Number.isFinite(q!.p50[k]) && q!.p10[k] >= 0 && q!.p10[k] <= q!.p50[k] && q!.p50[k] <= q!.p90[k], `household ${i + 1}, point ${k}`).toBe(true);
      }
      expect(Number.isFinite(scopeCashflow(l, all).income)).toBe(true);
    }
  }, 600_000);

  it("never lets a signal move more than its limits, whatever it sends", () => {
    const r = rng(7);
    const junk = () => [null, "x", NaN, Infinity, -1e9, 1e9, r() * 100, {}, []][Math.floor(r() * 9)];
    for (let i = 0; i < N; i++) {
      const row = { source: "InvestBot", as_of: r() < 0.5 ? TODAY : "2026-10-01", status: ["live", "paper", "research", junk()][Math.floor(r() * 4)],
        views: r() < 0.9 ? Object.fromEntries(LT.map((b) => [b, junk()])) : junk(),
        payload: { assumptions: { equity: { ret: junk(), vol: junk() } }, sleeve: r() < 0.8 ? { max_share_of_equity: junk(), holdings: r() < 0.5 ? ["A"] : junk() } : junk() } };
      const signal = parseSignal(row);
      const amount = Math.round(r() * 1e6);
      const { sleeve, fund } = splitEquity(amount, signal, true, TODAY);
      const acts = row.status === "live" && row.as_of === TODAY;
      if (!(sleeve >= 0 && sleeve <= amount * 0.25 + 1 && Math.abs(sleeve + fund - amount) < 1 && (acts || sleeve === 0))) throw new Error(JSON.stringify(row));
      const base = household(i + 1);
      const w = targetWeights({ ...base, settings: applySignal(base.settings, signal, { tilts: true, assumptions: true }, TODAY) }, new Set(["p0"]));
      if (!LT.every((b) => w[b] >= 0 && w[b] <= 1)) throw new Error(JSON.stringify(row));
    }
  }, 600_000);

  it.runIf(env.TWINS_OUT)("writes cases for InvestBot's twins", () => {
    const r = rng(42);
    const cases = Array.from({ length: 400 }, () => {
      const risk = (["conservative", "balanced", "growth"] as Risk[])[Math.floor(r() * 3)];
      const have = LT.map(() => (r() < 0.2 ? 0 : Math.round(r() * r() * 3e6)));
      const expenses = Math.round(1e4 + r() * 1e5), free = Math.round(r() * r() * 2e5), months = Math.floor(r() * 100) + 1;
      const target = r() < 0.4 ? 0 : Math.round(r() * 3e6), saved = Math.round(r() * target * 0.6), em = [3, 6, 12][Math.floor(r() * 3)];
      const cls: HoldingClass[] = ["equity_fund", "debt_fund", "gold", "cash", "intl_equity"];
      const h = (id: string, c: HoldingClass, value: number): Holding => ({ id, name: id, cls: c, place: "", mode: "value", value, units: null, priceSeriesId: null, rate: null, liq: null,
        payout: false, sip: null, sipSource: "cash", paidBy: null, includeInNW: true, estimate: false, private: false, notes: "", owners: [{ personId: "p", share: 1 }], history: [] });
      const due = new Date(Date.UTC(2026, 11 + months, 1)).toISOString().slice(0, 7);
      const l: Ledger = { people: [{ id: "p", name: "p", relation: "", color: "", risk, income: expenses + free, expenses, notes: "" }], prices: [], today: TODAY,
        holdings: [...have.map((v, i) => h("b" + i, cls[i], v)), h("goal", "debt_fund", saved)], settings: mergeSettings({ emergencyMonths: em }),
        goals: target ? [{ id: "g", personId: "p", name: "g", target, date: due, notes: "", linked: ["goal"] }] : [{ id: "g", personId: "p", name: "g", target: 0, date: "2040-01", notes: "", linked: ["goal"] }] };
      const x = recommend(l, "p");
      const sum = (kind: RegExp, b?: string) => x.steps.filter((q) => kind.test(q.kind) && (!b || q.bucket === b)).reduce((s, q) => s + q.amount, 0);
      return { risk, have, need: em * expenses, free, gap: x.cf.goals[0].gap, months: x.cf.goals[0].months,
        safety: sum(/^Safety/), goal: sum(/^Goal/), long: LT.map((b) => sum(/^Long/, b)) };
    });
    writeFileSync(env.TWINS_OUT, JSON.stringify(cases));
  });
});
