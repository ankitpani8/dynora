// All reads and writes to Supabase. Row-level security decides what each call can see or change.
import { sb } from "../lib/supabase";
import type { Holding, Owner, Person } from "../engine";
import type { Remote, StoredSettings } from "./model";

async function rows<T>(q: PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data ?? [];
}
/**
 * Inserts set their own id instead of reading the new row back. Reading back (INSERT … RETURNING) runs the
 * table's read policy against a row the policy's lookup functions can't see yet, which Postgres rejects.
 */
export const newId = (): string => crypto.randomUUID();

async function ok(q: PromiseLike<{ error: { message: string } | null }>) {
  const { error } = await q;
  if (error) throw new Error(error.message);
}

const PAGE = 1000; // the API never returns more rows than this at once, and does not say when it cut some off

/** Every row the caller may see, page by page. `key` must identify a row, so that pages neither overlap nor skip. */
async function all<T>(table: string, columns: string, key: string[]): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    let q = sb().from(table).select(columns);
    for (const k of key) q = q.order(k);
    const page = await rows<T>(q.range(out.length, out.length + PAGE - 1) as any);
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

/** Everything in one request (migration 0003). null when the database doesn't have the function yet. */
async function loadAtOnce(): Promise<Omit<Remote, "userId" | "fetchedAt" | "familyFeed"> | null> {
  const { data, error, status } = await sb().rpc("my_data");
  if (error) {
    if (status === 404) return null;
    throw new Error(error.message);
  }
  return data;
}

export async function loadRemote(userId: string): Promise<Remote> {
  const stamp = { userId, fetchedAt: new Date().toISOString() };
  const once = await loadAtOnce();
  if (once) return { ...once, ...stamp, familyFeed: true };
  const c = sb();
  const [profile, people, families, members, holdings, owners, snapshots, series, points, goals, links, signals] = await Promise.all([
    rows(c.from("profiles").select("id, display_name, settings").eq("id", userId)),
    all("people", "*", ["id"]),
    all("families", "id, name, created_by", ["id"]),
    all("family_members", "family_id, person_id, role", ["family_id", "person_id"]),
    all("holdings", "*", ["id"]),
    all("holding_owners", "holding_id, person_id, share", ["holding_id", "person_id"]),
    all("holding_snapshots", "holding_id, d, value, units", ["d", "holding_id"]),
    all("price_series", "id, owner_id, label, unit, price, note", ["id"]),
    all("price_points", "series_id, d, price", ["d", "series_id"]),
    all("goals", "id, person_id, name, target, target_month, notes", ["id"]),
    all("goal_links", "goal_id, holding_id", ["goal_id", "holding_id"]),
    // "*" so the app works before and after migration 0002, which adds status and payload.
    rows(c.from("signals").select("*").order("as_of", { ascending: false }).order("id", { ascending: false }).limit(1)),
  ]);
  return {
    ...stamp, familyFeed: false, profile: (profile[0] as any) ?? null,
    people: people as any, families: families as any, members: members as any, holdings: holdings as any,
    owners: owners as any, snapshots: snapshots as any, series: series as any, points: points as any,
    goals: goals as any, links: links as any, signal: (signals[0] as any) ?? null,
  };
}

// ── profile & settings ──
export const saveSettings = (userId: string, settings: StoredSettings) =>
  ok(sb().from("profiles").update({ settings }).eq("id", userId));
export const saveDisplayName = (userId: string, display_name: string) => ok(sb().from("profiles").update({ display_name }).eq("id", userId));

// ── deleting the account (migration 0004) ──
export interface PassedOn { name: string; passes_to: string | null }
/** The people this account manages, and who would take each of them over. null: the database can't delete accounts yet. */
export async function deletionPreview(): Promise<PassedOn[] | null> {
  const { data, error, status } = await sb().rpc("account_deletion_preview");
  if (error) {
    if (status === 404) return null;
    throw new Error(error.message);
  }
  return (data as PassedOn[]) ?? [];
}
export async function deleteAccount(email: string, password: string): Promise<void> {
  const c = sb();
  const check = await c.auth.signInWithPassword({ email, password });
  if (check.error) throw new Error("That password isn't right. Nothing was deleted.");
  const { error } = await c.rpc("delete_my_account");
  if (error) throw new Error(error.message);
}

// ── people ──
type PersonInput = Pick<Person, "name" | "relation" | "color" | "risk" | "income" | "expenses" | "notes">;
export async function savePerson(userId: string, p: PersonInput, id?: string): Promise<string> {
  const body = { name: p.name, relation: p.relation, color: p.color, risk: p.risk, income: p.income, expenses: p.expenses, notes: p.notes };
  if (id) {
    await ok(sb().from("people").update(body).eq("id", id));
    return id;
  }
  const nid = newId();
  await ok(sb().from("people").insert({ id: nid, ...body, manager_id: userId }));
  return nid;
}
export const deletePerson = (id: string) => ok(sb().from("people").delete().eq("id", id));

// ── families ──
export async function createFamily(name: string): Promise<string> {
  const id = newId();
  await ok(sb().from("families").insert({ id, name }));
  return id;
}
export const renameFamily = (id: string, name: string) => ok(sb().from("families").update({ name }).eq("id", id));
export const deleteFamily = (id: string) => ok(sb().from("families").delete().eq("id", id));
export const addMember = (familyId: string, personId: string) => ok(sb().from("family_members").insert({ family_id: familyId, person_id: personId }));
export const removeMember = (familyId: string, personId: string) =>
  ok(sb().from("family_members").delete().eq("family_id", familyId).eq("person_id", personId));
export const setRole = (familyId: string, personId: string, role: "admin" | "member") =>
  ok(sb().from("family_members").update({ role }).eq("family_id", familyId).eq("person_id", personId));
export async function createInvite(familyId: string): Promise<string> {
  const { data, error } = await sb().from("family_invites").insert({ family_id: familyId }).select("code").single();
  if (error) throw new Error(error.message);
  return data.code;
}
/** Codes are letters and digits; people paste them with spaces and dashes. */
const bare = (code: string) => code.replace(/[^a-z0-9]/gi, "");
export async function joinFamily(code: string): Promise<void> {
  const { error } = await sb().rpc("join_family", { invite_code: bare(code) });
  if (error) throw new Error(error.message);
}
export async function createClaim(personId: string): Promise<string> {
  const { data, error } = await sb().from("person_claims").insert({ person_id: personId }).select("code").single();
  if (error) throw new Error(error.message);
  return data.code;
}
export async function claimPerson(code: string): Promise<void> {
  const { error } = await sb().rpc("claim_person", { claim_code: bare(code) });
  if (error) throw new Error(error.message);
}

// ── holdings ──
export type HoldingInput = Omit<Holding, "id" | "history" | "owners">;
function holdingBody(h: HoldingInput) {
  return {
    name: h.name, cls: h.cls, place: h.place, mode: h.mode, value: h.value, units: h.units, price_series_id: h.priceSeriesId,
    rate: h.rate, liq: h.liq, payout: h.payout, sip: h.sip, sip_source: h.sipSource, paid_by: h.paidBy,
    include_in_nw: h.includeInNW, estimate: h.estimate, private: h.private, notes: h.notes, updated_at: new Date().toISOString(),
  };
}

/** Create or update a holding and its owners. Records a history point when the value or units changed. */
export async function saveHolding(h: HoldingInput, owners: Owner[], today: string, prev?: Holding): Promise<string> {
  const c = sb();
  let id = prev?.id;
  if (id) await ok(c.from("holdings").update(holdingBody(h)).eq("id", id));
  else {
    id = newId();
    await ok(c.from("holdings").insert({ id, ...holdingBody(h) }));
  }
  // Replace owners: add/update the new set, then remove anyone no longer listed.
  // Order matters: adding first keeps edit rights through the change.
  await ok(c.from("holding_owners").upsert(owners.map((o) => ({ holding_id: id, person_id: o.personId, share: o.share }))));
  const keep = owners.map((o) => o.personId);
  const stale = (prev?.owners ?? []).filter((o) => !keep.includes(o.personId)).map((o) => o.personId);
  if (stale.length) await ok(c.from("holding_owners").delete().eq("holding_id", id).in("person_id", stale));
  const changed = h.mode === "units" ? h.units != null && h.units !== prev?.units : h.value != null && h.value !== prev?.value;
  if (changed) await recordSnapshot(id!, today, h.mode === "value" ? h.value : null, h.mode === "units" ? h.units : null);
  return id!;
}
export async function recordSnapshot(holdingId: string, date: string, value: number | null, units: number | null) {
  const { error } = await sb().rpc("record_snapshot", { hid: holdingId, on_date: date, new_value: value, new_units: units });
  if (error) throw new Error(error.message);
}
export const deleteHolding = (id: string) => ok(sb().from("holdings").delete().eq("id", id));

// ── unit prices ──
export async function createSeries(label: string, unit: string, price: number | null, note: string, date: string): Promise<string> {
  const id = newId();
  await ok(sb().from("price_series").insert({ id, label, unit, price, note }));
  if (price != null) await recordPrice(id, date, price);
  return id;
}
export const updateSeries = (id: string, label: string, unit: string, note: string) =>
  ok(sb().from("price_series").update({ label, unit, note }).eq("id", id));
export async function recordPrice(seriesId: string, date: string, price: number) {
  const { error } = await sb().rpc("record_price", { sid: seriesId, on_date: date, new_price: price });
  if (error) throw new Error(error.message);
}
export const deleteSeries = (id: string) => ok(sb().from("price_series").delete().eq("id", id));

// ── goals ──
export async function saveGoal(g: { personId: string; name: string; target: number; date: string; notes: string; linked: string[] }, id?: string) {
  const c = sb();
  const body = { person_id: g.personId, name: g.name, target: g.target, target_month: g.date + "-01", notes: g.notes };
  if (id) await ok(c.from("goals").update(body).eq("id", id));
  else {
    id = newId();
    await ok(c.from("goals").insert({ id, ...body }));
  }
  await ok(c.from("goal_links").delete().eq("goal_id", id));
  if (g.linked.length) await ok(c.from("goal_links").insert(g.linked.map((hid) => ({ goal_id: id, holding_id: hid }))));
  return id!;
}
export const deleteGoal = (id: string) => ok(sb().from("goals").delete().eq("id", id));

// ── Claude second opinion (optional Supabase Edge Function) ──
export async function secondOpinion(prompt: string): Promise<string> {
  const { data, error } = await sb().functions.invoke("second-opinion", { body: { prompt } });
  if (error) throw new Error(error.message);
  return String((data as { text?: string })?.text ?? "");
}
