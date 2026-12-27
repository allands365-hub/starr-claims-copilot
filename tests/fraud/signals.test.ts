import { describe, it, expect } from 'vitest'
import { fraudSignals, nameMatch, type FraudInput, type PriorBill } from '@/lib/fraud/signals'
import { mergeClaim } from '@/lib/extract/merge'
import { FRAUD_FLAGS, type Field, type FraudFlag, type PageRead, type PageType, type PolicyRecord } from '@/lib/types'

const NULL: Field<never> = { value: null, source: null }
const fv = <T>(value: T, fileId: string): Field<T> => ({ value, source: { fileId, page: 1, box: null, quote: String(value) } })

function page(pageType: PageType, fileId: string, over: Partial<PageRead> = {}): PageRead {
  return {
    fileId, page: 1, pageSha: `sha-${fileId}`, pageType, subtype: null, language: 'en', handwritten: false,
    patientName: NULL, age: NULL, gender: NULL, admissionDate: NULL, dischargeDate: NULL, diagnosis: NULL,
    hospital: NULL, billNumber: NULL, billDate: NULL, printedTotal: NULL, roomType: NULL, roomRate: NULL, roomDays: NULL, lineItems: [], tamperSigns: [], ...over,
  }
}

const POLICY: PolicyRecord = {
  policyNumber: 'STH1', plan: 'smart', memberName: 'Geeta Menon', age: 52, gender: 'F',
  dateOfBirth: '1974-03-09', sumInsured: 500000, firstPolicyStartDate: '2024-01-20',
}

// A consistent claim: discharge summary, bill and ID card agree with each other and with the core.
function cleanReads(over: { bill?: Partial<PageRead>; dis?: Partial<PageRead>; id?: Partial<PageRead> } = {}): PageRead[] {
  return [
    page('discharge', 'dis', { patientName: fv('Geeta Menon', 'dis'), age: fv(52, 'dis'), admissionDate: fv('2026-11-21', 'dis'), dischargeDate: fv('2026-11-27', 'dis'), ...over.dis }),
    page('bill', 'bill', {
      patientName: fv('Mrs. Geeta Menon', 'bill'), hospital: fv('Apollo Hospitals', 'bill'), billNumber: fv('APO/1', 'bill'),
      billDate: fv('27/11/2026', 'bill'), printedTotal: fv(3000, 'bill'),
      lineItems: [1000, 2000].map((amount, i) => ({ id: `bill#1#${i}`, description: `x${i}`, amount, qty: null, rate: null, billKey: 'APO/1', source: { fileId: 'bill', page: 1, box: null, quote: '' } })),
      ...over.bill,
    }),
    page('id', 'id', { patientName: fv('GEETA MENON', 'id'), ...over.id }),
  ]
}

function input(reads: PageRead[], over: Partial<FraudInput> = {}): FraudInput {
  const m = mergeClaim(reads)
  return { claimId: 'CLM900', fields: m.fields, reads, bills: m.bills, policy: POLICY, priors: [], today: '2026-12-21', ...over }
}

const prior = (over: Partial<PriorBill> = {}): PriorBill => ({
  claimId: 'CLM100', runId: 'r', hospital: 'Apollo Hospitals', billNumber: 'APO/1', patient: 'Geeta Menon',
  admissionDate: '2026-11-21', total: 3000, pageShas: [], ...over,
})

const POSITIVE: Record<FraudFlag, () => FraudInput> = {
  duplicate_bill: () => input(cleanReads(), { priors: [prior()] }),
  impossible_dates: () => input(cleanReads({ dis: { dischargeDate: fv('2026-11-19', 'dis') }, bill: { billDate: fv('2026-11-19', 'bill') } })),
  total_mismatch: () => input(cleanReads({ bill: { printedTotal: fv(5000, 'bill') } })),
  name_age_mismatch: () => input(cleanReads({ id: { patientName: fv('Rakesh Sharma', 'id') } })),
}

describe('fraudSignals', () => {
  it('a consistent claim raises nothing', () => {
    expect(fraudSignals(input(cleanReads()))).toEqual([])
  })

  for (const flag of FRAUD_FLAGS) {
    it(`raises ${flag}, and only ${flag}, on its planted case`, () => {
      const signals = fraudSignals(POSITIVE[flag]())
      expect(signals.map(s => s.flag)).toEqual([flag])
      for (const s of signals) {
        expect(s.evidence.length).toBeGreaterThan(10)
        expect(s.sources.length).toBeGreaterThan(0)
      }
    })
  }

  it('a resubmission of the same claim id is not its own duplicate', () => {
    expect(fraudSignals(input(cleanReads(), { priors: [prior({ claimId: 'CLM900' })] }))).toEqual([])
  })

  it('catches a duplicate by identical page image even with a different bill number', () => {
    const reads = cleanReads()
    expect(fraudSignals(input(reads, { priors: [prior({ billNumber: 'OTHER', total: 1, pageShas: ['sha-bill'] })] })).map(s => s.flag)).toEqual(['duplicate_bill'])
  })

  it('flags an age that disagrees with the core date of birth', () => {
    expect(fraudSignals(input(cleanReads({ dis: { age: fv(38, 'dis') } }))).map(s => s.flag)).toEqual(['name_age_mismatch'])
  })

  it('flags a name that disagrees with the core member on an individual policy', () => {
    const reads = cleanReads({ dis: { patientName: fv('Rakesh Sharma', 'dis') }, bill: { patientName: fv('Rakesh Sharma', 'bill') }, id: { patientName: fv('Rakesh Sharma', 'id') } })
    expect(fraudSignals(input(reads)).map(s => s.flag)).toEqual(['name_age_mismatch'])
  })

  it('family floater: a dependant consistent across documents is not a mismatch', () => {
    const reads = cleanReads({ dis: { patientName: fv('Riya Menon', 'dis'), age: fv(15, 'dis') }, bill: { patientName: fv('Riya Menon', 'bill') }, id: { patientName: fv('Riya Menon', 'id') } })
    expect(fraudSignals(input(reads, { policy: { ...POLICY, plan: 'family' } }))).toEqual([])
  })

  it('family floater: documents that disagree with each other still flag', () => {
    const reads = cleanReads({ id: { patientName: fv('Rakesh Sharma', 'id') } })
    expect(fraudSignals(input(reads, { policy: { ...POLICY, plan: 'family' } })).map(s => s.flag)).toEqual(['name_age_mismatch'])
  })

  it('ignores names on handwritten pages (too noisy to accuse anyone)', () => {
    const reads = [...cleanReads(), page('prescription', 'rx', { handwritten: true, patientName: fv('Gita Mennon', 'rx') })]
    expect(fraudSignals(input(reads))).toEqual([])
  })

  it('a stay dated after today is not flagged: M7 claims are admitted from 1 Jan 2027 and may be tested before then', () => {
    const reads = cleanReads({ dis: { admissionDate: fv('2027-01-03', 'dis'), dischargeDate: fv('2027-01-05', 'dis') }, bill: { billDate: fv('2027-01-05', 'bill') } })
    expect(fraudSignals(input(reads))).toEqual([])
  })
})

describe('nameMatch', () => {
  it('ignores case, honorifics and middle names', () => {
    expect(nameMatch('Mrs. Geeta Menon', 'GEETA MENON')).toBeGreaterThanOrEqual(0.8)
    expect(nameMatch('Geeta R. Menon', 'Geeta Menon')).toBeGreaterThanOrEqual(0.8)
    expect(nameMatch('G. Menon', 'Geeta Menon')).toBeGreaterThanOrEqual(0.8)
  })
  it('tolerates a one-letter slip in a long name part (pack CLM047: "Praksh" vs "Prakash")', () => {
    expect(nameMatch('Praksh Agarwal', 'Prakash Agarwal')).toBeGreaterThanOrEqual(0.8)
    expect(nameMatch('Geeta Menon', 'Geetha Menon')).toBeGreaterThanOrEqual(0.8)
  })
  it('but not in short name parts, or two slips', () => {
    expect(nameMatch('Ravi Rao', 'Ravi Roy')).toBeLessThan(0.8)
    expect(nameMatch('Prakash Agarwal', 'Prakash Aggarwaal')).toBeLessThan(0.8)
  })
  it('separates different people', () => {
    expect(nameMatch('Geeta Sharma', 'Geeta Menon')).toBeLessThan(0.8)
    expect(nameMatch('Rakesh Sharma', 'Geeta Menon')).toBeLessThan(0.8)
  })
})
