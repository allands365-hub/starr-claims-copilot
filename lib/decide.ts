// The claim decision. Deterministic, ordered, and kept away from the LLM: a decision is a consequence of
// the computed amounts, the fraud signals and what is missing, never a model's opinion.
import type { Adjudication, Decision, FraudSignal } from '@/lib/types'
import type { RulesConfig } from '@/lib/rules/config'

// Named rules for when a claim with deductions still counts as "approve"; the rules config picks one.
const onlyNonPayables = (a: Adjudication) =>
  a.adjustments.length === 0 && a.lines.every(l => l.payable >= Math.round(l.billed) || (l.clauseIds.length > 0 && l.clauseIds.every(id => id === '5.1')))

export const APPROVE_PREDICATES: Record<string, (a: Adjudication, cfg: RulesConfig) => boolean> = {
  // Paid in full apart from items the policy never pays for (5.1). Caps, sub-limits and co-pay make it partial.
  payable_equals_billed_minus_non_payables: a => onlyNonPayables(a),
  // As above, but only while the 5.1 items are a small share of the bill (threshold in the rules config).
  non_payables_within_pct: (a, cfg) =>
    onlyNonPayables(a) && (a.totalBilled - a.payable) <= (a.totalBilled * (cfg.decision.approveMaxNonPayablePct ?? 0)) / 100,
  paid_in_full: a => a.payable >= a.totalBilled,
}

const MISSING_TEXT: Record<string, string> = {
  bill: 'No hospital bill could be read', dates: 'Admission or discharge date missing', policy: 'Policy not found in core',
  hindi_page: 'A Hindi page could not be read yet', unreadable: 'Some pages could not be read',
  network: "Whether the hospital is in Starr's network is not known yet",
}

export function decide(a: { adjudication: Adjudication | null; fraud: FraudSignal[]; missing: string[]; cfg: RulesConfig }):
  { decision: Decision; reasons: string[] } {
  if (a.missing.length) return { decision: 'query', reasons: a.missing.map(m => MISSING_TEXT[m] ?? `Missing: ${m}`) }
  if (a.fraud.length) return { decision: 'query', reasons: a.fraud.map(f => `${f.evidence} (clause 7.4)`) }
  const adj = a.adjudication
  if (!adj) return { decision: 'query', reasons: ['Could not adjudicate'] }
  if (adj.rejection) return { decision: 'reject', reasons: [adj.rejection.reason] }
  if (adj.payable <= 0) return { decision: 'reject', reasons: ['Nothing in the bill is payable under the policy'] }
  const approve = APPROVE_PREDICATES[a.cfg.decision.approveWhen]
  if (!approve) throw new Error(`Unknown approve rule ${a.cfg.decision.approveWhen}`)
  // M7: the decision reason names the claim type.
  const type = adj.claimType === 'daycare' ? ['Day-care claim.'] : []
  if (approve(adj, a.cfg)) return { decision: 'approve', reasons: [...type, 'Payable as per policy'] }
  return { decision: 'partial', reasons: [...type, ...new Set([...adj.lines.filter(l => l.payable < l.billed).map(l => l.reason), ...adj.adjustments.map(x => x.reason)])] }
}
