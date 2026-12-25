// What an outside signal source (InvestBot) may change, and when. Pure and unit-tested.
//
// Dynora decides how much of a household's money goes into equity. InvestBot decides what sits inside a
// capped slice of that equity. A signal moves the plan only when it is live, fresh and opted into;
// research and paper-trading signals are shown and never acted on.
import { LT } from "./constants";
import { daysBetween } from "./dates";
import type { LongTermBucket, Mix, Settings } from "./types";

export type SignalStatus = "research" | "paper" | "live";

export interface Sleeve {
  name: string;
  benchmark: string;
  /** Most of the equity money the sleeve may take, in percent. */
  maxShare: number;
  paperMonths: number;
  holdings: string[];
}

export interface Signal {
  source: string;
  asOf: string;
  status: SignalStatus;
  views: Mix;
  assumptions: Partial<Record<LongTermBucket, { ret: number; vol: number }>>;
  sleeve: Sleeve | null;
}

export const STALE_DAYS = 45;
export const MAX_TILT = 10;
export const MAX_SLEEVE_SHARE = 25;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Read a `signals` row defensively. A row without a status (older schema) counts as research. */
export function parseSignal(row: any): Signal | null {
  if (!row || typeof row.source !== "string" || typeof row.as_of !== "string") return null;
  const status: SignalStatus = row.status === "live" || row.status === "paper" ? row.status : "research";
  const views = Object.fromEntries(LT.map((b) => [b, clamp(num(row.views?.[b]) ?? 0, -MAX_TILT, MAX_TILT)])) as Mix;
  const p = row.payload && typeof row.payload === "object" ? row.payload : {};
  const assumptions: Signal["assumptions"] = {};
  for (const b of LT) {
    const ret = num(p.assumptions?.[b]?.ret);
    const vol = num(p.assumptions?.[b]?.vol);
    // A figure outside these limits is a mistake at the source, not a forecast.
    if (ret != null && vol != null && ret >= 0 && ret <= 15 && vol >= 0 && vol <= 45) assumptions[b] = { ret, vol };
  }
  const s = p.sleeve;
  const sleeve: Sleeve | null = s && typeof s === "object" ? {
    name: String(s.name ?? "Stock sleeve"), benchmark: String(s.benchmark ?? "NIFTY 500"),
    maxShare: clamp(num(s.max_share_of_equity) ?? 0, 0, MAX_SLEEVE_SHARE), paperMonths: Math.max(0, num(s.paper_months) ?? 0),
    holdings: Array.isArray(s.holdings) ? s.holdings.filter((x: unknown): x is string => typeof x === "string") : [],
  } : null;
  return { source: row.source, asOf: row.as_of.slice(0, 10), status, views, assumptions, sleeve };
}

export const isStale = (s: Signal, today: string) => daysBetween(s.asOf, today) > STALE_DAYS;
export const isActive = (s: Signal | null, today: string): boolean => !!s && s.status === "live" && !isStale(s, today);

/** Settings with the signal's parts the user opted into. Never mutates its input. */
export function applySignal(settings: Settings, signal: Signal | null, opt: { tilts: boolean; assumptions: boolean }, today: string): Settings {
  if (!signal) return settings;
  const out: Settings = { ...settings, assumptions: { ...settings.assumptions } };
  if (opt.assumptions) Object.assign(out.assumptions, signal.assumptions);
  if (opt.tilts) {
    const on = isActive(signal, today);
    if (on) out.views = signal.views; // otherwise the user's own tilts stay in force
    out.signalSource = on ? `${signal.source} (${signal.asOf})` : `your own (${signal.source} is ${signal.status === "live" ? "out of date" : signal.status === "paper" ? "in paper trading" : "still in research"})`;
  }
  return out;
}

/** Split this month's new equity money between the sleeve and an index fund. All of it goes to the fund unless live. */
export function splitEquity(amount: number, signal: Signal | null, optedIn: boolean, today: string): { sleeve: number; fund: number } {
  const share = optedIn && signal && isActive(signal, today) && signal.sleeve?.holdings.length ? signal.sleeve.maxShare / 100 : 0;
  const sleeve = Math.floor((amount * share) / 500) * 500;
  return { sleeve, fund: amount - sleeve };
}
