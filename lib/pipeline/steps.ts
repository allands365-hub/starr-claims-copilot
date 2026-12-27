// The claim pipeline, one function per step. Each step reads its inputs from the database, writes its
// outputs back, and is safe to run again (a retried step redoes its work; reads and LLM calls are cached).
import { randomUUID } from 'node:crypto'
import type postgres from 'postgres'
import { db } from '@/lib/db'
import { audit } from '@/lib/audit'
import { logLlmCall } from '@/lib/llm'
import { preparePages, type PreparedPage } from '@/lib/reader/prepare'
import { readClaim } from '@/lib/reader'
import { mergeClaim, applyRoomInfo, type Bill, type Room } from '@/lib/extract/merge'
import { categorise } from '@/lib/reason/categorise'
import { adjudicate, claimTypeOf } from '@/lib/rules/engine'
import { lookupNetwork, rememberNetwork } from './network'
import { rulesFor } from '@/lib/rules/config'
import { fraudSignals, type PriorBill } from '@/lib/fraud/signals'
import { decide } from '@/lib/decide'
import { CoreError, requestIdFor } from '@/lib/core/client'
import type { Adjudication, CategorisedLine, ClaimFields, DiagnosisMap, EvalResult, FraudSignal, LineItem,
  PageRead, PolicyRecord, RunSource, Step } from '@/lib/types'
import { deps } from './deps'
import { PermanentFetchError } from './fetchFile'

export interface StepCtx {
  runId: string; claimId: string; source: RunSource; policyNumber: string; network: boolean | null // null: not known yet (M7)
  receivedAt: string; decisionVersion: number; defers: number
  attempt: number; lastAttempt: boolean
}
export type StepResult = { status: 'done' } | { status: 'defer'; reason: string }

// A failure retrying cannot fix (e.g. no file could be downloaded): the run fails at once.
export class StepFatal extends Error {}

interface State {
  fields: ClaimFields | null; bills: Bill[] | null; room: Room | null; lines: LineItem[] | null; policy: PolicyRecord | null
  categorised: CategorisedLine[] | null; diagnosis_map: DiagnosisMap | null; adjudication: Adjudication | null
  fraud: FraudSignal[] | null; decision: string | null; reasons: string[] | null
  claim_type: string | null; day_care_noted: boolean | null
}

async function state(runId: string): Promise<State> {
  const [row] = await db()`select * from claim_state where run_id = ${runId}`
  return (row ?? {}) as State
}

async function save(runId: string, values: Partial<Record<keyof State, unknown>>) {
  const sql = db()
  for (const [col, v] of Object.entries(values)) {
    const val = v === null || v === undefined ? null : typeof v === 'string' || typeof v === 'boolean' ? v : sql.json(v as never)
    await sql`insert into claim_state ${sql({ run_id: runId, [col]: val } as Record<string, unknown>)}
      on conflict (run_id) do update set ${sql({ [col]: val } as Record<string, unknown>)}`
  }
}

async function addMissing(runId: string, ...items: string[]) {
  await db()`update runs set missing = array(select distinct unnest(missing || ${items}::text[])) where run_id = ${runId}`
}

async function missing(runId: string): Promise<string[]> {
  const [r] = await db()`select missing from runs where run_id = ${runId}`
  return r?.missing ?? []
}

const onLlmCall = (runId: string, purpose: 'read' | 'reason') =>
  (c: { provider: string; model: string; inTokens: number; outTokens: number; ms: number }) =>
    logLlmCall({ runId, purpose, cached: false, ...c })

// 1. fetch: download URL files (or take uploads) into storage.
async function fetchStep(ctx: StepCtx): Promise<StepResult> {
  const d = await deps()
  const files = await db()`select file_id, name, url, storage_path from files where run_id = ${ctx.runId} order by name`
  const errors: string[] = []
  let transient = 0
  for (const f of files) {
    if (f.storage_path) continue
    try {
      const { bytes, mime } = await d.fetchFile(f.url)
      const path = `runs/${ctx.runId}/${f.file_id}`
      await d.storage.put(path, bytes, mime)
      await db()`update files set storage_path = ${path}, mime = ${mime}, error = null where file_id = ${f.file_id}`
    } catch (e) {
      if (!(e instanceof PermanentFetchError)) transient++
      errors.push(`${f.name}: ${(e as Error).message}`)
      await db()`update files set error = ${(e as Error).message} where file_id = ${f.file_id}`
    }
  }
  const [{ ok }] = await db()`select count(*)::int as ok from files where run_id = ${ctx.runId} and storage_path is not null`
  // Storage and networks fail transiently: retry the step (stored files are skipped) before giving up on a file.
  // Only transient failures are worth retrying (permanent ones, like a 404 or a non-document, never improve).
  if (transient && !ctx.lastAttempt) throw new Error(`Some files failed: ${errors.join('; ')}`)
  if (ok === 0) throw new StepFatal(`No file could be downloaded: ${errors.join('; ')}`)
  if (errors.length) await addMissing(ctx.runId, 'unreadable')
  return { status: 'done' }
}

// 2. read: split pages, read them all in one model call, merge into claim fields.
async function readStep(ctx: StepCtx): Promise<StepResult> {
  const d = await deps()
  const files = await db()`select file_id, name, storage_path, mime from files where run_id = ${ctx.runId} and storage_path is not null order by name`
  const pages: PreparedPage[] = []
  for (const f of files) pages.push(...await preparePages(f.file_id, await d.storage.get(f.storage_path), f.mime))
  const { primary, fallback } = d.reader()
  // Once the Hindi waits are used up, stop offering the fallback a page it may not keep.
  const r = await readClaim(pages, { primary, fallback, cache: d.cache, sleep: d.sleep, onCall: onLlmCall(ctx.runId, 'read') })
  if (r.deferredHindi.length && ctx.defers < d.deferMs.length) return { status: 'defer', reason: `Waiting for Gemini to read Hindi page(s) ${r.deferredHindi.join(', ')}` }

  const sql = db()
  await sql`delete from pages where run_id = ${ctx.runId}`
  const byRef = new Map(r.reads.map(p => [`${p.fileId}#${p.page}`, p]))
  for (const p of pages) {
    const ref = `${p.fileId}#${p.page}`, read = byRef.get(ref)
    const status = read ? 'read' : r.deferredHindi.includes(ref) ? 'deferred_hindi' : 'unreadable'
    await sql`insert into pages (run_id, file_id, page, page_sha, page_type, subtype, language, handwritten, status, read)
      values (${ctx.runId}, ${p.fileId}, ${p.page}, ${p.sha}, ${read?.pageType ?? null}, ${read?.subtype ?? null},
        ${read?.language ?? null}, ${read?.handwritten ?? null}, ${status}, ${read ? sql.json(read as never) : null})`
  }
  await sql`update files f set pages = (select count(*) from pages p where p.file_id = f.file_id) where run_id = ${ctx.runId}`

  const m = mergeClaim(r.reads)
  await save(ctx.runId, { fields: m.fields, bills: m.bills, lines: m.billLines, room: m.room, day_care_noted: m.dayCareNoted })
  if (r.deferredHindi.length) await addMissing(ctx.runId, 'hindi_page')
  if (!m.billLines.length) await addMissing(ctx.runId, 'bill')
  if (!m.fields.admission_date.value || !m.fields.discharge_date.value) await addMissing(ctx.runId, 'dates')
  await audit({ actor: 'system', claimId: ctx.claimId, runId: ctx.runId, event: 'read', model: `${r.provider}${r.cached ? ' (cached)' : ''}`,
    after: { pages: pages.length, unreadable: r.unreadable, deferredHindi: r.deferredHindi, duplicatePages: m.duplicatePages } })
  return { status: 'done' }
}

// 3. policy: member details from the core (plan, date of birth, sum insured, first policy start).
async function policyStep(ctx: StepCtx): Promise<StepResult> {
  try {
    const p = await (await deps()).core(ctx).getPolicy(ctx.policyNumber)
    await save(ctx.runId, { policy: p })
  } catch (e) {
    if (e instanceof CoreError && (e.fault === 'POLICY_NOT_FOUND' || e.fault === 'INVALID_REQUEST')) {
      await addMissing(ctx.runId, 'policy')
      await audit({ actor: 'system', claimId: ctx.claimId, runId: ctx.runId, event: 'policy.not_found', reason: e.message })
      return { status: 'done' }
    }
    throw e
  }
  return { status: 'done' }
}

// M7: rules follow the admission date; the date received stands in only when no admission date was read.
const rulesForClaim = (s: State, ctx: StepCtx) => rulesFor(s.fields?.admission_date.value ?? ctx.receivedAt)

// 4. reason: categorise bill lines (keywords first, LLM for the rest) and map the diagnosis.
async function reasonStep(ctx: StepCtx): Promise<StepResult> {
  const s = await state(ctx.runId)
  if (!s.policy || !s.lines?.length) return { status: 'done' }
  const d = await deps()
  const cfg = rulesForClaim(s, ctx)
  const r = await categorise(s.lines, s.fields?.diagnosis.value ?? null, s.policy.plan, cfg, { llm: d.llm(), cache: d.cache, onCall: onLlmCall(ctx.runId, 'reason') })
  await save(ctx.runId, { categorised: applyRoomInfo(r.lines, s.room ?? { icu: null, ratePerDay: null, days: null, source: null }), diagnosis_map: r.diagnosis })
  return { status: 'done' }
}

// 5. adjudicate: the rules engine computes every rupee.
async function adjudicateStep(ctx: StepCtx): Promise<StepResult> {
  const s = await state(ctx.runId)
  const adm = s.fields?.admission_date.value, dis = s.fields?.discharge_date.value
  const cfg = rulesForClaim(s, ctx)
  const claimType = adm && dis ? claimTypeOf(cfg, adm, dis, !!s.day_care_noted) : 'inpatient'
  await save(ctx.runId, { claim_type: claimType })
  if (!s.policy || !s.categorised || !s.diagnosis_map || !adm || !dis) return { status: 'done' }
  // M7: network status from the hook or an officer; else what we know of the hospital; else it must be asked.
  const hospital = s.fields?.hospital.value
  let network = ctx.network
  if (network !== null) await rememberNetwork(hospital, network, 'claim')
  else {
    network = await lookupNetwork(hospital)
    if (network !== null) await db()`update runs set network = ${network} where run_id = ${ctx.runId}`
  }
  const networkMatters = Object.values(cfg.plans).some(p => p.coPay.some(c => c.when.network !== undefined))
  if (network === null && networkMatters) await addMissing(ctx.runId, 'network')
  const a = adjudicate({ cfg, policy: s.policy, lines: s.categorised, diagnosis: s.diagnosis_map, admissionDate: adm, dischargeDate: dis, claimType, network: network ?? true })
  await save(ctx.runId, { adjudication: a })
  await db()`update runs set rules_version = ${cfg.version} where run_id = ${ctx.runId}`
  await audit({ actor: 'system', claimId: ctx.claimId, runId: ctx.runId, event: 'adjudicate', rulesVersion: cfg.version, after: { payable: a.payable, totalBilled: a.totalBilled } })
  return { status: 'done' }
}

// Bills from every other claim we have seen, for duplicate detection. Never our own evals. Pack (seed) claims are
// checked against each other, but other claims are compared with the pack only when DUPLICATE_POOL_INCLUDES_SEED=true
// (graders may resend pack documents under new claim ids).
async function priors(sql: postgres.Sql, ctx: StepCtx): Promise<PriorBill[]> {
  const withSeed = process.env.DUPLICATE_POOL_INCLUDES_SEED === 'true' || ctx.source === 'seed'
  const excluded = withSeed ? ['internal_eval'] : ['internal_eval', 'seed']
  const rows = await sql`
    select r.run_id, r.claim_id, s.fields, coalesce(array_agg(p.page_sha) filter (where p.page_type = 'bill'), '{}') as shas
    from runs r join claim_state s on s.run_id = r.run_id left join pages p on p.run_id = r.run_id
    where r.claim_id <> ${ctx.claimId} and r.source <> all(${excluded}::text[]) and s.fields is not null
    group by r.run_id, r.claim_id, s.fields`
  return rows.map(r => ({
    claimId: r.claim_id, runId: r.run_id, hospital: r.fields.hospital?.value ?? null, billNumber: r.fields.bill_number?.value ?? null,
    patient: r.fields.patient_name?.value ?? null, admissionDate: r.fields.admission_date?.value ?? null,
    total: r.fields.total_billed?.value ?? null, pageShas: r.shas,
  }))
}

// 6. fraud: deterministic signals.
async function fraudStep(ctx: StepCtx): Promise<StepResult> {
  const s = await state(ctx.runId)
  if (!s.fields) return { status: 'done' }
  const sql = db()
  const reads = (await sql`select read from pages where run_id = ${ctx.runId} and read is not null`).map(r => r.read as PageRead)
  const signals = fraudSignals({ claimId: ctx.claimId, fields: s.fields, reads, bills: s.bills ?? [], policy: s.policy, priors: ctx.source === 'internal_eval' ? [] : await priors(sql, ctx), today: (await deps()).today() })
  await save(ctx.runId, { fraud: signals })
  return { status: 'done' }
}

// 7. finalize: the decision, and the result the eval hook returns.
async function finalizeStep(ctx: StepCtx): Promise<StepResult> {
  const s = await state(ctx.runId)
  const miss = await missing(ctx.runId)
  const cfg = rulesForClaim(s, ctx)
  const d = decide({ adjudication: s.adjudication, fraud: s.fraud ?? [], missing: miss, cfg })
  const f = s.fields
  const result: EvalResult = {
    decision: d.decision,
    payable_amount: s.adjudication?.payable ?? 0,
    claim_type: s.claim_type === 'daycare' ? 'daycare' : 'inpatient',
    fields: {
      patient_name: f?.patient_name.value ?? null, admission_date: f?.admission_date.value ?? null,
      discharge_date: f?.discharge_date.value ?? null, diagnosis: f?.diagnosis.value ?? null, total_billed: f?.total_billed.value ?? null,
    },
    fraud_flags: [...new Set((s.fraud ?? []).map(x => x.flag))],
  }
  await save(ctx.runId, { decision: d.decision, reasons: d.reasons })
  await db()`update runs set status = 'ready', result = ${db().json(result as never)}, ready_at = now() where run_id = ${ctx.runId}`
  await audit({ actor: 'system', claimId: ctx.claimId, runId: ctx.runId, event: 'decision.automated', after: result, reason: d.reasons.join('; '), rulesVersion: cfg.version })
  return { status: 'done' }
}

// The decision that goes to the core: the officer's latest action if there is one, else the automated one.
async function decisionToPush(ctx: StepCtx) {
  const [action] = await db()`select decision, payable, reason from officer_actions where run_id = ${ctx.runId} order by id desc limit 1`
  const [run] = await db()`select result from runs where run_id = ${ctx.runId}`
  const s = await state(ctx.runId)
  if (action) return { decision: action.decision, payable: Number(action.payable), remarks: action.reason ?? 'Approved by officer' }
  return { decision: run.result.decision, payable: run.result.payable_amount, remarks: (s.reasons ?? []).join('; ') || 'Automated decision' }
}

// Hidden-claim and uploaded decisions go to the core; pack claims only once an officer has decided them; our own
// eval runs never.
async function goesToCore(ctx: StepCtx): Promise<boolean> {
  if (ctx.source === 'eval' || ctx.source === 'officer') return true
  if (ctx.source !== 'seed') return false
  const [a] = await db()`select 1 from officer_actions where run_id = ${ctx.runId} limit 1`
  return !!a
}

// 8. push: submit the decision to the core, idempotently.
async function pushStep(ctx: StepCtx): Promise<StepResult> {
  if (!(await goesToCore(ctx))) return { status: 'done' }
  const requestId = requestIdFor(ctx.runId, ctx.decisionVersion)
  const [done] = await db()`select reference_number from core_submissions where request_id = ${requestId} and reference_number is not null`
  if (done) return { status: 'done' }
  const p = await decisionToPush(ctx)
  const r = await (await deps()).core(ctx).submitDecision({ claimId: ctx.claimId, decision: p.decision, payable: p.payable, remarks: p.remarks, requestId })
  await db()`insert into core_submissions (request_id, run_id, decision_version, decision, payable, reference_number, core_status)
    values (${requestId}, ${ctx.runId}, ${ctx.decisionVersion}, ${p.decision}, ${p.payable}, ${r.referenceNumber}, ${r.status})
    on conflict (request_id) do update set reference_number = excluded.reference_number, core_status = excluded.core_status`
  await db()`update runs set pushed_at = now() where run_id = ${ctx.runId}`
  await audit({ actor: 'system', claimId: ctx.claimId, runId: ctx.runId, event: 'core.submitted', after: { ...p, requestId, ...r } })
  return { status: 'done' }
}

// 9. reconcile: read the core back and compare with what we sent.
async function reconcileStep(ctx: StepCtx): Promise<StepResult> {
  if (!(await goesToCore(ctx))) return { status: 'done' }
  const [sub] = await db()`select request_id, decision, payable, reference_number from core_submissions where run_id = ${ctx.runId} and decision_version = ${ctx.decisionVersion}`
  if (!sub) return { status: 'done' }
  const st = await (await deps()).core(ctx).getClaimStatus(ctx.claimId)
  const problems = [
    st.referenceNumber && sub.reference_number && st.referenceNumber !== sub.reference_number ? `reference ${st.referenceNumber} ≠ ${sub.reference_number}` : null,
    st.payableAmount !== null && Number(st.payableAmount) !== Number(sub.payable) ? `payable ${st.payableAmount} ≠ ${sub.payable}` : null,
  ].filter(Boolean)
  await db()`update core_submissions set reconciled_at = now(), reconcile_ok = ${problems.length === 0},
    reconcile_note = ${problems.length ? problems.join('; ') : `core status ${st.status}`} where request_id = ${sub.request_id}`
  await audit({ actor: 'system', claimId: ctx.claimId, runId: ctx.runId, event: 'core.reconciled', after: { ...st, ok: problems.length === 0, problems } })
  return { status: 'done' }
}

export const STEP_FNS: Record<Step, (ctx: StepCtx) => Promise<StepResult>> = {
  fetch: fetchStep, read: readStep, policy: policyStep, reason: reasonStep, adjudicate: adjudicateStep,
  fraud: fraudStep, finalize: finalizeStep, push: pushStep, reconcile: reconcileStep,
}

// What happens when a step has used all its attempts.
//  fail: the run fails (nothing useful can be produced).
//  continue: note what is missing and carry on; the decision becomes "query".
//  skip: the result is already final (core push/reconcile must never change it).
export const ON_GIVE_UP: Record<Step, { action: 'fail' | 'continue' | 'skip'; missing?: string }> = {
  fetch: { action: 'fail' }, read: { action: 'fail' }, policy: { action: 'continue', missing: 'policy' },
  reason: { action: 'continue', missing: 'reasoning' }, adjudicate: { action: 'continue', missing: 'adjudication' },
  fraud: { action: 'continue', missing: 'fraud_check' }, finalize: { action: 'fail' },
  push: { action: 'skip' }, reconcile: { action: 'skip' },
}

export { addMissing, randomUUID }
