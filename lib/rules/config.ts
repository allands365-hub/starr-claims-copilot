// Versioned policy rules. Every number the engine uses comes from here, never from code or the LLM.
// A scope change (new claim type, new co-pay rule) is a new vN.json plus one import line below.
import type { Category, Plan } from '@/lib/types'
import v1 from './v1.json'

export interface Limit { fixed?: number; pctSumInsured?: number }
export interface CoPayRule { when: { minAge?: number; claimType?: string; network?: boolean }; rate: number; clauseId: string }

export interface PlanRules {
  roomRent: { normal: Limit; icu: Limit }
  cataractPerEye: number
  coPay: CoPayRule[]
  clauses: Record<string, string> // clause id -> verbatim policy text
}

export interface RulesConfig {
  version: string
  effectiveFrom: string // ISO date; claims received on or after it use this version
  description: string
  claimTypes: string[]
  waitingPeriods: { initialDays: number; specificMonths: number; specificGroups: string[] }
  nonPayableKeywords: string[]
  categoryKeywords: Record<Category, string[]>
  // approveWhen names a rule in lib/decide.ts; approveMaxNonPayablePct is its threshold (share of the bill).
  decision: { approveWhen: string; approveMaxNonPayablePct?: number; note?: string }
  plans: Record<Plan, PlanRules>
}

const VERSIONS: RulesConfig[] = [v1 as RulesConfig].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))

export function allRules(): RulesConfig[] {
  return VERSIONS
}

export function loadRules(version: string): RulesConfig {
  const cfg = VERSIONS.find(v => v.version === version)
  if (!cfg) throw new Error(`Unknown rules version ${version}`)
  return cfg
}

// Latest version in effect on the date the claim was received.
export function rulesFor(receivedAt: string): RulesConfig {
  const day = receivedAt.slice(0, 10)
  const inEffect = VERSIONS.filter(v => v.effectiveFrom <= day)
  if (!inEffect.length) throw new Error(`No rules in effect on ${day}`)
  return inEffect[inEffect.length - 1]
}

export function clauseText(cfg: RulesConfig, plan: Plan, clauseId: string): string {
  const text = cfg.plans[plan].clauses[clauseId]
  if (!text) throw new Error(`Clause ${clauseId} not found for ${plan} in ${cfg.version}`)
  return text
}
