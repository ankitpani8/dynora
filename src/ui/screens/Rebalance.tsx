import { useState } from "react";
import { BUCKET_LABEL, LT, rebalance } from "../../engine";
import type { Ledger } from "../../engine";
import { inr, pct } from "../../lib/format";
import { bcolor } from "../components/kit";

const points = (x: number) => `${Math.round(Math.abs(x) * 100)} points ${x > 0 ? "above" : "below"}`;

/** Once a year: is the mix far enough off to sell something, and what would the tax be? */
export function YearlyCheck({ ledger, personId }: { ledger: Ledger; personId: string }) {
  const [paid, setPaid] = useState<Record<string, number>>({});
  const r = rebalance(ledger, personId, paid);
  if (r.state === "blocked" || r.state === "empty") return null;
  const total = LT.reduce((t, b) => t + r.after[b], 0);
  const drift = `${BUCKET_LABEL[r.worst]} is ${points(r.off[r.worst])} its target.`;
  return (
    <section className="panel span2">
      <div className="panel-h"><div><h2>Yearly check</h2><p className="muted small">Once a year is enough. Act only when something is more than 5 points off target.</p></div>
        <span className={"tag" + (r.state === "fine" || r.state === "wait" ? " good" : "")}>{r.state === "fine" ? "on target" : r.state === "wait" ? "nothing to sell" : r.state === "first" ? "later" : r.state === "locked" ? "can't be sold" : "off target"}</span></div>
      {r.state === "fine" && <p className="small">Everything is within 5 points of its target. Nothing to sell.</p>}
      {r.state === "first" && <p className="small">{drift} But emergency money, monthly overspending or a goal that's short comes first. Look at this again once those are settled.</p>}
      {r.state === "wait" && <p className="small">{drift} A year of new money, placed as above, brings it back without selling, so there's no tax to pay.</p>}
      {r.state === "locked" && <p className="small">{drift} What's over is locked, linked to a goal or needed for emergencies, so only new money can correct it.</p>}
      {r.state === "sell" && <>
        <p className="small">{drift} New money alone would take more than a year to correct it. To get closer:</p>
        <div>
          {r.sales.map((s) => {
            const taxed = !!s.rule;
            return (
              <div key={s.holding.id} className="step">
                <span className="sw" style={{ background: bcolor(s.bucket) }} />
                <div><div className="eyebrow">Sell</div><div style={{ fontWeight: 500 }}>{s.holding.name}</div></div>
                <div className="amt">{inr(s.amount)}</div>
                <div className="why">{s.rule || "No tax on the sale. Check for a penalty if it's a fixed deposit."}
                  {taxed && <label className="field" style={{ marginTop: 6, maxWidth: 260 }}>What you paid for all of it (₹, not saved)
                    <input type="number" min={0} inputMode="numeric" value={paid[s.holding.id] ?? ""} onChange={(e) => {
                      const next = { ...paid };
                      if (e.target.value === "") delete next[s.holding.id];
                      else next[s.holding.id] = Math.max(0, Number(e.target.value) || 0);
                      setPaid(next);
                    }} /></label>}
                </div>
              </div>
            );
          })}
          {r.buys.map((b) => (
            <div key={b.bucket} className="step">
              <span className="sw" style={{ background: bcolor(b.bucket) }} />
              <div><div className="eyebrow">Buy</div><div style={{ fontWeight: 500 }}>{BUCKET_LABEL[b.bucket]}</div></div>
              <div className="amt">{inr(b.amount)}</div>
              <div className="why">{b.hint}. {pct(r.after[b.bucket] / total)} of long-term money afterwards.</div>
            </div>
          ))}
        </div>
        <div className={"note " + (r.tax.max > 0 ? "warn" : "good")}>
          {r.tax.max === 0 ? "Tax: none expected." : r.tax.min === r.tax.max ? `Tax: about ${inr(r.tax.max)}, kept back from what you buy.`
            : `Tax: between ${inr(r.tax.min)} and ${inr(r.tax.max)}. Enter what you paid to narrow it. The higher figure is kept back.`}
        </div>
        <p className="muted small">Assumes units held long enough for the lower rate, and that you haven't used this tax year's ₹1.25 lakh of tax-free gains on shares and equity funds. Selling part before 31 March and part after uses two years' allowances. Exit loads aren't included. This is arithmetic on your own targets, not regulated advice.</p>
      </>}
    </section>
  );
}
