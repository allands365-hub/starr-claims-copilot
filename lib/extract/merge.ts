// Combines page-level reads into one set of claim fields. Deterministic: picks each field from the most
// authoritative page type, normalises it, and keeps the source page so the workbench can highlight it.
import type { CategorisedLine, ClaimFields, Field, LineItem, PageRead, PageType, Source } from '@/lib/types'

export interface Bill { billKey: string; printedTotal: number | null; lineSum: number; sources: Source[] }
export interface Room { icu: boolean | null; ratePerDay: number | null; days: number | null; source: Source | null }
export interface Merged { fields: ClaimFields; billLines: LineItem[]; bills: Bill[]; duplicatePages: string[]; room: Room; dayCareNoted: boolean }

export const isIcu = (roomType: string) => /\b(m|s|n|p|c)?icc?u\b|intensive care|\bhdu\b|high dependency|critical care/i.test(roomType)

// The bill's line usually just says "Room rent"; the header says which room ("ICU @ Rs 5,400/day x 2"),
// and that decides which cap in clause 4.1 applies.
export function applyRoomInfo(lines: CategorisedLine[], room: Room): CategorisedLine[] {
  if (room.icu === null) return lines
  return lines.map(l => {
    if (l.category !== 'room_rent' && l.category !== 'icu_room_rent') return l
    return { ...l, category: room.icu ? 'icu_room_rent' : l.category, days: l.days ?? l.qty ?? room.days }
  })
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

// Hindi documents often print digits in Devanagari (०१/१२/२०२६): map them to ASCII before parsing.
const asciiDigits = (s: string) => s.replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x0966))

export function normDate(s: string | null): string | null {
  if (!s) return null
  const t = asciiDigits(s).trim().toLowerCase()
  const iso = (y: number, m: number, d: number) => {
    if (y < 100) y += 2000
    const dt = new Date(Date.UTC(y, m - 1, d))
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : null
  }
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return iso(+m[1], +m[2], +m[3])
  m = t.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})$/) // Indian documents: day first
  if (m) return iso(+m[3], +m[2], +m[1])
  m = t.match(/^(\d{1,2})[\s\-/.]*([a-z]{3})[a-z]*[\s\-/.,]*(\d{2,4})$/)
  if (m && MONTHS.includes(m[2])) return iso(+m[3], MONTHS.indexOf(m[2]) + 1, +m[1])
  return null
}

export function normAmount(s: string | number | null): number | null {
  if (s === null || s === undefined) return null
  if (typeof s === 'number') return Math.round(s)
  const m = asciiDigits(s).replace(/rs\.?|inr|₹|\/-|,|\s/gi, '').match(/-?\d+(\.\d+)?/)
  return m ? Math.round(Number(m[0])) : null
}

// "Dengue fever (A90)" → "Dengue fever": the gold set and the officer want the condition, not the ICD code.
export function cleanDiagnosis(s: string): string {
  return s.replace(/\s*[(\[][A-Z]\d{2}(\.\d+)?[)\]]\s*$/, '').replace(/\s*[-–:]\s*[A-Z]\d{2}(\.\d+)?\s*$/, '').trim()
}

const ref = (p: PageRead) => `${p.fileId}#${p.page}`

function pick<T, U = T>(pages: PageRead[], order: PageType[], get: (p: PageRead) => Field<T>, norm?: (v: T) => U | null): Field<U> {
  const ranked = [...order.flatMap(t => pages.filter(p => p.pageType === t)), ...pages.filter(p => !order.includes(p.pageType))]
  for (const p of ranked) {
    const f = get(p)
    if (f.value === null) continue
    const v = norm ? norm(f.value) : (f.value as unknown as U)
    if (v !== null && v !== '') return { value: v, source: f.source }
  }
  return { value: null, source: null }
}

export function mergeClaim(reads: PageRead[]): Merged {
  // Drop duplicate pages: identical scans, or a second copy of the same bill page (same number and amounts).
  const seenSha = new Set<string>(), seenBill = new Set<string>(), duplicatePages: string[] = []
  const pages = reads.filter(p => {
    const billSig = p.pageType === 'bill' && p.billNumber.value && p.lineItems.length
      ? `${p.billNumber.value}|${p.printedTotal.value}|${p.lineItems.map(l => l.amount).sort((a, b) => a - b).join(',')}`
      : null
    if (seenSha.has(p.pageSha) || (billSig && seenBill.has(billSig))) { duplicatePages.push(ref(p)); return false }
    seenSha.add(p.pageSha)
    if (billSig) seenBill.add(billSig)
    return true
  })

  const billPages = pages.filter(p => p.pageType === 'bill')
  const billLines = billPages.flatMap(p => p.lineItems)
  const byKey = new Map<string, Bill>()
  for (const p of billPages) {
    const key = p.lineItems[0]?.billKey ?? p.billNumber.value ?? ref(p)
    const b = byKey.get(key) ?? { billKey: key, printedTotal: null, lineSum: 0, sources: [] }
    b.lineSum += p.lineItems.reduce((s, l) => s + l.amount, 0)
    if (p.printedTotal.value !== null) b.printedTotal = normAmount(p.printedTotal.value)
    b.sources.push(p.printedTotal.source ?? p.lineItems[0]?.source ?? { fileId: p.fileId, page: p.page, box: null, quote: '' })
    byKey.set(key, b)
  }
  const bills = [...byKey.values()]

  // Total billed is what the lines add up to; the printed total only feeds the total_mismatch check.
  const lineTotal = Math.round(bills.reduce((s, b) => s + (b.lineSum || b.printedTotal || 0), 0))
  const totalSource = bills[0]?.sources[0] ?? null

  const fields: ClaimFields = {
    patient_name: pick(pages, ['discharge', 'bill', 'id'], p => p.patientName, v => v.trim()),
    admission_date: pick(pages, ['discharge', 'bill'], p => p.admissionDate, normDate),
    discharge_date: pick(pages, ['discharge', 'bill'], p => p.dischargeDate, normDate),
    diagnosis: pick(pages, ['discharge', 'bill', 'prescription'], p => p.diagnosis, cleanDiagnosis),
    total_billed: bills.length ? { value: lineTotal, source: totalSource } : { value: null, source: null },
    age: pick(pages, ['id', 'discharge', 'bill'], p => p.age, v => normAmount(v)),
    hospital: pick(pages, ['bill', 'discharge'], p => p.hospital, v => v.trim()),
    bill_number: pick(pages, ['bill'], p => p.billNumber, v => v.trim()),
  }
  const roomType = pick(pages, ['bill', 'discharge'], p => p.roomType, v => v.trim())
  const room: Room = {
    icu: roomType.value === null ? null : isIcu(roomType.value),
    ratePerDay: pick(pages, ['bill', 'discharge'], p => p.roomRate, v => normAmount(v)).value,
    days: pick(pages, ['bill', 'discharge'], p => p.roomDays, v => normAmount(v)).value,
    source: roomType.source,
  }
  // M7: the discharge summary (or, failing that, the bill) calling it day care.
  const dayCareNoted = pages.some(p => (p.pageType === 'discharge' || p.pageType === 'bill') && p.dayCare === true)
  return { fields, billLines, bills, duplicatePages, room, dayCareNoted }
}
