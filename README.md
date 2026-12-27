# Starr Health Claims Copilot

A claims copilot for a health insurer.

- **Reading.** It reads a claim's scanned bills, discharge summaries, prescriptions and ID cards.
- **Calculating.** A deterministic rules engine works out the payable amount line by line, citing the policy clause for each line.
- **Checking.** It raises fraud and quality flags.
- **Officers.** It puts everything in front of an officer, with every number linked to the spot on the page it came from.
- **Core system.** It pushes the officer's decision to the insurer's SOAP core.

**Live:** https://starr-claims-copilot.vercel.app (sign in with a test login below) · **Architecture:** [ARCHITECTURE.md](ARCHITECTURE.md) · **Rollout plan:** [docs/ROLLOUT.md](docs/ROLLOUT.md) · **Evals:** [evals/](evals/README.md) · **Changes:** [CHANGELOG.md](CHANGELOG.md)

## How it decides (the short version)

| Step | Done by | Why |
|---|---|---|
| Classify pages; read fields, bill lines and the room header, each with a quote and a box | Gemini 3.5 Flash, one call per claim, cached | Scans, phone photos and handwriting need a vision model |
| Put unrecognised bill lines into a category, with a cited clause | Keywords from the rules file first; the model only for leftovers; every citation checked against the real clause text | Keeps model calls rare and citations honest |
| Every rupee: room-rent cap and proportionate deduction, non-payables, sub-limits, co-pay, waiting periods | Rules engine (`lib/rules/engine.ts`) driven by a versioned rules file (`lib/rules/v1.json`) | An officer and an auditor must be able to recompute it by hand |
| Fraud flags | Deterministic checks (`lib/fraud/signals.ts`) | A flag accuses someone, so it must come with evidence |
| Approve / partial / reject / query | `lib/decide.ts`, from the amounts, flags and missing data | A decision is a consequence of the numbers, not a model's opinion |

The model never outputs a payable amount or a decision.

## Setup

Requires Node 22. Postgres comes from Supabase (production) or runs in-process with PGlite (tests and offline evals).

```bash
npm install
cp .env.example .env.local      # then fill in the values (see Environment)
npm run migrate                 # creates the schema in DATABASE_URL
npm run dev                     # http://localhost:3000, sign in with a test login below
npm test                        # 260+ tests, no network or keys needed
npm run eval                    # gold-set evals, offline and reproducible (see Evals)
```

**On-prem (Docker Compose).** Run `cp .env.example .env`, fill in `GEMINI_API_KEY`, `SESSION_SECRET`, `OFFICER_PASSWORD` and `EVAL_HOOK_ENABLED`, then run `docker compose up -d --build`. The app is at http://localhost:3000, and documents and the database stay on local volumes.

To re-run claims from a step after a rules change: `npx tsx --env-file=.env.local scripts/reprocess.ts --from reason CLM001 CLM002`.

To load the 60-claim pack into the workbench: unzip it to `data/pack/`, then run `npx tsx --env-file=.env.local scripts/seed-pack.ts`.

## Environment

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres. On Supabase, use the transaction pooler (port 6543). |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Storage for claim documents (private bucket `claims`). |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | The reader. Pinned to `gemini-3.5-flash`. |
| `GEMINI_THINKING` | The reader's thinking level. `low` gave the same gold results for about 40% less cost. |
| `CORE_URL`, `CORE_USERNAME`, `CORE_PASSWORD` | The SOAP core system. |
| `SESSION_SECRET` | Signs officer session cookies. At least 32 characters. |
| `EVAL_HOOK_ENABLED` | `true` turns on `POST /api/eval/claims` for the automated tests. |
| `EVAL_INTERNAL_TOKEN` | Our own eval runs send it in `x-eval-internal-token`, so they never count as earlier claims for duplicate detection. |
| `CRON_SECRET` | Protects `/api/cron`, the daily keepalive that also restarts stalled claims. |
| `OFFICER_PASSWORD` | Password for the five pilot officer accounts, created on first sign-in. |
| `USD_INR` | Exchange rate for cost reporting. Default 85. |
| `FALLBACK_PROVIDER`, `FALLBACK_MODEL`, `OPENAI_API_KEY` | Optional OpenAI reader, used only if Gemini stays rate-limited. Hindi pages are never accepted from it. |
| `DEMO_LOGIN_HINT` | Demo deployments only: a sign-in hint on the login page (the live pilot shows the test login). |
| `DUPLICATE_POOL_INCLUDES_SEED` | Whether the seeded 60-claim pack counts as earlier claims for `duplicate_bill`. Default `false`. |
| `POSTGRES_PASSWORD` | Docker Compose only: the bundled Postgres password. Compose refuses to start without it. |
| `STORAGE_DRIVER`, `STORAGE_DIR` | `supabase`, or `fs` with a directory for the Docker Compose on-prem install. |

## Test logins

| Officer id | Password |
|---|---|
| `officer1` … `officer5` | `starr-officer-2026` |

These are pilot test accounts for synthetic data only, published here because the brief asks for test logins (secret scanners will flag the line; it is a test credential). The password is set by `OFFICER_PASSWORD`; change it for any real use.

## Feature status

| Id | Requirement | Status | Where |
|---|---|---|---|
| M1 | Discovery, architecture and rollout plan | Done | [docs/ROLLOUT.md](docs/ROLLOUT.md), [ARCHITECTURE.md](ARCHITECTURE.md) |
| M2 | Ingestion: multi-file upload, page classification, structured extraction; async with retries and progress | Done | `lib/reader`, `lib/extract`, `lib/pipeline`; queue page upload |
| M3 | Adjudication: deterministic rules plus LLM clause reasoning with citations; a reason on every line | Done | `lib/rules`, `lib/reason`, `lib/decide.ts` |
| M4 | Fraud and quality signals | Done | `lib/fraud/signals.ts` |
| M5 | Officer workbench: queue, field to source page, approve or override with logged reason, turnaround metrics | Done | `/queue`, `/claims/[id]`, `/metrics` |
| M6 | SOAP adapter: sessions, retries, idempotency, push and reconcile | Done | `lib/core` |
| M7 | Change request: day-care claim type, 15% non-network co-pay (from 1 Jan 2027) | Done (shipped 27 Dec) | `lib/rules/v2.json`, `tests/rules/m7.test.ts`, [CHANGELOG](CHANGELOG.md), `evals/cr`; hook adds `claim_type` |
| G1 | Reproducible evals: field F1, payable error, decision accuracy, ₹ per claim, latency per step | Done | `npm run eval`, [evals/](evals/README.md) |
| G2 | Audit trail of every automated and human decision | Done | `audit_events`, `/audit`, per-claim trail |
| Bonus | Docker Compose install for on-prem | Done | `docker compose up -d --build` (Postgres 16 + app, files on a local volume, migrations on start) |
| Bonus | Officer chat grounded on one claim's documents | Done | "Ask about this claim" on the claim view; answers cite pages and are audited |
| Bonus | Handwritten Hindi documents | Done | Synthetic Hindi claim ([evals/hindi](evals/hindi/README.md)): handwritten Hindi prescription, Hindi bill and discharge summary with Devanagari dates. 100% fields, payable and decision; `npm run eval -- --set hindi`. Hindi pages are never accepted from the fallback reader. |

**Test hook** (enabled by `EVAL_HOOK_ENABLED=true`):
- `POST /api/eval/claims` takes `{claim_id, policy_number, files, network}` and returns `{status_url}`.
- `GET status_url` returns `{status, result}`, exactly as specified in the brief.

## Evals

Gold set: 20 labelled claims. Offline, with no keys (`npm run eval`):

| Metric | Result |
|---|---|
| Decision accuracy | 100% (20/20) |
| Payable amount, exact match | 100% (mean absolute error ₹0) |
| Field F1 (patient, admission, discharge, diagnosis, total billed) | 99.0% (one gold date is printed on no page; see [evals/README.md](evals/README.md)) |
| Fraud flags, precision / recall | 100% / 100% |
| Citations supporting their deduction (LLM judge) | 100% |
| Cost per claim, first read | ₹3.06 |
| Median latency | 13 s reading, 8 s core policy lookup, everything else under 0.1 s |

**Before and after the change request (M7)**, all offline, `npm run eval -- --set <set>`:

| Set | Before M7 (commit 691ca5a) | After M7 |
|---|---|---|
| Gold, 20 claims | decisions 100%, payable exact 100%, field F1 99.0% | decisions 100%, payable exact 100%, field F1 99.0% |
| Robustness, 12 degraded photos | 100%, 100%, F1 98.3% | 100%, 100%, F1 98.3% |
| Hindi, 1 claim | 100%, 100%, F1 100% | 100%, 100%, F1 100% |
| **M7 cases, 6 claims** ([evals/cr](evals/cr/README.md)) | **decisions 0%, payable exact 33%** (every 2027 claim flagged `impossible_dates`; no day-care or non-network rules) | **decisions 100%, payable exact 100%, claim type 100%**, also through the live hook |

**Robustness** ([evals/robust](evals/robust/README.md)): the same claims re-made as sideways, upside-down, skewed, blurred, low-res and dim phone photos. 12/12 decisions and exact payable amounts, field F1 98.3%. **Hindi** ([evals/hindi](evals/hindi/README.md)): a synthetic claim with a handwritten Hindi prescription. 100%. All three sets run offline in CI.

Full table and method: [evals/README.md](evals/README.md) and [evals/results/latest.md](evals/results/latest.md).

## AI usage log

Built with Claude Code (Claude Opus 5.5) as a pair. I set the direction, made the calls listed below, and reviewed the code. The model drafted designs, code and tests, and ran the evals.

| Date | What the AI did | What I decided or changed |
|---|---|---|
| 21 Dec | Read the brief, the claims pack, the policy PDFs and the SOAP sandbox. Drafted the design doc and the implementation plan. | Stack: Next.js on Vercel and Supabase, both in Mumbai. Gemini 3.5 Flash as the reader (from my earlier OCR evaluation, ADR-0002). An OpenAI fallback, but never for Hindi. Keep model usage to a minimum. |
| 21 Dec | Built the rules engine, SOAP adapter, reader, pipeline, fraud checks and evals, test-first (260+ tests). | Reviewed the approve-vs-partial rule (≤ 5% non-payables, calibrated on the gold set) and the choice to keep seeded pack claims out of the duplicate pool. |
| 21 Dec | Ran the gold eval. It found that ICU stays are stated only in the bill header, and that gold rounds each line to whole rupees. It fixed both, test-first. | Agreed to the `low` thinking level after the comparison showed identical results at lower cost. |
| 21 Dec | Automated security review flagged SSRF (IPv6-embedded IPv4, DNS rebinding), an open redirect after sign-in, and inline file serving. All fixed, with tests. | |
| 21 Dec | Built the workbench: highlighter boxes on the scanned page, overrides, turnaround metrics, audit trail. | Visual direction: violet stamp ink, highlighter yellow. |
| 21 Dec | Independent code review of the whole branch; fixed every finding with a failing test first. Deployed to Vercel and ran the gold set through the live hook (20/20). Added CI and a synthetic Hindi claim (100%), which exposed two bugs, both fixed. | Asked for the review; chose which bonus items to pursue. |
| 23 Dec | Built a robustness set of degraded photos (12/12) and wrote the walkthrough study guide ([docs/WALKTHROUGH.md](docs/WALKTHROUGH.md)). | Waiting on the change request (M7), which hadn't appeared in the portal or by email at 10:00 IST. |
