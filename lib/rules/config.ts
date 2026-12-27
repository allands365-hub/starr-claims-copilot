// Versioned policy rules. Every number the engine uses comes from here, never from code or the LLM.
// A scope change (new claim type, new co-pay rule) is a new vN.json plus one import line below.
import type { Category, Plan } from '@/lib/types'
import v1 from './v1.json'
import v2 from './v2.json'

export interface Limit { fixed?: number; pctSumInsured?: number }
export interface CoPayRule { when: { minAge?: number; claimType?: string; network?: boolean }; rate: number; clauseId: string }

export interface PlanRules {
  roomRent: { normal: Limit; icu: Limit }
  cataractPerEye: number
  coPay: CoPayRule[] // every matching rule applies; their rates add up
  coPayCap?: number // most the co-pay rates may add up to (v2: 0.30)
  clauses: Record<string, string> // clause id -> verbatim policy text
}

export interface RulesConfig {
  version: string
  effectiveFrom: string // ISO date; claims ADMITTED on or after it use this version (M7: versions by admission date)
  description: string
  claimTypes: string[]
  waitingPeriods: { initialDays: number; specificMonths: number; specificGroups: string[] }
  nonPayableKeywords: string[]
  categoryKeywords: Record<Category, string[]>
  // approveWhen names a rule in lib/decide.ts; approveMaxNonPayablePct is its threshold (share of the bill).
  decision: { approveWhen: string; approveMaxNonPayablePct?: number; note?: string }
  dayCare?: { noRoomRentLimits: boolean; clauseId: string; procedures: string[] }
  plans: Record<Plan, PlanRules>
}

const VERSIONS: RulesConfig[] = [v1 as RulesConfig, v2 as RulesConfig].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))

export function allRules(): RulesConfig[] {
  return VERSIONS
}

export function loadRules(version: string): RulesConfig {
  const cfg = VERSIONS.find(v => v.version === version)
  if (!cfg) throw new Error(`Unknown rules version ${version}`)
  return cfg
}

// The version in effect on the claim's admission date (M7). A claim admitted before a change keeps the old rules.
export function rulesFor(admissionDate: string): RulesConfig {
  const day = admissionDate.slice(0, 10)
  const inEffect = VERSIONS.filter(v => v.effectiveFrom <= day)
  if (!inEffect.length) throw new Error(`No rules in effect on ${day}`)
  return inEffect[inEffect.length - 1]
}

export function clauseText(cfg: RulesConfig, plan: Plan, clauseId: string): string {
  const text = cfg.plans[plan].clauses[clauseId]
  if (!text) throw new Error(`Clause ${clauseId} not found for ${plan} in ${cfg.version}`)
  return text
}
