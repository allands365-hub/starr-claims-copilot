import { describe, it, expect } from 'vitest'
import { loadRules, rulesFor, clauseText, allRules } from '@/lib/rules/config'
import { CATEGORIES, PLANS } from '@/lib/types'

const CITED = ['3.1', '3.2', '4.1', '4.2', '4.3', '5.1', '6.1', '7.4']

// Population: every rules version, every plan, every clause the engine can cite.
describe.each(allRules().map(r => [r.version, r] as const))('rules %s', (_v, cfg) => {
  it.each([...PLANS])('plan %s has verbatim text for every citable clause', plan => {
    for (const id of CITED) expect(cfg.plans[plan].clauses[id], `${plan} ${id}`).toMatch(/^.{20,}$/s)
  })

  it.each([...PLANS])('plan %s co-pay rules cite clauses that exist', plan => {
    for (const c of cfg.plans[plan].coPay) expect(cfg.plans[plan].clauses[c.clauseId]).toBeTruthy()
  })

  it('has a keyword list for every line category', () => {
    for (const c of CATEGORIES) expect(Array.isArray(cfg.categoryKeywords[c]), c).toBe(true)
  })

  it('room-rent limits are fixed or a share of sum insured, never both or neither', () => {
    for (const plan of PLANS) for (const kind of ['normal', 'icu'] as const) {
      const r = cfg.plans[plan].roomRent[kind]
      expect((r.fixed === undefined) !== (r.pctSumInsured === undefined), `${plan} ${kind}`).toBe(true)
    }
  })
})

describe('v1 values from the policy wordings', () => {
  const v1 = loadRules('v1')
  it('selects v1 for a claim received on 22 Dec 2026', () => expect(rulesFor('2026-12-22').version).toBe('v1'))
  it('senior 6.1 is the 20% co-pay', () => expect(clauseText(v1, 'senior', '6.1')).toContain('20%'))
  it('smart room rent is 1% / 2% of sum insured', () => {
    expect(v1.plans.smart.roomRent).toEqual({ normal: { pctSumInsured: 1 }, icu: { pctSumInsured: 2 } })
  })
  it('family and senior room rent caps', () => {
    expect(v1.plans.family.roomRent).toEqual({ normal: { fixed: 6000 }, icu: { fixed: 12000 } })
    expect(v1.plans.senior.roomRent).toEqual({ normal: { fixed: 5000 }, icu: { fixed: 10000 } })
  })
  it('cataract sub-limits per eye', () => {
    expect([v1.plans.smart.cataractPerEye, v1.plans.family.cataractPerEye, v1.plans.senior.cataractPerEye]).toEqual([40000, 35000, 30000])
  })
  it('co-pay rules', () => {
    expect(v1.plans.smart.coPay).toEqual([{ when: { minAge: 61 }, rate: 0.1, clauseId: '6.1' }])
    expect(v1.plans.family.coPay).toEqual([])
    expect(v1.plans.senior.coPay).toEqual([{ when: {}, rate: 0.2, clauseId: '6.1' }])
  })
  it('waiting periods', () => {
    expect(v1.waitingPeriods).toMatchObject({ initialDays: 30, specificMonths: 24 })
  })
  it('throws on an unknown version', () => expect(() => loadRules('v99')).toThrow(/v99/))
})
