// Deterministic adjudication: turns categorised bill lines + core policy data into a payable amount,
// with a reason and clause citation on every line. Pure: no I/O, no clock, no LLM.
import { PROPORTIONAL, type Adjudication, type Adjustment, type CategorisedLine, type DiagnosisMap,
  type LineResult, type PolicyRecord } from '@/lib/types'
import type { Limit, RulesConfig } from './config'

export interface AdjudicateInput {
  cfg: RulesConfig; policy: PolicyRecord; lines: CategorisedLine[]; diagnosis: DiagnosisMap
  admissionDate: string; dischargeDate: string; claimType: string; network: boolean
}

const inr = (n: number) => `INR ${Math.round(n).toLocaleString('en-IN')}`
const round2 = (n: number) => Math.round(n * 100) / 100
// Bills are settled per line in whole rupees (matches the gold set: 1777.78 is paid as 1778).
const rupees = (n: number) => Math.round(n)

export function ageAt(dob: string, date: string): number {
  const [by, bm, bd] = dob.split('-').map(Number)
  const [y, m, d] = date.split('-').map(Number)
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0)
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
}

function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1 + months, d))
  return t.toISOString().slice(0, 10)
}

// M7: day-care when the rules version knows the type and the discharge summary says so or the stay is same-day.
export function claimTypeOf(cfg: RulesConfig, admissionDate: string, dischargeDate: string, dayCareNoted: boolean): 'inpatient' | 'daycare' {
  if (!cfg.claimTypes.includes('daycare')) return 'inpatient'
  return dayCareNoted || admissionDate === dischargeDate ? 'daycare' : 'inpatient'
}

function capPerDay(limit: Limit, sumInsured: number): number {
  return limit.fixed ?? ((limit.pctSumInsured ?? 0) * sumInsured) / 100
}

export function adjudicate(inp: AdjudicateInput): Adjudication {
  const { cfg, policy, lines, diagnosis, admissionDate, dischargeDate } = inp
  const plan = cfg.plans[policy.plan]
  const totalBilled = lines.reduce((s, l) => s + l.amount, 0)
  const base = { rulesVersion: cfg.version, totalBilled, claimType: inp.claimType }
  const dayCareNoCap = inp.claimType === 'daycare' && !!cfg.dayCare?.noRoomRentLimits

  // 1. Waiting periods (3.1, 3.2): the whole claim is not payable.
  const sinceStart = daysBetween(policy.firstPolicyStartDate, admissionDate)
  let rejection: Adjudication['rejection'] = null
  if (sinceStart < cfg.waitingPeriods.initialDays && !diagnosis.accident) {
    rejection = { reason: `Admitted ${sinceStart} days after the first policy start date (${policy.firstPolicyStartDate}); illnesses within the first ${cfg.waitingPeriods.initialDays} days are not payable.`, clauseIds: ['3.1'] }
  } else if (cfg.waitingPeriods.specificGroups.includes(diagnosis.waitingGroup)
    && admissionDate < addMonths(policy.firstPolicyStartDate, cfg.waitingPeriods.specificMonths)) {
    rejection = { reason: `Treatment for ${diagnosis.waitingGroup.replace('_', ' ')} is payable only after ${cfg.waitingPeriods.specificMonths} months of cover from ${policy.firstPolicyStartDate}.`, clauseIds: ['3.2'] }
  }
  if (rejection) {
    const out: LineResult[] = lines.map(l => ({ lineId: l.id, category: l.category, billed: l.amount, payable: 0, reason: rejection!.reason, clauseIds: rejection!.clauseIds }))
    return { ...base, lines: out, adjustments: [], payable: 0, rejection }
  }

  // 2. Room rent cap (4.1), and the proportion it sets for 4.2.
  const stay = Math.max(1, daysBetween(admissionDate, dischargeDate))
  let rentCharged = 0, rentAllowed = 0
  const rentPaid = new Map<string, { paid: number; reason: string; clauseIds: string[] }>()
  for (const l of lines) {
    if (l.category !== 'room_rent' && l.category !== 'icu_room_rent') continue
    if (dayCareNoCap) {
      // M7: there is no room stay on a day-care claim, so neither the cap nor the 4.2 proportion applies.
      rentPaid.set(l.id, { paid: l.amount, reason: 'Day-care claim: room-rent limits do not apply.', clauseIds: [cfg.dayCare!.clauseId] })
      continue
    }
    const icu = l.category === 'icu_room_rent'
    const days = Math.max(1, l.days || l.qty || stay) // 0 or missing falls back to the length of stay
    const limit = icu ? plan.roomRent.icu : plan.roomRent.normal
    const cap = capPerDay(limit, policy.sumInsured)
    // Show how a percentage cap was worked out, so the number can be checked against the clause.
    const capText = limit.fixed !== undefined ? `${inr(cap)}/day` : `${inr(cap)}/day (${limit.pctSumInsured}% of the sum insured of ${inr(policy.sumInsured)})`
    const perDay = l.amount / days
    const paid = Math.min(l.amount, cap * days)
    rentCharged += l.amount
    rentAllowed += paid
    rentPaid.set(l.id, paid < l.amount
      ? { paid, reason: `${icu ? 'ICU' : 'Room'} rent ${inr(perDay)}/day for ${days} day(s) exceeds the limit of ${capText}; paid at the limit.`, clauseIds: ['4.1'] }
      : { paid, reason: `${icu ? 'ICU' : 'Room'} rent ${inr(perDay)}/day is within the limit of ${capText}.`, clauseIds: [] })
  }
  const proportion = rentCharged > 0 ? rentAllowed / rentCharged : 1

  // 3. Per-line payable: non-payables (5.1), room rent, proportionate deduction (4.2), everything else in full.
  const out: LineResult[] = lines.map(l => {
    const r = { lineId: l.id, category: l.category, billed: l.amount }
    if (l.category === 'non_payable') return { ...r, payable: 0, reason: `"${l.description}" is listed as non-payable.`, clauseIds: ['5.1'] }
    const rent = rentPaid.get(l.id)
    if (rent) return { ...r, payable: rupees(rent.paid), reason: rent.reason, clauseIds: rent.clauseIds }
    if (proportion < 1 && PROPORTIONAL.includes(l.category)) {
      return { ...r, payable: rupees(l.amount * proportion), reason: `Reduced to ${(proportion * 100).toFixed(2)}% in proportion to the room rent allowed.`, clauseIds: ['4.1', '4.2'] }
    }
    return { ...r, payable: l.amount, reason: proportion < 1 ? `${l.category.replace('_', ' ')} is not reduced by the room-rent proportion.` : 'Payable in full.', clauseIds: proportion < 1 ? ['4.2'] : [] }
  })

  let running = out.reduce((s, l) => s + l.payable, 0)
  const adjustments: Adjustment[] = []

  // 4. Cataract sub-limit (4.3), after the line deductions.
  if (diagnosis.waitingGroup === 'cataract') {
    const limit = Math.max(1, diagnosis.cataractEyes) * plan.cataractPerEye
    if (running > limit) {
      adjustments.push({ kind: 'sub_limit', amount: round2(running - limit), reason: `Cataract surgery is paid up to ${inr(plan.cataractPerEye)} per eye (${Math.max(1, diagnosis.cataractEyes)} eye).`, clauseIds: ['4.3'] })
      running = limit
    }
  }

  // 5. Co-pay (6.1), after all other deductions and sub-limits.
  const age = ageAt(policy.dateOfBirth, admissionDate)
  // Every matching rule applies and their rates add up, capped per plan (M7: age + non-network, at most 30%).
  const matched = plan.coPay.filter(c =>
    (c.when.minAge === undefined || age >= c.when.minAge)
    && (c.when.claimType === undefined || c.when.claimType === inp.claimType)
    && (c.when.network === undefined || c.when.network === inp.network))
  const summed = matched.reduce((t, c) => t + c.rate, 0)
  const rate = Math.min(summed, plan.coPayCap ?? 1)
  if (matched.length && running > 0) {
    const amount = round2(running * rate)
    const parts = matched.map(c => `${Math.round(c.rate * 100)}%${c.when.minAge !== undefined ? ` (insured aged ${age} at admission)` : c.when.network === false ? ' (non-network hospital)' : ''}`)
    const capped = rate < summed ? `, ${Math.round(summed * 100)}% capped at ${Math.round(rate * 100)}%` : ''
    adjustments.push({ kind: 'co_pay', amount, reason: `Co-payment of ${parts.join(' + ')}${capped}.`, clauseIds: [...new Set(matched.map(c => c.clauseId))] })
    running -= amount
  }

  // 6. Sum insured ceiling (1.3).
  if (running > policy.sumInsured) {
    adjustments.push({ kind: 'ceiling', amount: round2(running - policy.sumInsured), reason: `Capped at the sum insured of ${inr(policy.sumInsured)}.`, clauseIds: ['1.3'] })
    running = policy.sumInsured
  }

  // 7. Whole rupees (lines are already whole; this settles co-pay fractions).
  return { ...base, lines: out, adjustments, payable: Math.round(running), rejection: null }
}
