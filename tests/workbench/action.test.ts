import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { startTestDb, type TestDb } from '../helpers/pgTest'
import { handleAction, ActionError, actionSchema } from '@/lib/workbench/actions'
import { boxToRect } from '@/lib/workbench/boxes'
import { signSession, verifySession, ensureOfficers, checkLogin, safeNext } from '@/lib/auth'
import { DECISIONS } from '@/lib/types'

let t: TestDb
const PASS = crypto.randomUUID() // generated per run: no password literal in the repo
beforeAll(async () => {
  t = await startTestDb()
  process.env.SESSION_SECRET = 'x'.repeat(40)
  process.env.OFFICER_PASSWORD = PASS
})
afterAll(async () => { await t.stop() })

async function readyRun(source = 'eval') {
  const runId = crypto.randomUUID()
  await t.sql`insert into claims (claim_id) values ('CLM9') on conflict do nothing`
  await t.sql`insert into runs (run_id, claim_id, source, policy_number, total_steps, status, result)
    values (${runId}, 'CLM9', ${source}, 'STH1', 9, 'ready', ${t.sql.json({ decision: 'partial', payable_amount: 900, fields: {}, fraud_flags: [] } as never)})`
  await t.sql`insert into claim_state (run_id, adjudication) values (${runId}, ${t.sql.json({ totalBilled: 1000, payable: 900 } as never)})`
  for (const [seq, step] of ['finalize', 'push', 'reconcile'].entries())
    await t.sql`insert into jobs (run_id, step, seq, done_at, next_run_at) values (${runId}, ${step}, ${seq}, ${step === 'finalize' ? new Date() : null}, ${step === 'finalize' ? 'now' : 'infinity'}::timestamptz)`
  return runId
}

beforeEach(async () => {
  await ensureOfficers()
})

describe('officer actions', () => {
  it('an override needs a real reason', async () => {
    const runId = await readyRun()
    await expect(handleAction(runId, 'officer1', { kind: 'override', decision: 'approve', payable: 1000, reason: 'ok' })).rejects.toBeInstanceOf(ActionError)
  })

  it('an override cannot pay more than was billed', async () => {
    const runId = await readyRun()
    await expect(handleAction(runId, 'officer1', { kind: 'override', decision: 'approve', payable: 5000, reason: 'Officer verified the room tariff' })).rejects.toBeInstanceOf(ActionError)
  })

  it('a valid override is recorded, audited with before/after, and re-pushed under a new version', async () => {
    const runId = await readyRun()
    await handleAction(runId, 'officer1', { kind: 'override', decision: 'approve', payable: 1000, reason: 'Room was a general ward per nursing notes' })
    const actions = await t.sql`select officer_id, kind, decision, payable, reason from officer_actions where run_id = ${runId}`
    expect(actions).toEqual([{ officer_id: 'officer1', kind: 'override', decision: 'approve', payable: '1000', reason: 'Room was a general ward per nursing notes' }])
    const [ev] = await t.sql`select actor, event, before, after, reason from audit_events where run_id = ${runId} and event = 'decision.override'`
    expect(ev).toMatchObject({ actor: 'officer1', before: { decision: 'partial', payable: 900 }, after: { decision: 'approve', payable: 1000 } })
    const [run] = await t.sql`select decision_version, decided_at from runs where run_id = ${runId}`
    expect(run.decision_version).toBe(2)
    expect(run.decided_at).not.toBeNull()
    const [push] = await t.sql`select done_at, next_run_at <= now() as due from jobs where run_id = ${runId} and step = 'push'`
    expect(push).toEqual({ done_at: null, due: true })
  })

  it('approving the automated decision records it and releases a held push', async () => {
    const runId = await readyRun('officer')
    await handleAction(runId, 'officer2', { kind: 'approve' })
    const [a] = await t.sql`select kind, decision, payable from officer_actions where run_id = ${runId}`
    expect(a).toEqual({ kind: 'approve', decision: 'partial', payable: '900' })
    const [push] = await t.sql`select next_run_at <= now() as due from jobs where run_id = ${runId} and step = 'push'`
    expect(push.due).toBe(true)
  })

  it('a claim that is not ready cannot be decided', async () => {
    const runId = await readyRun()
    await t.sql`update runs set status = 'processing' where run_id = ${runId}`
    await expect(handleAction(runId, 'officer1', { kind: 'approve' })).rejects.toBeInstanceOf(ActionError)
  })

  it('the action schema accepts every decision the brief defines', () => {
    for (const decision of DECISIONS) {
      const payable = decision === 'reject' ? 0 : 500 // a reject pays nothing; the others pay something
      expect(actionSchema.safeParse({ kind: 'override', decision, payable, reason: 'a valid reason here' }).success, decision).toBe(true)
    }
  })
})

describe('auth', () => {
  it('seeds the five pilot officers once', async () => {
    await ensureOfficers()
    const rows = await t.sql`select officer_id from officers order by officer_id`
    expect(rows.map(r => r.officer_id)).toEqual(['officer1', 'officer2', 'officer3', 'officer4', 'officer5'])
  })
  it('checks passwords', async () => {
    expect(await checkLogin('officer3', PASS)).toMatchObject({ officerId: 'officer3' })
    expect(await checkLogin('officer3', 'wrong')).toBeNull()
    expect(await checkLogin('nobody', PASS)).toBeNull()
  })
  it('a session token round-trips and a tampered one is refused', async () => {
    const token = await signSession({ officerId: 'officer1', name: 'Officer 1' })
    expect(await verifySession(token)).toMatchObject({ officerId: 'officer1' })
    // Swap in a payload claiming another officer, keeping the original signature (deterministic, unlike editing
    // the signature's last characters, which can land on base64 padding bits and change nothing).
    const [header, , signature] = token.split('.')
    const forged = Buffer.from(JSON.stringify({ sub: 'officer5', name: 'Officer 5' })).toString('base64url')
    expect(await verifySession(`${header}.${forged}.${signature}`)).toBeNull()
    expect(await verifySession(`${header}.${token.split('.')[1]}.${signature.split('').reverse().join('')}`)).toBeNull()
    expect(await verifySession(undefined)).toBeNull()
  })
})

describe('boxToRect', () => {
  it('maps a Gemini [ymin,xmin,ymax,xmax] 0-1000 box onto the rendered page', () => {
    expect(boxToRect([100, 200, 300, 400], { width: 1000, height: 2000 })).toEqual({ left: 200, top: 200, width: 200, height: 400 })
  })
  it('clamps boxes that spill off the page', () => {
    expect(boxToRect([-10, 950, 1010, 1200], { width: 100, height: 100 })).toEqual({ left: 95, top: 0, width: 5, height: 100 })
  })
})

describe('safeNext (post-login redirect stays on this site)', () => {
  const base = 'https://app.example/api/login'
  it.each([
    ['/claims/abc?x=1', '/claims/abc?x=1'],
    ['/queue', '/queue'],
    ['//evil.example', '/queue'],
    ['/\\evil.example', '/queue'],
    ['https://evil.example/x', '/queue'],
    ['/x\u0000y', '/queue'],
    ['javascript:alert(1)', '/queue'],
    ['', '/queue'],
  ])('%j → %j', (next, want) => {
    expect(safeNext(next, base)).toBe(want)
  })
})
