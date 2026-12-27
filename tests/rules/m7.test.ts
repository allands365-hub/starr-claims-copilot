// M7 change request (approved by Starr Health for the 2027 policy year): day-care claims and a non-network co-pay,
// for claims admitted on or after 1 Jan 2027. Claims admitted earlier keep rules v1.
import { describe, it, expect } from 'vitest'
import { adjudicate, claimTypeOf, type AdjudicateInput } from '@/lib/rules/engine'
import { allRules, loadRules, rulesFor } from '@/lib/rules/config'
import { decide } from '@/lib/decide'
import { PLANS, type CategorisedLine, type Category, type DiagnosisMap, type Plan, type PolicyRecord } from '@/lib/types'

const v1 = loadRules('v1'), v2 = loadRules('v2')
let n = 0
const line = (category: Category, amount: number, extra: Partial<CategorisedLine> = {}): CategorisedLine => ({
  id: `L${++n}`, description: category, amount, qty: null, rate: null, billKey: 'B', source: { fileId: 'f', page: 1, box: null, quote: '' },
  category, days: null, by: 'rule', clauseIds: [], citation: '', ...extra,
})
const NONE: DiagnosisMap = { waitingGroup: 'none', accident: false, cataractEyes: 0, clauseIds: [] }
const policy = (plan: Plan, over: Partial<PolicyRecord> = {}): PolicyRecord => ({
  policyNumber: 'P', plan, memberName: 'X', age: 45, gender: 'F', dateOfBirth: '1981-06-15', sumInsured: 500000, firstPolicyStartDate: '2022-01-01', ...over,
})
const input = (over: Partial<AdjudicateInput>): AdjudicateInput => ({
  cfg: v2, policy: policy('family'), lines: [], diagnosis: NONE, admissionDate: '2027-01-10', dischargeDate: '2027-01-13',
  claimType: 'inpatient', network: true, ...over,
})

describe('rules version by admission date', () => {
  it('31 Dec 2026 admissions keep v1; 1 Jan 2027 admissions use v2', () => {
    expect(rulesFor('2026-12-31').version).toBe('v1')
    expect(rulesFor('2027-01-01').version).toBe('v2')
    expect(rulesFor('2027-06-30T10:00:00Z').version).toBe('v2')
  })
  it('only v2 knows the day-care claim type', () => {
    expect(v1.claimTypes).toEqual(['inpatient'])
    expect(v2.claimTypes).toEqual(['inpatient', 'daycare'])
  })
})

describe('claim type (M7 §1)', () => {
  it('same-day admission and discharge is day-care under v2', () => {
    expect(claimTypeOf(v2, '2027-01-12', '2027-01-12', false)).toBe('daycare')
  })
  it('a discharge summary that says day care is day-care under v2, even across midnight', () => {
    expect(claimTypeOf(v2, '2027-01-08', '2027-01-09', true)).toBe('daycare')
  })
  it('an overnight stay with no day-care wording is inpatient', () => {
    expect(claimTypeOf(v2, '2027-01-08', '2027-01-10', false)).toBe('inpatient')
  })
  it('before the cut-off (v1) every claim is inpatient', () => {
    expect(claimTypeOf(v1, '2026-12-28', '2026-12-28', true)).toBe('inpatient')
  })
})

describe('day-care adjudication (M7 §1)', () => {
  it('room-rent capping and the proportionate deduction do not apply', () => {
    const lines = [line('room_rent', 9000, { qty: 1 }), line('nursing', 2000), line('pharmacy', 3000)]
    const day = adjudicate(input({ lines, claimType: 'daycare', admissionDate: '2027-01-08', dischargeDate: '2027-01-09' }))
    expect(day.payable).toBe(14000)
    expect(day.lines[0].reason).toMatch(/day-care/i)
    const inpatient = adjudicate(input({ lines, claimType: 'inpatient', admissionDate: '2027-01-08', dischargeDate: '2027-01-09' }))
    expect(inpatient.payable).toBeLessThan(14000) // 6,000 cap, nursing reduced to 2/3
  })
  it('non-payables, the cataract sub-limit and co-pay still apply (Senior, network)', () => {
    const a = adjudicate(input({
      cfg: v2, policy: policy('senior', { dateOfBirth: '1955-01-08' }), claimType: 'daycare', admissionDate: '2027-01-15', dischargeDate: '2027-01-15',
      lines: [line('cataract_package', 28000), line('pharmacy', 2000), line('non_payable', 500, { clauseIds: ['5.1'] })],
      diagnosis: { ...NONE, waitingGroup: 'cataract', cataractEyes: 1 },
    }))
    expect(a.payable).toBe(24000) // 30,000 after 5.1, within the 30,000 sub-limit, then 20% co-pay
  })
  it('waiting periods still apply', () => {
    const a = adjudicate(input({
      policy: policy('family', { firstPolicyStartDate: '2026-06-01' }), claimType: 'daycare', admissionDate: '2027-01-15', dischargeDate: '2027-01-15',
      lines: [line('cataract_package', 30000)], diagnosis: { ...NONE, waitingGroup: 'cataract', cataractEyes: 1 },
    }))
    expect(a.rejection?.clauseIds).toEqual(['3.2'])
  })
})

describe('non-network co-pay (M7 §2)', () => {
  it('15% at a non-network hospital, none at a network one (Family has no age co-pay)', () => {
    const lines = [line('pharmacy', 33000)]
    expect(adjudicate(input({ lines, network: false })).payable).toBe(28050)
    expect(adjudicate(input({ lines, network: true })).payable).toBe(33000)
  })
  it('adds to the age co-pay and is capped at 30% in total (the change request example: Senior, 50,000 → 35,000)', () => {
    const a = adjudicate(input({ policy: policy('senior', { dateOfBirth: '1958-05-13' }), lines: [line('pharmacy', 50000)], network: false }))
    expect(a.payable).toBe(35000)
    expect(a.adjustments.map(x => x.kind)).toEqual(['co_pay'])
    expect(a.adjustments[0].reason).toMatch(/30%/)
  })
  it('Smart at 61+ (10%) plus non-network (15%) is 25%', () => {
    const a = adjudicate(input({ policy: policy('smart', { dateOfBirth: '1960-01-01' }), lines: [line('pharmacy', 40000)], network: false }))
    expect(a.payable).toBe(30000)
  })
  it('is not applied to claims admitted before 1 Jan 2027 (v1)', () => {
    const a = adjudicate(input({ cfg: v1, lines: [line('pharmacy', 33000)], network: false, admissionDate: '2026-12-20', dischargeDate: '2026-12-22' }))
    expect(a.payable).toBe(33000)
  })
})

describe('every plan, every version', () => {
  for (const cfg of allRules()) for (const plan of PLANS) {
    it(`${cfg.version} ${plan}: total co-pay never exceeds the plan cap`, () => {
      const old = policy(plan, { dateOfBirth: '1940-01-01' })
      const a = adjudicate(input({ cfg, policy: old, lines: [line('pharmacy', 100000)], network: false }))
      const coPay = a.adjustments.filter(x => x.kind === 'co_pay').reduce((s, x) => s + x.amount, 0)
      expect(coPay).toBeLessThanOrEqual(100000 * (cfg.plans[plan].coPayCap ?? 1))
    })
  }
})

describe('the decision reason names the claim type (M7 §1)', () => {
  it('a day-care approve says so', () => {
    const a = adjudicate(input({ lines: [line('pharmacy', 5000)], claimType: 'daycare', admissionDate: '2027-01-12', dischargeDate: '2027-01-12' }))
    expect(decide({ adjudication: a, fraud: [], missing: [], cfg: v2 }).reasons.join(' ')).toMatch(/day-care/i)
  })
})
