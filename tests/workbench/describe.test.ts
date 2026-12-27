import { it, expect } from 'vitest'
import { describeChange } from '@/lib/workbench/describe'

it('describes core calls in words', () => {
  expect(describeChange('core.SubmitClaimDecision', null, { ms: 3703, outcome: 'ok' })).toBe('ok in 3.7 s')
  expect(describeChange('core.GetPolicy', null, { ms: 5248, outcome: 'POLICY_NOT_FOUND' })).toBe('POLICY_NOT_FOUND after 5.2 s')
})

it('describes decisions as decision and amount, before and after', () => {
  expect(describeChange('decision.override', { decision: 'partial', payable: 24000 }, { decision: 'partial', payable: 24500 }))
    .toBe('partial, ₹24,000 → partial, ₹24,500')
  expect(describeChange('decision.automated', null, { decision: 'approve', payable_amount: 51300, claim_type: 'inpatient' })).toBe('approve, ₹51,300')
})

it('describes reconciliation and network changes', () => {
  expect(describeChange('core.reconciled', null, { ok: true, status: 'DECIDED', referenceNumber: 'STR1', problems: [] })).toBe('core says DECIDED, ref STR1, matches')
  expect(describeChange('core.reconciled', null, { ok: false, status: 'DECIDED', problems: ['payable 1 ≠ 2'] })).toBe('core says DECIDED, MISMATCH: payable 1 ≠ 2')
  expect(describeChange('network.set', { network: null }, { network: false })).toBe('network: unknown → not in network')
})

it('falls back to short key: value text, never raw JSON braces', () => {
  const s = describeChange('read', null, { pages: 5, unreadable: [], deferredHindi: [] })
  expect(s).toBe('pages: 5')
  expect(s).not.toMatch(/[{}]/)
})
