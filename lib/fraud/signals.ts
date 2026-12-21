// Fraud and quality signals. All deterministic, each with evidence an officer can check on the page;
// the LLM never raises a flag (its tamperSigns are shown as hints only).
import type { ClaimFields, FraudFlag, FraudSignal, PageRead, PolicyRecord, Source } from '@/lib/types'
import { ageAt } from '@/lib/rules/engine'
import { normDate, type Bill } from '@/lib/extract/merge'

export interface PriorBill {
  claimId: string; runId: string; hospital: string | null; billNumber: string | null; patient: string | null
  admissionDate: string | null; total: number | null; pageShas: string[] // shas of bill pages only
}

export interface FraudInput {
  claimId: string; fields: ClaimFields; reads: PageRead[]; bills: Bill[]
  policy: PolicyRecord | null; priors: PriorBill[]; today: string
}

// Tuned against the gold set (Task 10): only CLM008 and CLM016 flag among the 20 gold claims.
export const THRESHOLDS = { name: 0.8, ageYears: 1, totalRupees: 1, billBeforeAdmissionDays: 3, billAfterDischargeDays: 30 }

const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'smt', 'shri', 'sri', 'dr', 'master', 'kumari', 'km', 'late'])
const tokens = (s: string) => s.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(t => t && !HONORIFICS.has(t))

// At most one inserted, deleted or changed letter.
function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0, j = 0, edits = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue }
    if (++edits > 1) return false
    if (a.length > b.length) i++
    else if (b.length > a.length) j++
    else { i++; j++ }
  }
  return edits + (a.length - i) + (b.length - j) <= 1
}

// Share of the shorter name's tokens found in the longer one. An initial matches a token with that first letter,
// and a long token (5+ letters) may differ by one letter: "Praksh" is a typo, not a different person.
export function nameMatch(a: string, b: string): number {
  const [x, y] = [tokens(a), tokens(b)].sort((p, q) => p.length - q.length)
  if (!x.length) return 0
  const pool = [...y]
  let hit = 0
  for (const t of x) {
    const i = pool.findIndex(u => u === t || (t.length === 1 && u.startsWith(t)) || (u.length === 1 && t.startsWith(u))
      || (t.length >= 5 && u.length >= 5 && oneEditApart(t, u)))
    if (i >= 0) { hit++; pool.splice(i, 1) }
  }
  return hit / x.length
}

const norm = (s: string | null) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
const pageSource = (p: PageRead): Source => ({ fileId: p.fileId, page: p.page, box: null, quote: '' })

export function fraudSignals(inp: FraudInput): FraudSignal[] {
  const out = new Map<FraudFlag, FraudSignal>()
  const raise = (flag: FraudFlag, evidence: string, sources: (Source | null | undefined)[]) => {
    const s = sources.filter((x): x is Source => !!x)
    const prev = out.get(flag)
    if (prev) { prev.evidence += `; ${evidence}`; prev.sources.push(...s) }
    else out.set(flag, { flag, evidence, sources: s })
  }
  const { fields: f, policy } = inp
  const adm = f.admission_date.value, dis = f.discharge_date.value

  // duplicate_bill: this bill already appeared in another claim.
  const billPages = inp.reads.filter(p => p.pageType === 'bill')
  const shas = new Set(billPages.map(p => p.pageSha))
  for (const prior of inp.priors) {
    if (prior.claimId === inp.claimId) continue
    // A bill number alone is weak ("1001" exists at many hospitals): it needs the same hospital, or the same patient or amount.
    const sameNumber = !!f.bill_number.value && norm(prior.billNumber) === norm(f.bill_number.value)
      && ((!!prior.hospital && !!f.hospital.value && norm(prior.hospital) === norm(f.hospital.value))
        || (!!prior.patient && !!f.patient_name.value && nameMatch(prior.patient, f.patient_name.value) >= THRESHOLDS.name)
        || (prior.total !== null && prior.total === f.total_billed.value))
    const sameStay = !!adm && prior.admissionDate === adm && prior.total !== null && prior.total === f.total_billed.value
      && !!prior.patient && !!f.patient_name.value && nameMatch(prior.patient, f.patient_name.value) >= THRESHOLDS.name
    const samePage = prior.pageShas.some(s => shas.has(s))
    if (sameNumber || sameStay || samePage) {
      const why = sameNumber ? `bill ${f.bill_number.value}` : samePage ? 'an identical bill page' : `the same patient, admission date and total`
      raise('duplicate_bill', `${why} was already claimed in ${prior.claimId}`, [f.bill_number.source ?? f.total_billed.source])
      break
    }
  }

  // impossible_dates: the stay can't have happened as documented.
  if (adm && dis && dis < adm) raise('impossible_dates', `Discharge date ${dis} is before admission date ${adm}`, [f.discharge_date.source, f.admission_date.source])
  for (const [label, d, src] of [['Admission', adm, f.admission_date.source], ['Discharge', dis, f.discharge_date.source]] as const) {
    if (d && d > inp.today) raise('impossible_dates', `${label} date ${d} is in the future`, [src])
  }
  if (adm && policy && adm < policy.firstPolicyStartDate) raise('impossible_dates', `Admission ${adm} is before the policy started (${policy.firstPolicyStartDate})`, [f.admission_date.source])
  if (adm && dis && dis >= adm) {
    for (const p of billPages) {
      const bd = normDate(p.billDate.value)
      if (bd && (days(bd, adm) > THRESHOLDS.billBeforeAdmissionDays || days(dis, bd) > THRESHOLDS.billAfterDischargeDays)) {
        raise('impossible_dates', `Bill dated ${bd} is outside the stay ${adm} to ${dis}`, [p.billDate.source])
      }
    }
  }

  // total_mismatch: a bill's printed total is not what its lines add up to.
  for (const b of inp.bills) {
    if (b.printedTotal !== null && b.lineSum > 0 && Math.abs(b.printedTotal - b.lineSum) > THRESHOLDS.totalRupees) {
      raise('total_mismatch', `Bill ${b.billKey} prints a total of INR ${b.printedTotal} but its lines add up to INR ${b.lineSum}`, b.sources)
    }
  }

  // name_age_mismatch: documents disagree about who the patient is. Handwritten pages are too noisy to accuse anyone.
  const typed = inp.reads.filter(p => !p.handwritten)
  const named = typed.filter(p => p.patientName.value)
  const family = policy?.plan === 'family' // a floater covers dependants, so the core member need not be the patient
  for (const p of named.slice(1)) {
    if (nameMatch(named[0].patientName.value!, p.patientName.value!) < THRESHOLDS.name) {
      raise('name_age_mismatch', `Patient is "${named[0].patientName.value}" on one document and "${p.patientName.value}" on another`, [named[0].patientName.source, p.patientName.source])
    }
  }
  if (policy && !family && named.length && nameMatch(named[0].patientName.value!, policy.memberName) < THRESHOLDS.name) {
    raise('name_age_mismatch', `Documents name "${named[0].patientName.value}" but the policy member is "${policy.memberName}"`, [named[0].patientName.source])
  }
  const aged = typed.filter(p => p.age.value !== null)
  for (const p of aged.slice(1)) {
    if (Math.abs(Number(aged[0].age.value) - Number(p.age.value)) > THRESHOLDS.ageYears) {
      raise('name_age_mismatch', `Age is ${aged[0].age.value} on one document and ${p.age.value} on another`, [aged[0].age.source, p.age.source])
    }
  }
  if (policy && !family && adm && aged.length) {
    const coreAge = ageAt(policy.dateOfBirth, adm)
    const off = aged.find(p => Math.abs(Number(p.age.value) - coreAge) > THRESHOLDS.ageYears)
    if (off) raise('name_age_mismatch', `Age ${off.age.value} on the documents, but the member is ${coreAge} by the policy's date of birth`, [off.age.source ?? pageSource(off)])
  }

  return [...out.values()]
}
