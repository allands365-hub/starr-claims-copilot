// Re-runs a claim's pipeline from a given step (e.g. after a rules or fraud-check change), keeping earlier results.
// Usage: npx tsx --env-file=.env.local scripts/reprocess.ts --from fraud CLM032 CLM056   (latest run of each claim)
import { STEPS } from '../lib/types'

async function main() {
  const args = process.argv.slice(2)
  const from = args.includes('--from') ? args[args.indexOf('--from') + 1] : 'reason'
  const claims = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--from')
  if (!(STEPS as readonly string[]).includes(from)) throw new Error(`--from must be one of ${STEPS.join(', ')}`)
  const [{ db }, { advanceLoop, getRun }, { audit }] = await Promise.all([import('../lib/db'), import('../lib/pipeline/queue'), import('../lib/audit')])
  const sql = db()
  const seq = STEPS.indexOf(from as (typeof STEPS)[number])
  for (const claimId of claims) {
    const [run] = await sql`select run_id, source from runs where claim_id = ${claimId} order by received_at desc limit 1`
    if (!run) { console.log(`${claimId}: no run`); continue }
    await sql`update jobs set done_at = null, attempts = 0, last_error = null, locked_until = null,
      next_run_at = case when ${run.source} = 'officer' and step in ('push','reconcile') then 'infinity'::timestamptz else now() end
      where run_id = ${run.run_id} and seq >= ${seq}`
    await sql`update runs set status = 'processing', progress = ${seq} where run_id = ${run.run_id}`
    await audit({ actor: 'system', claimId, runId: run.run_id, event: 'run.reprocess', reason: `from step ${from}` })
    await advanceLoop(run.run_id)
    const r = await getRun(run.run_id)
    console.log(`${claimId} ${r?.status} ${r?.result?.decision} ${r?.result?.payable_amount} [${r?.result?.fraud_flags}]`)
  }
  await sql.end()
}

main().catch(e => { console.error(e); process.exit(1) })
