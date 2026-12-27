# Walkthrough study guide

This is preparation for the 20-minute AI walkthrough. The interviewer has the code open and will ask three things for sure:

1. Which decisions did you keep out of the LLM, and why?
2. How can an officer trust a number?
3. How did you handle the change request?

It will also probe anything else it finds in the repo. Each answer below points to the code that backs it.

---

## 1. The 60-second version

> Claims officers spend most of their time reading 10–40 pages per claim and doing arithmetic from the policy. The copilot does the reading. A vision model, Gemini 3.5 Flash, transcribes every page into structured fields, each with the exact quote and a box showing where it was read. **Everything after reading is deterministic code.**
>
> - A rules engine, driven by a versioned rules file extracted verbatim from the policy PDFs, computes the payable amount line by line, with a reason and clause on every line.
> - Fraud checks are plain code too, and each flag carries evidence that points at a page.
> - The officer sees the scanned page with a highlighter on the source of any number they click. They approve or override with a reason, and the decision goes to the SOAP core with an idempotency key.
>
> It runs as one Next.js app on Vercel Mumbai with Supabase Mumbai. On the 20 gold claims it scores 100% on decisions and payable amounts, through the live hook.

---

## 2. One claim's journey (use CLM003 as the example)

CLM003: Venkat Pillai, Smart Health, ₹10 lakh sum insured, dengue. He was in a ₹18,000/day room against a ₹10,000/day cap. Billed ₹1,39,300; payable **₹83,767**.

| Step | What happens | Where |
|---|---|---|
| Arrive | `POST /api/eval/claims` validates the body. `createRun` writes a run and **one job row per step**. Then `after()` keeps working after the response. | `app/api/eval/claims/route.ts`, `lib/pipeline/queue.ts` `createRun` |
| Drive | `advance` takes a **lease** on the next due step (`UPDATE … RETURNING`, with a lease token), runs it and saves the output. `advanceLoop` repeats this. Every status poll also restarts a stalled run. | `queue.ts` `advance`, `advanceLoop` |
| fetch | Downloads each URL with an SSRF guard: public addresses only, checked on every redirect and again inside the connection's own DNS lookup. Files are type-checked by content and size-capped. Permanent errors aren't retried. | `lib/pipeline/fetchFile.ts` |
| read | PDFs are split into pages (pdf-lib) and photos turned upright. **All pages go to Gemini in one call**, asking for JSON with a quote and a box per value. Results are cached by page hash. | `lib/reader/prepare.ts`, `lib/reader/index.ts` `readClaim`, `lib/reader/schema.ts` |
| merge | Combines the pages into claim fields, with the discharge summary preferred for dates and the ID card for age. Dates are normalised (including Devanagari digits), duplicate pages dropped, and the **room header** picked up ("Single room @ Rs 18,000/day x 6"). | `lib/extract/merge.ts` `mergeClaim` |
| policy | SOAP `GetPolicy` returns the plan, date of birth, sum insured and first policy start date. Those exist **only in the core**. | `lib/core/client.ts` |
| reason | Each bill line gets a category. **Keywords from the rules file come first**; the LLM sees only leftovers and must cite a clause, and if its quote isn't in the clause text the verbatim clause replaces it. | `lib/reason/categorise.ts` `categorise`, `checkCitation` |
| adjudicate | The rules engine: 10,000/18,000 = 0.5556, so nursing ₹4,800 becomes ₹2,667 and doctor ₹7,200 becomes ₹4,000. Pharmacy, diagnostics and consumables aren't reduced (4.2), and non-payables pay 0 (5.1). Total **₹83,767**. | `lib/rules/engine.ts` `adjudicate` |
| fraud | Four deterministic checks against every earlier claim. | `lib/fraud/signals.ts` |
| finalize | `decide()` maps amounts, flags and missing data to a decision. The result is written exactly in the hook's shape. | `lib/decide.ts`, `steps.ts` `finalizeStep` |
| push / reconcile | `SubmitClaimDecision` with `RequestId = sha256(run, decision version)`, then `GetClaimStatus` to check what we sent. | `steps.ts` `pushStep`, `reconcileStep` |

---

## 3. The three questions, with answers

### Q1. Which decisions did you keep out of the LLM, and why?

> **Every rupee, every decision and every fraud flag.** The LLM does two things only: it **transcribes** documents, and it **classifies bill lines that no keyword recognises**.

| Kept out of the LLM | Why | Point to |
|---|---|---|
| Payable amount (caps, proportions, sub-limits, co-pay, rounding) | It must be reproducible and checkable by hand by an officer or auditor. A model's arithmetic isn't repeatable, and a 1-rupee error is still an error. | `engine.ts`: seven commented steps in clause order |
| Approve / partial / reject / query | The decision *follows from* the numbers. The approve threshold is a named, tunable parameter in the rules file, not a judgement. | `decide.ts`, `v1.json` `decision` |
| Fraud flags | A flag accuses someone, so it needs evidence on a page. The model's `tamperSigns` are shown to the officer as **hints**, never as flags. | `signals.ts` |
| Which room cap applies (ICU vs ward) | A regex over the printed header is checkable; the model's opinion isn't. | `merge.ts` `isIcu`, `applyRoomInfo` |
| Policy limits and clause text | Extracted verbatim from the PDFs by a script into versioned data. A scope change becomes a data change. | `scripts/extract-clauses.ts`, `lib/rules/v1.json` |
| Waiting periods | Date arithmetic against the core's first-policy-start date. | `engine.ts` step 1 |

**Why the model at all?** Scans, phone photos, handwriting and Hindi need a vision model. And we constrain it hard:
- It returns null rather than guessing, copies values as printed, and never adds anything up.
- Its output is schema-validated, retried once, and the page is marked unreadable rather than accepted when invalid.

**Good follow-up to be ready for:** *"Isn't the LLM still deciding by categorising lines?"* Partly, but only for lines the keyword lists don't know, and the category must come with a clause whose text really contains the quoted phrase. In the gold set **every line matched a keyword**, so the LLM categorised nothing there. Hindi bill lines are where it earns its keep.

### Q2. How can an officer trust a number?

Six layers. Say them in this order:

1. **Every value shows its source.** Each field and bill line carries `Source {fileId, page, box, quote}`. Clicking it opens the scanned page with a **highlighter box** on exactly where it was read. Demo: CLM014, click "Total billed", and the box lands on "70,500.00".
   - Code: `components/PageViewer.tsx`, `lib/workbench/boxes.ts`.
   - The page image is the JPEG extracted from the PDF (`lib/workbench/pageImage.ts`), the same pixels the model saw, so the boxes line up.
2. **Every line explains itself.** A plain reason that **shows its working** ("Room rent INR 18,000/day exceeds the limit of INR 10,000/day (1% of the sum insured of INR 10,00,000)"), plus clause chips that open the policy wording.
3. **The total is a visible sum** of those lines and the adjustments, labelled "Computed by the rules engine, not the model."
4. **Citations are checked.** In code, against the real clause text. In evals, an LLM judge asks whether each deduction's clause supports its reason: 100%.
5. **It's measured.** 20/20 exact payable amounts on the gold set, offline (reproducible with no keys, in CI) and through the live hook.
6. **Humans stay in charge.** An override needs a reason, is audited with before and after, and goes to the core under a new idempotency key. Turnaround and agreement rates are on /metrics.

### Q3. How did you handle the change request?

> **I planned for it on day one.** Rules were already versioned data, and co-pay rules already took conditions (age, claim type, network). The hook's `network` flag was stored but unused. So M7 was mostly data:
>
> - **`lib/rules/v2.json`**, effective 1 Jan 2027: `claimTypes: [inpatient, daycare]`, a `dayCare` block, a 15% `{network: false}` co-pay rule per plan, `coPayCap: 0.30`, and clauses 1.4 and 6.2 with the change-request wording.
> - **Small engine changes** (`lib/rules/engine.ts`):
>   - `claimTypeOf()`: the summary says day care, or it's same-day.
>   - Day-care skips the room cap and 4.2.
>   - Co-pay rules now **add up** and are capped, instead of first-match. v1 is unaffected, because each v1 plan has at most one rule.
> - **Rule selection by admission date** (`rulesFor(admissionDate)`). The change request said "admitted on or after 1 Jan 2027".
> - **The reader notes "day care" wording** on each page (prompt `read-v3`), because the wording can matter even when the stay crosses midnight (case CR02).
> - **Network status for uploads:** from the hospital (`hospital_network`, learned from claims and officers), or the officer sets it. Unknown means query on a v2 claim.
> - **`claim_type` in the hook**, additive.
>
> **Without breaking claims in the queue** (they ask this explicitly):
> 1. v1 is frozen, and the version is chosen per claim by admission date, so every 2026 claim, queued or new, gets identical rules. The gold, robustness and Hindi sets scored the same before and after.
> 2. `rules_version` is stored per run, so past decisions aren't silently recomputed.
> 3. The migration is additive and ran before the deploy.
> 4. The hook change is additive.
> 5. The prompt version was bumped, so old cached reads aren't reused.
> 6. CI gates all four eval sets.
>
> **A trap I caught:** `impossible_dates` flagged any date in the future. Every 2027 claim tested before 1 Jan 2027 would have become a query, so I removed that sub-check. The planted cases (discharge before admission) are unaffected.
>
> **Tests:** `tests/rules/m7.test.ts` covers the cut-off on 31 Dec vs 1 Jan, day-care detection both ways, no room cap on day-care, waiting periods and the sub-limit still applying, the change request's own example (Senior, ₹50,000 non-network → ₹35,000), and the 30% cap on every plan in every rules version. The six new eval cases are in `evals/cr`.

---

## 4. Other questions likely to come up

**Architecture**
- **Why a Postgres queue rather than a worker or a hosted queue?** One deploy, nothing to keep alive until 31 Jan, and all data stays in Mumbai. Each step is idempotent and leased. The cost is that progress needs something driving it: the request's `after()`, any status poll, or the daily cron. (`ARCHITECTURE.md`, trade-offs)
- **What stops two serverless instances running the same step?** The lease: a conditional `UPDATE` claims a job only if it's due and unlocked, and sets a **lease token**. The lease (330 s) outlasts any invocation (300 s max), and finish, retry and fail all check the token, so a worker that lost its lease can't change anything. (`queue.ts`, `LEASE_SECONDS`)
- **What happens when a step fails?** Backoff of 2 s, 8 s, 30 s, then a per-step policy (`ON_GIVE_UP` in `steps.ts`):
  - fetch and read fail the run
  - policy, reasoning and fraud continue with a "missing" note, so the decision becomes query
  - push and reconcile never change the result
  - a run never sticks in "processing"
- **Why one model call per claim?** Cost and latency: about 2 calls per claim, ₹3 a claim. Reads are cached by page content plus prompt version plus thinking level, so a resent page is free.
- **Cost?** About ₹3 per claim for a first read. The `low` thinking level was about 40% cheaper with identical gold results, so I switched to it.

**Data and rules**
- **Why is `total_billed` the sum of the lines, not the printed total?** Gold CLM008 prints ₹97,250 but its lines add to ₹57,250, and gold says 57,250. The printed total only feeds `total_mismatch`.
- **How did you get the gold set to 100%?** By calibrating from evidence, encoded as rules and never as special cases:
  - **ICU from the bill header.** CLM002, 007 and 014 were above the ward cap but below the ICU cap. The bill images said "ICU".
  - **Per-line rupee rounding.** CLM010 and 015 were ₹1 off.
  - **Approve while non-payables are ≤ 5% of the bill.** Approves lose 0.2–1.5%; the one partial with only non-payables, CLM002, loses 9.1%. Be honest that the cut-off is only pinned between 1.5% and 9.1%.
- **Is 100% on gold overfitting?** Each fix is a general rule backed by a document or clause, not a per-claim case. Two separate checks measure generalisation:
  - **Degraded copies of the gold claims** (`evals/robust`: sideways, upside down, skewed, blurred, low-resolution and dim photos).
  - **A synthetic Hindi claim** (`evals/hindi`).

**Fraud**
- **How do you catch duplicates across hidden claims sent one by one?** Each claim is compared with every earlier claim (excluding our own eval runs) on three things: bill number plus the same hospital, patient or amount; same patient, admission date and total; or an identical bill page image. A resubmission of the **same claim id** is never its own duplicate.
- **How do you avoid false alarms?**
  - Names on handwritten pages are ignored.
  - A one-letter slip in a long name part is tolerated (pack CLM047 "Praksh").
  - Family Floater claims compare documents with each other, not with the policyholder (dependants are covered).
  - Across the 60-claim pack: 7 genuine flags, 0 false alarms.

**SOAP core**
- **Sessions?** One shared session in Postgres, renewed proactively at 270 s or 23 calls (the core allows 300 s or 25), and re-logged in up to twice on `SESSION_EXPIRED`.
- **Retries?** `SYSTEM_BUSY`, timeouts and network errors retry at 1 s, 3 s and 9 s, Login included (the sandbox refuses it at random). `POLICY_NOT_FOUND` doesn't retry; the claim becomes a query.
- **Idempotency?** `RequestId = sha256(runId:decisionVersion)`. A retried push gets the core's first answer back. An override bumps the version on purpose.
- **Reconcile?** `GetClaimStatus` is compared with what we sent, and mismatches show on the claim and on /metrics.

**Security**
- **The eval hook downloads arbitrary URLs. How is that safe?**
  - Only http(s), and only public unicast addresses.
  - IPv4 hidden inside IPv6 forms is unwrapped, and every redirect hop is re-checked.
  - The connection's own DNS lookup re-checks the address, which defeats DNS rebinding.
  - Files are type-sniffed and size-capped.
  - This was found by an automated security review and fixed with tests.
- **What else?** An open redirect after sign-in (fixed with `safeNext`). Claim files are served under a sandbox CSP. No secrets in the repo or its history.

**Testing**
- **How do you know it works?**
  - **Tests that cover whole sets.** About 300 tests, many looping over a whole set: every plan against every clause path, every fraud flag, every field of the hook contract, every env var in the README, every table in the architecture doc.
  - **Real Postgres in tests.** PGlite runs it in-process.
  - **Offline evals in CI** with a 100% gate.
  - **An independent code review** found no critical issues; every issue it raised was fixed with a test that failed first.

---

## 5. Numbers to know

| | |
|---|---|
| Gold set (20 claims) | 100% decisions, 100% exact payable (MAE ₹0), field F1 99%, fraud precision/recall 100/100 |
| Through the live hook | Same, with a median of 24 s per claim end to end |
| Robustness set (12 degraded photo claims: sideways, upside-down, skewed, blurred, low-res, dim) | 12/12 decisions and exact payable amounts, field F1 98.3% |
| Hindi (synthetic, handwritten prescription) | 100% |
| Cost | About ₹3 per claim for a first read; a resent document is free |
| Pack (60 claims) | 7 fraud flags, all genuine (2 duplicates, 2 total mismatches, 2 name/age, 1 impossible date), 0 false alarms |
| The one field miss | CLM016 gold discharge 2026-10-17 is printed nowhere; both documents say 10-14, and we flag impossible dates |
| Tests | About 300; CI runs them plus both offline evals and a build |

---

## 6. Bugs found and fixed (good material: shows judgement)

- **The bill was silently dropped** when Supabase Storage returned a transient 503. Partial failures now retry the step. *Lesson: retries must cover partial failure, not just total failure.*
- **ICU caps.** Three gold misses came from the room type sitting in the bill header.
- **The `/metrics` page was prerendered at build time.** It would have shown a frozen snapshot on Vercel. The Docker build caught it, because it had no database during the build.
- **The lease was shorter than a step could run.** A slow read could run twice and fail a claim that had succeeded. Found in review; fixed with a 330 s lease and a token.
- **The reasoning cache never hit across runs**, because its key included per-run file ids. Found by the Hindi test.
- **Devanagari digits in dates weren't parsed.** Found by the Hindi test.

---

## 7. Known limitations (say them before you're asked)

- **The live reader is not India-pinned.** It is the Gemini API, which is acceptable for synthetic data. Production would use Vertex AI in `asia-south1`, or a self-hosted model through the Docker Compose route.
- **The approve cut-off rests on one example.** The gold set pins it only between 1.5% and 9.1%.
- **Hidden claims aren't compared with the 60 pack claims for duplicates by default.** It's a deliberate trade-off against mass false alarms if pack documents are resent under new ids, behind `DUPLICATE_POOL_INCLUDES_SEED`.
- **Progress needs a driver.** Without polls, long waits (a Hindi page waiting for Gemini) resume only at the daily cron.

---

## 8. Two-minute live demo script

1. Open **/queue**: claims with decisions, amounts and fraud chips.
2. Open **CLM014**. Point at the ICU room, ₹7,000/day within the ₹10,000 ICU cap, and the 20% Senior co-pay: ₹56,080.
3. Click **Total billed**: the highlighter lands on the printed total. Click the **6.1** chip to show the policy wording.
4. Open **CLM032**: `duplicate_bill`, with evidence naming CLM004.
5. **Override** with a reason. The reference number comes back from the core, and the audit trail shows before and after.
6. **Ask about this claim:** "Why is the payable less than the bill?" The answer cites the pages.
7. **/metrics**: turnaround and agreement rate.
