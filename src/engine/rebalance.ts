// The yearly check: is the long-term money far enough off its targets to sell something, and what tax would that cost?
// Tested on 2005-2026 with invented households (InvestBot, docs/research/twins_2026-12.md): checking once a year and acting only
// when a slot is more than 5 points off made the worst falls smaller. Tax rules: tax year 2026-27.
import { HINT, LT } from "./constants";
import { bucketOf, factor, liqOf, valueOf } from "./ledger";
import { mixFromPercent, recommend } from "./planning";
import type { Holding, HoldingClass, Ledger, LongTermBucket, Mix } from "./types";

export const BAND = 0.05;
const MIN_TRADE = 1000;
const CESS = 1.04;
/** Long-term gains on shares and equity funds that are tax-free, per person and tax year. */
export const FREE_GAIN = 125000;

/** Tax on the gain when it is sold after the long-term date. Fixed deposits and cash have no gain to tax: interest is taxed as it is earned. */
const GAIN_TAX: Partial<Record<HoldingClass, { rate: number; rule: string }>> = {
  equity_stock: { rate: 0.125, rule: "Sell only shares held for over a year; before that the tax is 20% instead of 12.5%." },
  equity_fund: { rate: 0.125, rule: "Sell only units held for over a year; before that the tax is 20% instead of 12.5%." },
  gold: { rate: 0.125, rule: "Funds or coins, not jewellery. Sell what you've held for over two years; before that your income tax rate can apply." },
  intl_equity: { rate: 0.125, rule: "Sell units held for over two years; before that your income tax rate applies." },
  fx: { rate: 0.125, rule: "" },
  debt_fund: { rate: 0.3, rule: "Units bought since April 2023 are taxed at your income tax rate; 30% is assumed." },
};
const FIRST_OUT: HoldingClass[] = ["cash", "fd", "debt_fund", "equity_fund", "intl_equity", "fx", "gold", "equity_stock"];

export interface Sale {
  holding: Holding;
  bucket: LongTermBucket;
  amount: number;
  /** Profit inside the amount sold; null when what was paid isn't known. */
  gain: number | null;
  rule: string;
}

export interface Rebalance {
  /** "blocked": spending unknown. "first": overspending, emergency money short, or a goal within 7 years short: that comes before the mix. "fine": inside the band. "wait": new money fixes it within a year. "sell": worth selling. "locked": off, but nothing can be sold. */
  state: "blocked" | "empty" | "first" | "fine" | "wait" | "sell" | "locked";
  /** Share of long-term money now minus the target. */
  off: Mix;
  worst: LongTermBucket;
  sales: Sale[];
  buys: { bucket: LongTermBucket; amount: number; hint: string }[];
  /** Least and most tax: they are equal once every price paid is known. */
  tax: { min: number; max: number };
  after: Mix;
}

function gainsTax(sales: Sale[], unknownIsGain: boolean): number {
  let shares = 0, other = 0;
  for (const s of sales) {
    const t = GAIN_TAX[s.holding.cls];
    if (!t) continue;
    const gain = s.gain ?? (unknownIsGain ? s.amount : 0);
    if (s.bucket === "equity") shares += gain;
    else other += gain * t.rate;
  }
  return Math.round((Math.max(0, shares - FREE_GAIN) * 0.125 + other) * CESS);
}

/** `paid`: what each holding cost in all, by holding id, where the person has told us. */
export function rebalance(ledger: Ledger, personId: string, paid: Record<string, number> = {}): Rebalance {
  const zero = Object.fromEntries(LT.map((b) => [b, 0])) as Mix;
  const out: Rebalance = { state: "blocked", off: { ...zero }, worst: "equity", sales: [], buys: [], tax: { min: 0, max: 0 }, after: { ...zero } };
  const plan = recommend(ledger, personId);
  if (plan.blocked || !plan.person) return out;
  const cur = plan.current, total = plan.longTermTotal;
  if (total <= 0) return { ...out, state: "empty" };
  // The person's own targets. Monthly signal tilts steer new money only: they are never a reason to sell and pay tax.
  const want = mixFromPercent(ledger.settings.targets[plan.person.risk] ?? ledger.settings.targets.balanced);
  for (const b of LT) out.off[b] = cur[b] / total - want[b];
  out.worst = LT.reduce((a, b) => (Math.abs(out.off[b]) > Math.abs(out.off[a]) ? b : a));
  out.after = { ...cur };
  if (Math.abs(out.off[out.worst]) <= BAND) return { ...out, state: "fine" };

  if (plan.notes.some((n) => n.level !== "good") || plan.emergency.need - plan.emergency.liquid >= 500) return { ...out, state: "first" };

  const fresh = 12 * plan.steps.filter((s) => s.kind === "Long-term").reduce((t, s) => t + s.amount, 0);
  if (fresh > 0) {
    const T = total + fresh;
    const lack = LT.map((b) => Math.max(0, want[b] * T - cur[b]));
    const sum = lack.reduce((a, b) => a + b, 0);
    if (LT.every((b, i) => Math.abs((cur[b] + (sum ? (fresh * lack[i]) / sum : 0)) / T - want[b]) <= BAND)) return { ...out, state: "wait" };
  }

  const me = new Set([personId]);
  const linked = new Set(ledger.goals.flatMap((g) => g.linked));
  for (const b of LT) {
    let over = Math.max(0, cur[b] - want[b] * total);
    const options = ledger.holdings
      .filter((h) => bucketOf(h) === b && h.includeInNW && !linked.has(h.id) && FIRST_OUT.includes(h.cls) && ["instant", "week"].includes(liqOf(h)))
      .map((h) => ({ h, whole: valueOf(ledger, h) ?? 0, share: factor(h, me) }))
      .filter((x) => x.whole > 0 && x.share > 0)
      .map((x) => ({ ...x, mine: x.whole * x.share, profit: paid[x.h.id] == null ? null : Math.max(0, 1 - paid[x.h.id] / x.whole) }))
      .sort((x, y) => FIRST_OUT.indexOf(x.h.cls) - FIRST_OUT.indexOf(y.h.cls) || (x.profit ?? 1) - (y.profit ?? 1) || y.mine - x.mine);
    for (const o of options) {
      const amount = Math.floor(Math.min(over, o.mine) / 500) * 500;
      if (amount < MIN_TRADE) continue;
      out.sales.push({ holding: o.h, bucket: b, amount, gain: o.profit == null ? null : amount * o.profit, rule: GAIN_TAX[o.h.cls]?.rule ?? "" });
      over -= amount;
    }
  }
  const raised = out.sales.reduce((t, s) => t + s.amount, 0);
  if (!raised) return { ...out, state: "locked" };
  out.tax = { min: gainsTax(out.sales, false), max: gainsTax(out.sales, true) };
  for (const s of out.sales) out.after[s.bucket] -= s.amount;
  // Invest what surely remains: the most the tax could be is kept back.
  const spend = Math.max(0, raised - out.tax.max);
  const lack = LT.map((b) => Math.max(0, want[b] * total - cur[b]));
  const sum = lack.reduce((a, b) => a + b, 0);
  LT.forEach((b, i) => {
    const amount = sum ? Math.floor((spend * lack[i]) / sum / 500) * 500 : 0;
    if (amount < MIN_TRADE) return;
    out.buys.push({ bucket: b, amount, hint: HINT[b] });
    out.after[b] += amount;
  });
  return { ...out, state: "sell" };
}
