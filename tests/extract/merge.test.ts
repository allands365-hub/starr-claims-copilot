import { describe, it, expect } from 'vitest'
import { mergeClaim, normDate, normAmount, cleanDiagnosis, applyRoomInfo, isIcu } from '@/lib/extract/merge'
import type { ClaimFields, Field, LineItem, PageRead, PageType } from '@/lib/types'

const NULL: Field<never> = { value: null, source: null }
const src = (fileId: string) => ({ fileId, page: 1, box: null, quote: 'q' })
const fv = <T>(value: T, fileId: string): Field<T> => ({ value, source: src(fileId) })

let seq = 0
function pageOf(pageType: PageType, over: Partial<PageRead> = {}): PageRead {
  const fileId = over.fileId ?? `f${++seq}`
  return {
    fileId, page: 1, pageSha: `sha-${fileId}`, pageType, subtype: null, language: 'en', handwritten: false,
    patientName: NULL, age: NULL, gender: NULL, admissionDate: NULL, dischargeDate: NULL, diagnosis: NULL,
    hospital: NULL, billNumber: NULL, billDate: NULL, printedTotal: NULL, roomType: NULL, roomRate: NULL, roomDays: NULL, lineItems: [], tamperSigns: [], ...over,
  }
}

function lines(fileId: string, billKey: string, amounts: number[]): LineItem[] {
  return amounts.map((amount, i) => ({ id: `${fileId}#1#${i}`, description: `item ${i}`, amount, qty: null, rate: null, billKey, source: src(fileId) }))
}

// Which PageRead field and page type supply each ClaimFields key, and a sample value.
const SUPPLY: Record<keyof ClaimFields, { page: PageType; set: (f: string) => Partial<PageRead>; value: unknown }> = {
  patient_name: { page: 'discharge', set: f => ({ patientName: fv('Geeta Menon', f) }), value: 'Geeta Menon' },
  admission_date: { page: 'discharge', set: f => ({ admissionDate: fv('21/11/2026', f) }), value: '2026-11-21' },
  discharge_date: { page: 'discharge', set: f => ({ dischargeDate: fv('27-Nov-2026', f) }), value: '2026-11-27' },
  diagnosis: { page: 'discharge', set: f => ({ diagnosis: fv('Dengue fever (A90)', f) }), value: 'Dengue fever' },
  total_billed: { page: 'bill', set: f => ({ billNumber: fv('B1', f), lineItems: lines(f, 'B1', [100, 200]) }), value: 300 },
  age: { page: 'id', set: f => ({ age: fv(52, f) }), value: 52 },
  hospital: { page: 'bill', set: f => ({ hospital: fv('Apollo', f) }), value: 'Apollo' },
  bill_number: { page: 'bill', set: f => ({ billNumber: fv('APO/1', f) }), value: 'APO/1' },
}

describe('mergeClaim: every claim field', () => {
  for (const key of Object.keys(SUPPLY) as (keyof ClaimFields)[]) {
    it(`${key} is filled, with its source page, when one page prints it`, () => {
      const s = SUPPLY[key]
      const page = pageOf(s.page, s.set('only'))
      const { fields } = mergeClaim([page, pageOf('prescription')])
      expect(fields[key].value).toEqual(s.value)
      expect(fields[key].source?.fileId).toBe('only')
    })
    it(`${key} is null with no source when no page prints it`, () => {
      const { fields } = mergeClaim([pageOf('prescription'), pageOf('other')])
      expect(fields[key]).toEqual({ value: null, source: null })
    })
  }
})

describe('mergeClaim: priorities and totals', () => {
  it('prefers the discharge summary for dates and the ID card for age', () => {
    const bill = pageOf('bill', { admissionDate: fv('2026-11-20', 'bill'), age: fv(50, 'bill') })
    const dis = pageOf('discharge', { admissionDate: fv('2026-11-21', 'dis'), age: fv(51, 'dis') })
    const id = pageOf('id', { age: fv(52, 'id') })
    const { fields } = mergeClaim([bill, dis, id])
    expect(fields.admission_date.value).toBe('2026-11-21')
    expect(fields.age.value).toBe(52)
  })

  it('total_billed is the sum of the bill lines, not the printed total (gold CLM008)', () => {
    const bill = pageOf('bill', { billNumber: fv('B1', 'b'), printedTotal: fv(97250, 'b'), lineItems: lines('b', 'B1', [35000, 22250]) })
    const r = mergeClaim([bill])
    expect(r.fields.total_billed.value).toBe(57250)
    expect(r.bills).toEqual([expect.objectContaining({ billKey: 'B1', printedTotal: 97250, lineSum: 57250 })])
  })

  it('a duplicated bill page is counted once', () => {
    const a = pageOf('bill', { fileId: 'a', pageSha: 'same', billNumber: fv('B1', 'a'), printedTotal: fv(300, 'a'), lineItems: lines('a', 'B1', [100, 200]) })
    const b = pageOf('bill', { fileId: 'b', pageSha: 'same', billNumber: fv('B1', 'b'), printedTotal: fv(300, 'b'), lineItems: lines('b', 'B1', [100, 200]) })
    const r = mergeClaim([a, b])
    expect(r.fields.total_billed.value).toBe(300)
    expect(r.billLines).toHaveLength(2)
    expect(r.duplicatePages).toEqual(['b#1'])
  })

  it('a re-photographed copy of the same bill (same number and amounts) is counted once', () => {
    const scan = pageOf('bill', { fileId: 'scan', billNumber: fv('B1', 'scan'), printedTotal: fv(300, 'scan'), lineItems: lines('scan', 'B1', [100, 200]) })
    const photo = pageOf('bill', { fileId: 'photo', billNumber: fv('B1', 'photo'), printedTotal: fv(300, 'photo'), lineItems: lines('photo', 'B1', [200, 100]) })
    expect(mergeClaim([scan, photo]).duplicatePages).toEqual(['photo#1'])
  })

  it('a multi-page bill keeps the lines of every page', () => {
    const p1 = pageOf('bill', { fileId: 'p', page: 1, pageSha: 's1', billNumber: fv('B1', 'p'), lineItems: lines('p', 'B1', [100]) })
    const p2 = pageOf('bill', { fileId: 'p', page: 2, pageSha: 's2', billNumber: fv('B1', 'p'), printedTotal: fv(300, 'p'), lineItems: lines('p', 'B1', [200]) })
    const r = mergeClaim([p1, p2])
    expect(r.fields.total_billed.value).toBe(300)
    expect(r.duplicatePages).toEqual([])
  })
})

describe('normalisers', () => {
  it('dates', () => {
    expect(normDate('27/11/2026')).toBe('2026-11-27')
    expect(normDate('21-Nov-2026')).toBe('2026-11-21')
    expect(normDate('2026-11-21')).toBe('2026-11-21')
    expect(normDate('21 November 2026')).toBe('2026-11-21')
    expect(normDate('21.11.2026')).toBe('2026-11-21')
    expect(normDate('not a date')).toBeNull()
    expect(normDate(null)).toBeNull()
  })
  it('dates and amounts written in Devanagari digits (Hindi discharge summary in evals/hindi)', () => {
    expect(normDate('०१/१२/२०२६')).toBe('2026-12-01')
    expect(normAmount('२७,०००')).toBe(27000)
  })
  it('amounts', () => {
    expect(normAmount('₹ 51,950.00')).toBe(51950)
    expect(normAmount('Rs. 1,20,000/-')).toBe(120000)
    expect(normAmount(4800)).toBe(4800)
    expect(normAmount(null)).toBeNull()
  })
  it('diagnosis drops a trailing ICD code', () => {
    expect(cleanDiagnosis('Dengue fever (A90)')).toBe('Dengue fever')
    expect(cleanDiagnosis('Fracture of radius - S52.5')).toBe('Fracture of radius')
    expect(cleanDiagnosis('Pneumonia')).toBe('Pneumonia')
  })
})

describe('room information', () => {
  it('reads the room type, rate and days from the bill header (gold CLM002: "ICU @ Rs 5,400/day x 2")', () => {
    const bill = pageOf('bill', { roomType: fv('ICU', 'b'), roomRate: fv(5400, 'b'), roomDays: fv(2, 'b') })
    expect(mergeClaim([bill]).room).toEqual({ icu: true, ratePerDay: 5400, days: 2, source: expect.objectContaining({ fileId: 'b' }) })
  })
  it('unknown room type stays unknown', () => {
    expect(mergeClaim([pageOf('bill')]).room).toEqual({ icu: null, ratePerDay: null, days: null, source: null })
  })
  it('recognises ICU wording', () => {
    for (const s of ['ICU', 'Intensive Care Unit', 'ICCU', 'HDU', 'MICU']) expect(isIcu(s), s).toBe(true)
    for (const s of ['General ward', 'Private room', 'Semi-private', 'Deluxe']) expect(isIcu(s), s).toBe(false)
  })
  it('an ICU stay turns plain room rent lines into ICU rent and fills in the days', () => {
    const base = { qty: null, rate: null, billKey: 'B', source: { fileId: 'b', page: 1, box: null, quote: '' }, by: 'rule' as const, clauseIds: [], citation: '' }
    const lines = [
      { ...base, id: 'r', description: 'Room rent', amount: 10800, category: 'room_rent' as const, days: null },
      { ...base, id: 'p', description: 'Pharmacy', amount: 4500, category: 'pharmacy' as const, days: null },
    ]
    const out = applyRoomInfo(lines, { icu: true, ratePerDay: 5400, days: 2, source: null })
    expect(out.map(l => [l.category, l.days])).toEqual([['icu_room_rent', 2], ['pharmacy', null]])
    expect(applyRoomInfo(lines, { icu: null, ratePerDay: null, days: null, source: null })).toEqual(lines)
  })
})
