import { describe, it, expect } from 'vitest'
import { decide, APPROVE_PREDICATES } from '@/lib/decide'
import { loadRules } from '@/lib/rules/config'
import { FRAUD_FLAGS, type Adjudication, type FraudSignal, type LineResult } from '@/lib/types'

const cfg = loadRules('v1')
const line = (billed: number, payable: number, clauseIds: string[] = []): LineResult =>
  ({ lineId: `L${billed}-${payable}`, category: 'pharmacy', billed, payable, reason: 'r', clauseIds })

function adj(lines: LineResult[], over: Partial<Adjudication> = {}): Adjudication {
  const totalBilled = lines.reduce((s, l) => s + l.billed, 0)
  const payable = Math.round(lines.reduce((s, l) => s + l.payable, 0))
  return { rulesVersion: 'v1', lines, adjustments: [], totalBilled, payable, rejection: null, ...over }
}

const signal = (flag: FraudSignal['flag']): FraudSignal => ({ flag, evidence: 'e', sources: [] })

describe('decide', () => {
  it.each([...FRAUD_FLAGS])('any fraud flag (%s) sends the claim to an officer', flag => {
    expect(decide({ adjudication: adj([line(100, 100)]), fraud: [signal(flag)], missing: [], cfg }).decision).toBe('query')
  })

  it('missing essentials send the claim to an officer, even with no adjudication', () => {
    const r = decide({ adjudication: null, fraud: [], missing: ['bill'], cfg })
    expect(r.decision).toBe('query')
    expect(r.reasons.join(' ')).toMatch(/bill/)
  })

  it('a waiting-period rejection is a reject', () => {
    const a = adj([line(100, 0, ['3.1'])], { payable: 0, rejection: { reason: 'within 30 days', clauseIds: ['3.1'] } })
    expect(decide({ adjudication: a, fraud: [], missing: [], cfg }).decision).toBe('reject')
  })

  it('nothing payable is a reject', () => {
    expect(decide({ adjudication: adj([line(100, 0, ['5.1'])]), fraud: [], missing: [], cfg }).decision).toBe('reject')
  })

  it('paid in full is an approve', () => {
    expect(decide({ adjudication: adj([line(100, 100)]), fraud: [], missing: [], cfg }).decision).toBe('approve')
  })

  it('only non-payable items removed is an approve (gold CLM001)', () => {
    expect(decide({ adjudication: adj([line(51300, 51300), line(400, 0, ['5.1']), line(250, 0, ['5.1'])]), fraud: [], missing: [], cfg }).decision).toBe('approve')
  })

  it('non-payables above the configured share of the bill make it a partial (gold CLM002: 3000 of 32900)', () => {
    const a = adj([line(29900, 29900), line(1200, 0, ['5.1']), line(1200, 0, ['5.1']), line(600, 0, ['5.1'])])
    expect(decide({ adjudication: a, fraud: [], missing: [], cfg }).decision).toBe('partial')
  })

  it('non-payables within the share stay an approve (gold CLM017: 2050 of 133450)', () => {
    const a = adj([line(131400, 131400), line(1200, 0, ['5.1']), line(250, 0, ['5.1']), line(600, 0, ['5.1'])])
    expect(decide({ adjudication: a, fraud: [], missing: [], cfg }).decision).toBe('approve')
  })

  it('a room-rent deduction is a partial', () => {
    expect(decide({ adjudication: adj([line(10000, 6000, ['4.1'])]), fraud: [], missing: [], cfg }).decision).toBe('partial')
  })

  it('a co-pay is a partial', () => {
    const a = adj([line(100, 100)], { payable: 80, adjustments: [{ kind: 'co_pay', amount: 20, reason: 'r', clauseIds: ['6.1'] }] })
    expect(decide({ adjudication: a, fraud: [], missing: [], cfg }).decision).toBe('partial')
  })

  it('the configured approve rule exists', () => {
    expect(Object.keys(APPROVE_PREDICATES)).toContain(cfg.decision.approveWhen)
  })
})
