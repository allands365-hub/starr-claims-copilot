# Starr Health Claims Copilot: design

Date: 2026-12-21 · Owner: Allan · Deadline: 27 Dec 2026, 11:59 PM IST (live link must stay up until 31 Jan 2027)

## 1. Intent and the why

This is Round 2 of the India AI Open (Forward Deployed Engineer, Scale). The scenario: deploy a claims copilot into a health
insurer (Starr Health, 40k claims a month, 4-day turnaround) in 5 days. Scoring is 50% project and 50% a 20-minute AI
walkthrough of the code. The project half is tested mostly by **hidden claims sent through `/api/eval/claims`**, so
points come from three things on the live link: field accuracy, payable-amount accuracy (with correct citations) and
fraud flags.

The walkthrough asks:
1. Which decisions did you keep out of the LLM, and why?
2. How can an officer trust a number?
3. How did you handle the change request?

The design answers all three by construction:
- The LLM **reads** documents and **classifies** line items, with a quote and a page.
- Deterministic code **computes every rupee and every decision**, from a versioned rules config.
- The change request is a config diff plus a changelog entry plus updated evals.

Allan must understand every line, so the codebase stays small, in one language, and free of cleverness.

## 2. Goals, non-goals, anti-goals

**Goals (the order is the priority)**
1. The `/api/eval/claims` hook works on the live link and is accurate on the hidden claims: fields, payable, decision, fraud flags.
2. M1–M7 each work live, because step-wise marking means each requirement scores on its own.
3. M7 ships on 23–24 Dec, with a changelog and the evals updated.
4. Evals are reproducible (G1) and there's an audit trail (G2).
5. Bonus, once the core is solid: Docker Compose on-prem, then a grounded officer chat, then Hindi handwriting.

**Non-goals:**
- Real auth or SSO: seeded officer logins are enough.
- Multi-tenancy.
- Production Vertex AI wiring: it's described in M1, not built.
- Mobile layouts beyond "works".

**Anti-goals (failure even if it technically works):**
- The LLM outputs a payable amount or a decision.
- A number on screen with no traceable reason or source.
- Invented field values: null beats a guess.
- A pipeline that silently loses a claim (stuck in `processing` forever).
- Secrets in the repo or its history.

## 3. Constraints

- **Stack:** Next.js (App Router, TypeScript), deployed on **Vercel free tier**, with functions pinned to region `bom1` (Mumbai).
- **Database and files:** Supabase free tier, Mumbai (`ap-south-1`), for Postgres and Storage.
- **Reader:** Gemini 3.5 Flash via the Gemini API. This follows Allan's ADR-0002 (14 Oct 2026): 95.3% field accuracy, no invented values, about 1.3¢ per document, and it returns boxes for quotes on upright scans. Keys come from the existing `.env`, but are copied into Vercel environment variables and **never committed**.
- **Core system:** a SOAP 1.1 sandbox at `https://d1zpa9eaxy19y4.cloudfront.net/core`, namespace `http://starrhealth.example/core/v1`.
  - Operations: Login, GetPolicy, SubmitClaimDecision (with RequestId for idempotency) and GetClaimStatus.
  - Faults: SESSION_EXPIRED, POLICY_NOT_FOUND, INVALID_REQUEST and SYSTEM_BUSY.
  - Sessions last 5 minutes or 25 calls. Responses take 2–6 seconds.
- **Member data:** plan, age, DOB, sum insured and first policy start date **exist only in the core**. Every adjudication therefore calls GetPolicy first.
- **Exact test-hook contract** (feature-flagged with `EVAL_HOOK_ENABLED=true`):
  - `POST /api/eval/claims` takes `{claim_id, policy_number, files:[url], network}` and returns `{status_url}`.
  - `GET status_url` returns `{status, result:{decision, payable_amount, fields:{patient_name, admission_date, discharge_date, diagnosis, total_billed}, fraud_flags:[...]}}`.
  - The fraud-flag vocabulary is exactly `duplicate_bill | impossible_dates | total_mismatch | name_age_mismatch`.
- **Hidden claims arrive one after another,** so the duplicate-bill check must compare against **all previously seen claims**, including earlier eval submissions and the 60 seeded ones.
- The repo is public and created after 21 Dec, with commits across all 5 days.
- The README must include: setup, `.env.example`, test logins, feature status and an AI usage log. ARCHITECTURE.md must include: a diagram, the data model and the trade-offs.

## 4. What the pack tells us (recon, 21 Dec)

- There are 60 claims, each with 4–5 files: scanned PDFs and phone-photo JPGs. File names say nothing about the content, and some pages are duplicated or tampered with. `claims_index.json` maps each claim to its policy number and files.
- **Policies.** There are 3 wordings with identical clause numbering:

  | Clause | Smart Health | Family Floater | Senior Care |
  |---|---|---|---|
  | 4.1 Room rent cap (normal / ICU) | 1% / 2% of sum insured per day | ₹6,000 / ₹12,000 | ₹5,000 / ₹10,000 |
  | 4.2 Proportionate deduction | Same in all three. It reduces nursing, doctor visits, surgeon, anaesthetist and OT by limit ÷ actual room rent. Pharmacy, implants, consumables and diagnostics are not reduced. | | |
  | 4.3 Cataract sub-limit per eye, after other deductions | ₹40,000 | ₹35,000 | ₹30,000 |
  | 5.1 Non-payables | Same in all three: admission kit, toiletries, attendant, documentation, gloves, attendant diet, telephone, cosmetic | | |
  | 6.1 Co-pay, after all deductions and sub-limits | 10% if age ≥ 61 at admission | None | 20% always |
  | 3.1 / 3.2 Waiting periods | Same in all three. 30 days initial, except accidents. 24 months for cataract, inguinal hernia, knee replacement, hysterectomy and kidney stones. | | |
  | 7.4 Fraud | Same in all three: duplicate, altered or inconsistent documents mean investigation | | |

- **Gold set (claims 1–20).** Each entry gives the decision, payable amount, cited clauses, a reason and the 5 fields.
  - Citations follow a visible pattern. 5.1 is always cited. 4.1 + 4.2 appear when the room rent was capped, 4.3 for cataract, 6.1 for co-pay, and 7.4 in the reason for fraud.
  - **Fraud makes the decision `query` but the payable amount is still computed** (CLM008: 43,743; CLM016: 40,000).
  - **The boundary between approve and partial is subtle.** CLM001 bills 51,950 and pays 51,300 but is "approve". CLM002 bills 32,900 and pays 29,900 and is "partial", with only 5.1 cited. The rule must be reverse-engineered from the line items of all 20 gold claims during build (see §9).

## 5. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Everything on Vercel. A Postgres-backed step queue in Supabase Mumbai. Work is kicked off by `after()`, and every status poll heals stuck jobs. | One codebase and one deploy, with nothing extra to keep alive until 31 Jan. All data stays in Mumbai. The cost: each step must fit inside a serverless invocation, and there's no always-on worker. |
| B | Vercel UI plus a worker on Allan's Hostinger VPS (confirmed Mumbai, 201.18.203.8) via Coolify. | No time limits, but two deploys and a server to babysit. The VPS is used for the Docker Compose bonus instead. |
| C | A hosted queue (QStash or Inngest). | Retries and progress come for free, but it adds a third-party service outside India, which weakens residency. |

Allan picked A.

## 6. Architecture

```
 Officer browser ──► Next.js on Vercel (bom1) ──► Supabase Mumbai: Postgres + Storage
                        │  UI routes: /queue, /claims/[id], /metrics, /audit, /evals
                        │  API: /api/claims (upload), /api/eval/claims (test hook), /api/jobs/tick
                        ▼
                 Job runner (same app): advance(claimId) runs the next pending step and saves its result
                   steps: fetch → read(per page) → policy(SOAP GetPolicy) → reason(LLM clause mapping)
                          → adjudicate(rules engine) → fraud → finalize → push(SOAP Submit) → reconcile
                        │                    │                                  │
                  Gemini 3.5 Flash      Rules config (versioned JSON)      SOAP core adapter
                  (read + classify)     per plan: limits, co-pay, lists     session pool, retry, RequestId
```

### 6.1 Async pipeline (M2)

- **Tables.** `claims` holds the status (`queued | processing | ready | failed`) and `progress` (steps done / total). `jobs` has one row per (claim, step), holding the attempt count, `next_run_at`, `locked_until` and the last error.
- **Advancing a claim.** `advance(claimId)` runs one invocation at a time:
  - It claims the next due step with `UPDATE … WHERE locked_until < now() RETURNING`. That's a lease, so two invocations never run the same step.
  - It runs the step, saves the output, and then chains: `after(() => advance(claimId))`.
- **What triggers it:** the upload or eval POST starts an `after()` self-chain, which is the primary driver. Every GET on the status URL, the officer screens, and a daily Vercel cron also heal any chain that broke.
- **Retries.** Exponential backoff (2 s, 8 s, 30 s), with at most 4 attempts per step.
  - A reader failure on one page marks that page `unreadable`. It doesn't fail the claim. The claim becomes `query` with a reason.
  - A claim is `failed` only when a step exhausts its retries and there's no meaningful partial result.
- **Size of a step.** Reading is split per page, and pages run in parallel (capped at 4) inside one step. A 5-file claim fits well under Vercel's function limit.
- **Status URL:** `/api/eval/runs/{run_id}`. Every POST creates a new run, so a reused `claim_id` never makes an older status URL show a different claim's result.

### 6.2 Reading and extraction (M2)

- **Splitting.** No server-side rendering, because canvas and native modules are fragile on Vercel.
  - PDFs are split into single-page PDFs with `pdf-lib` (pure JS). Gemini reads PDF pages natively.
  - JPGs pass through, with EXIF rotation normalised via `sharp` (it ships prebuilt binaries for Vercel).
  - The workbench renders pages in the browser with `pdf.js`, and the same page coordinate space is used for the boxes.
- **Read cache.** Each page read is cached by `sha256(page bytes) + prompt_version`. Re-sent files (hidden claims reusing pack files) cost nothing and are not affected by rate limits.
- **One Gemini call per page, with structured output. It returns:**
  - `page_type`, using exactly the brief's five classes: `bill | discharge | prescription | id | other`. There's also a `subtype` (e.g. `lab_report`) for display only.
  - `fields`, each with `value`, `quote` and `box`:
    - patient_name, age, gender
    - admission_date, discharge_date
    - diagnosis
    - hospital, bill_number, bill_date
    - total_billed, as printed
  - `line_items`: `[{description, amount, quote, box}]`
  - `tamper_signs`: the model's free-text observations, used only as an officer hint, never as a flag on its own
- **Prompt rules:** null if absent; copy values as printed; never compute totals.
- **Merging pages into claim fields.** Deterministic code merges the page results:
  - Prefer the discharge summary for dates and diagnosis, the bill for total_billed, and the ID card for name and age.
  - Normalise dates to ISO and amounts to integer rupees.
  - Every merged field keeps its `source: {file, page, box, quote}`.
- **Duplicate pages within a claim** are detected by the same page sha256, or by the same (bill_number, total, line amounts). They're de-duplicated before totals are added up. That way a duplicated bill page doesn't double the bill.

### 6.3 Adjudication (M3): the rules engine plus LLM clause mapping

The LLM does exactly two jobs, each returning a citation (clause id plus quoted policy text):

1. **Categorise each line item** into one category:
   - `room_rent | icu_room_rent`
   - `nursing | doctor_visit | surgeon | anaesthetist | ot` (these are reduced proportionally)
   - `pharmacy | implant | consumable | diagnostic` (these are not reduced)
   - `non_payable`
   - `cataract_package`
   - `other_payable`

   It also gives room days, where they can be found.
2. **Map the diagnosis and procedure** to:
   - a waiting-period group (`cataract | hernia | knee | hysterectomy | kidney_stone | none`)
   - an accident flag
   - the cataract eye count

**Deterministic engine (`lib/rules/engine.ts`, pure function).** Inputs: the merged fields, the categorised lines, the GetPolicy result, and the rules config for the plan and version.

1. **Waiting periods (3.1, 3.2).** Use admission_date minus FirstPolicyStartDate. Excluded means reject, payable 0, with the clause cited.
2. **Non-payables (5.1).** Each line is either paid at 0 because its category is `non_payable` (via the LLM's category), or because it matches a deterministic keyword list from the config. The keyword list always wins.
3. **Room-rent cap (4.1).** Compute the cap per day, from the plan's fixed amount or the sum-insured percentage. The proportion is cap ÷ actual rent per day. Rent lines are paid at the cap, and the 4.2 lines are multiplied by the proportion.
4. **Cataract sub-limit (4.3).** Applied after the other deductions, as the eye count × the per-eye limit.
5. **Co-pay (6.1).** Applied after everything else. The rate depends on the plan and age at admission, with age from GetPolicy DOB and admission_date.
6. **Sum-insured ceiling.**
7. **Rounding.** Round to whole rupees at the end, using a single rule found from the gold set (CLM003 = 83,767 suggests rounding after proportioning).

**Output.** The engine returns a per-line table: `{line, category, billed, payable, reason, clause_ids}`. There are also claim-level adjustments: sub-limit, co-pay and ceiling, each with a clause.

**Decision mapping** (deterministic, in this order):
- Any fraud flag means `query`, but the payable amount is still computed (as the gold set shows).
- Payable of 0 for an admissible reason, such as a waiting period or an exclusion, means `reject`.
- Payable equal to billed, within the approve rule found from the gold set (§9), means `approve`.
- Otherwise, `partial`.
- Unreadable or missing essential fields mean `query`.

**Rules config:** `rules/v1.json`, versioned. Each plan has its limits, co-pay, sub-limits, non-payable keywords and waiting-period lists, plus `clause_text` copied verbatim from the wordings for citations. Every adjudication records the `rules_version` it used.

### 6.4 Fraud and quality signals (M4)

All four signals are deterministic code over the extracted data. The LLM never raises a flag.

| Flag | How it's detected |
|---|---|
| `duplicate_bill` | The same (hospital normalised, bill_number) or the same (patient, admission_date, total_billed) is seen in **another** claim, or an identical bill-page sha256 appears across claims. All claims ever seen are checked, including earlier eval submissions. |
| `impossible_dates` | Discharge before admission; or admission or discharge in the future, or before the policy start; or a bill date outside the stay by more than N days. |
| `total_mismatch` | The sum of line items differs from the printed total by more than ₹1, on any bill. |
| `name_age_mismatch` | The patient name differs across documents, or from the core MemberName, by fuzzy token match below a threshold; or the age differs by more than 1 year from the core DOB at admission, or across documents. |

The thresholds are tuned against the gold set (CLM008 is the total mismatch; CLM016 is the impossible dates) and against the 40 unlabelled claims, to keep false alarms low.

### 6.5 Officer workbench (M5)

- **`/queue`.** Claims sorted by status and age, with chips for decision and fraud, and a filter.
- **`/claims/[id]`.** On the left, the page viewer with the box highlighted. On the right:
  - The fields. **Clicking a field jumps to its page and highlights its box,** or the quote where there's no box (sideways pages).
  - The line-item table with payable amounts, reasons and clause chips. **Clicking a clause shows the policy text.**
  - The fraud flags with evidence.
  - Actions: **Approve**, or **Override** (a new decision or amount, with a reason that's required).
  - The SOAP push status and reference number.
- **`/metrics`.** Turnaround times (received → ready → officer decision → pushed), the automated-vs-override rate, and claims per day.
- **Logins.** Seeded officer accounts (5, matching the pilot) use a simple password and a session cookie, with credentials in the README.

### 6.6 SOAP core adapter (M6)

- **Code.** `lib/core/soap.ts` is a hand-rolled SOAP 1.1 envelope builder plus an XML parser (`fast-xml-parser`). No WSDL code generation, so Allan can explain every line.
- **Sessions.** A session row in Postgres holds the token, its creation time and the call count. The adapter logs in again proactively when the session is more than 4.5 minutes old or past 23 calls. On SESSION_EXPIRED it logs in again and retries once.
- **Retries.** SYSTEM_BUSY and timeouts trigger an exponential backoff retry. POLICY_NOT_FOUND and INVALID_REQUEST are not retried; they're shown as errors.
- **Idempotency.** `RequestId = sha256(claim_id + decision_version)`, stored in the `core_submissions` table. Re-pushing the same decision returns the first result. An officer override bumps `decision_version`, so a new RequestId is issued deliberately.
- **Reconciling.** The `reconcile` step calls GetClaimStatus and compares it with our record: status, reference number and payable amount. Mismatches are flagged on the claim and in /metrics.
- **Timing.** The push to core happens after the officer's decision, or automatically for eval-hook claims. The eval result doesn't wait for the push.

### 6.7 Audit trail (G2)

The `audit_events` table is append-only: `{at, actor (system|officer id), claim_id, event, before, after, reason, rules_version, model}`. The following are written there:

- Every step result
- Every LLM call (model, tokens and cost)
- Every decision
- Every override
- Every SOAP call and its outcome

`/audit` shows the events for a claim.

### 6.8 Evals (G1)

`npm run eval` runs the gold set end-to-end against the local or deployed app, using the same eval hook. It writes `evals/results/<timestamp>.json` and a markdown summary with:

- Field-level precision, recall and F1, with normalisation for names, dates and amounts
- Payable mean absolute error and the exact-match percentage
- Decision accuracy and a confusion matrix
- Fraud flag precision and recall, against the gold reasons that mention 7.4
- ₹ cost per claim, from token counts × a price table
- Latency per step, from the job timings

The results are committed. The README shows the latest table.

**Tests** (vitest), following Allan's standing rules:
- **The engine** is tested over **every plan × every clause path**, derived from the rules config and not a hand-picked sample.
- **The eval-hook response** is checked against a schema test of the exact contract, including **every** fraud-flag value.
- **The SOAP adapter** is tested against a fake server that injects SESSION_EXPIRED, SYSTEM_BUSY and slow responses.
- **The rules config** gets a round-trip and parity test: every clause id cited by the engine exists in `clause_text` for every plan.

### 6.9 Change request (M7, unlocks 23 Dec, 10:00 AM)

The content is unknown until then: a new claim type and a new co-pay rule. The design makes it cheap:

- Claim type is an enum in the config.
- Co-pay rules are a list of `{when: {plan?, min_age?, claim_type?, network?}, rate}` in the config. So the new rule is most likely a config entry plus at most one new condition key.
- The change is shipped as `rules/v2.json`, plus a `CHANGELOG.md` entry, plus new gold-style eval cases for the new type, plus a re-run of the evals with before and after numbers committed.
- Old claims keep their recorded `rules_version`.
- `network` from the eval hook is stored now (the network-hospital definition is 1.2), because it's a likely candidate for the change.

### 6.10 Discovery and rollout plan (M1)

`docs/ROLLOUT.md` covers:

- **The pilot.** 5 officers for 2 weeks in shadow mode, then assisted mode.
- **Success metrics:**
  - Turnaround from 4 days to under 1 day
  - Officer agreement with the copilot of at least 90%
  - Payable error within ₹500 on at least 95% of claims
  - Fraud catch rate, and false alarms below 5%
- **Risks and mitigations:** model drift, bad scans, rule misconfiguration, SOAP outages, and officer over-trust.
- **Data residency:**
  - Today: everything is in Mumbai (Vercel bom1, Supabase ap-south-1, Hostinger Mumbai for on-prem).
  - The gap: the Gemini API isn't India-pinned, which is acceptable for synthetic data only.
  - Production: Vertex AI `asia-south1`, or a self-hosted reader on-prem through the Docker Compose route.

### 6.11 Bonus, in order, only once M1–M7 are live

1. **Docker Compose:** the app plus Postgres plus MinIO, deployed to the Hostinger Mumbai VPS.
2. **Officer chat grounded on one claim:** Gemini, using only that claim's page texts plus the policy, and citing pages.
3. **Hindi handwriting:** the same reader. Add Hindi pages to the eval if any exist in the pack.

## 7. Data model (core tables)

`claims`, `claim_runs`, `files`, `pages` (type, image path, phash, raw extraction), `fields` (name, value, source page,
box, quote), `line_items` (raw + category + clause), `adjudications` (rules_version, per-line JSON, payable, decision),
`fraud_flags`, `officer_actions`, `core_sessions`, `core_submissions`, `jobs`, `audit_events`, `officers`, `llm_calls`.

## 8. Five-day sequence

| Day | Work |
|---|---|
| 21 Dec | Repo, scaffold, Supabase, deploy a skeleton. Gold-set harness. Reader prompt tested on 20 gold claims locally. SOAP adapter. |
| 22 Dec | Queue and eval hook live. Rules engine plus tests. First full gold eval on the live link. |
| 23 Dec | **M7 lands at 10:00.** Ship it the same day. Fraud signals. Tune against the gold set. |
| 24 Dec | Workbench: queue, claim view with highlights, override, metrics, audit. |
| 25 Dec | Rollout doc, ARCHITECTURE.md, README, evals polish. Hardening of the hidden-claim path. |
| 26 Dec | Bonus: Docker Compose on the VPS, then chat. |
| 27 Dec | Buffer, incognito check, submit. |

## 9. Calls made after the builder review (Claude's calls; Allan to check)

1. **Grader polling is unknown, so progress must not depend on polls.**
   - The `after()` self-chain is the primary driver. Status polls and the cron only heal a broken chain.
   - Status strings are exactly `queued | processing | ready | failed`, as the brief says.
   - `result` is `null` until the status is `ready`.
   - Target: a 5-file claim is ready in under 60 s.
2. **The duplicate pool covers every claim ever seen, excluding the claim's own `claim_id`.**
   - A resubmitted claim is never a duplicate of itself.
   - Only the claim being processed gets flagged (the later one). The earlier claim gets an officer-visible link, but its result doesn't change.
   - Runs from our own `npm run eval` are tagged `source=internal_eval` and kept out of the pool. The 60 seeded pack claims are in it.
   - Thresholds are tuned so the 60-pack produces no flags except planted ones.
3. **Rules versions are chosen by effective date** (`effective_from` in each rules file), matched against the claim's received date. The final rule waits until the M7 brief, which may specify it.
4. **Field formats follow the gold set:**
   - ISO dates
   - `total_billed` = the printed grand total of the final bill, as an integer number of rupees (the sum of the de-duplicated bill)
   - `diagnosis` = the primary diagnosis in the short form the gold set uses ("Dengue fever")
   - `patient_name` as printed in the discharge summary

   Both the printed and the computed totals are kept internally.
5. **Eval-hook claims are pushed to SOAP** in the background after the claim reaches `ready`, never blocking the result. RequestId = `sha256(run_id + decision_version)`, so reused hidden ids don't collide. A push failure never changes the eval result.
6. **The sum-insured ceiling is the full SumInsured from GetPolicy,** because the core exposes no utilisation figure.

## 10. Operational risks for the live link (found in self-review)

| Risk | Mitigation |
|---|---|
| **The Supabase free tier pauses a project after about 7 days without activity.** If grading or the walkthrough happens in January, the live link would be dead. | A daily Vercel cron runs a real database query (the keepalive) and heals jobs at the same time. Document it in the README. Check that the project is active before the walkthrough. |
| **Gemini rate limits or quota** (free-tier requests per minute and per day) during the hidden-claim run | Use the read cache (§6.2). Back off on 429 using `Retry-After`. Cap concurrency at 4. The key is on a paid tier (confirmed by Allan). Configure a fallback reader model, used only on persistent 429s and logged in the audit. |
| **Vercel function duration** | Each step is idempotent and short, never one long invocation. Measure the time of the reading step for the largest pack claim on day 1. |
| **SSRF and abuse through the open eval hook** (it downloads arbitrary URLs) | https only, with no private or link-local IPs. Allow only PDF, JPEG and PNG content types. 15 MB per file, 10 files per claim, a 20 s timeout. The hook is enabled only by the env flag. |
| **Model id drift** | Pin the exact Gemini model id in config. Verify it against the API on day 1. |
| **Free-tier Gemini may use prompts for product improvement** | Acceptable only for synthetic data. Say so in the M1 residency section, next to the production Vertex AI `asia-south1` path. |

## 11. LLM usage budget (Allan: the key is paid, but keep usage to a minimum)

**Calls per claim**

| When | Calls |
|---|---|
| Typical claim, first time it's seen | 2 |
| Files already seen, or a large claim | 0 to about 6 |

- **One reading call per file, not per page.** Gemini takes the whole PDF and returns results per page. Most pack files are 1–2 pages, so a claim needs about 4–5 file reads. These can be batched into **one call per claim**, as long as the context window allows; pages are referenced by `file#page`.
- **One reasoning call per claim.** It covers line-item categories and clause citations, plus the diagnosis mapping to waiting periods, cataract and accident. These are combined, not separate calls.
- **Deterministic first.** Line items that match the non-payable or category keyword lists in the rules config are categorised without the LLM. Only the lines left over go to the reasoning call. If none are left, that call is skipped.
- **Caches:**
  - Reads are cached by `sha256(file) + prompt_version`.
  - Reasoning is cached by `sha256(canonical line items + diagnosis) + rules_version`.
  - Repeated eval runs, re-sent hidden files and development iteration therefore cost nothing unless a prompt or a rule changes.
- **Development workflow.** Prompts are tuned on 3–5 gold claims first. A full read of the gold set happens once per prompt version, and the 60-claim pack is read once overall. The cache is committed as an eval fixture (`evals/cache/`, synthetic data only), so `npm run eval` reproduces without API calls (an offline mode), and `--live` re-reads.
- **No escalation model.** The fallback is an **OpenAI vision model**, which Allan will provide a key for. It's set by `FALLBACK_PROVIDER=openai` and `FALLBACK_MODEL`.
  - It's used only after Gemini returns 429 or 5xx on every retry.
  - It goes behind the same `Reader` interface and structured-output schema. Each fallback use is logged in the audit, with the provider on the claim.
  - **Hindi and handwritten Hindi pages are Gemini-only (Allan).**
    - The reader schema returns `language` and `handwritten` per page.
    - If the fallback reports `language=hi`, or says it can't read the script, its result is discarded. The page goes back to the Gemini queue with a long backoff (1, 5, then 15 minutes), and the claim shows "waiting for Hindi reader".
    - The claim becomes `query` ("Hindi page unread") only if Gemini is still unavailable after that.
  - Before deciding whether it's enabled by default, run the gold set through it once to measure accuracy.
  - The residency note in M1 says that this fallback leaves India, and that production would turn it off or use Azure OpenAI in Central India. The officer chat bonus is on-demand only, scoped to one claim, and limited per session.
- **Tracking.** Every call's tokens and ₹ cost go to `llm_calls`. That feeds G1's "₹ cost per claim" and a running total in /metrics.

## 12. Left to the builder (resolve with data during build)

- **The approve/partial boundary.** Extract line items for all 20 gold claims and find the rule that explains why CLM001, 004, 006, 007, 011 and 017 are "approve" despite small deductions, while CLM002 is "partial". It might be "only 5.1 deductions of fixed categories" versus something else. Encode it as a rule in the config, never as a threshold guessed in code.
- **Rounding.** The exact rounding point.
- **Fraud thresholds.** The name-match and date thresholds.
- **Box coordinate convention.** Gemini's box coordinate convention (0–1000 normalised, y-first) must be mapped onto pdf.js's viewport in the browser.
