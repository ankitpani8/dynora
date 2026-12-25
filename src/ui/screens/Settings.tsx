import { useEffect, useState } from "react";
import { BUCKET_LABEL, LT, RISK_LABEL, mergeSettings, parseSignal, type Risk, type Settings as S } from "../../engine";
import { deleteAccount, deletionPreview, saveSettings, type PassedOn } from "../../data/api";
import { forgetDevice, useData, useMutate } from "../../data/store";
import { supabase } from "../../lib/supabase";
import { Modal, useToast } from "../components/kit";
import { ImportSheet } from "../ImportExport";

export function Settings() {
  const { ledger, remote, session } = useData();
  const mutate = useMutate();
  const toast = useToast();
  // Edit the stored numbers, not ledger.settings: those may already carry a signal's values, and saving
  // them would turn the signal's numbers into the user's own.
  const own = () => (remote ? mergeSettings(remote.profile?.settings) : null);
  const [cfg, setCfg] = useState<S | null>(own);
  const [useSignals, setUseSignals] = useState(!!remote?.profile?.settings?.useSignals);
  const [useAssumptions, setUseAssumptions] = useState(!!remote?.profile?.settings?.useSignalAssumptions);
  const [importing, setImporting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => { if (!cfg) setCfg(own()); }, [remote, cfg]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ledger || !remote || !cfg || !session) return null;
  const signal = parseSignal(remote.signal);
  const offered = signal ? LT.filter((b) => signal.assumptions[b]) : [];
  const n = (v: string) => (v === "" ? 0 : Number(v));
  const save = async () => {
    const stored = { ...cfg, signalSource: "Manual", useSignals, useSignalAssumptions: useAssumptions };
    const err = await mutate(() => saveSettings(remote.userId, stored));
    toast(err ?? "Settings saved", !!err);
  };
  return (
    <div className="grid">
      <section className="panel span2">
        <div className="panel-h"><h2>Planning settings</h2><button className="btn" onClick={save}>Save settings</button></div>
        <div className="controls">
          <label className="field">Emergency fund (months of spending)<input type="number" min={0} max={24} value={cfg.emergencyMonths} onChange={(e) => setCfg({ ...cfg, emergencyMonths: n(e.target.value) })} /></label>
          <label className="field">Inflation (% a year)<input type="number" step={0.5} value={cfg.inflation} onChange={(e) => setCfg({ ...cfg, inflation: n(e.target.value) })} /></label>
          <label className="field">Income growth (% a year)<input type="number" step={0.5} value={cfg.incomeGrowth} onChange={(e) => setCfg({ ...cfg, incomeGrowth: n(e.target.value) })} /></label>
        </div>
        <h3>Target mix by risk profile (%)</h3>
        <div className="tbl-wrap">
          <table>
            <thead><tr><th>Profile</th>{LT.map((b) => <th key={b}>{BUCKET_LABEL[b]}</th>)}<th>Sum</th></tr></thead>
            <tbody>
              {(Object.keys(RISK_LABEL) as Risk[]).map((k) => (
                <tr key={k}><td>{RISK_LABEL[k]}</td>
                  {LT.map((b) => <td key={b}><input className="num" style={{ width: 64 }} type="number" min={0} max={100} value={cfg.targets[k][b]} onChange={(e) => setCfg({ ...cfg, targets: { ...cfg.targets, [k]: { ...cfg.targets[k], [b]: n(e.target.value) } } })} /></td>)}
                  <td className="num small">{LT.reduce((t, b) => t + (cfg.targets[k][b] || 0), 0)}%</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <h3>Returns, risk and signal tilts</h3>
        <div className="tbl-wrap">
          <table>
            <thead><tr><th>Asset type</th><th>Return %/yr</th><th>Volatility %</th><th>Tilt (pts)</th></tr></thead>
            <tbody>
              {LT.map((b) => (
                <tr key={b}><td>{BUCKET_LABEL[b]}</td>
                  <td><input style={{ width: 70 }} type="number" step={0.1} value={cfg.assumptions[b].ret} onChange={(e) => setCfg({ ...cfg, assumptions: { ...cfg.assumptions, [b]: { ...cfg.assumptions[b], ret: n(e.target.value) } } })} /></td>
                  <td><input style={{ width: 70 }} type="number" step={0.5} value={cfg.assumptions[b].vol} onChange={(e) => setCfg({ ...cfg, assumptions: { ...cfg.assumptions, [b]: { ...cfg.assumptions[b], vol: Math.max(0, n(e.target.value)) } } })} /></td>
                  <td><input style={{ width: 70 }} type="number" step={1} value={cfg.views[b]} onChange={(e) => setCfg({ ...cfg, views: { ...cfg.views, [b]: n(e.target.value) } })} /></td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <label className="check"><input type="checkbox" checked={useSignals} onChange={(e) => setUseSignals(e.target.checked)} /> Follow InvestBot's tilts and stock sleeve once it is live{signal ? ` · latest: ${signal.asOf}, ${signal.status}` : " · nothing received yet"}</label>
        <label className="check"><input type="checkbox" checked={useAssumptions} onChange={(e) => setUseAssumptions(e.target.checked)} /> Use InvestBot's return and volatility estimates{offered.length ? `: ${offered.map((b) => `${BUCKET_LABEL[b].toLowerCase()} ${signal!.assumptions[b]!.ret}% ± ${signal!.assumptions[b]!.vol}%`).join(", ")}` : " · none received yet"}</label>
        <p className="muted small">Targets that don't sum to 100 are scaled to fit. A tilt of +5 adds five points to that asset type's target for every profile. Your own tilts apply unless a live, recent signal replaces them.</p>
      </section>

      <section className="panel">
        <h2>Account</h2>
        <p className="small">Signed in as <b>{session.user.email}</b></p>
        <ChangePassword />
        <button className="btn ghost" style={{ justifySelf: "start" }} onClick={() => supabase?.auth.signOut()}>Sign out</button>
        <button id="open-delete" className="btn danger" style={{ justifySelf: "start" }} onClick={() => setLeaving(true)}>Delete my account</button>
      </section>

      <section className="panel">
        <h2>Install the app</h2>
        <Install />
      </section>

      <section className="panel span2">
        <h2>Import</h2>
        <p className="muted small">Bring in people, holdings with their history, unit prices and goals from a Dynora export: your old artifact file, or a copy someone shared from their People screen. Run each import once; running it twice adds everything twice.</p>
        <button id="open-import" className="btn ghost" style={{ justifySelf: "start" }} onClick={() => setImporting(true)}>Import a file or text</button>
      </section>
      {leaving && <DeleteAccount email={session.user.email ?? ""} userId={remote.userId} onClose={() => setLeaving(false)} />}
      {importing && <ImportSheet onClose={() => setImporting(false)} />}
    </div>
  );
}

function DeleteAccount({ email, userId, onClose }: { email: string; userId: string; onClose: () => void }) {
  const toast = useToast();
  const [managed, setManaged] = useState<PassedOn[] | null | undefined>(undefined);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { deletionPreview().then(setManaged, (e) => { toast(e.message, true); onClose(); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const kept = managed?.filter((m) => m.passes_to) ?? [];
  const lost = managed?.filter((m) => !m.passes_to) ?? [];
  return (
    <Modal title="Delete my account" onClose={onClose}>
      {managed === undefined ? <p className="muted">Checking who depends on this account…</p>
        : managed === null ? <p>This needs a database update first (migration 0004).</p> : (
        <form style={{ display: "grid", gap: 10 }} onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await deleteAccount(email, pw);
            await forgetDevice(userId);
            await supabase?.auth.signOut({ scope: "local" });
          } catch (err) {
            toast(err instanceof Error ? err.message : String(err), true);
            setBusy(false);
          }
        }}>
          <p>Your login, profile, goals and holdings are deleted for good. Money you own together with someone stays with them.</p>
          {kept.length > 0 && <div><p><b>Passed on, with all their holdings (private ones too) and goals:</b></p>
            <ul>{kept.map((m, i) => <li key={i}>{m.name} → {m.passes_to}</li>)}</ul></div>}
          {lost.length > 0 && <div><p><b>Deleted with you, because nobody else in their family has a login:</b></p>
            <ul>{lost.map((m, i) => <li key={i}>{m.name}</li>)}</ul>
            <p className="muted small">To keep them, first hand them over or export a copy on the People screen.</p></div>}
          <label className="field">Your password<input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
          <div className="row"><button className="btn danger" disabled={busy || !pw}>{busy ? "Deleting…" : "Delete everything of mine"}</button>
            <button type="button" className="btn ghost" onClick={onClose}>Keep my account</button></div>
        </form>)}
    </Modal>
  );
}

function ChangePassword() {
  const toast = useToast();
  const [pw, setPw] = useState("");
  return (
    <form className="row" style={{ alignItems: "end" }} onSubmit={async (e) => {
      e.preventDefault();
      if (pw.length < 8) return toast("Use at least 8 characters.", true);
      const { error } = await supabase!.auth.updateUser({ password: pw });
      toast(error ? error.message : "Password changed", !!error);
      if (!error) setPw("");
    }}>
      <label className="field" style={{ flex: "1 1 160px" }}>New password<input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
      <button className="btn ghost">Change</button>
    </form>
  );
}

type BIP = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let deferred: BIP | null = null;
if (typeof window !== "undefined") window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferred = e as BIP; });

function Install() {
  const [ready, setReady] = useState(!!deferred);
  useEffect(() => {
    const h = () => setReady(true);
    window.addEventListener("beforeinstallprompt", h);
    return () => window.removeEventListener("beforeinstallprompt", h);
  }, []);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as any).standalone;
  if (standalone) return <p className="small">You're using the installed app.</p>;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {ready && <button className="btn" style={{ justifySelf: "start" }} onClick={async () => { await deferred?.prompt(); deferred = null; setReady(false); }}>Install Dynora</button>}
      <p className="small"><b>Android (Chrome):</b> menu ⋮ → Install app. Or install the APK from the GitHub Releases page.</p>
      <p className="small"><b>iPhone (Safari):</b> Share → Add to Home Screen.</p>
      <p className="small"><b>Desktop (Chrome/Edge):</b> the install icon in the address bar.</p>
    </div>
  );
}
