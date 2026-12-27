import { describe, it, expect } from 'vitest'
import { adjudicate, ageAt, type AdjudicateInput } from '@/lib/rules/engine'
import { allRules, loadRules, type RulesConfig } from '@/lib/rules/config'
import { PLANS, type CategorisedLine, type Category, type DiagnosisMap, type Plan, type PolicyRecord } from '@/lib/types'

let n = 0
function line(category: Category, amount: number, extra: Partial<CategorisedLine> = {}): CategorisedLine {
  n++
  return {
    id: `L${n}`, description: category.replace('_', ' '), amount, qty: null, rate: null, billKey: 'B1',
    source: { fileId: 'f1', page: 1, box: null, quote: '' },
    category, days: null, by: 'rule', clauseIds: [], citation: '', ...extra,
  }
}

const NONE: DiagnosisMap = { waitingGroup: 'none', accident: false, cataractEyes: 0, clauseIds: [] }

function policy(plan: Plan, over: Partial<PolicyRecord> = {}): PolicyRecord {
  return {
    policyNumber: 'STH1', plan, memberName: 'Test Person', age: 45, gender: 'F',
    dateOfBirth: '1981-06-15', sumInsured: 500000, firstPolicyStartDate: '2022-01-01', ...over,
  }
}

function input(cfg: RulesConfig, plan: Plan, lines: CategorisedLine[], over: Partial<AdjudicateInput> = {}): AdjudicateInput {
  return {
    cfg, policy: policy(plan), lines, diagnosis: NONE,
    admissionDate: '2026-11-21', dischargeDate: '2026-11-23', claimType: 'inpatient', network: true, ...over,
  }
}

// One fixture per clause path; `expect` lists clause ids that must appear in the result.
type Path = { name: string; build: (cfg: RulesConfig, plan: Plan) => AdjudicateInput | null; expect: string[] }
const PATHS: Path[] = [
  { name: 'nothing deducted', expect: [], build: (c, p) => input(c, p, [line('pharmacy', 3000), line('diagnostic', 2000)]) },
  {
    name: '3.1 initial waiting period rejects', expect: ['3.1'],
    build: (c, p) => input(c, p, [line('pharmacy', 3000)], { policy: policy(p, { firstPolicyStartDate: '2026-11-01' }) }),
  },
  {
    name: '3.1 does not apply to accidents', expect: [],
    build: (c, p) => input(c, p, [line('pharmacy', 3000)], {
      policy: policy(p, { firstPolicyStartDate: '2026-11-01' }), diagnosis: { ...NONE, accident: true },
    }),
  },
  {
    name: '3.2 specific waiting period rejects', expect: ['3.2'],
    build: (c, p) => input(c, p, [line('surgeon', 20000)], {
      policy: policy(p, { firstPolicyStartDate: '2025-06-01' }), diagnosis: { ...NONE, waitingGroup: 'hernia' },
    }),
  },
  { name: '5.1 non-payable', expect: ['5.1'], build: (c, p) => input(c, p, [line('pharmacy', 3000), line('non_payable', 450)]) },
  {
    name: '4.1+4.2 room rent capped', expect: ['4.1', '4.2'],
    build: (c, p) => input(c, p, [line('room_rent', 2 * 30000, { days: 2 }), line('nursing', 4000), line('pharmacy', 3000)]),
  },
  {
    name: '4.3 cataract sub-limit', expect: ['4.3'],
    build: (c, p) => input(c, p, [line('cataract_package', 90000)], { diagnosis: { ...NONE, waitingGroup: 'cataract', cataractEyes: 1 } }),
  },
  {
    name: '6.1 co-pay', expect: ['6.1'],
    build: (c, p) => c.plans[p].coPay.some(r => r.clauseId === '6.1') // plans with an age or flat co-pay (6.1); the non-network 6.2 is covered in m7.test
      ? input(c, p, [line('pharmacy', 50000)], { policy: policy(p, { dateOfBirth: '1950-01-01' }) })
      : null,
  },
  { name: 'sum insured ceiling', expect: ['1.3'], build: (c, p) => input(c, p, [line('pharmacy', 50000)], { policy: policy(p, { sumInsured: 20000 }) }) },
]

describe.each(allRules().map(r => [r.version, r] as const))('engine population (%s)', (_v, cfg) => {
  for (const plan of PLANS) for (const path of PATHS) {
    it(`${plan}: ${path.name}`, () => {
      const inp = path.build(cfg, plan)
      if (!inp) return // plan has no rule on this path (e.g. Family has no co-pay)
      const a = adjudicate(inp)
      expect(a.payable).toBeLessThanOrEqual(a.totalBilled)
      expect(a.payable).toBeGreaterThanOrEqual(0)
      expect(Number.isInteger(a.payable)).toBe(true)
      for (const l of a.lines) expect(l.reason.trim().length, l.lineId).toBeGreaterThan(0)
      for (const l of a.lines) if (l.payable < l.billed) expect(l.clauseIds.length, `${l.lineId} deduction cites a clause`).toBeGreaterThan(0)
      for (const adj of a.adjustments) expect(adj.clauseIds.length).toBeGreaterThan(0)
      const cited = new Set([...a.lines.flatMap(l => l.clauseIds), ...a.adjustments.flatMap(x => x.clauseIds), ...(a.rejection?.clauseIds ?? [])])
      for (const id of path.expect) expect(cited.has(id), `cites ${id}`).toBe(true)
      for (const id of cited) expect(cfg.plans[plan].clauses[id], `cited ${id} exists`).toBeTruthy()
    })
  }
})

describe('hand-checked amounts (v1)', () => {
  const v1 = loadRules('v1')

  it('family: room 8000/day x2 caps to 6000, nursing reduced 0.75, pharmacy untouched = 18000', () => {
    const a = adjudicate(input(v1, 'family', [line('room_rent', 16000, { days: 2 }), line('nursing', 4000), line('pharmacy', 3000)]))
    expect(a.payable).toBe(18000)
  })

  it('each line is paid in whole rupees, rounded per line before adding up (gold CLM010)', () => {
    const a = adjudicate(input(v1, 'family', [line('room_rent', 43200, { qty: 4 }), line('nursing', 3200), line('doctor_visit', 4800),
      line('pharmacy', 7000), line('diagnostic', 4600), line('consumable', 4100)], { admissionDate: '2026-10-14', dischargeDate: '2026-10-18' }))
    expect(a.lines.map(l => l.payable)).toEqual([24000, 1778, 2667, 7000, 4600, 4100])
    expect(a.payable).toBe(44145)
  })

  it('room days fall back to the printed quantity, then the length of stay', () => {
    const byQty = adjudicate(input(v1, 'family', [line('room_rent', 24000, { qty: 3 })]))
    expect(byQty.payable).toBe(18000)
    const byStay = adjudicate(input(v1, 'family', [line('room_rent', 16000)])) // 21 → 23 Nov = 2 days
    expect(byStay.payable).toBe(12000)
  })

  it('smart: room cap is 1% of sum insured per day', () => {
    const a = adjudicate(input(v1, 'smart', [line('room_rent', 2 * 6000, { days: 2 })], { policy: policy('smart', { sumInsured: 300000 }) }))
    expect(a.payable).toBe(6000)
  })

  it('a percentage room cap shows its working, so an officer can check it against clause 4.1', () => {
    const a = adjudicate(input(v1, 'smart', [line('room_rent', 2 * 6000, { days: 2 })], { policy: policy('smart', { sumInsured: 300000 }) }))
    expect(a.lines[0].reason).toContain('1% of the sum insured of INR 3,00,000')
  })

  it('ICU rent uses the ICU cap', () => {
    const a = adjudicate(input(v1, 'family', [line('icu_room_rent', 2 * 15000, { days: 2 })])) // family ICU cap 12000, no co-pay
    expect(a.payable).toBe(24000)
  })

  it('senior: 20% co-pay on 50000 = 40000', () => {
    expect(adjudicate(input(v1, 'senior', [line('pharmacy', 50000)])).payable).toBe(40000)
  })

  it('smart: 10% co-pay at 61, none at 60', () => {
    const at61 = policy('smart', { dateOfBirth: '1965-11-21' })
    const at60 = policy('smart', { dateOfBirth: '1965-11-22' })
    expect(adjudicate(input(v1, 'smart', [line('pharmacy', 50000)], { policy: at61 })).payable).toBe(45000)
    expect(adjudicate(input(v1, 'smart', [line('pharmacy', 50000)], { policy: at60 })).payable).toBe(50000)
  })

  it('senior cataract: 84500 → 30000 sub-limit → 24000 after co-pay (gold CLM013)', () => {
    const a = adjudicate(input(v1, 'senior', [line('cataract_package', 84500)], { diagnosis: { ...NONE, waitingGroup: 'cataract', cataractEyes: 1 } }))
    expect(a.payable).toBe(24000)
  })

  it('a rejected claim pays nothing and every line says why', () => {
    const a = adjudicate(input(v1, 'family', [line('pharmacy', 3000)], { policy: policy('family', { firstPolicyStartDate: '2026-11-10' }) }))
    expect(a.payable).toBe(0)
    expect(a.rejection?.clauseIds).toEqual(['3.1'])
    expect(a.lines.every(l => l.payable === 0 && l.clauseIds.includes('3.1'))).toBe(true)
  })

  it('is pure: same input, same output', () => {
    const inp = input(v1, 'senior', [line('room_rent', 14000, { days: 2 }), line('surgeon', 30000), line('non_payable', 300)])
    expect(adjudicate(inp)).toEqual(adjudicate(inp))
  })
})

describe('ageAt', () => {
  it('counts completed years', () => {
    expect(ageAt('1965-11-21', '2026-11-21')).toBe(61)
    expect(ageAt('1965-11-22', '2026-11-21')).toBe(60)
  })
})
