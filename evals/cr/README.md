# Change-request cases (M7)

Six synthetic claims for the change request approved by Starr Health for the 2027 policy year (day-care claims and
a 15% non-network co-pay, for admissions from 1 Jan 2027). Each one is for a real policy in the core sandbox, and its
answer was worked out by hand from the change request (see `gold_set.json`, `reason`). Regenerate with
`npx tsx scripts/make-cr-set.ts`.

| Case | What it tests | Expected |
|---|---|---|
| CR01 | Same-day cataract, Smart, network | day-care; 55,000 after 5.1 → cataract sub-limit **40,000** |
| CR02 | Overnight stay whose summary says "Day care" (dialysis), Family | day-care by wording; no room cap → **32,000 approve** |
| CR03 | In-patient, Family, non-network | 15% co-pay → **28,050** |
| CR04 | Senior, non-network (the change request's own example) | 20% + 15% = 35%, capped at 30% → **35,000** |
| CR05 | Day-care **and** non-network: Senior same-day cataract | sub-limit 30,000, then 30% → **21,000** |
| CR06 | Same-day, non-network, but admitted **28 Dec 2026** | rules v1: in-patient, room capped, no 15% → **37,334** |

`claims_index.json` carries each claim's `network` flag, as the test hook would send it.
