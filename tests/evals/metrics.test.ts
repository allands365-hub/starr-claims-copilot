import { describe, it, expect } from 'vitest'
import { fieldScores, summarise, goldFlags, FIELDS, type EvalRow } from '@/lib/evals/metrics'
import type { EvalResult, GoldClaim } from '@/lib/types'

const gold: GoldClaim = {
  claim_id: 'CLM001', decision: 'approve', payable_amount: 51300, reason: 'Payable as per policy', policy_clauses: ['5.1'],
  patient_name: 'Geeta Menon', admission_date: '2026-11-21', discharge_date: '2026-11-27', diagnosis: 'Dengue fever', total_billed: 51950,
}
const pred = (over: Partial<EvalResult['fields']> = {}, rest: Partial<EvalResult> = {}): EvalResult => ({
  decision: 'approve', payable_amount: 51300, claim_type: 'inpatient', fraud_flags: [],
  fields: { patient_name: 'Geeta Menon', admission_date: '2026-11-21', discharge_date: '2026-11-27', diagnosis: 'Dengue fever', total_billed: 51950, ...over },
  ...rest,
})
const row = (p: EvalResult, g: GoldClaim = gold, over: Partial<EvalRow> = {}): EvalRow =>
  ({ claimId: g.claim_id, pred: p, gold: g, costInr: 5, stepMs: { read: 1000 }, ...over })

describe('fieldScores', () => {
  it('exact matches are all correct', () => {
    expect(Object.values(fieldScores(pred().fields, gold))).toEqual(FIELDS.map(() => 'correct'))
  })
  it('names ignore case and honorifics; diagnosis ignores case', () => {
    const s = fieldScores(pred({ patient_name: 'MRS. GEETA MENON', diagnosis: 'dengue Fever' }).fields, gold)
    expect([s.patient_name, s.diagnosis]).toEqual(['correct', 'correct'])
  })
  it('a swapped day and month is wrong', () => {
    expect(fieldScores(pred({ admission_date: '2026-21-11' }).fields, gold).admission_date).toBe('wrong')
  })
  it('null where gold has a value is missed', () => {
    expect(fieldScores(pred({ total_billed: null }).fields, gold).total_billed).toBe('missed')
  })
})

describe('goldFlags', () => {
  it('reads the fraud flags out of the gold reason', () => {
    expect(goldFlags({ ...gold, reason: 'Bill total does not match its line items (clause 7.4); Payable as per policy' })).toEqual(['total_mismatch'])
    expect(goldFlags({ ...gold, reason: 'Discharge date before admission date on documents (clause 7.4)' })).toEqual(['impossible_dates'])
    expect(goldFlags(gold)).toEqual([])
  })
})

describe('summarise', () => {
  const g2: GoldClaim = { ...gold, claim_id: 'CLM008', decision: 'query', payable_amount: 1000, reason: 'Bill total does not match its line items (clause 7.4)' }
  const rows = [
    row(pred()),
    row(pred({ patient_name: null }, { decision: 'partial', payable_amount: 900, fraud_flags: ['total_mismatch', 'duplicate_bill'] }), g2, { costInr: 7, stepMs: { read: 3000 } }),
  ]
  const s = summarise(rows)

  it('payable error and exact match', () => {
    expect(s.payableMae).toBe(50)
    expect(s.payableExactPct).toBe(50)
  })
  it('decision accuracy and confusion matrix', () => {
    expect(s.decisionAcc).toBe(50)
    expect(s.confusion.query.partial).toBe(1)
    expect(s.confusion.approve.approve).toBe(1)
  })
  it('field F1: one miss out of ten gold values', () => {
    expect(s.fieldF1.patient_name).toBeCloseTo(2 / 3)
    expect(s.fieldF1.total_billed).toBe(1)
    expect(s.fieldF1.overall).toBeCloseTo(18 / 19)
  })
  it('fraud precision and recall', () => {
    expect(s.fraud).toEqual({ tp: 1, fp: 1, fn: 0, precision: 50, recall: 100 })
  })
  it('fraud precision and recall are n/a (null) when nothing was flagged or expected', () => {
    const clean = summarise([row(pred())])
    expect(clean.fraud).toEqual({ tp: 0, fp: 0, fn: 0, precision: null, recall: null })
  })
  it('claim type accuracy counts only gold claims that state a claim type (M7 set)', () => {
    const g = { ...gold, claim_type: 'daycare' as const }
    const s = summarise([row(pred({}, { claim_type: 'daycare' }), g), row(pred({}, { claim_type: 'inpatient' }), g), row(pred())])
    expect(s.claimTypeAcc).toBe(50)
    expect(summarise([row(pred())]).claimTypeAcc).toBeNull()
  })
  it('cost and median latency', () => {
    expect(s.costPerClaimInr).toBe(6)
    expect(s.p50StepMs.read).toBe(2000)
  })
  it('judged diagnosis accuracy counts "same" and "narrower" verdicts', () => {
    const judged = summarise(rows, { diagnosis: { CLM001: 'same', CLM008: 'narrower' }, citations: [{ supports: true }, { supports: false }] })
    expect(judged.diagnosisJudgedPct).toBe(100)
    expect(judged.citationSupportPct).toBe(50)
  })
})
