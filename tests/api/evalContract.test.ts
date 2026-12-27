import { describe, it, expect } from 'vitest'
import { toEvalResponse } from '@/lib/pipeline/queue'
import { DECISIONS, FRAUD_FLAGS, type RunRow } from '@/lib/types'

const run = (over: Partial<RunRow> = {}): RunRow => ({
  runId: 'r1', claimId: 'CLM001', source: 'eval', policyNumber: 'STH1', network: true, status: 'ready', progress: 7, totalSteps: 9,
  result: {
    decision: 'partial', payable_amount: 1234, claim_type: 'inpatient',
    fields: { patient_name: 'A', admission_date: '2026-11-01', discharge_date: '2026-11-03', diagnosis: 'Dengue fever', total_billed: 2000 },
    fraud_flags: ['total_mismatch'],
  },
  error: null, decisionVersion: 1, receivedAt: '', readyAt: '', decidedAt: null, pushedAt: null, ...over,
})

describe('eval hook response contract (brief: keep it exactly)', () => {
  it('has exactly status and result at the top level', () => {
    expect(Object.keys(toEvalResponse(run())).sort()).toEqual(['result', 'status'])
  })

  it('result has exactly the brief keys, fields has exactly the five brief fields', () => {
    const r = toEvalResponse(run()).result!
    // M7 adds claim_type; everything else stays exactly as the brief specified.
    expect(Object.keys(r).sort()).toEqual(['claim_type', 'decision', 'fields', 'fraud_flags', 'payable_amount'])
    expect(['inpatient', 'daycare']).toContain(r.claim_type)
    expect(Object.keys(r.fields).sort()).toEqual(['admission_date', 'diagnosis', 'discharge_date', 'patient_name', 'total_billed'])
  })

  it('every decision and fraud flag value passes through unchanged', () => {
    for (const decision of DECISIONS) expect(toEvalResponse(run({ result: { ...run().result!, decision } })).result!.decision).toBe(decision)
    const all = toEvalResponse(run({ result: { ...run().result!, fraud_flags: [...FRAUD_FLAGS] } })).result!
    expect(all.fraud_flags).toEqual([...FRAUD_FLAGS])
  })

  it.each(['queued', 'processing', 'failed'] as const)('result is null while %s', status => {
    expect(toEvalResponse(run({ status, result: null }))).toEqual({ status, result: null })
  })

  it('a ready run never leaks internal keys', () => {
    const withExtra = run({ result: { ...run().result!, internal: 'x' } as never })
    expect(JSON.stringify(toEvalResponse(withExtra))).not.toContain('internal')
  })
})
