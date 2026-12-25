import { beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in for the API that behaves like Supabase: at most 1,000 rows per answer, and it doesn't say so.
const db: Record<string, any[]> = {};
let hasMyData = false;
let calls = 0;
const from = (table: string) => {
  let lo = 0, hi = Infinity, one: [string, unknown] | null = null;
  const q: any = {
    select: () => q, order: () => q, limit: (n: number) => { hi = n - 1; return q; },
    eq: (k: string, v: unknown) => { one = [k, v]; return q; },
    range: (a: number, b: number) => { lo = a; hi = b; return q; },
    then: (done: any) => {
      calls++;
      const hit = (db[table] ?? []).filter((r) => !one || r[one[0]] === one[1]);
      return Promise.resolve({ data: hit.slice(lo, Math.min(hi + 1, lo + 1000)), error: null }).then(done);
    },
  };
  return q;
};
const rpc = async (fn: string) => {
  calls++;
  if (fn === "my_data" && hasMyData) return { data: { people: [{ id: "p" }], signal: null }, error: null, status: 200 };
  return { data: null, error: { message: "Could not find the function" }, status: 404 };
};
vi.mock("../lib/supabase", () => ({ sb: () => ({ from, rpc }) }));

import { loadRemote } from "./api";

describe("loading everything", () => {
  beforeEach(() => { for (const k of Object.keys(db)) delete db[k]; calls = 0; });

  it("gets every price point although the API cuts answers at 1,000 rows", async () => {
    hasMyData = false;
    db.price_points = Array.from({ length: 2500 }, (_, i) => ({ series_id: "s", d: String(i), price: i }));
    db.goals = Array.from({ length: 1000 }, (_, i) => ({ id: String(i) }));
    const r = await loadRemote("u");
    expect(r.points.map((x: any) => x.price)).toEqual(db.price_points.map((x) => x.price));
    expect(r.goals).toHaveLength(1000);
    expect(r.familyFeed).toBe(false);
  });

  it("uses one request when the database can answer in one", async () => {
    hasMyData = true;
    const r = await loadRemote("u");
    expect(calls).toBe(1);
    expect(r).toMatchObject({ userId: "u", familyFeed: true, people: [{ id: "p" }] });
  });
});
