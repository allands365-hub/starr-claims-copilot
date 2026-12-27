// Shared domain types. Vocabularies marked "brief" are fixed by the problem statement and the eval hook.

export const PAGE_TYPES = ['bill', 'discharge', 'prescription', 'id', 'other'] as const // brief
export const FRAUD_FLAGS = ['duplicate_bill', 'impossible_dates', 'total_mismatch', 'name_age_mismatch'] as const // brief
export const DECISIONS = ['approve', 'partial', 'reject', 'query'] as const // brief
export const CATEGORIES = ['room_rent', 'icu_room_rent', 'nursing', 'doctor_visit', 'surgeon', 'anaesthetist', 'ot',
  'pharmacy', 'implant', 'consumable', 'diagnostic', 'non_payable', 'cataract_package', 'other_payable'] as const
export const STEPS = ['fetch', 'read', 'policy', 'reason', 'adjudicate', 'fraud', 'finalize', 'push', 'reconcile'] as const

export type PageType = (typeof PAGE_TYPES)[number]
export type FraudFlag = (typeof FRAUD_FLAGS)[number]
export type Decision = (typeof DECISIONS)[number]
export type Category = (typeof CATEGORIES)[number]
export type Step = (typeof STEPS)[number]

// Clause 4.2: these are paid in the same proportion as the room-rent limit bears to the rent charged.
export const PROPORTIONAL: readonly Category[] = ['nursing', 'doctor_visit', 'surgeon', 'anaesthetist', 'ot']

export type Box = [number, number, number, number] // Gemini convention: [ymin, xmin, ymax, xmax], 0–1000
export interface Source { fileId: string; page: number; box: Box | null; quote: string }
export interface Field<T> { value: T | null; source: Source | null }

export interface LineItem {
  id: string; description: string; amount: number
  qty: number | null; rate: number | null // as printed, e.g. "3 days @ 8,000"
  billKey: string; source: Source
}

export interface PageRead {
  fileId: string; page: number; pageType: PageType; subtype: string | null
  language: string; handwritten: boolean
  patientName: Field<string>; age: Field<number>; gender: Field<string>
  admissionDate: Field<string>; dischargeDate: Field<string>; diagnosis: Field<string>
  hospital: Field<string>; billNumber: Field<string>; billDate: Field<string>; printedTotal: Field<number>
  roomType: Field<string>; roomRate: Field<number>; roomDays: Field<number> // bill header, e.g. "ICU @ Rs 5,400/day x 2"
  dayCare?: boolean | null // M7: the page describes the treatment as day care
  lineItems: LineItem[]; tamperSigns: string[]; pageSha: string
}

export interface ClaimFields {
  patient_name: Field<string>; admission_date: Field<string>; discharge_date: Field<string>
  diagnosis: Field<string>; total_billed: Field<number>; age: Field<number>
  hospital: Field<string>; bill_number: Field<string>
}

export type Plan = 'smart' | 'family' | 'senior'
export const PLANS: readonly Plan[] = ['smart', 'family', 'senior']

export interface PolicyRecord {
  policyNumber: string; plan: Plan; memberName: string; age: number; gender: string
  dateOfBirth: string; sumInsured: number; firstPolicyStartDate: string
}

export interface CategorisedLine extends LineItem {
  category: Category; days: number | null; by: 'rule' | 'llm'; clauseIds: string[]; citation: string
}

export interface DiagnosisMap {
  waitingGroup: 'cataract' | 'hernia' | 'knee' | 'hysterectomy' | 'kidney_stone' | 'none'
  accident: boolean; cataractEyes: number; clauseIds: string[]
}

export interface LineResult { lineId: string; category: Category; billed: number; payable: number; reason: string; clauseIds: string[] }
export interface Adjustment { kind: 'sub_limit' | 'co_pay' | 'ceiling'; amount: number; reason: string; clauseIds: string[] }
export interface Adjudication {
  rulesVersion: string; claimType?: string; lines: LineResult[]; adjustments: Adjustment[]; totalBilled: number
  payable: number; rejection: { reason: string; clauseIds: string[] } | null
}

export interface FraudSignal { flag: FraudFlag; evidence: string; sources: Source[] }

export type RunSource = 'eval' | 'internal_eval' | 'officer' | 'seed'
export type RunStatus = 'queued' | 'processing' | 'ready' | 'failed'

export interface EvalResult {
  decision: Decision; payable_amount: number
  claim_type: 'inpatient' | 'daycare' // M7
  fields: { patient_name: string | null; admission_date: string | null; discharge_date: string | null; diagnosis: string | null; total_billed: number | null }
  fraud_flags: FraudFlag[]
}

export interface RunRow {
  runId: string; claimId: string; source: RunSource; policyNumber: string; network: boolean | null; status: RunStatus
  progress: number; totalSteps: number; result: EvalResult | null; error: string | null; decisionVersion: number
  receivedAt: string; readyAt: string | null; decidedAt: string | null; pushedAt: string | null
}

export interface GoldClaim {
  claim_id: string; decision: Decision; payable_amount: number; reason: string; policy_clauses: string[]
  patient_name: string; admission_date: string; discharge_date: string; diagnosis: string; total_billed: number
  claim_type?: 'inpatient' | 'daycare' // M7 eval cases state it
}
