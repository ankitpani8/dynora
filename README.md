# Dynora

A family money ledger that runs as a web app, an installable PWA (Android, iPhone, desktop) and an Android APK, all from one codebase.

- **Individual and family net worth** as headlines, with a trend over time.
- **Holdings anywhere**: bank, Groww, EPF, FDs, LIC, gold, land, foreign cash. Offline assets are tracked in units (grams, sq ft, EUR, ETF units) × a price series you update, so one price change revalues everything that uses it.
- **Next month's cash flow** per person, with contributions charged to whoever pays them (for example a monthly gift into a parent's FD).
- **Goals** that count savings already set aside and money already flowing in.
- **Where the next rupee goes**: a deterministic rules engine (emergency fund → goals under 7 years → fill the asset type furthest below target), with a status-gated signal as the hook for InvestBot.
- **Yearly check**: when a slot is over 5 points off target and a year of new money can't fix it, what to sell and buy, and what the tax would be. Emergency money, overspending and near goals come first; monthly signal tilts never cause a sale.
- **Simulator**: a Monte Carlo of each strategy for new money, with bad/median/good outcomes per asset type and the odds of paying for goals on time.
- **Everyone has their own login.** Families are opt-in groups. People without a login (for example parents) can be managed by someone else, and can take over their own profile later with a hand-over code.

## Architecture

```
React + TypeScript (Vite)          src/ui, src/data
  ├─ engine (pure TS, unit-tested)  src/engine   ← all money logic, no I/O
  │    └─ simulator in a Web Worker
  ├─ offline cache (IndexedDB)      last synced data shows instantly and offline
  └─ service worker (Workbox)       installable PWA, works without a connection
Supabase                            supabase/
  ├─ Postgres + row-level security  every read/write checked per user and family
  ├─ Auth (email + password)
  ├─ Realtime                       other family members' changes appear live
  └─ Edge Function (optional)       Claude second opinion, API key stays server-side
Capacitor                           android/  → APK built by GitHub Actions
GitHub Actions                      Pages deploy, APK release, tests incl. RLS
```

The publishable (anon) key in `.env.production` is meant to be public. It identifies the project; it grants nothing on its own. Access is decided by the policies in `supabase/migrations/0001_init.sql`, which are tested in CI (`supabase/tests/rls_test.sql`): outsiders see nothing, family members see but can't edit each other's money, private holdings stay private, and a hand-over moves ownership cleanly.

**No financial data is ever committed.** Test fixtures are synthetic.

## One-time setup

1. **Database:** Supabase → SQL Editor → New query → paste all of `supabase/migrations/0001_init.sql` → Run. Then the same with `0002_signal_contract.sql`, `0003_scale.sql` and `0004_delete_account.sql`, in that order. How the app holds up at a million users: `docs/SCALE.md`.
2. **Auth URLs:** Supabase → Authentication → URL Configuration
   - Site URL: `https://ankitpani8.github.io/dynora/`
   - Redirect URLs: add `https://ankitpani8.github.io/dynora/**` and `http://localhost:5173/**`
3. **Hosting:** GitHub → repo Settings → Pages → Build and deployment → Source: **GitHub Actions**. Then re-run the "Deploy web app" workflow (Actions tab).

The app is then live at **https://ankitpani8.github.io/dynora/**, and each push builds a new APK under **Releases**:
`https://github.com/ankitpani8/dynora/releases/latest/download/dynora.apk`

### Optional: stable APK signing
Without this, each APK is signed with a throwaway key, so installing a newer APK over an older one fails and you uninstall first (your data lives in Supabase, so you just sign in again). To make updates install in place, create a key once and add four repository secrets:

```bash
keytool -genkeypair -v -keystore dynora.jks -alias dynora -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 dynora.jks   # → DYNORA_KEYSTORE_BASE64
```
Secrets: `DYNORA_KEYSTORE_BASE64`, `DYNORA_KEYSTORE_PASSWORD`, `DYNORA_KEY_ALIAS` (`dynora`), `DYNORA_KEY_PASSWORD`. Keep `dynora.jks` safe; it's also what a Play Store upload would need.

### Optional: Claude second opinion
```bash
supabase functions deploy second-opinion --project-ref yvghuvpqpaoantpegeqi
supabase secrets set ANTHROPIC_API_KEY=sk-ant-... --project-ref yvghuvpqpaoantpegeqi
```
Without it, the rules engine works as normal and the button explains that the review isn't set up.

### Optional: InvestBot signals
1. Migration `0002_signal_contract.sql` must have been run (see above).
2. In InvestBot, `python main.py slow dynora` prints an `insert into public.signals …` statement. Paste and run it in the same editor.

A signal carries a status, and Dynora acts on it accordingly (`src/engine/signal.ts`):

| status | what Dynora does |
|---|---|
| `research`, `paper` | shows it on the Plan screen, changes nothing |
| `live`, 45 days old or newer | applies tilts (at most ±10 points) and lets the stock sleeve take up to 25% of new equity money, for users who opted in |
| `live`, older | ignores it and says so |

Return and volatility estimates are a separate opt-in and describe the index, never the sleeve's hoped-for edge. Dynora always decides how much goes into equity; InvestBot only decides what sits inside a capped part of it, and never sees anyone's money.

## Install

- **Android:** open the site in Chrome → ⋮ → Install app, or download the APK from Releases and open it (allow installs from your browser when asked).
- **iPhone:** open the site in Safari → Share → Add to Home Screen. A native iOS build needs a Mac and an Apple developer account ($99/year); the PWA does everything this app needs.
- **Play Store:** needs a Google Play developer account ($25 one-time), the stable signing key above, and `./gradlew bundleRelease` for an `.aab`.

## Develop

```bash
npm install
npm run dev          # http://localhost:5173 (uses .env.development)
npm test             # engine tests
npm run build        # production build into dist/
npm run android:apk  # needs the Android SDK locally; CI does this for you
```

## End-to-end test

`e2e/server.mjs` stands in for Supabase's REST and auth APIs over a local Postgres running the real migration and RLS, so the real UI runs against the real privacy rules. `e2e/journey.cjs` drives three people through the app in separate browsers: an owner imports a family; a relative signs up, must see none of it, sets up his own family and imports a shared copy of the owner's partner; the partner takes over her own profile and joins both families. 32 checks cover visibility and edit rights at every step. Names and figures come from the export it's given; `e2e/fixtures/sample-export.json` is a made-up family.

```bash
createdb e2e && psql -d e2e -f supabase/tests/shim.sql -f supabase/migrations/0001_init.sql -f supabase/migrations/0002_signal_contract.sql -f supabase/migrations/0003_scale.sql -f supabase/migrations/0004_delete_account.sql
PGDATABASE=e2e node e2e/server.mjs &
VITE_SUPABASE_URL=http://127.0.0.1:54321 VITE_SUPABASE_ANON_KEY=test npx vite build --outDir /tmp/dynora-e2e
npx vite preview --outDir /tmp/dynora-e2e --port 4174 &
node e2e/journey.cjs http://127.0.0.1:4174/
```

## Moving data in

Settings → Import takes a Dynora export: the JSON from the earlier claude.ai artifact, or a copy someone made with "Share a copy" on their People screen (as a file or pasted text). You choose whether one of the people is you and which family they join. Run each import once.

**Sharing a person between families:** the live way is a hand-over. Whoever manages them taps "Hand over"; the person signs up and enters the code, then joins any other family with its invite code. They're then one profile, visible in every family they belong to. "Share a copy" is a snapshot for when that isn't possible.
