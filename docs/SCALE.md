# Dynora and InvestBot at one million users

Reviewed and measured on 2026-12-25. Test database: 1 million accounts, 0.4 million families, 6 million holdings, 18 million
history rows (5.8 GB), plain Postgres 16 on 2 cores. Supabase itself was not load-tested.

## Why it holds up
- **The browser does the heavy work.** Plans and simulations run on the user's device, so a million users add no compute.
- **InvestBot runs once a month for everybody.** It hands over one row; its cost does not depend on the number of users.
- **Privacy rules live in the database**, not in the app, so a changed or hostile app gains nothing.

## What broke, and what was changed (migration `0003_scale.sql`)
| problem | before | after |
|---|---|---|
| Opening the app read whole tables: the access rule ran once per row of the table, not of the user | 8 of 11 reads did not finish in 45 s | every read under 4 ms |
| 12 requests per opening | 12 | 1 (`my_data()`): 220 openings a second on 2 cores |
| The API cuts answers at 1,000 rows without a word: a long price history lost its newest points | data missing | all rows, with or without the migration |
| Every change in 10 tables was checked against every open app | cost grows with users x changes | one row per family; people without a shared family open no connection |
| Invite codes of 8 characters, shared by all open invites | guessable at scale | 16 characters |
| Any login could use the paid Claude review without limit | open bill | 10 a day per person |
| 9 lookup columns had no index | slow deletes and joins | indexed |

`supabase/tests/policy_equivalence.sh` (in CI) proves the rewrite changed nobody's rights: 60 random users, 13 tables, read, update
and delete, identical before and after. Recording a value, live-update row included: 390 a second on the same 2 cores.

Rule of thumb: 300,000 people opening the app 3 times a day is about 10 a second on average, perhaps 100 at the peak.

## What code cannot fix: needs a decision or an account
1. **Hosting.** GitHub Pages has a soft limit of 100 GB a month and is not meant for commercial services. A first visit is about
   0.2 MB, so 1 million new visitors are about 200 GB. Move the built `dist/` to a CDN before a public launch. Nothing in the app changes.
2. **Supabase plan.** The free plan ends at 50,000 monthly users and 500 MB, about 85,000 accounts of this test's size. At 1 million
   monthly users the Pro plan's user fee alone is about $2,900 a month ($0.00325 each above 100,000), plus compute.
3. **Advice rules.** Showing InvestBot's stock list to the public in India looks like a model portfolio, which needs SEBI registration.
   Until a lawyer says otherwise: the stock sleeve stays inside the family.
4. **How much money the sleeve can hold.** 30 shares can absorb roughly Rs 150 crore (orders under 10% of a day's trading, one day).
   One million users with Rs 10,000 each is Rs 1,000 crore. InvestBot now sends this limit as `capacity_crore`.
   For a mass audience the app should recommend index funds, which it already does for the rest of the equity.
5. **Deleting an account fails today** (the database refuses, because a person must have a login or a manager). It must work before a public
   launch. Decision needed: when someone leaves, do the people they manage go to another family admin, or are they deleted too?
6. **Sign-up emails** need your own mail provider in Supabase; its built-in sender is for testing.
7. **Market data licence.** NSE prices are free to download for own use. Check the licence before showing or reselling them.

## Next steps, in this order
Run `0003_scale.sql`; decide 5; error reporting and a restore drill for backups; hosting; then invite the first 100 outsiders. The next
real limit is learned from them, not from a synthetic test.
