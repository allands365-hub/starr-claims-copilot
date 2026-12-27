# Changelog

Rules versions are dated: a claim uses the version in effect on the day it was received, and keeps it.

## Rules v1 (effective 2026-01-01)

- **Policies.** The three policy wordings from the claims pack (Smart Health V05, Family Floater V06, Senior Care V06). Clause text was extracted verbatim from the PDFs.
- **Room rent (4.1).**

  | Plan | Normal room | ICU |
  |---|---|---|
  | Smart Health | 1% of sum insured per day | 2% of sum insured per day |
  | Family Floater | ₹6,000 per day | ₹12,000 per day |
  | Senior Care | ₹5,000 per day | ₹10,000 per day |

  The proportionate deduction (4.2) applies to nursing, doctor visits, surgeon, anaesthetist and OT charges.
- **Cataract sub-limit (4.3).** ₹40,000 (Smart Health), ₹35,000 (Family Floater) or ₹30,000 (Senior Care) per eye, after other deductions.
- **Co-pay (6.1).** 10% at age 61 or over on Smart Health. 20% on every Senior Care claim.
- **Waiting periods.** 30 days initial (3.1), except accidents. 24 months for the specific conditions (3.2).
- **Approve rule.** A claim stays an *approve* while items the policy never pays for (5.1) are at most 5% of the bill. Calibrated on the gold set.

## Rules v2: change request M7 (effective for admissions from 2027-01-01; shipped 2026-12-27)

**Why.** Starr Health approved two changes for its new policy year. The change request reached us on 27 Dec 2026; it had not appeared in the portal or by email when we checked on 23 Dec.

**What changed**
- **Rules are chosen by admission date** (`rulesFor(admissionDate)`), not the date received. Claims admitted before 1 Jan 2027 keep v1 unchanged. Every run records the version it was decided under.
- **New claim type: day-care** (clause 1.4 in v2). A claim is day-care when the discharge summary says "day care" / "day-care", or admission and discharge are on the same date.
  - Room-rent capping (4.1) and the proportionate deduction (4.2) don't apply.
  - Non-payables (5.1), waiting periods (3.1, 3.2), the cataract sub-limit (4.3) and co-pay (6) still apply.
  - The reader now notes day-care wording on each page (prompt `read-v3`).
  - The claim type shows in the workbench and in the decision reason.
- **New co-pay: 15% at a non-network hospital** (clause 6.2 in v2). It's applied after all other deductions, on top of the age co-pay (Smart 10% at 61+, Senior 20%), and capped at **30% in total** per plan (`coPayCap`). Co-pay rules now add up rather than first-match. For v1 that makes no difference, since each v1 plan has at most one co-pay rule.
- **Network status:**
  - The test hook's `network` flag is used as sent.
  - Officer uploads ask for it, or look it up from what is known about the hospital (`hospital_network`, learned from claims and officers).
  - If it is still unknown on a v2 claim, the claim is a query until an officer sets it on the claim view, which re-adjudicates from that step.
- **Test hook:** the result gains `"claim_type": "inpatient" | "daycare"`. Nothing else in the hook changed.
- **Fraud:** the "admission or discharge date in the future" sub-check of `impossible_dates` was removed. 2027 claims can be submitted before 1 Jan 2027, and the planted cases are "discharge before admission", which is still caught.

**Rolling it out without breaking claims already in the queue**
1. **v1 is untouched.** v2 is a new file, and the version is picked per claim by its admission date. Every claim admitted in 2026 or earlier, queued or new, is decided by exactly the same rules as before. The gold, robustness and Hindi sets all score the same before and after.
2. **Every run stores `rules_version`.** Decisions already made aren't recomputed. `scripts/reprocess.ts --from adjudicate` re-runs a claim deliberately if ever needed.
3. **The schema change is additive** (migration 005: a nullable network, two new columns, one new table). It was applied before the new code was deployed, so old code kept working against it.
4. **The new hook field is additive.** Every existing field is unchanged.
5. **The reader prompt version was bumped**, so cached reads made without the day-care field aren't reused for new claims.
6. **CI gates** the gold, robustness, Hindi and change-request sets at 100% decisions and exact payable amounts.

**Evals:** see the README (before and after), and `evals/cr` for the six new cases.
