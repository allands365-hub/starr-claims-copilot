import { db } from './db'

export interface AuditEvent {
  actor: string; claimId: string | null; runId: string | null; event: string
  before?: unknown; after?: unknown; reason?: string; rulesVersion?: string; model?: string
}

// Append-only: nothing in the app updates or deletes audit_events.
export async function audit(e: AuditEvent): Promise<void> {
  const sql = db()
  const json = (v: unknown) => (v === undefined ? null : sql.json(v as never))
  await sql`insert into audit_events (actor, claim_id, run_id, event, before, after, reason, rules_version, model)
    values (${e.actor}, ${e.claimId}, ${e.runId}, ${e.event}, ${json(e.before)}, ${json(e.after)},
      ${e.reason ?? null}, ${e.rulesVersion ?? null}, ${e.model ?? null})`
}
