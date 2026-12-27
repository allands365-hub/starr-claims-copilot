// Read models for the workbench screens.
import { db } from '@/lib/db'
import type { Adjudication, CategorisedLine, ClaimFields, DiagnosisMap, EvalResult, FraudSignal, PageRead, PolicyRecord } from '@/lib/types'
import type { Bill, Room } from '@/lib/extract/merge'

export interface QueueRow {
  runId: string; claimId: string; source: string; status: string; progress: number; totalSteps: number
  decision: string | null; payable: number | null; billed: number | null; flags: string[]; missing: string[]
  receivedAt: string; readyAt: string | null; decidedAt: string | null; officerDecision: string | null; patient: string | null
}

export async function queue(filter: { status?: string; flagged?: boolean; q?: string } = {}): Promise<QueueRow[]> {
  const sql = db()
  const rows = await sql`
    select r.run_id, r.claim_id, r.source, r.status, r.progress, r.total_steps, r.result, r.missing, r.received_at, r.ready_at, r.decided_at,
      (select decision from officer_actions a where a.run_id = r.run_id order by id desc limit 1) as officer_decision
    from runs r
    where r.source <> 'internal_eval'
      ${filter.status === 'open' ? sql`and r.decided_at is null` : filter.status === 'decided' ? sql`and r.decided_at is not null` : sql``}
      ${filter.q ? sql`and (r.claim_id ilike ${'%' + filter.q + '%'} or r.result->'fields'->>'patient_name' ilike ${'%' + filter.q + '%'})` : sql``}
    order by r.decided_at is not null, r.received_at desc
    limit 300`
  return rows.map(r => {
    const res = r.result as EvalResult | null
    return {
      runId: r.run_id, claimId: r.claim_id, source: r.source, status: r.status, progress: r.progress, totalSteps: r.total_steps,
      decision: res?.decision ?? null, payable: res?.payable_amount ?? null, billed: res?.fields.total_billed ?? null,
      flags: res?.fraud_flags ?? [], missing: r.missing ?? [], receivedAt: new Date(r.received_at).toISOString(),
      readyAt: r.ready_at && new Date(r.ready_at).toISOString(), decidedAt: r.decided_at && new Date(r.decided_at).toISOString(),
      officerDecision: r.officer_decision, patient: res?.fields.patient_name ?? null,
    }
  }).filter(r => !filter.flagged || r.flags.length > 0 || r.decision === 'query')
}

export interface ClaimView {
  run: { runId: string; claimId: string; source: string; status: string; error: string | null; policyNumber: string; rulesVersion: string | null
    network: boolean | null; claimType: 'inpatient' | 'daycare'
    receivedAt: string; readyAt: string | null; decidedAt: string | null; decisionVersion: number; missing: string[]; result: EvalResult | null }
  fields: ClaimFields | null; bills: Bill[]; room: Room | null; policy: PolicyRecord | null
  lines: CategorisedLine[]; diagnosis: DiagnosisMap | null; adjudication: Adjudication | null; fraud: FraudSignal[]; reasons: string[]
  pages: { fileId: string; fileName: string; page: number; pageType: string | null; subtype: string | null; status: string; handwritten: boolean | null; tamperSigns: string[] }[]
  actions: { officerId: string; kind: string; decision: string; payable: number; reason: string | null; at: string }[]
  submissions: { requestId: string; decisionVersion: number; decision: string; payable: number; referenceNumber: string | null; coreStatus: string | null; reconcileOk: boolean | null; reconcileNote: string | null; at: string }[]
  audit: { at: string; actor: string; event: string; reason: string | null; before: unknown; after: unknown; rulesVersion: string | null; model: string | null }[]
}

export async function claimView(runId: string): Promise<ClaimView | null> {
  if (!/^[0-9a-f-]{36}$/i.test(runId)) return null
  const sql = db()
  const [r] = await sql`select * from runs where run_id = ${runId}`
  if (!r) return null
  const [s] = await sql`select * from claim_state where run_id = ${runId}`
  const pages = await sql`select p.file_id, f.name, p.page, p.page_type, p.subtype, p.status, p.handwritten, p.read
    from pages p join files f on f.file_id = p.file_id where p.run_id = ${runId} order by f.name, p.page`
  const actions = await sql`select officer_id, kind, decision, payable, reason, at from officer_actions where run_id = ${runId} order by id`
  const subs = await sql`select * from core_submissions where run_id = ${runId} order by at`
  const audit = await sql`select at, actor, event, reason, before, after, rules_version, model from audit_events where run_id = ${runId} order by id`
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null)
  return {
    run: {
      runId, claimId: r.claim_id, source: r.source, status: r.status, error: r.error, policyNumber: r.policy_number, rulesVersion: r.rules_version,
      network: r.network ?? null, claimType: s?.claim_type === 'daycare' ? 'daycare' : 'inpatient',
      receivedAt: iso(r.received_at)!, readyAt: iso(r.ready_at), decidedAt: iso(r.decided_at), decisionVersion: r.decision_version, missing: r.missing ?? [], result: r.result,
    },
    fields: s?.fields ?? null, bills: s?.bills ?? [], room: s?.room ?? null, policy: s?.policy ?? null,
    lines: s?.categorised ?? (s?.lines ?? []).map((l: object) => ({ ...l, category: 'other_payable', days: null, by: 'rule', clauseIds: [], citation: '' })),
    diagnosis: s?.diagnosis_map ?? null, adjudication: s?.adjudication ?? null, fraud: s?.fraud ?? [], reasons: s?.reasons ?? [],
    pages: pages.map(p => ({ fileId: p.file_id, fileName: p.name, page: p.page, pageType: p.page_type, subtype: p.subtype, status: p.status, handwritten: p.handwritten, tamperSigns: (p.read as PageRead | null)?.tamperSigns ?? [] })),
    actions: actions.map(a => ({ officerId: a.officer_id, kind: a.kind, decision: a.decision, payable: Number(a.payable), reason: a.reason, at: iso(a.at)! })),
    submissions: subs.map(x => ({ requestId: x.request_id, decisionVersion: x.decision_version, decision: x.decision, payable: Number(x.payable), referenceNumber: x.reference_number, coreStatus: x.core_status, reconcileOk: x.reconcile_ok, reconcileNote: x.reconcile_note, at: iso(x.at)! })),
    audit: audit.map(a => ({ at: iso(a.at)!, actor: a.actor, event: a.event, reason: a.reason, before: a.before, after: a.after, rulesVersion: a.rules_version, model: a.model })),
  }
}
