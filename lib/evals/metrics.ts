// Scoring for the gold-set evals: field-level F1, payable error, decision accuracy, fraud precision/recall,
// cost per claim and latency per step. Pure functions, so the numbers are reproducible from a results file.
import { DECISIONS, FRAUD_FLAGS, type Decision, type EvalResult, type FraudFlag, type GoldClaim } from '@/lib/types'

export const FIELDS = ['patient_name', 'admission_date', 'discharge_date', 'diagnosis', 'total_billed'] as const
export type FieldName = (typeof FIELDS)[number]
export type FieldScore = 'correct' | 'wrong' | 'missed' | 'both_null'

export interface EvalRow {
  claimId: string; pred: EvalResult; gold: GoldClaim
  costInr: number; stepMs: Partial<Record<string, number>>
}

const HONORIFICS = /\b(mr|mrs|ms|miss|smt|shri|sri|dr)\b\.?/g
const normName = (s: string) => s.toLowerCase().replace(HONORIFICS, ' ').replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim()
const normText = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()

export function fieldScores(pred: EvalResult['fields'], gold: GoldClaim): Record<FieldName, FieldScore> {
  const out = {} as Record<FieldName, FieldScore>
  for (const f of FIELDS) {
    const p = pred[f], g = gold[f]
    if (g === null || g === undefined) { out[f] = p === null ? 'both_null' : 'wrong'; continue }
    if (p === null || p === undefined) { out[f] = 'missed'; continue }
    const same = f === 'patient_name' ? normName(String(p)) === normName(String(g))
      : f === 'diagnosis' ? normText(String(p)) === normText(String(g))
        : f === 'total_billed' ? Number(p) === Number(g)
          : String(p) === String(g)
    out[f] = same ? 'correct' : 'wrong'
  }
  return out
}

// The gold set records fraud only in its reason text (clause 7.4); map those phrases to flags.
const GOLD_FLAG_PHRASES: [RegExp, FraudFlag][] = [
  [/does not match its line items|total.*mismatch/i, 'total_mismatch'],
  [/discharge date before admission|impossible|date.*(before|after).*(admission|discharge|policy)/i, 'impossible_dates'],
  [/duplicate/i, 'duplicate_bill'],
  [/name|age.*mismatch|mismatch.*(name|age)/i, 'name_age_mismatch'],
]
export function goldFlags(g: GoldClaim): FraudFlag[] {
  if (!/7\.4/.test(g.reason)) return []
  return GOLD_FLAG_PHRASES.filter(([re]) => re.test(g.reason)).map(([, f]) => f)
}

const median = (xs: number[]) => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0)
const f1 = (tp: number, fp: number, fn: number) => (tp + fp + fn === 0 ? 1 : (2 * tp) / (2 * tp + fp + fn))

export interface Judgements {
  diagnosis?: Record<string, 'same' | 'broader' | 'narrower' | 'different'>
  citations?: { supports: boolean }[]
}

export function summarise(rows: EvalRow[], judged: Judgements = {}) {
  const counts = Object.fromEntries(FIELDS.map(f => [f, { tp: 0, fp: 0, fn: 0 }])) as Record<FieldName, { tp: number; fp: number; fn: number }>
  const confusion = Object.fromEntries(DECISIONS.map(g => [g, Object.fromEntries(DECISIONS.map(p => [p, 0]))])) as Record<Decision, Record<Decision, number>>
  const fraud = { tp: 0, fp: 0, fn: 0 }
  let absErr = 0, exact = 0, decisionOk = 0
  const steps: Record<string, number[]> = {}

  for (const r of rows) {
    for (const [f, s] of Object.entries(fieldScores(r.pred.fields, r.gold)) as [FieldName, FieldScore][]) {
      if (s === 'correct') counts[f].tp++
      if (s === 'wrong') { counts[f].fp++; counts[f].fn++ }
      if (s === 'missed') counts[f].fn++
    }
    const err = Math.abs(r.pred.payable_amount - r.gold.payable_amount)
    absErr += err
    if (err === 0) exact++
    confusion[r.gold.decision][r.pred.decision]++
    if (r.gold.decision === r.pred.decision) decisionOk++
    const want = new Set(goldFlags(r.gold)), got = new Set(r.pred.fraud_flags)
    for (const f of FRAUD_FLAGS) {
      if (got.has(f) && want.has(f)) fraud.tp++
      else if (got.has(f)) fraud.fp++
      else if (want.has(f)) fraud.fn++
    }
    for (const [s, ms] of Object.entries(r.stepMs)) if (ms !== undefined) (steps[s] ??= []).push(ms)
  }

  const all = Object.values(counts).reduce((a, c) => ({ tp: a.tp + c.tp, fp: a.fp + c.fp, fn: a.fn + c.fn }), { tp: 0, fp: 0, fn: 0 })
  const typed = rows.filter(r => r.gold.claim_type)
  const dx = Object.values(judged.diagnosis ?? {})
  const cites = judged.citations ?? []
  return {
    claims: rows.length,
    fieldF1: { ...Object.fromEntries(FIELDS.map(f => [f, f1(counts[f].tp, counts[f].fp, counts[f].fn)])), overall: f1(all.tp, all.fp, all.fn) } as Record<FieldName | 'overall', number>,
    payableMae: rows.length ? Math.round((absErr / rows.length) * 100) / 100 : 0,
    payableExactPct: pct(exact, rows.length),
    decisionAcc: pct(decisionOk, rows.length),
    claimTypeAcc: typed.length ? pct(typed.filter(r => r.pred.claim_type === r.gold.claim_type).length, typed.length) : null,
    confusion,
    // n/a (null) rather than 0% when the set has no fraud to find and none was raised.
    fraud: { ...fraud, precision: fraud.tp + fraud.fp ? pct(fraud.tp, fraud.tp + fraud.fp) : null, recall: fraud.tp + fraud.fn ? pct(fraud.tp, fraud.tp + fraud.fn) : null },
    costPerClaimInr: rows.length ? Math.round((rows.reduce((s, r) => s + r.costInr, 0) / rows.length) * 100) / 100 : 0,
    p50StepMs: Object.fromEntries(Object.entries(steps).map(([s, xs]) => [s, median(xs)])),
    diagnosisJudgedPct: dx.length ? pct(dx.filter(v => v === 'same' || v === 'narrower').length, dx.length) : null,
    citationSupportPct: cites.length ? pct(cites.filter(c => c.supports).length, cites.length) : null,
  }
}

export type Summary = ReturnType<typeof summarise>
