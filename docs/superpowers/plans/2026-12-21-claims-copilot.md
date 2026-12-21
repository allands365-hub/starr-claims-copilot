# Starr Health Claims Copilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a live claims copilot whose `/api/eval/claims` hook returns accurate fields, payable amount, decision and fraud flags for hidden claims. Behind the hook sit an officer workbench, a SOAP core adapter, an audit trail and reproducible evals.

**Architecture:**
- **Stack:** one Next.js app on Vercel (`bom1`), with Supabase Mumbai for Postgres and Storage.
- **Pipeline:** a Postgres step queue, driven by an `after()` self-chain and healed by status polls and a daily cron.
- **Division of labour:**
  - Gemini reads the documents and classifies whatever the keyword lists can't.
  - A pure TypeScript rules engine, using a versioned JSON rules config, computes every rupee and the decision.
  - Deterministic code raises the fraud flags.

**Tech Stack:**
- Next.js 15 (App Router, TypeScript, `runtime = 'nodejs'`)
- `postgres` (porsager) via the Supabase transaction pooler, with `prepare: false`
- `@supabase/supabase-js` (Storage only)
- `@google/genai`, and `openai` for the fallback
- `pdf-lib`, `sharp`
- `fast-xml-parser`
- `zod`
- `jose` (session cookie)
- `pdfjs-dist` (browser only)
- `vitest`
- `@electric-sql/pglite` plus `@electric-sql/pglite-socket` (dev only). These run an in-process Postgres for DB tests and the offline eval, so no Docker and no cloud DB are needed. `lib/db.ts` connects to whatever `DATABASE_URL` points at.
- Tailwind

**Spec:** `docs/superpowers/specs/2026-12-21-claims-copilot-design.md`. Read it first; section numbers below (§) refer to it.

## Global Constraints

- **Eval hook paths and shapes are exact:**
  - `POST /api/eval/claims` takes `{claim_id, policy_number, files: string[], network: boolean}` and returns `{status_url}`.
  - `GET status_url` returns `{status: "queued"|"processing"|"ready"|"failed", result: null | {decision, payable_amount, fields: {patient_name, admission_date, discharge_date, diagnosis, total_billed}, fraud_flags: string[]}}`.
  - The hook is enabled only when `EVAL_HOOK_ENABLED=true`; otherwise it returns 404.
- **Decision values:** `approve | partial | reject | query`. Fraud flags: `duplicate_bill | impossible_dates | total_mismatch | name_age_mismatch`.
- **Page classes:** exactly `bill | discharge | prescription | id | other`, plus a display-only `subtype`.
- **The LLM never outputs a payable amount or a decision.** Only `lib/rules/**` and `lib/decide.ts` produce them.
- **SOAP core:**
  - Endpoint: `https://d1zpa9eaxy19y4.cloudfront.net/core`, SOAP 1.1, namespace `http://starrhealth.example/core/v1`, header `SOAPAction: <Operation>`, credentials `sandbox` / `starr-sandbox` from env.
  - Sessions expire after 5 minutes or 25 calls, so log in again proactively at 4.5 minutes or 23 calls.
- **Models:**
  - The reader is Gemini 3.5 Flash. The exact model id is pinned in `GEMINI_MODEL` and verified in Task 1.
  - The fallback is OpenAI (`FALLBACK_PROVIDER=openai`, `FALLBACK_MODEL`), used only after Gemini 429/5xx on all retries. **Hindi pages are never accepted from the fallback** (§11).
- **LLM budget:** about 2 calls per new claim (one read, one reasoning), with both cached by content hash plus prompt or rules version.
- **Region:** Vercel functions in `bom1`. Supabase project in `ap-south-1`.
- **Secrets:** never committed. `.env.example` lists every variable with no values.
- **Commits:** on every day, 21 to 27 Dec.
- **Test rule (Allan's global standards):**
  - Population properties loop over the full set derived from the source (every plan in the rules config, every flag in the enum, every field in the contract), never a hand-picked subset.
  - The FE↔BE and hook contracts get parity tests.

## Review Focus

1. **A file URL that 404s, times out or isn't a PDF or image** should give a run that ends `failed` (or `query`, if other files were read) with the error recorded. It must never stay `processing` forever. Tested in Task 9.
2. **A claim with no bill page, or an unreadable page,** should give decision `query` with a reason and null fields. Never a crash, and never invented values. Tested in Task 7.
3. **Two status polls arriving at the same moment** should run each step exactly once (the lease). Tested in Task 9.
4. **A policy number the core doesn't know** (`POLICY_NOT_FOUND`) should give `query` with reason "policy not found in core", with no retries. Tested in Task 4 and Task 9.
5. **The same hidden `claim_id` sent twice** should create two runs with distinct status URLs. Neither is flagged `duplicate_bill` because of the other. Tested in Task 8 and Task 9.

---

## File structure

```
app/
  api/eval/claims/route.ts            POST test hook
  api/eval/runs/[runId]/route.ts       GET status (+ heal)
  api/claims/route.ts                  officer multi-file upload
  api/claims/[id]/action/route.ts      approve / override
  api/cron/route.ts                    daily keepalive + heal
  api/files/[fileId]/route.ts          signed URL redirect for viewer
  api/login/route.ts, api/logout/route.ts
  (workbench)/queue/page.tsx, claims/[id]/page.tsx, metrics/page.tsx, audit/page.tsx, login/page.tsx
components/PageViewer.tsx              pdf.js/img + box overlay
lib/
  types.ts                             shared domain types (Task 1)
  env.ts                               zod-validated env
  db.ts, storage.ts, audit.ts
  rules/config.ts, rules/engine.ts, rules/v1.json
  core/soap.ts, core/client.ts
  reader/schema.ts, reader/gemini.ts, reader/openai.ts, reader/index.ts, reader/prepare.ts
  extract/merge.ts
  reason/categorise.ts
  fraud/signals.ts
  decide.ts
  pipeline/queue.ts, pipeline/steps.ts, pipeline/fetchFile.ts
  auth.ts
db/migrations/001_init.sql
scripts/migrate.ts, scripts/seed-pack.ts, scripts/eval.ts
evals/gold/gold_set_20.json, evals/cache/, evals/results/
tests/**                               vitest, mirrors lib/
docs/ROLLOUT.md, ARCHITECTURE.md, README.md, CHANGELOG.md
docker-compose.yml, Dockerfile (bonus)
```

---

### Task 1: Scaffold, shared types, database, first deploy

**Files:**
- Create:
  - `package.json`, `next.config.ts`, `vercel.json`
  - `lib/env.ts`, `lib/types.ts`, `lib/db.ts`, `lib/storage.ts`, `lib/audit.ts`
  - `db/migrations/001_init.sql`, `scripts/migrate.ts`
  - `app/api/health/route.ts`
  - `.env.example`
- Test: `tests/env.test.ts`, `tests/types.contract.test.ts`

**Interfaces:**
- **Produces, in `lib/types.ts`:**
```ts
export const PAGE_TYPES = ['bill','discharge','prescription','id','other'] as const
export const FRAUD_FLAGS = ['duplicate_bill','impossible_dates','total_mismatch','name_age_mismatch'] as const
export const DECISIONS = ['approve','partial','reject','query'] as const
export const CATEGORIES = ['room_rent','icu_room_rent','nursing','doctor_visit','surgeon','anaesthetist','ot',
  'pharmacy','implant','consumable','diagnostic','non_payable','cataract_package','other_payable'] as const
export const PROPORTIONAL: readonly Category[] = ['nursing','doctor_visit','surgeon','anaesthetist','ot']
export type Box = [number, number, number, number]          // Gemini [ymin,xmin,ymax,xmax], 0–1000
export interface Source { fileId: string; page: number; box: Box | null; quote: string }
export interface Field<T> { value: T | null; source: Source | null }
export interface LineItem { id: string; description: string; amount: number; qty: number | null; rate: number | null;  // qty/rate as printed (e.g. "3 days @ 8,000")
  billKey: string; source: Source }
export interface PageRead { fileId: string; page: number; pageType: PageType; subtype: string | null;
  language: string; handwritten: boolean; patientName: Field<string>; age: Field<number>; gender: Field<string>;
  admissionDate: Field<string>; dischargeDate: Field<string>; diagnosis: Field<string>; hospital: Field<string>;
  billNumber: Field<string>; billDate: Field<string>; printedTotal: Field<number>; lineItems: LineItem[];
  tamperSigns: string[]; pageSha: string }
export interface ClaimFields { patient_name: Field<string>; admission_date: Field<string>; discharge_date: Field<string>;
  diagnosis: Field<string>; total_billed: Field<number>; age: Field<number>; hospital: Field<string>; bill_number: Field<string> }
export type Plan = 'smart' | 'family' | 'senior'
export interface PolicyRecord { policyNumber: string; plan: Plan; memberName: string; age: number; gender: string;
  dateOfBirth: string; sumInsured: number; firstPolicyStartDate: string }
export interface CategorisedLine extends LineItem { category: Category; days: number | null; by: 'rule' | 'llm'; clauseIds: string[]; citation: string }
export interface DiagnosisMap { waitingGroup: 'cataract'|'hernia'|'knee'|'hysterectomy'|'kidney_stone'|'none'; accident: boolean; cataractEyes: number; clauseIds: string[] }
export interface LineResult { lineId: string; category: Category; billed: number; payable: number; reason: string; clauseIds: string[] }
export interface Adjustment { kind: 'sub_limit'|'co_pay'|'ceiling'; amount: number; reason: string; clauseIds: string[] }
export interface Adjudication { rulesVersion: string; lines: LineResult[]; adjustments: Adjustment[]; totalBilled: number;
  payable: number; rejection: { reason: string; clauseIds: string[] } | null }
export interface FraudSignal { flag: FraudFlag; evidence: string; sources: Source[] }
export type RunSource = 'eval' | 'internal_eval' | 'officer' | 'seed'
export type RunStatus = 'queued' | 'processing' | 'ready' | 'failed'
export type Step = 'fetch'|'read'|'policy'|'reason'|'adjudicate'|'fraud'|'finalize'|'push'|'reconcile'
export interface RunRow { runId: string; claimId: string; source: RunSource; policyNumber: string; network: boolean; status: RunStatus;
  progress: number; totalSteps: number; result: EvalResult | null; error: string | null; decisionVersion: number;
  receivedAt: string; readyAt: string | null; decidedAt: string | null; pushedAt: string | null }
export interface GoldClaim { claim_id: string; decision: Decision; payable_amount: number; reason: string; policy_clauses: string[];
  patient_name: string; admission_date: string; discharge_date: string; diagnosis: string; total_billed: number }
export interface EvalResult { decision: Decision; payable_amount: number; fields: { patient_name: string|null;
  admission_date: string|null; discharge_date: string|null; diagnosis: string|null; total_billed: number|null }; fraud_flags: FraudFlag[] }
```
- **Produces, as helpers:**
  - `sql` (a postgres tagged template) from `lib/db.ts`
  - `putObject(path: string, bytes: Uint8Array, contentType: string): Promise<void>`, `getObject(path): Promise<Uint8Array>` and `signedUrl(path): Promise<string>` from `lib/storage.ts`
  - `audit(e: {actor: string; claimId: string|null; runId: string|null; event: string; before?: unknown; after?: unknown; reason?: string; rulesVersion?: string; model?: string}): Promise<void>` from `lib/audit.ts`
- **Tables in `001_init.sql`** (columns are the implementer's call, following spec §7):
  - `claims (claim_id PK)`
  - `runs (run_id uuid PK, claim_id, source 'eval'|'internal_eval'|'officer'|'seed', policy_number, network bool, status, progress int, total_steps int, result jsonb, error text, received_at, ready_at, decided_at, pushed_at)`
  - `files`, `pages`, `fields`, `line_items`, `adjudications`, `fraud_flags`, `officer_actions`
  - `core_sessions`, `core_submissions (request_id PK)`
  - `jobs (run_id, step, attempts, next_run_at, locked_until, last_error, started_at, done_at, PK(run_id, step))`. `started_at` and `done_at` give G1's latency per step.
  - `audit_events`, `officers`, `llm_calls`, `llm_cache (key PK, value jsonb)`

- [ ] **Step 1: Scaffold.** `npx create-next-app@latest . --ts --app --tailwind --eslint --src-dir=false --import-alias "@/*"`. Then add the dependencies listed in Tech Stack, plus `vitest`.
  - `vercel.json` sets `{"regions":["bom1"],"crons":[{"path":"/api/cron","schedule":"30 3 * * *"}]}`.
- [ ] **Step 2: Write the failing tests.**
  - `tests/env.test.ts`: `parseEnv({})` throws, and names `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `CORE_URL`, `CORE_USERNAME`, `CORE_PASSWORD` and `SESSION_SECRET`.
  - It also checks that `EVAL_HOOK_ENABLED` defaults to `false`.
  - These optional keys are listed in the schema: `EVAL_INTERNAL_TOKEN`, `CRON_SECRET`, `OFFICER_PASSWORD`, `USD_INR` (default 85), `FALLBACK_PROVIDER`, `FALLBACK_MODEL`, `OPENAI_API_KEY`, `STORAGE_DRIVER` (default `supabase`).
  - It also checks that **every key in the zod schema appears in `.env.example`**. Read the file and loop over `Object.keys(schema.shape)`.
  - `tests/types.contract.test.ts`: `FRAUD_FLAGS`, `DECISIONS` and `PAGE_TYPES` equal the exact literal arrays in Global Constraints.
- [ ] **Step 3: Run the tests.** `npx vitest run tests/env.test.ts tests/types.contract.test.ts`. Expected: FAIL (modules not found).
- [ ] **Step 4: Implement the code.** Write `lib/env.ts` (`parseEnv(src: Record<string,string|undefined>)` and `env = parseEnv(process.env)`), plus `lib/types.ts`, `lib/db.ts`, `lib/storage.ts` (bucket `claims`) and `lib/audit.ts`.
  - `scripts/migrate.ts` applies `db/migrations/*.sql` in order and records them in a `_migrations` table.
  - `app/api/health/route.ts` returns `{ok: true, db: <select 1 result>}`.
- [ ] **Step 5: Run the tests.** Expected: PASS.
- [ ] **Step 6: Provision.** Steps 6 and 8 touch Allan's accounts, so **ask Allan before doing them.**
  - Create a Supabase project in `ap-south-1` and a private Storage bucket `claims`.
  - Copy `GEMINI_API_KEY` from `F:\Claude_Files\edmik_modules\edmik_CA\tools\ocr-eval\.env` into the local `.env`. **Never into a tracked file.**
  - Run `npx tsx scripts/migrate.ts`.
- [ ] **Step 7: Verify the model id.** Run `npx tsx -e "<list models via @google/genai, print ids containing 'flash'>"`. Set `GEMINI_MODEL` to the exact 3.5 Flash id it prints.
- [ ] **Step 8: Deploy.**
  - Create a public GitHub repo, then `vercel link`, set the env vars (Production), and `vercel deploy --prod`.
  - Verify: `curl https://<app>/api/health` returns `{"ok":true,...}`.
- [ ] **Step 9: Commit.** `git commit -m "feat: scaffold, types, db, health endpoint"`

---

### Task 2: Rules config and selection

**Files:**
- Create: `lib/rules/v1.json`, `lib/rules/config.ts`
- Test: `tests/rules/config.test.ts`

**Interfaces:**
- **Produces the shape of `RulesConfig`:**
```ts
interface PlanRules { roomRent: { normal: {fixed?: number; pctSumInsured?: number}; icu: {fixed?: number; pctSumInsured?: number} };
  cataractPerEye: number; coPay: { when: { minAge?: number; claimType?: string; network?: boolean }; rate: number; clauseId: string }[];
  clauses: Record<string, string> }                      // clause id -> verbatim policy text
interface RulesConfig { version: string; effectiveFrom: string; claimTypes: string[];
  waitingPeriods: { initialDays: number; specificMonths: number; specificGroups: string[] };
  nonPayableKeywords: string[]; categoryKeywords: Record<Category, string[]>;
  decision: { approveWhen: string };                    // filled in Task 10 from gold calibration
  plans: Record<Plan, PlanRules> }
export function loadRules(version: string): RulesConfig
export function rulesFor(receivedAt: string): RulesConfig   // latest with effectiveFrom <= receivedAt
export function clauseText(cfg: RulesConfig, plan: Plan, clauseId: string): string
```
- **Values, copied from spec §4:**

  | Plan | Room rent | Cataract per eye | Co-pay |
  |---|---|---|---|
  | smart | normal `pctSumInsured: 1`, ICU `2` | 40000 | `[{when:{minAge:61}, rate:0.10, clauseId:'6.1'}]` |
  | family | normal `fixed: 6000`, ICU `12000` | 35000 | `[]` |
  | senior | normal `fixed: 5000`, ICU `10000` | 30000 | `[{when:{}, rate:0.20, clauseId:'6.1'}]` |

  - Waiting periods: `initialDays: 30`, `specificMonths: 24`.
  - `nonPayableKeywords`: admission kit, toiletries, attendant, documentation, gloves, attendant diet, telephone, cosmetic.
  - The `clauses` text for 3.1, 3.2, 4.1, 4.2, 4.3, 5.1, 6.1 and 7.4 is copied verbatim per plan from `pack/x/policies/*.pdf` (`pdftotext -layout`).

- [ ] **Step 1: Write the failing tests.**
  - For **every** plan in `loadRules('v1').plans`, `clauses` has non-empty text for every clause id in `['3.1','3.2','4.1','4.2','4.3','5.1','6.1','7.4']`.
  - For every plan, every `coPay[].clauseId` exists in `clauses`.
  - `rulesFor('2026-12-22')` has version `'v1'`.
  - `clauseText(cfg,'senior','6.1')` contains `'20%'`.
- [ ] **Step 2: Run the tests.** `npx vitest run tests/rules/config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Write `v1.json` with `effectiveFrom: "2026-01-01"` and `claimTypes: ["inpatient"]`, plus `config.ts`. All rules files are imported statically into a list, so a new `v2.json` only needs one import line.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat: versioned rules config v1"`

---

### Task 3: Rules engine (pure)

**Files:**
- Create: `lib/rules/engine.ts`
- Test: `tests/rules/engine.test.ts`

**Interfaces:**
- **Consumes:** `RulesConfig`, `PolicyRecord`, `CategorisedLine`, `DiagnosisMap`, `Adjudication` (Tasks 1–2).
- **Produces:**
```ts
export function adjudicate(input: { cfg: RulesConfig; policy: PolicyRecord; lines: CategorisedLine[];
  diagnosis: DiagnosisMap; admissionDate: string; dischargeDate: string; claimType: string; network: boolean }): Adjudication
export function ageAt(dob: string, date: string): number
```
- **Order is fixed (spec §6.3):**
  1. Waiting periods (3.1 initial, unless accident; 3.2 specific group within 24 months) mean a `rejection` and `payable` 0.
  2. Non-payable lines are paid 0 (5.1).
  3. Room-rent cap (4.1). The per-day cap comes from `fixed` or from `pctSumInsured × sumInsured / 100`. `days` is the line's `days`, then the printed `qty`, or else the stay length (discharge − admission, minimum 1). The proportion is `min(1, cap/actualPerDay)`. Rent lines are paid at `cap × days`, and `PROPORTIONAL` lines are multiplied by the proportion (4.2).
  4. Cataract sub-limit (4.3) at `cataractEyes × cataractPerEye`, applied to the sum after the earlier steps.
  5. Co-pay (6.1). The first matching `coPay` rule, using `ageAt(policy.dateOfBirth, admissionDate)`.
  6. Sum-insured ceiling.
  7. Round to whole rupees, using the single rounding point found in Task 10. Until then, round once at the end with `Math.round`.
- Every `LineResult.reason` is a non-empty sentence, and every non-zero deduction cites at least one clause.

- [ ] **Step 1: Write the failing tests.**
  - **Population:** `for (const plan of Object.keys(cfg.plans))`, build one fixture claim per clause path (none, 3.1 reject, 3.1 accident not rejected, 3.2 reject, 5.1, 4.1+4.2 capped, 4.3 sub-limit, 6.1 co-pay where the plan has one, ceiling). Assert:
    - `payable <= totalBilled`
    - every `LineResult` has a non-empty `reason`
    - each expected clause id appears in the result
  - **Hand-checked numbers:**
    - Family plan, room 8000/day × 2 days plus nursing 4000 plus pharmacy 3000. The proportion is 0.75, so payable is 12000 + 3000 + 3000 = **18000**.
    - Senior plan, payable before co-pay 50000, gives **40000**.
    - Smart plan, age 61 at admission, payable before co-pay 50000, gives **45000**. Age 60 gives **50000**.
    - Cataract, senior plan, 1 eye, payable before sub-limit 84500, gives 30000 after the sub-limit and **24000** after co-pay. This matches gold claim CLM013.
  - **Purity:** the same input twice gives deep-equal output.
- [ ] **Step 2: Run the tests.** `npx vitest run tests/rules/engine.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `adjudicate` and `ageAt`. No I/O, no `Date.now()`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat: deterministic rules engine with clause citations"`

---

### Task 4: SOAP core adapter

**Files:**
- Create: `lib/core/soap.ts`, `lib/core/client.ts`
- Test: `tests/core/client.test.ts`, `tests/core/fakeCore.ts`

**Interfaces:**
- **Produces:**
```ts
// soap.ts (pure)
export function envelope(op: string, body: Record<string, string | number>): string
export function parseResponse(xml: string): { ok: true; data: Record<string, unknown> } | { ok: false; fault: 'SESSION_EXPIRED'|'POLICY_NOT_FOUND'|'INVALID_REQUEST'|'SYSTEM_BUSY'|'UNKNOWN'; message: string }
// client.ts
export class CoreError extends Error { constructor(public fault: string, message: string) }
export interface CoreTransport { post(op: string, xml: string): Promise<string> }    // injectable for tests
export function coreClient(t?: CoreTransport, store?: SessionStore): {
  getPolicy(policyNumber: string): Promise<PolicyRecord>
  submitDecision(a: { claimId: string; decision: Decision; payable: number; remarks: string; requestId: string }): Promise<{ referenceNumber: string; status: string }>
  getClaimStatus(claimId: string): Promise<{ status: string; referenceNumber: string; payableAmount: number }> }
export interface SessionStore { get(): Promise<{ token: string; createdAt: number; calls: number } | null>; set(s): Promise<void> }
export function requestIdFor(runId: string, decisionVersion: number): string   // sha256 hex
```
- **Behaviour:**
  - Log in again when the session is 270 s old or more, or has 23 calls or more. On `SESSION_EXPIRED`, log in again and retry once.
  - On `SYSTEM_BUSY`, a timeout (10 s) or a network error, retry with backoff of 1 s, 3 s and 9 s (4 attempts in total).
  - `POLICY_NOT_FOUND` and `INVALID_REQUEST` throw `CoreError` immediately.
  - The plan string is mapped to `Plan` with a table filled in from a live probe in Step 1.
  - Every call goes to `audit` (op, duration, outcome).
  - The default `SessionStore` uses the `core_sessions` table.

- [ ] **Step 1: Probe the live core.** Run `npx tsx scripts/probe-core.ts STH2400074`: Login, then GetPolicy, printing the raw XML. Save the redacted response to `tests/core/fixtures/getPolicy.xml`. Record the exact Plan strings and the XML element names.
- [ ] **Step 2: Write the failing tests** against `fakeCore.ts` (an in-memory `CoreTransport` that is scriptable per call):
  - After 23 calls a new Login happens before call 24.
  - SESSION_EXPIRED on GetPolicy leads to a re-login and a successful result, with exactly 1 extra Login.
  - SYSTEM_BUSY three times, then success, returns the result. Four times throws `CoreError('SYSTEM_BUSY')`.
  - POLICY_NOT_FOUND throws without a retry (exactly 1 transport call).
  - `requestIdFor('r1',1)` is stable, and differs from `requestIdFor('r1',2)`.
  - Every `Plan` value is reachable from the plan-string map (loop over the `Plan` union's values).
- [ ] **Step 3: Run the tests.** `npx vitest run tests/core`. Expected: FAIL.
- [ ] **Step 4: Implement** `soap.ts` (fast-xml-parser, stripping namespace prefixes) and `client.ts`.
- [ ] **Step 5: Run the tests.** Expected: PASS. Then run a live smoke test: `npx tsx scripts/probe-core.ts STH2400074` prints a mapped `PolicyRecord`.
- [ ] **Step 6: Commit.** `git commit -m "feat: SOAP core adapter with sessions, retries, idempotency"`

---

### Task 5: Reader: one cached Gemini call per claim, OpenAI fallback, Hindi guard

**Files:**
- Create: `lib/reader/prepare.ts`, `lib/reader/schema.ts`, `lib/reader/gemini.ts`, `lib/reader/openai.ts`, `lib/reader/index.ts`, `lib/llm.ts`
- Test: `tests/reader/index.test.ts`, `tests/reader/prepare.test.ts`

**Interfaces:**
- **Produces:**
```ts
// prepare.ts
export interface PreparedPage { fileId: string; page: number; mime: 'application/pdf'|'image/jpeg'|'image/png'; bytes: Uint8Array; sha: string }
export async function preparePages(fileId: string, bytes: Uint8Array, mime: string): Promise<PreparedPage[]>  // pdf-lib split; sharp .rotate() for images
// schema.ts
export const PROMPT_VERSION: string
export const claimReadSchema   // zod + JSON schema for {pages: [{ref:"<fileId>#<page>", pageType, subtype, language, handwritten, fields..., lineItems..., tamperSigns}]}
// index.ts
export interface ReaderProvider { name: string; read(pages: PreparedPage[], prompt: string): Promise<{ json: unknown; inTokens: number; outTokens: number }> }
export async function readClaim(pages: PreparedPage[], deps?: { primary?: ReaderProvider; fallback?: ReaderProvider | null; cache?: Cache }):
  Promise<{ reads: PageRead[]; provider: string; deferredHindi: string[] /* page refs */; unreadable: string[] }>
// llm.ts
export interface Cache { get(key: string): Promise<unknown | null>; set(key: string, v: unknown): Promise<void> }  // llm_cache table
export async function logLlmCall(c: { runId: string|null; purpose: 'read'|'reason'|'chat'; provider: string; model: string; inTokens: number; outTokens: number; ms: number; cached: boolean }): Promise<void>
export const PRICES: Record<string, { inPerM: number; outPerM: number }>   // USD; ₹ via env USD_INR
```
- **Prompt rules (exact):** "Return null for anything not printed on the page. Copy values exactly as printed. Never add up amounts. pageType must be one of bill, discharge, prescription, id, other. Boxes are [ymin,xmin,ymax,xmax] normalised 0–1000."
- **Cache key:** `sha256(PROMPT_VERSION + sorted page shas)`. It's checked before any provider call.
- **Batching:** one call for all the claim's pages. If there are more than 12 pages, split them into chunks of 12.
- **Fallback:** used only when the primary throws 429/5xx after 3 tries (2 s, 8 s, 30 s, or `Retry-After`).
  - Fallback pages whose `language` starts with `hi`, or that are reported unreadable, go into `deferredHindi` and **are not used**.
- **Validation:** invalid JSON or a schema mismatch is retried once, then the pages are marked `unreadable`.

- [ ] **Step 1: Write the failing tests** with fake providers and an in-memory cache.
  - **Cache hit:** calling `readClaim` twice with the same pages calls the primary once.
  - **Fallback:** the primary throws a 429 error three times, so the fallback result is used and `provider === 'openai'`.
  - **Hindi guard:** the fallback returns one page with `language:'hi'`. That page ref appears in `deferredHindi` and not in `reads`.
  - **Invalid JSON twice:** the page refs appear in `unreadable`.
  - **Page classes:** every `PageRead.pageType` is in `PAGE_TYPES`. Loop over a fixture that includes the out-of-vocabulary `'lab'`, which is coerced to `'other'` with `subtype:'lab'`.
  - **prepare.test.ts:** a 3-page PDF made with pdf-lib in the test gives 3 `PreparedPage` objects with distinct shas. A JPEG passes through as 1 page.
- [ ] **Step 2: Run the tests.** `npx vitest run tests/reader`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `gemini.ts`: `@google/genai` with inline PDF and image parts, `responseMimeType: 'application/json'` and `responseSchema`.
  - `openai.ts`: `openai` with image or PDF file input and a JSON schema response format. It's constructed only when `FALLBACK_PROVIDER=openai` and `OPENAI_API_KEY` are set.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Live smoke test** on gold claims CLM001, CLM003 and CLM008 only (the budget rule). Run `npx tsx scripts/read-one.ts CLM001`. It prints `PageRead[]`, and the second run prints `cached`. Compare patient name, dates and total against `gold_set_20.json` by eye.
- [ ] **Step 6: Commit** the code plus `evals/cache/` entries for those 3 claims. `git commit -m "feat: claim reader with cache, fallback and Hindi guard"`

---

### Task 6: Merge page reads into claim fields

**Files:**
- Create: `lib/extract/merge.ts`
- Test: `tests/extract/merge.test.ts`

**Interfaces:**
- **Produces:**
```ts
export function mergeClaim(reads: PageRead[]): { fields: ClaimFields; billLines: LineItem[]; bills: { billKey: string; printedTotal: number | null; lineSum: number; sources: Source[] }[]; duplicatePages: string[] }
export function normDate(s: string | null): string | null      // → ISO yyyy-mm-dd; handles dd/mm/yyyy, dd-Mon-yyyy
export function normAmount(s: string | number | null): number | null  // strips ₹, commas, "Rs."; integer rupees
```
- **Priority:**
  - Dates and diagnosis come from `discharge` first, then `bill`.
  - `patient_name` comes from `discharge`, then `bill`, then `id`.
  - `age` comes from `id`, then `discharge`.
  - `total_billed` is the sum over the de-duplicated bills of `printedTotal ?? lineSum`.
- **Duplicates:** a duplicate page has the same `pageSha`, or the same `(billNumber, printedTotal, sorted line amounts)`. Only the first one is kept.
- **Sources:** every non-null field carries the `Source` of the page it came from.

- [ ] **Step 1: Write the failing tests.**
  - **Population:** for **every key of `ClaimFields`**, a fixture where only one page type supplies the key gives a non-null value with a non-null `source`. A fixture with no page supplying it gives `{value:null, source:null}`.
  - **Duplicate bill page:** total_billed counts the bill once, and `duplicatePages.length === 1`.
  - **Dates:** `normDate('27/11/2026') === '2026-11-27'` and `normDate('21-Nov-2026') === '2026-11-21'`.
  - **Amounts:** `normAmount('₹ 51,950.00') === 51950`.
- [ ] **Step 2: Run the tests.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat: merge page reads into sourced claim fields"`

---

### Task 7: Categorise lines and map the diagnosis (keywords first, one cached LLM call), then decide

**Files:**
- Create: `lib/reason/categorise.ts`, `lib/decide.ts`
- Test: `tests/reason/categorise.test.ts`, `tests/decide.test.ts`

**Interfaces:**
- **Consumes:** `RulesConfig.categoryKeywords` and `nonPayableKeywords`, `Cache`, `ReaderProvider`-style text call (Gemini, text only).
- **Produces:**
```ts
export function keywordCategory(description: string, cfg: RulesConfig): Category | null
export async function categorise(lines: LineItem[], diagnosis: string | null, plan: Plan, cfg: RulesConfig, deps?: { llm?: TextLLM; cache?: Cache }):
  Promise<{ lines: CategorisedLine[]; diagnosis: DiagnosisMap; llmCalled: boolean }>
export interface TextLLM { json(prompt: string, schema: object): Promise<{ json: unknown; inTokens: number; outTokens: number }> }
// decide.ts
export function decide(a: { adjudication: Adjudication | null; fraud: FraudSignal[]; missing: string[]; cfg: RulesConfig }):
  { decision: Decision; reasons: string[] }
```
- **Non-payable keywords win** over both the keyword categories and the LLM.
- **The LLM is called only** when some line has no keyword match, or the diagnosis needs mapping. Exact diagnosis keywords (cataract, hernia, knee replacement, hysterectomy, kidney stone/calculus, fracture/accident/RTA) are tried first.
- **Cache key:** `sha256(rulesVersion + plan + canonical JSON of unmatched lines + diagnosis)`.
- **Citation check:** the LLM must return `clauseIds` plus a `citation` quote, and the quote must be a substring of `clauseText(cfg, plan, id)`. If it isn't, the citation is replaced with the verbatim clause text and an audit note is written. **Citations are always real policy text.**
- **Decision order** (`decide`):
  1. `missing` is non-empty (no bill or no dates), so `query`.
  2. Any fraud signal gives `query`.
  3. `adjudication.rejection`, or payable 0, gives `reject`.
  4. `cfg.decision.approveWhen` is satisfied, so `approve`.
  5. Otherwise, `partial`.

  `approveWhen` is a named predicate in `decide.ts` selected by the config string. Until Task 10 it is `'payable_equals_billed_minus_non_payables'`.

- [ ] **Step 1: Write the failing tests.**
  - `keywordCategory('Admission Kit', cfg) === 'non_payable'`. Loop over **every** `nonPayableKeywords` entry and assert `'non_payable'`.
  - When all lines match keywords and the diagnosis is "Dengue fever", `llmCalled === false` and `waitingGroup === 'none'`.
  - An unmatched line plus a fake LLM gives a category from the LLM and `by:'llm'`. A second call hits the cache.
  - An LLM citation that isn't a substring of the clause text is replaced with the verbatim clause text.
  - **decide:** loop over every flag in `FRAUD_FLAGS`, and each one alone gives `query`. `missing:['bill']` gives `query`. A rejection gives `reject`. Otherwise the approve and partial cases follow the predicate.
  - **Review Focus 2:** an adjudication of `null` with `missing:['bill']` gives `query` and does not throw.
- [ ] **Step 2: Run the tests.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat: keyword-first line categorisation, cited clause mapping, decision mapping"`

---

### Task 8: Fraud signals

**Files:**
- Create: `lib/fraud/signals.ts`
- Test: `tests/fraud/signals.test.ts`

**Interfaces:**
- **Produces:**
```ts
export interface PriorBill { claimId: string; runId: string; hospital: string | null; billNumber: string | null; patient: string | null; admissionDate: string | null; total: number | null; pageShas: string[] }
export function fraudSignals(a: { claimId: string; fields: ClaimFields; reads: PageRead[]; bills: ReturnType<typeof mergeClaim>['bills'];
  policy: PolicyRecord | null; priors: PriorBill[]; today: string }): FraudSignal[]
export function nameMatch(a: string, b: string): number   // 0..1 token-set similarity, honorifics (Mr/Mrs/Smt/Shri/Dr) stripped
```
- **Rules (spec §6.4):**
  - `priors` excludes rows with the same `claimId` (the caller loads `source != 'internal_eval'`).
  - `total_mismatch`: `|printedTotal − lineSum| > 1` on any bill.
  - `impossible_dates`:
    - discharge < admission
    - either date > `today`
    - admission < `policy.firstPolicyStartDate`
    - a bill date outside [admission − 3 days, discharge + 30 days]
  - `name_age_mismatch`:
    - any two page names, or a page name versus `policy.memberName`, with `nameMatch < 0.8`
    - or the age on any page differs from `ageAt(dob, admission)` by more than 1
    - **Family Floater exception:** the patient may be any insured family member, not the policyholder. For `plan === 'family'`, compare names and ages **across documents only**, never against the core member record. This avoids false alarms on legitimate dependant claims.
    - Test: a family-plan fixture whose patient differs from `memberName`, but is consistent across its documents, raises nothing.
  - The thresholds are constants exported for tuning in Task 10.

- [ ] **Step 1: Write the failing tests.**
  - **Population:** loop over `FRAUD_FLAGS`. Each flag has a positive fixture that raises **only** that flag, and a clean fixture raises none.
  - A prior with the same `claimId` never produces `duplicate_bill` (Review Focus 5).
  - `nameMatch('Mrs. Geeta Menon','GEETA MENON') >= 0.8`.
  - Every signal has a non-empty `evidence` string and at least one `Source`.
- [ ] **Step 2: Run the tests.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat: deterministic fraud signals"`

---

### Task 9: Pipeline queue, steps and eval hook (goes live)

**Files:**
- Create:
  - `lib/pipeline/queue.ts`, `lib/pipeline/steps.ts`, `lib/pipeline/fetchFile.ts`
  - `app/api/eval/claims/route.ts`, `app/api/eval/runs/[runId]/route.ts`, `app/api/cron/route.ts`, `app/api/claims/route.ts`
- Test: `tests/pipeline/queue.test.ts`, `tests/pipeline/fetchFile.test.ts`, `tests/api/evalContract.test.ts`

**Interfaces:**
- **Produces:**
```ts
export const STEPS = ['fetch','read','policy','reason','adjudicate','fraud','finalize','push','reconcile'] as const
export async function createRun(a: { claimId: string; policyNumber: string; network: boolean; source: RunSource; files: { url?: string; upload?: { name: string; bytes: Uint8Array; mime: string } }[] }): Promise<string /* runId */>
export async function advance(runId: string): Promise<'progressed' | 'idle' | 'done'>   // runs at most one due step under a lease
export async function heal(runId?: string): Promise<number>   // re-kicks runs with due, unlocked steps
export async function fetchFile(url: string): Promise<{ bytes: Uint8Array; mime: string }>  // SSRF-guarded
export function toEvalResponse(run: RunRow): { status: RunStatus; result: EvalResult | null }
```
- **Lease:** `UPDATE jobs SET locked_until = now() + interval '90 seconds', attempts = attempts + 1 WHERE run_id = $1 AND step = (first not-done step) AND done_at IS NULL AND next_run_at <= now() AND (locked_until IS NULL OR locked_until < now()) RETURNING *`. Zero rows means `idle`.
- **On a step error:** `next_run_at = now() + [2,8,30]s[attempts-1]`. After 4 attempts:
  - `fetch` and `read` failing on all files means the run is `failed`.
  - Some readable files means the pipeline continues, with `missing` noted.
  - `policy` with POLICY_NOT_FOUND gives `missing:['policy']`, and the decision becomes `query`.
  - `push` and `reconcile` errors never change `status` or `result`.
  - **Hindi deferral:** if `readClaim` returns `deferredHindi` pages, the `read` step stays not-done, with `next_run_at` at +1, +5 and then +15 minutes. Those pages are re-read with the primary only. After that the run continues with `missing:['hindi_page']`, so the decision is `query`. The officer queue shows "waiting for Hindi reader".
- **Officer upload:** `POST /api/claims` takes multipart `claim_id`, `policy_number` and `files[]` (PDF, JPEG or PNG, at most 10). It calls `createRun({source:'officer', files: uploads})` and returns `{runId}`. It requires an officer session (Task 12).
- **Status changes:**
  - `status = 'ready'` and `result` are written at `finalize`.
  - `push` and `reconcile` run afterwards only for `source in ('eval','officer')`, and for `officer` only after an officer action (Task 12 calls `advance`).
- **Chaining:** each route calls `after(() => advanceLoop(runId))`, where `advanceLoop` repeats `advance` until it isn't `'progressed'`, or until 50 s have passed (then it re-chains with `after`).
- **Status route:** `GET /api/eval/runs/[runId]` calls `heal(runId)` first, without waiting for steps to finish.
- **Cron:** `/api/cron` runs `select count(*) from runs` (the keepalive) and `heal()`, protected by `CRON_SECRET`.
- **`fetchFile` limits:**
  - https only
  - DNS-resolved IP not private, loopback or link-local
  - content type in pdf, jpeg or png (sniffed from magic bytes)
  - at most 15 MB, a 20 s timeout, and at most 10 files per run

- [ ] **Step 1: Write the failing tests.**
  - **Hook contract:** `toEvalResponse` on a ready run has exactly the keys in Global Constraints. Assert `Object.keys(result.fields)` equals the 5 contract names, deep-equal and sorted. `fraud_flags ⊆ FRAUD_FLAGS`, and `result === null` when not ready.
  - **Lease:** two concurrent `advance(runId)` calls against a test database (`tests/helpers/pgTest.ts` starts PGlite with a socket server on a random port, runs the migrations, and sets `DATABASE_URL`) give exactly one `'progressed'` and one `'idle'` (Review Focus 3).
  - **Retry:** a step that throws 4 times leaves the run `failed` with `error` set, never `processing` (Review Focus 1).
  - **POLICY_NOT_FOUND:** the run is ready with decision `query` (Review Focus 4).
  - **Same claim id twice:** `createRun` for the same `claimId` twice gives two different runIds (Review Focus 5).
  - **fetchFile:** rejects `http://`, `https://127.0.0.1/x`, `https://169.254.169.254/` and a `text/html` body; accepts a PDF.
  - **Hindi deferral:** a fake reader returning one deferred page leaves `read` not-done, with `next_run_at` about 1 minute ahead. After three deferrals the run is ready with decision `query`.
  - **Upload:** `POST /api/claims` with 3 files creates one run with 3 `files` rows. An 11th file gives 400.
- [ ] **Step 2: Run the tests.** `npx vitest run tests/pipeline tests/api`. Expected: FAIL.
- [ ] **Step 3: Implement** the queue, steps and routes. Each step reads its inputs from the database and writes its outputs plus one `audit` event. `progress` is the number of done steps out of `STEPS.length`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Deploy and run a live end-to-end check.** Upload CLM001's 5 files to a public test location (Supabase public bucket `eval-fixtures`). `POST /api/eval/claims` and poll the status URL every 3 s. Expected: `ready` in under 60 s, with decision and payable present.
- [ ] **Step 6: Commit.** `git commit -m "feat: async pipeline, eval hook, SSRF-guarded fetch, keepalive cron"`

---

### Task 10: Gold-set evals and calibration

**Files:**
- Create: `scripts/eval.ts`, `lib/evals/metrics.ts`, `evals/gold/gold_set_20.json`, `evals/README.md`
- Modify: `lib/rules/v1.json` (`decision.approveWhen`, rounding), `lib/decide.ts`, `lib/fraud/signals.ts` (thresholds)
- Test: `tests/evals/metrics.test.ts`

**Interfaces:**
- **Produces:**
```ts
export function fieldScores(pred: EvalResult['fields'], gold: GoldClaim): Record<keyof EvalResult['fields'], boolean>
export function summarise(rows: { claimId: string; pred: EvalResult; gold: GoldClaim; costInr: number; stepMs: Record<Step, number> }[]):
  { fieldF1: Record<string, number>; payableMae: number; payableExactPct: number; decisionAcc: number; confusion: Record<Decision, Record<Decision, number>>; fraudPrecision: number; fraudRecall: number; costPerClaimInr: number; p50StepMs: Record<Step, number> }
```
- **`npm run eval -- [--live] [--target <baseUrl>]`:**
  - It sends each gold claim through the **real hook** of the target, with `source=internal_eval` via the header `x-eval-source: internal` (accepted only with `EVAL_INTERNAL_TOKEN`).
  - It writes `evals/results/<ISO>.json` and `.md`.
  - **Offline mode (the default) needs no keys, no network and no cloud.**
    - It runs the pipeline in-process against PGlite.
    - The reader and reasoning results come from the committed `evals/cache/`.
    - The core comes from `evals/core-fixtures/`: GetPolicy XML recorded per gold policy during the `--live` run, served through a `CoreTransport` built from those fixtures.
    - Any cache miss aborts with a list of the missing claims.
  - This is what makes G1 reproducible for a grader who clones the repo.
  - `--live --target <url>` exercises the real deployed hook instead.
- **Normalisation:** names are case- and honorific-insensitive. Dates use ISO equality. Amounts are integer-equal. Diagnosis uses case-insensitive token containment.
- **LLM-judge evals (Allan, 21 Dec)** are used only where equality can't judge. In `lib/evals/judge.ts`:
  - `judgeDiagnosis(pred, gold): Promise<'same'|'broader'|'narrower'|'different'>`. The eval reports strict accuracy and judged accuracy, where judged counts `same` and `narrower`.
  - `judgeCitation(lineDescription, reason, clauseText): Promise<{ supports: boolean; why: string }>`. It runs on every non-zero deduction line of every gold claim, and the eval reports the citation-support rate.
  - Judges run **only under `--live`**. The model is `GEMINI_MODEL` at temperature 0, with JSON output. Results are cached in `evals/cache/judge/` by sha256 of the inputs plus `JUDGE_PROMPT_VERSION`, and committed. The offline eval reads that cache, so it stays free and deterministic.
  - Judges never run on the hidden-claim path.
  - Test: a fake judge returning fixed verdicts gives the expected strict and judged accuracy in `summarise`. A cache miss in offline mode aborts.
- **Gold fraud truth:** a gold `reason` containing "7.4" maps to its flag ("does not match its line items" → `total_mismatch`, "Discharge date before admission" → `impossible_dates`).

- [ ] **Step 1: Write the failing tests.** `fieldScores` with exact matches gives all true. A swapped day and month gives a false date. `summarise` on 2 hand-made rows gives the expected MAE and confusion counts.
- [ ] **Step 2: Run the tests.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Do one live read of all 20 gold claims** (`npm run eval -- --live --target http://localhost:3000`). Commit the caches.
- [ ] **Step 6: Calibrate from the data** (spec §12):
  - Tabulate billed, each deduction by clause, and the gold decision for all 20 claims. Derive the `approveWhen` predicate that explains CLM001, 004, 006, 007, 011 and 017 (approve) versus CLM002 (partial). Add it as a named predicate in `decide.ts` and set it in `v1.json`.
  - Set the rounding point so CLM003 = 83767 and CLM005 = 33733.
  - Tune the fraud thresholds so only CLM008 (`total_mismatch`) and CLM016 (`impossible_dates`) flag among the gold claims.
  - Add one engine test per gold claim, as a fixture of categorised lines plus policy: `for (const g of gold) expect(adjudicate(fixture[g.claim_id]).payable).toBe(g.payable_amount)`.
- [ ] **Step 7: Run the offline eval.** `npm run eval`. Expected: decision accuracy and payable exact percentage are reported. Target at least 18/20 on both.
- [ ] **Step 8: Commit** with the results file. `git commit -m "feat: reproducible gold evals; calibrate decision boundary and rounding"`

---

### Task 11: Seed the 60-claim pack (duplicate pool and workbench data)

**Files:**
- Create: `scripts/seed-pack.ts`
- Test: `tests/scripts/seedPack.test.ts`

**Interfaces:**
- **Consumes:** `createRun` (`source:'seed'`, files as `upload`) and `claims_index.json`.
- **Produces:** 60 runs in the database. Each claim's runs drive the pipeline locally until `finalize`. No push to core for seeds.

- [ ] **Step 1: Write the failing test.** `planSeed(index)` returns one `createRun` argument set for **every** entry in `claims_index.json` (60), each with all its listed files.
- [ ] **Step 2: Run it.** Expected: FAIL. **Step 3: Implement** `planSeed` and the script (idempotent: it skips claim ids that already have a `seed` run). **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Run** `npx tsx scripts/seed-pack.ts --dir <pack>/x` against production. Verify that `select count(*) from runs where source='seed' and status='ready'` is 60. List every fraud flag raised across the 40 unlabelled claims, and eyeball each one for false alarms. Retune Task 8 thresholds if needed, then re-run the offline eval.
- [ ] **Step 6: Commit.** `git commit -m "feat: seed 60-claim pack"`

---

### Task 12: Officer workbench (auth, queue, claim view with source highlights, override and push)

**Files:**
- Create:
  - `lib/auth.ts`, `middleware.ts`
  - `app/(workbench)/login/page.tsx`, `queue/page.tsx`, `claims/[id]/page.tsx`
  - `components/PageViewer.tsx`, `components/FieldList.tsx`, `components/LineTable.tsx`
  - `app/api/claims/[id]/action/route.ts`, `app/api/files/[fileId]/route.ts`, `app/api/login/route.ts`
- Test: `tests/workbench/action.test.ts`, `tests/workbench/boxes.test.ts`

**Interfaces:**
- **Produces:**
```ts
export function boxToRect(box: Box, viewport: { width: number; height: number }): { left: number; top: number; width: number; height: number }
// POST /api/claims/[runId]/action  body: { kind: 'approve' } | { kind: 'override'; decision: Decision; payable: number; reason: string }
```
- **Seeded officers:** `officer1` … `officer5`, with the password from `OFFICER_PASSWORD`. Stored as bcrypt hashes in `officers`. The session is a `jose` HS256 cookie lasting 12 h.
- **Overrides:**
  - An override requires `reason.trim().length >= 10`, with `payable` between 0 and `totalBilled`.
  - It writes `officer_actions` plus an `audit` event (`before`/`after`), bumps `decision_version`, and calls `advance` so that `push` and `reconcile` run.
- **Claim view:**
  - Clicking a field or line sets the viewer to `source.fileId` and `source.page`, and draws `boxToRect(source.box)`.
  - When there's no box, the viewer shows `source.quote` in a banner above the page instead.
  - Clause chips open the verbatim `clauseText`.
- **Queue page:**
  - An upload form (claim id, policy number, multiple files) posts to `/api/claims`.
  - Rows show status, progress (`progress/totalSteps`), decision, fraud chips and age. The page auto-refreshes every 5 s while any row is `queued` or `processing`.

- [ ] **Step 1: Write the failing tests.**
  - `boxToRect([100,200,300,400], {width:1000,height:2000})` deep-equals `{left:200, top:200, width:200, height:400}`.
  - An override with a 3-character reason gives 400. A valid override creates exactly one `officer_actions` row and one `audit` row, and `decision_version` goes 1 → 2.
  - An unauthenticated request gives 401.
  - **Contract parity:** the action route's zod schema accepts every `Decision` (loop over `DECISIONS`).
- [ ] **Step 2: Run the tests.** Expected: FAIL. **Step 3: Implement** the pages and routes. **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Manual check on the deploy.**
  - Log in as officer1 and open CLM003. Clicking `admission_date` highlights the date on the discharge page, and clicking the room-rent line shows the 4.1 and 4.2 chips.
  - Override with a reason. `/audit` shows it, and the claim shows the core reference number within 30 s.
- [ ] **Step 6: Commit.** `git commit -m "feat: officer workbench with source highlights and audited overrides"`

---

### Task 13: Metrics and audit pages

**Files:**
- Create: `app/(workbench)/metrics/page.tsx`, `app/(workbench)/audit/page.tsx`, `lib/metrics.ts`
- Test: `tests/metrics.test.ts`

**Interfaces:**
- **Produces:**
```ts
export function turnaround(runs: RunRow[]): { p50ReceivedToReadyS: number; p50ReadyToDecidedS: number; p50DecidedToPushedS: number; overrideRate: number; perDay: { date: string; count: number }[]; reconcileMismatches: number; llmCostInr: number }
```
- [ ] **Step 1: Write the failing test.** For 3 runs with known timestamps, assert the exact p50 values. Assert that the override rate is overrides divided by decided runs.
- [ ] **Step 2: Run it.** Expected: FAIL. **Step 3: Implement.** The audit page filters by claim, actor and event. **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat: turnaround metrics and audit trail view"`

---

### Task 14: Docs (M1 rollout, architecture, README)

**Files:**
- Create: `docs/ROLLOUT.md`, `ARCHITECTURE.md`, `README.md`, `CHANGELOG.md`
- Test: `tests/docs.test.ts`

- [ ] **Step 1: Write the failing test.**
  - `README.md` contains the headings `Setup`, `Environment`, `Test logins`, `Feature status`, `AI usage log` and `Evals`.
  - `ARCHITECTURE.md` contains a mermaid block plus `Data model` and `Trade-offs`.
  - `ROLLOUT.md` contains `Pilot`, `Success metrics`, `Risks` and `Data residency`.
  - **Every M1–M7 and G1–G2 id** appears in README's feature-status table (loop over the list).
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Write the docs** from spec §1, §6.10, §10 and §11.
  - ROLLOUT covers the pilot of 5 officers (2 weeks shadow mode, then assisted mode), the metrics with targets, the risks table, and data residency (today: Mumbai for everything except the Gemini API; production: Vertex AI `asia-south1`; the fallback leaves India and is off in production, or Azure OpenAI Central India).
  - ARCHITECTURE covers the diagram, the tables, and why each decision was kept out of the LLM.
  - README covers the logins and the latest eval table.
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "docs: rollout plan, architecture, README"`

---

### Task 15: Change request (M7, starts 23 Dec 10:00 IST)

**Files:**
- Create: `lib/rules/v2.json`, `evals/gold/cr_cases.json`
- Modify: `lib/rules/config.ts` (one import line), `CHANGELOG.md`, `README.md` (feature status)
- Possibly modify: the `PlanRules.coPay.when` keys and the matcher in `engine.ts`, only if the new rule needs a condition key that doesn't exist yet
- Test: `tests/rules/engine.test.ts`, `tests/rules/config.test.ts` (both population loops pick up v2 automatically)

- [ ] **Step 1: Copy the change-request text** verbatim into `docs/change-request.md`, and commit it, so the timestamp shows when work began.
- [ ] **Step 2: Write the failing tests.**
  - The config test loops over **all** rules versions, not just v1.
  - Add engine cases for the new claim type and the new co-pay rule with hand-computed payables.
  - Add `cr_cases.json` entries (fixtures of categorised lines plus policy plus expected payable and decision) for each new path.
- [ ] **Step 3: Run the tests.** Expected: FAIL.
- [ ] **Step 4: Implement.**
  - Create `v2.json`, with `effectiveFrom` set to the date the change request names, or 23 Dec 2026 if it names none.
  - Add any new `when` key.
  - Teach the reader and keyword lists the claim-type signal, if the new type has to be detected from documents (bump `PROMPT_VERSION` only if the prompt changes).
- [ ] **Step 5: Run all tests and the offline eval, then the gold set under v2.** Record before and after in `CHANGELOG.md`.
- [ ] **Step 6: Deploy and commit.** `git commit -m "feat(M7): <claim type> + <co-pay rule>, rules v2, evals updated"`

---

### Task 16 (bonus): Docker Compose on-prem on the Mumbai VPS

**Files:**
- Create: `Dockerfile` (Next standalone), `docker-compose.yml` (app + `postgres:16` + `minio`), `lib/storage.ts` (S3 mode when `STORAGE_DRIVER=s3`)
- Test: `tests/storage.test.ts` (both drivers satisfy the same interface: put then get round-trips the bytes)

- [ ] **Step 1: Write the failing driver-parity test.** It loops over `['supabase','s3']` drivers and uses a fake client for each. **Step 2: Run it.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Run `docker compose up`** locally. Then `curl localhost:3000/api/health` returns ok. Deploy to the Hostinger VPS via Coolify, then repeat the health check on the VPS URL.
- [ ] **Step 6: Commit.** `git commit -m "feat(bonus): docker compose on-prem install"`

### Task 17 (bonus): Officer chat grounded on one claim

**Files:**
- Create: `app/api/claims/[id]/chat/route.ts`, `components/ClaimChat.tsx`, `lib/chat.ts`
- Test: `tests/chat.test.ts`

**Interfaces:**
- `buildChatContext(runId): Promise<string>` uses only this run's `PageRead` JSON, its fields and lines, and the plan's clause text.
- `answer(runId, question): Promise<{ text: string; cites: { fileId: string; page: number }[] }>`
- There's a limit of 20 questions per officer per claim.

- [ ] **Step 1: Write the failing tests.**
  - `buildChatContext` for run A contains no text from run B.
  - Every returned cite refers to a page of this run; invalid cites are dropped.
  - The 21st question gives 429.
- [ ] **Step 2: Run them.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run them.** Expected: PASS. **Step 5: Commit.**

---

## Day map

| Day | Tasks |
|---|---|
| 21 Dec | 1, 2, 3, 4 |
| 22 Dec | 5, 6, 7, 8, 9 (live), 10 (the harness and the first gold run, so the change request lands on a measured baseline) |
| 23 Dec | 15 at 10:00, then the rest of 10's calibration |
| 24 Dec | 11, 12 |
| 25 Dec | 13, 14 |
| 26 Dec | 16, 17 |
| 27 Dec | Incognito check, then submit |
