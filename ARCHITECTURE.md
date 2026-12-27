# Architecture

One Next.js app (Vercel, Mumbai `bom1`), one Postgres plus file store (Supabase, Mumbai `ap-south-1`), and three outside systems: the Gemini reader, the Starr SOAP core, and an optional OpenAI fallback reader.

```mermaid
flowchart LR
  subgraph In["Claims arrive"]
    O[Officer upload<br/>/api/claims]
    E[Test hook<br/>/api/eval/claims]
  end
  subgraph App["Next.js on Vercel (bom1)"]
    Q[(jobs: one row per<br/>claim x step, leased)]
    F[fetch<br/>SSRF-guarded]
    R[read<br/>1 call/claim, cached]
    P[policy<br/>SOAP GetPolicy]
    C[reason<br/>keywords, then LLM<br/>for leftovers]
    A[adjudicate<br/>rules engine]
    X[fraud<br/>deterministic]
    D[finalize<br/>decide]
    S[push + reconcile<br/>SOAP, idempotent]
    W[Workbench<br/>queue, claim view,<br/>metrics, audit]
  end
  DB[(Supabase Postgres<br/>+ Storage, Mumbai)]
  G[Gemini 3.5 Flash]
  OA[OpenAI fallback<br/>not for Hindi]
  CORE[Starr core<br/>SOAP 1.1]
  RULES[[rules/v1.json<br/>limits, co-pay,<br/>clause text]]
  O & E --> Q --> F --> R --> P --> C --> A --> X --> D --> S
  R --> G
  R -.429s only.-> OA
  P & S --> CORE
  C -.leftover lines.-> G
  RULES --> C & A & D
  Q & W <--> DB
```

## How a claim moves

1. **Arrival.** A claim arrives from the test hook (file URLs) or an officer upload (files). `createRun` writes a `runs` row and one `jobs` row per step.
2. **Driving.** `advance(runId)` takes a lease on the next due step (`UPDATE … WHERE locked_until < now() RETURNING`), runs it, and saves the output.
3. **Who drives it.** The request that created the run keeps going after its response, via `after()`, and chains itself. Every status poll, the officer screens and a daily cron restart any run whose chain was cut off. Because of the lease, two drivers never run the same step.
4. **Failures.** A failing step is retried with backoff (2 s, 8 s, 30 s). After 4 attempts each step has a policy:
   - Downloading or reading fails the run.
   - Policy lookup, reasoning or fraud checks note what is missing and continue, so the decision becomes "query".
   - Pushing to the core never changes the result.
5. **Hindi pages.** If the fallback reader returns a Hindi page, it is discarded and the read step waits for Gemini: 1, then 5, then 15 minutes. After that the claim goes to an officer.

## Decisions kept out of the LLM, and why

| Kept out of the model | Where instead | Why |
|---|---|---|
| Any rupee amount: caps, proportions, sub-limits, co-pay, rounding | `lib/rules/engine.ts` | Officers and auditors recompute amounts by hand, and a model's arithmetic isn't reproducible. Gold eval: 20/20 exact. |
| Approve / partial / reject / query | `lib/decide.ts` | The decision follows from the numbers, the flags and what is missing. The rule is named in the rules file. |
| Fraud flags | `lib/fraud/signals.ts` | Raising a flag accuses someone, so it needs evidence that points at a page. The model's `tamperSigns` are shown as hints only. |
| Which room cap applies | Header text plus `isIcu()` | A regex over what the bill prints is checkable; a judgement isn't. |
| Policy limits and clause text | `lib/rules/v1.json` and `v2.json`, extracted verbatim from the PDFs plus the change-request wording | Scope changes become data changes with a version. v2 (the M7 change request) applies to claims admitted from 1 Jan 2027. |
| Claim type (in-patient or day-care) | `claimTypeOf()`: the discharge summary says day care, or it's same-day | The model only reports the wording on the page; the rule decides. |

The model does two things: **reading** (fields, lines and the room header, each with a quote and a box) and **classifying lines that no keyword matches**. It must cite a clause for each line it classifies, and if the cited text isn't actually in that clause, the verbatim clause replaces it.

## How an officer can trust a number

- **Every field and bill line links to its page.** It carries a `Source {fileId, page, box, quote}`, and clicking it puts a highlighter box on the scanned page at exactly the spot it was read.
- **Every line explains itself.** Each line has a payable amount, a plain-language reason that shows its working (for example "1% of the sum insured of INR 3,00,000"), and clause chips that open the policy wording.
- **The total is checkable.** The payable amount is a visible sum of those lines and the adjustments (sub-limit, co-pay, ceiling).
- **The results are measured.** The gold eval scores 100% on payable amounts, and an LLM judge confirms that each deduction's clause supports its reason.
- **Overrides are recorded.** They need a reason and are audited with before and after.

## Data model

| Table | Holds |
|---|---|
| `claims` | One row per claim id. |
| `runs` | One processing of a claim: source (`eval`, `internal_eval`, `officer`, `seed`), status, progress, the hook `result`, what is missing, rules version, decision version, and stage timestamps. A resubmitted claim id gets a new run and a new status URL. |
| `files` | Each document: URL or upload, storage path, sniffed type, page count, download error. |
| `pages` | Each page: content hash, page type (bill, discharge, prescription, id, other), language, handwriting, and the full read with quotes and boxes. |
| `claim_state` | Each step's output for a run: merged fields with sources, bills, lines, room, policy, categorised lines, diagnosis map, adjudication, fraud signals, decision and reasons. |
| `jobs` | The queue: one row per (run, step), with attempts, Hindi deferrals, next run time, lease, last error, and start and finish times (latency per step). |
| `officers` | The five pilot officers (bcrypt hashes). |
| `officer_actions` | Every approve or override, with the officer, decision, amount and reason. |
| `core_sessions` | The single shared SOAP session (token, created, call count): renewed at 270 s or 23 calls. |
| `core_submissions` | Every decision pushed to the core, keyed by `RequestId = sha256(run, decision version)`, with the reference number and the reconcile result. |
| `audit_events` | Append-only trail: actor, claim, event, before, after, reason, rules version, model. |
| `llm_calls` | Every model call: purpose, model, tokens, time, cost. Feeds ₹ per claim. |
| `hospital_network` | M7: whether each hospital is in Starr's network, learned from claims (the hook sends it) and set by officers. Officer uploads with unknown network look it up here. |
| `llm_cache` | Content-addressed cache of reads and categorisations, keyed by page hash plus prompt version plus reader variant. |

## SOAP core adapter

The adapter (`lib/core`) hand-rolls the SOAP 1.1 envelopes and parses faults by `ErrorCode`.

- **Sessions.** The session is shared through Postgres, so every serverless instance uses the same one. It is renewed at 270 s or 23 calls, before the core's 5 minute or 25 call limit, and once more on `SESSION_EXPIRED`.
- **Retries.** `SYSTEM_BUSY`, timeouts and network errors retry at 1 s, 3 s and 9 s. Login is retried too, because the sandbox sometimes refuses it. `POLICY_NOT_FOUND` never retries; the claim becomes a query.
- **Idempotency.** `RequestId` is derived from the run and the decision version. A retried push gets the core's first answer back. An officer override bumps the version, so the new decision is sent deliberately under a new key.
- **Reconciliation.** `GetClaimStatus` is compared with what we sent, and any mismatch shows on the claim and on /metrics.

## Trade-offs

| Choice | Instead of | Why, and the cost |
|---|---|---|
| A Postgres step queue driven by `after()` plus heal-on-poll plus a daily cron | A worker on a VPS, or a hosted queue (QStash, Inngest) | One deploy, nothing to keep alive until 31 Jan, and all data stays in Mumbai. Cost: a run moves only while a request or the cron drives it, which is fine for poll-driven grading and officer use. |
| One model call per claim for reading, cached by page content | One call per page | About 2 calls per claim (₹3 on average). A resent document is free. Cost: a very long claim is split into chunks of 12 pages. |
| Gemini thinking level `low` | The model default | Identical gold results, about 40% cheaper. The level is part of the cache key. |
| Scan JPEGs extracted from PDFs for the viewer | pdf.js in the browser | No worker set-up or canvas, and the boxes line up with exactly the image the model read. Cost: born-digital PDFs fall back to an iframe with the quoted text shown above it. |
| Keywords first, then the model for unknown lines | The model for every line | Cheaper, and deterministic for known items. Cost: the keyword lists need upkeep, so they live in the rules file. |
| Approve while non-payables are ≤ 5% of the bill | Strict "approve only if paid in full" | Matches the gold set. Cost: the gold set only pins the cut-off between 1.5% and 9.1%, so it is a named, tunable parameter. |
| Seeded pack claims kept out of the duplicate pool | Including them | If pack documents come back under new claim ids, they would all be flagged. Cost: a hidden claim that copies a pack bill isn't caught. Toggle with `DUPLICATE_POOL_INCLUDES_SEED`. |
| Names and ages on handwritten pages ignored for mismatches | Checking every page | Handwriting misreads would raise false alarms. |

## Security

- **Test hook downloads.** Only `https` URLs are accepted, and the resolved address must be public unicast, including IPv4 hidden inside IPv6 forms. The check runs again inside the connection's own DNS lookup, so DNS rebinding can't redirect a download. Files are type-checked by content (PDF, JPEG, PNG), capped at 15 MB, with a 20 s timeout.
- **Workbench access.** The workbench sits behind `proxy.ts`, with HS256 session cookies (httpOnly, secure, lax) and an open-redirect-safe `next` parameter.
- **Claim files.** Files are served with a sandbox CSP.
- **Secrets.** Secrets live only in environment variables. `.env.example` lists every variable.
