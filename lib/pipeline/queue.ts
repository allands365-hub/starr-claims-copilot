// A small durable job queue in Postgres. One row per (run, step); a step runs only under a lease, so two
// invocations (a status poll and the self-chain, say) can never run the same step twice.
import { randomUUID } from 'node:crypto'
import { db } from '@/lib/db'
import { audit } from '@/lib/audit'
import { sniffMime } from '@/lib/reader/prepare'
import { STEPS, type EvalResult, type RunRow, type RunSource, type RunStatus, type Step } from '@/lib/types'
import { deps } from './deps'
import { ON_GIVE_UP, STEP_FNS, StepFatal, addMissing, type StepCtx } from './steps'
import { rememberNetwork } from './network'

export { setPipelineDeps, resetPipelineDeps } from './deps'

const MAX_ATTEMPTS = 4
// Longer than any invocation can live (maxDuration 300 s), so a lease never expires under a worker that is still running.
export const LEASE_SECONDS = 330
export const MAX_FILES = 10

export interface NewFile { url?: string; upload?: { name: string; bytes: Uint8Array; mime: string } }

export async function createRun(a: { claimId: string; policyNumber: string; network: boolean | null; source: RunSource; files: NewFile[] }): Promise<string> {
  const sql = db(), d = await deps()
  const runId = randomUUID()
  await sql`insert into claims (claim_id) values (${a.claimId}) on conflict do nothing`
  await sql`insert into runs (run_id, claim_id, source, policy_number, network, total_steps)
    values (${runId}, ${a.claimId}, ${a.source}, ${a.policyNumber}, ${a.network}, ${STEPS.length})`
  for (const [i, f] of a.files.entries()) {
    const fileId = randomUUID()
    const name = f.upload?.name ?? `${String(i + 1).padStart(2, '0')}-${decodeURIComponent(new URL(f.url!).pathname.split('/').pop() || 'file')}`
    let path: string | null = null
    if (f.upload) {
      path = `runs/${runId}/${fileId}`
      await d.storage.put(path, f.upload.bytes, f.upload.mime)
    }
    await sql`insert into files (file_id, run_id, name, url, storage_path, mime) values (${fileId}, ${runId}, ${name}, ${f.url ?? null}, ${path}, ${f.upload?.mime ?? null})`
  }
  // An officer's own upload is pushed to the core only after the officer decides.
  const holdPush = a.source === 'officer'
  for (const [seq, step] of STEPS.entries()) {
    const due = holdPush && (step === 'push' || step === 'reconcile') ? 'infinity' : 'now'
    await sql`insert into jobs (run_id, step, seq, next_run_at) values (${runId}, ${step}, ${seq}, ${due}::timestamptz)`
  }
  await audit({ actor: a.source === 'officer' ? 'officer' : 'system', claimId: a.claimId, runId, event: 'run.created', after: { source: a.source, files: a.files.length } })
  return runId
}

export class UploadError extends Error {}

// Officer upload: multipart claim_id, policy_number, files[] (PDF/JPEG/PNG, at most ten).
export async function handleUpload(form: FormData): Promise<{ runId: string }> {
  const claimId = String(form.get('claim_id') ?? '').trim(), policyNumber = String(form.get('policy_number') ?? '').trim()
  if (!/^[\w-]{1,40}$/.test(claimId)) throw new UploadError('A claim id is required (letters, digits, dashes)')
  if (!/^[\w-]{1,40}$/.test(policyNumber)) throw new UploadError('A policy number is required')
  const files = form.getAll('files').filter((f): f is File => typeof f === 'object')
  if (!files.length) throw new UploadError('Add at least one file')
  if (files.length > MAX_FILES) throw new UploadError(`At most ${MAX_FILES} files per claim`)
  const uploads = []
  for (const f of files) {
    const bytes = new Uint8Array(await f.arrayBuffer())
    const mime = sniffMime(bytes)
    if (!mime) throw new UploadError(`${f.name} is not a PDF or image`)
    uploads.push({ upload: { name: f.name, bytes, mime } })
  }
  // M7: the officer says whether the hospital is in Starr's network, or leaves it unknown for us to look up.
  const n = String(form.get('network') ?? '')
  const network = n === 'true' ? true : n === 'false' ? false : null
  return { runId: await createRun({ claimId, policyNumber, network, source: 'officer', files: uploads }) }
}

function rowToRun(r: Record<string, unknown>): RunRow {
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null)
  return {
    runId: r.run_id as string, claimId: r.claim_id as string, source: r.source as RunSource, policyNumber: r.policy_number as string,
    network: (r.network as boolean | null) ?? null, status: r.status as RunStatus, progress: r.progress as number, totalSteps: r.total_steps as number,
    result: (r.result as EvalResult) ?? null, error: (r.error as string) ?? null, decisionVersion: r.decision_version as number,
    receivedAt: iso(r.received_at)!, readyAt: iso(r.ready_at), decidedAt: iso(r.decided_at), pushedAt: iso(r.pushed_at),
  }
}

export async function getRun(runId: string): Promise<RunRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(runId)) return null
  const [r] = await db()`select * from runs where run_id = ${runId}`
  return r ? rowToRun(r) : null
}

// The eval hook's status response, built field by field so nothing internal can leak into it.
export function toEvalResponse(run: RunRow): { status: RunStatus; result: EvalResult | null } {
  const r = run.status === 'ready' ? run.result : null
  return {
    status: run.status,
    result: r && {
      decision: r.decision, payable_amount: r.payable_amount, claim_type: r.claim_type ?? 'inpatient',
      fields: {
        patient_name: r.fields.patient_name, admission_date: r.fields.admission_date, discharge_date: r.fields.discharge_date,
        diagnosis: r.fields.diagnosis, total_billed: r.fields.total_billed,
      },
      fraud_flags: [...r.fraud_flags],
    },
  }
}

async function failRun(runId: string, claimId: string, error: string, step?: Step, token?: string) {
  // A worker that lost its lease may not fail the run for the worker that now holds it.
  if (step && token) {
    const [mine] = await db()`select 1 from jobs where run_id = ${runId} and step = ${step} and lease_token = ${token}`
    if (!mine) return
  }
  await db()`update runs set status = 'failed', error = ${error} where run_id = ${runId} and status <> 'ready'`
  await db()`update jobs set done_at = now(), locked_until = null where run_id = ${runId} and done_at is null and step not in ('push','reconcile')`
  await audit({ actor: 'system', claimId, runId, event: 'run.failed', reason: error })
}

async function finishJob(runId: string, step: Step, token?: string) {
  const [done] = await db()`update jobs set done_at = now(), locked_until = null, last_error = null
    where run_id = ${runId} and step = ${step} and (${token ?? null}::uuid is null or lease_token = ${token ?? null}::uuid) returning 1`
  if (!done) return
  await db()`update runs set progress = (select count(*) from jobs where run_id = ${runId} and done_at is not null) where run_id = ${runId}`
}

// Runs the next due step of a run, if no one else holds it. "done" when nothing is left to run.
export async function advance(runId: string): Promise<'progressed' | 'idle' | 'done'> {
  const sql = db(), d = await deps()
  const token = randomUUID()
  const [job] = await sql`
    update jobs set locked_until = now() + ${LEASE_SECONDS} * interval '1 second', lease_token = ${token}, attempts = attempts + 1, started_at = coalesce(started_at, now())
    where (run_id, step) = (select run_id, step from jobs where run_id = ${runId} and done_at is null order by seq limit 1)
      and next_run_at <= now() and (locked_until is null or locked_until < now())
    returning step, attempts, defers`
  if (!job) {
    const [{ left }] = await sql`select count(*)::int as left from jobs where run_id = ${runId} and done_at is null`
    return left === 0 ? 'done' : 'idle'
  }
  const [run] = await sql`update runs set status = case when status = 'queued' then 'processing' else status end where run_id = ${runId} returning *`
  if (run.status === 'failed') { await finishJob(runId, job.step, token); return 'progressed' }
  const step = job.step as Step
  const ctx: StepCtx = {
    runId, claimId: run.claim_id, source: run.source, policyNumber: run.policy_number, network: run.network,
    receivedAt: new Date(run.received_at).toISOString(), decisionVersion: run.decision_version, defers: job.defers,
    attempt: job.attempts, lastAttempt: job.attempts >= MAX_ATTEMPTS,
  }
  try {
    const r = await STEP_FNS[step](ctx)
    if (r.status === 'defer') {
      const wait = d.deferMs[Math.min(job.defers, d.deferMs.length - 1)]
      await sql`update jobs set defers = defers + 1, attempts = attempts - 1, locked_until = null,
        next_run_at = now() + ${wait} * interval '1 millisecond', last_error = ${r.reason} where run_id = ${runId} and step = ${step} and lease_token = ${token}`
    } else {
      await finishJob(runId, step, token)
    }
  } catch (e) {
    const msg = (e as Error).message ?? String(e)
    if (e instanceof StepFatal) { await failRun(runId, ctx.claimId, msg, step, token); return 'progressed' }
    if (job.attempts < MAX_ATTEMPTS) {
      const wait = d.backoffMs[Math.min(job.attempts - 1, d.backoffMs.length - 1)]
      await sql`update jobs set locked_until = null, last_error = ${msg}, next_run_at = now() + ${wait} * interval '1 millisecond' where run_id = ${runId} and step = ${step} and lease_token = ${token}`
    } else {
      const give = ON_GIVE_UP[step]
      await audit({ actor: 'system', claimId: ctx.claimId, runId, event: `step.gave_up.${step}`, reason: msg })
      if (give.action === 'fail') await failRun(runId, ctx.claimId, `${step}: ${msg}`, step, token)
      else {
        if (give.missing) await addMissing(runId, give.missing)
        await sql`update jobs set last_error = ${msg} where run_id = ${runId} and step = ${step} and lease_token = ${token}`
        await finishJob(runId, step, token)
      }
    }
  }
  return 'progressed'
}

// Drives a run as far as it can within a time budget, waiting out short retry backoffs in-process.
// `rechain` schedules another after() callback; it runs in the same invocation and under the same maxDuration,
// so work past the budget (long Hindi waits) is picked up by the next status poll or the daily cron.
export async function advanceLoop(runId: string, opts: { budgetMs?: number; rechain?: () => void } = {}): Promise<void> {
  const d = await deps()
  const deadline = Date.now() + (opts.budgetMs ?? 240_000)
  while (Date.now() < deadline) {
    const r = await advance(runId)
    if (r === 'progressed') continue
    if (r === 'done') return
    // Idle: either a step is leased by someone else, or the next step is waiting on a backoff.
    // 'infinity' (an officer's push waiting for a decision) can't be subtracted on Postgres 16, so it is filtered out.
    const [next] = await db()`select extract(epoch from (next_run_at - now())) * 1000 as wait_ms, locked_until > now() as locked
      from jobs where run_id = ${runId} and done_at is null and next_run_at <> 'infinity'::timestamptz order by seq limit 1`
    if (!next || next.locked) return
    const wait = Math.max(0, Number(next.wait_ms))
    if (!Number.isFinite(wait) || Date.now() + wait > deadline) return // a long wait (Hindi re-read) is resumed by the next poll or cron
    await d.sleep(wait + 50)
  }
  opts.rechain?.()
}

// M7: an officer sets the hospital's network status. It is remembered for the hospital, and the claim is
// re-adjudicated from that step on (earlier steps, including the document read, are kept).
export async function setNetwork(runId: string, officerId: string, network: boolean): Promise<void> {
  const sql = db()
  const [run] = await sql`select r.claim_id, r.source, r.network, s.fields from runs r left join claim_state s using (run_id) where r.run_id = ${runId}`
  if (!run) throw new Error('Unknown claim')
  await sql`update runs set network = ${network}, missing = array_remove(missing, 'network'), status = 'processing' where run_id = ${runId}`
  await rememberNetwork(run.fields?.hospital?.value, network, 'officer')
  const from = STEPS.indexOf('adjudicate')
  const hold = run.source === 'officer'
  await sql`update jobs set done_at = null, attempts = 0, last_error = null, locked_until = null,
    next_run_at = case when ${hold} and step in ('push', 'reconcile') then 'infinity'::timestamptz else now() end
    where run_id = ${runId} and seq >= ${from}`
  await audit({ actor: officerId, claimId: run.claim_id, runId, event: 'network.set', before: { network: run.network }, after: { network } })
}

// Runs with work that is due and not leased: the status poll and the cron call this to restart stalled runs.
export async function dueRuns(limit = 10): Promise<string[]> {
  const rows = await db()`select distinct run_id from jobs where done_at is null and next_run_at <= now()
    and (locked_until is null or locked_until < now()) limit ${limit}`
  return rows.map(r => r.run_id as string)
}
