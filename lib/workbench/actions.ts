// What an officer can do to a claim: approve the automated decision, or override it with a reason.
// Either way the action is recorded and audited, and the decision is (re)pushed to the core.
import { z } from 'zod'
import { db } from '@/lib/db'
import { audit } from '@/lib/audit'
import { DECISIONS } from '@/lib/types'

export class ActionError extends Error {}

export const actionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('approve') }),
  z.object({
    kind: z.literal('override'),
    decision: z.enum(DECISIONS),
    payable: z.number().int().min(0),
    reason: z.string().trim().min(10, 'Give a reason of at least 10 characters'),
  }).refine(a => (a.decision === 'reject' ? a.payable === 0 : a.decision === 'query' || a.payable > 0), {
    message: 'A reject pays nothing, and an approve or partial pays something',
  }),
])
export type Action = z.infer<typeof actionSchema>

export async function handleAction(runId: string, officerId: string, input: unknown): Promise<void> {
  const parsed = actionSchema.safeParse(input)
  if (!parsed.success) throw new ActionError(parsed.error.issues.map(i => i.message).join('; '))
  const action = parsed.data
  const sql = db()
  const [run] = await sql`select r.claim_id, r.status, r.result, r.decision_version, s.adjudication
    from runs r left join claim_state s on s.run_id = r.run_id where r.run_id = ${runId}`
  if (!run) throw new ActionError('Unknown claim')
  if (run.status !== 'ready') throw new ActionError('The claim is still being processed')

  const before = { decision: run.result.decision, payable: run.result.payable_amount }
  const billed = Number(run.adjudication?.totalBilled ?? run.result.fields?.total_billed ?? 0)
  const after = action.kind === 'override' ? { decision: action.decision, payable: action.payable } : before
  if (action.kind === 'override' && billed > 0 && action.payable > billed) throw new ActionError(`Payable cannot exceed the billed amount of INR ${billed}`)

  await sql.begin(async tx => {
    await tx`insert into officer_actions (run_id, officer_id, kind, decision, payable, reason)
      values (${runId}, ${officerId}, ${action.kind}, ${after.decision}, ${after.payable}, ${action.kind === 'override' ? action.reason : null})`
    // A changed decision gets a new version, so the core receives it under a new idempotency key.
    const changed = action.kind === 'override' && (after.decision !== before.decision || after.payable !== before.payable)
    await tx`update runs set decided_at = now(), decision_version = decision_version + ${changed ? 1 : 0} where run_id = ${runId}`
    await tx`update jobs set done_at = null, attempts = 0, last_error = null, locked_until = null, next_run_at = now()
      where run_id = ${runId} and step in ('push', 'reconcile') and (done_at is null or ${changed})`
  })
  await audit({
    actor: officerId, claimId: run.claim_id, runId, event: action.kind === 'override' ? 'decision.override' : 'decision.approved',
    before, after, reason: action.kind === 'override' ? action.reason : 'Approved the automated decision',
  })
}
