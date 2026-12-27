import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import sharp from 'sharp'
import { startTestDb, type TestDb } from '../helpers/pgTest'
import { FakeCore, FIXTURES } from '../core/fakeCore'
import { createRun, advance, advanceLoop, getRun, setPipelineDeps, resetPipelineDeps, handleUpload, UploadError, setNetwork } from '@/lib/pipeline/queue'
import { coreClient, memoryStore } from '@/lib/core/client'
import { memoryCache } from '@/lib/llm'
import { STEPS } from '@/lib/types'
import type { ReaderProvider } from '@/lib/reader'

let t: TestDb
let JPG: Uint8Array
let JPG2: Uint8Array
beforeAll(async () => {
  t = await startTestDb()
  JPG = new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).jpeg().toBuffer())
  JPG2 = new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } }).jpeg().toBuffer())
})
afterAll(async () => { await t.stop() })

const f = (value: unknown) => ({ value, quote: value === null ? null : String(value), box: null })
const NONE = { patientName: f(null), age: f(null), gender: f(null), admissionDate: f(null), dischargeDate: f(null), diagnosis: f(null), hospital: f(null), billNumber: f(null), billDate: f(null), printedTotal: f(null), roomType: f(null), roomRate: f(null), roomDays: f(null) }
const DISCHARGE = { pageType: 'discharge', subtype: null, language: 'en', handwritten: false, ...NONE, patientName: f('Geeta Menon'), age: f(52), admissionDate: f('21/11/2026'), dischargeDate: f('27/11/2026'), diagnosis: f('Dengue fever (A90)'), lineItems: [], tamperSigns: [] }
const BILL = {
  pageType: 'bill', subtype: null, language: 'en', handwritten: false, ...NONE, patientName: f('Geeta Menon'), billNumber: f('APO/9'), hospital: f('Apollo'),
  billDate: f('27/11/2026'), printedTotal: f(35250), tamperSigns: [],
  lineItems: [
    { description: 'Room rent', amount: 30000, qty: 6, rate: 5000, quote: null, box: null },
    { description: 'Pharmacy', amount: 5000, qty: null, rate: null, quote: null, box: null },
    { description: 'Gloves', amount: 250, qty: null, rate: null, quote: null, box: null },
  ],
}

// Answers page refs in order: first page discharge summary, the rest bills (unless overridden).
function reader(over: Partial<ReaderProvider> & { pages?: object[] } = {}): ReaderProvider {
  return {
    name: 'gemini', model: 'gemini-3.5-flash',
    async read(_pages, refs) {
      return { json: { pages: refs.map((ref, i) => ({ ref, ...((over.pages?.[i]) ?? (i === 0 ? DISCHARGE : BILL)) })) }, inTokens: 10, outTokens: 10 }
    },
    ...over,
  }
}

let core: FakeCore
let storage: Map<string, Uint8Array>
beforeEach(async () => {
  // Each test starts from an empty database: earlier claims with the same bill would (rightly) be flagged as duplicates.
  await t.sql`truncate claims, runs, files, pages, claim_state, jobs, officer_actions, core_sessions, core_submissions, audit_events, llm_calls, llm_cache, hospital_network`
  core = new FakeCore()
  storage = new Map()
  resetPipelineDeps()
  setPipelineDeps({
    storage: { async put(p, b) { storage.set(p, b) }, async get(p) { return storage.get(p)! } },
    fetchFile: async () => ({ bytes: JPG, mime: 'image/jpeg' }),
    reader: () => ({ primary: reader(), fallback: null }),
    llm: () => null,
    core: () => coreClient({ transport: core, store: memoryStore(), username: 'test', password: 'test', sleep: async () => {} }),
    cache: memoryCache(),
    today: () => '2026-12-21',
    sleep: async () => {},
    backoffMs: [0, 0, 0],
    deferMs: [0, 0, 0],
  })
})

// Distinct images: identical bytes would (rightly) be treated as one duplicated page.
const upload = (name: string, bytes = JPG) => ({ upload: { name, bytes, mime: 'image/jpeg' } })
async function newRun(claimId = `CLM${Math.random().toString().slice(2, 8)}`, source: 'eval' | 'seed' = 'eval') {
  return createRun({ claimId, policyNumber: 'STH2400074', network: true, source, files: [upload('a.jpg'), upload('b.jpg', JPG2)] })
}

describe('pipeline', () => {
  it('creates one job per step, and a fresh run for a resubmitted claim id', async () => {
    const a = await newRun('CLM777'), b = await newRun('CLM777')
    expect(a).not.toBe(b)
    const jobs = await t.sql`select step from jobs where run_id = ${a} order by seq`
    expect(jobs.map(j => j.step)).toEqual([...STEPS])
  })

  it('runs a claim end to end to a ready result', async () => {
    const id = await newRun()
    await advanceLoop(id)
    const run = await getRun(id)
    expect(run?.status).toBe('ready')
    expect(run?.result).toEqual({
      decision: 'approve', payable_amount: 35000, claim_type: 'inpatient',
      fields: { patient_name: 'Geeta Menon', admission_date: '2026-11-21', discharge_date: '2026-11-27', diagnosis: 'Dengue fever', total_billed: 35250 },
      fraud_flags: [],
    })
    expect(run?.progress).toBe(STEPS.length)
    expect(core.count('SubmitClaimDecision')).toBe(1)
  })

  it('two simultaneous advances run a step exactly once', async () => {
    const id = await newRun()
    const results = await Promise.all([advance(id), advance(id)])
    expect(results.sort()).toEqual(['idle', 'progressed'])
    const [fetchJob] = await t.sql`select attempts, done_at from jobs where run_id = ${id} and step = 'fetch'`
    expect(fetchJob.attempts).toBe(1)
  })

  it('a step that keeps failing ends the run as failed, never stuck in processing', async () => {
    setPipelineDeps({ reader: () => ({ primary: reader({ read: async () => { throw Object.assign(new Error('boom'), { status: 400 }) } }), fallback: null }) })
    const id = await newRun()
    await advanceLoop(id)
    const run = await getRun(id)
    expect(run?.status).toBe('failed')
    expect(run?.error).toMatch(/boom/)
    const [job] = await t.sql`select attempts from jobs where run_id = ${id} and step = 'read'`
    expect(job.attempts).toBe(4)
  })

  it('a policy the core does not know gives a query, not a failure', async () => {
    core.script('GetPolicy', FIXTURES.fault('POLICY_NOT_FOUND', 'No such policy'))
    const id = await newRun()
    await advanceLoop(id)
    const run = await getRun(id)
    expect(run?.status).toBe('ready')
    expect(run?.result?.decision).toBe('query')
    expect(core.count('GetPolicy')).toBe(1)
  })

  it('a claim with no readable bill is a query with null total', async () => {
    setPipelineDeps({ reader: () => ({ primary: reader({ pages: [DISCHARGE, { ...DISCHARGE, pageType: 'prescription' }] }), fallback: null }) })
    const id = await newRun()
    await advanceLoop(id)
    const run = await getRun(id)
    expect(run?.result?.decision).toBe('query')
    expect(run?.result?.fields.total_billed).toBeNull()
  })

  it('every file failing to download fails the run with the reason', async () => {
    setPipelineDeps({ fetchFile: async () => { throw new Error('HTTP 404') } })
    const id = await createRun({ claimId: 'CLM404', policyNumber: 'STH2400074', network: true, source: 'eval', files: [{ url: 'https://x.example/a.pdf' }] })
    await advanceLoop(id)
    const run = await getRun(id)
    expect(run?.status).toBe('failed')
    expect(run?.error).toMatch(/404/)
  })

  it('a file whose download or storage fails once is retried, not dropped', async () => {
    let calls = 0
    setPipelineDeps({
      fetchFile: async url => {
        calls++
        if (url.endsWith('bill.jpg') && calls <= 2) throw new Error('storage put: Service Unavailable')
        return { bytes: url.endsWith('bill.jpg') ? JPG2 : JPG, mime: 'image/jpeg' }
      },
    })
    const id = await createRun({ claimId: 'CLM503', policyNumber: 'STH2400074', network: true, source: 'eval', files: [{ url: 'https://x.example/a.jpg' }, { url: 'https://x.example/bill.jpg' }] })
    await advanceLoop(id)
    const run = await getRun(id)
    expect(run?.result?.fields.total_billed).toBe(35250)
    expect(run?.result?.decision).toBe('approve')
  })

  it('a file that never downloads leaves the claim with an officer, the rest still read', async () => {
    setPipelineDeps({
      fetchFile: async url => { if (url.endsWith('bad.pdf')) throw new Error('HTTP 404'); return { bytes: url.endsWith('b.jpg') ? JPG2 : JPG, mime: 'image/jpeg' } },
    })
    const id = await createRun({ claimId: 'CLM504', policyNumber: 'STH2400074', network: true, source: 'eval',
      files: [{ url: 'https://x.example/a.jpg' }, { url: 'https://x.example/b.jpg' }, { url: 'https://x.example/bad.pdf' }] })
    await advanceLoop(id)
    const run = await getRun(id)
    expect(run?.status).toBe('ready')
    expect(run?.result?.decision).toBe('query')
    expect(run?.result?.fields.total_billed).toBe(35250)
  })

  it('the same bill under a second claim id is flagged duplicate_bill end to end', async () => {
    const first = await newRun('CLM601')
    await advanceLoop(first)
    expect((await getRun(first))?.result?.fraud_flags).toEqual([])
    const second = await newRun('CLM602')
    await advanceLoop(second)
    const run = await getRun(second)
    expect(run?.result?.fraud_flags).toEqual(['duplicate_bill'])
    expect(run?.result?.decision).toBe('query')
  })

  it('our own eval runs never count as earlier claims for duplicates', async () => {
    const own = await createRun({ claimId: 'CLM611', policyNumber: 'STH2400074', network: true, source: 'internal_eval', files: [upload('a.jpg'), upload('b.jpg', JPG2)] })
    await advanceLoop(own)
    const real = await newRun('CLM612')
    await advanceLoop(real)
    expect((await getRun(real))?.result?.fraud_flags).toEqual([])
  })

  it('an officer decision on a pack claim is pushed to the core', async () => {
    const id = await newRun('CLM705', 'seed')
    await advanceLoop(id)
    expect(core.count('SubmitClaimDecision')).toBe(0)
    await t.sql`insert into officers (officer_id, display_name, password_hash) values ('officer9', 'O9', 'x') on conflict do nothing`
    await t.sql`insert into officer_actions (run_id, officer_id, kind, decision, payable, reason) values (${id}, 'officer9', 'override', 'partial', 30000, 'checked the bill')`
    await t.sql`update runs set decided_at = now(), decision_version = 2 where run_id = ${id}`
    await t.sql`update jobs set done_at = null, attempts = 0, next_run_at = now() where run_id = ${id} and step in ('push','reconcile')`
    await advanceLoop(id)
    expect(core.count('SubmitClaimDecision')).toBe(1)
    expect(core.calls.find(c => c.op === 'SubmitClaimDecision')!.xml).toContain('<c:PayableAmount>30000</c:PayableAmount>')
  })

  it('seed runs are not pushed to the core', async () => {
    const id = await newRun(undefined, 'seed')
    await advanceLoop(id)
    expect((await getRun(id))?.status).toBe('ready')
    expect(core.count('SubmitClaimDecision')).toBe(0)
  })
})

describe('Hindi pages', () => {
  const rateLimited = reader({ read: async () => { throw Object.assign(new Error('429'), { status: 429 }) } })
  const hindiFallback = reader({ name: 'openai', model: 'gpt', pages: [{ ...DISCHARGE, language: 'hi' }, BILL] })

  it('a Hindi page the fallback read is left for Gemini, about a minute later', async () => {
    setPipelineDeps({ reader: () => ({ primary: rateLimited, fallback: hindiFallback }), deferMs: [60_000, 300_000, 900_000] })
    const id = await newRun()
    await advance(id) // fetch
    await advance(id) // read → deferred
    const [job] = await t.sql`select done_at, defers, extract(epoch from (next_run_at - now())) as wait from jobs where run_id = ${id} and step = 'read'`
    expect(job.done_at).toBeNull()
    expect(job.defers).toBe(1)
    expect(Number(job.wait)).toBeGreaterThan(50)
  })

  it('after three waits the claim goes to an officer', async () => {
    setPipelineDeps({ reader: () => ({ primary: rateLimited, fallback: hindiFallback }) })
    const id = await newRun()
    await advanceLoop(id)
    const run = await getRun(id)
    expect(run?.status).toBe('ready')
    expect(run?.result?.decision).toBe('query')
  })
})

describe('officer upload', () => {
  const form = (n: number) => {
    const fd = new FormData()
    fd.set('claim_id', 'CLM501'); fd.set('policy_number', 'STH2400074')
    for (let i = 0; i < n; i++) fd.append('files', new File([Buffer.from(JPG)], `p${i}.jpg`, { type: 'image/jpeg' }))
    return fd
  }

  it('creates one run with a file row per uploaded file', async () => {
    const { runId } = await handleUpload(form(3))
    const files = await t.sql`select name from files where run_id = ${runId}`
    expect(files).toHaveLength(3)
  })

  it('refuses more than ten files', async () => {
    await expect(handleUpload(form(11))).rejects.toBeInstanceOf(UploadError)
  })

  it('refuses a file that is not a PDF or image', async () => {
    const fd = form(1)
    fd.append('files', new File(['<html>'], 'x.html', { type: 'text/html' }))
    await expect(handleUpload(fd)).rejects.toBeInstanceOf(UploadError)
  })
})

describe('duplicate pool and seeded pack claims', () => {
  it('by default a seeded pack claim does not make a new claim with the same bill a duplicate', async () => {
    const seed = await newRun('CLM701', 'seed')
    await advanceLoop(seed)
    const hidden = await newRun('H-701')
    await advanceLoop(hidden)
    expect((await getRun(hidden))?.result?.fraud_flags).toEqual([])
  })

  it('pack claims are still checked against earlier pack claims (pack CLM004/CLM032 share a bill)', async () => {
    const first = await newRun('CLM704', 'seed')
    await advanceLoop(first)
    const second = await newRun('CLM732', 'seed')
    await advanceLoop(second)
    expect((await getRun(second))?.result?.fraud_flags).toEqual(['duplicate_bill'])
  })

  it('with DUPLICATE_POOL_INCLUDES_SEED=true it does', async () => {
    process.env.DUPLICATE_POOL_INCLUDES_SEED = 'true'
    try {
      const seed = await newRun('CLM702', 'seed')
      await advanceLoop(seed)
      const hidden = await newRun('H-702')
      await advanceLoop(hidden)
      expect((await getRun(hidden))?.result?.fraud_flags).toEqual(['duplicate_bill'])
    } finally { delete process.env.DUPLICATE_POOL_INCLUDES_SEED }
  })
})

describe('M7 in the pipeline', () => {
  const DIS27 = { ...DISCHARGE, admissionDate: f('12/01/2027'), dischargeDate: f('12/01/2027'), diagnosis: f('Senile cataract, right eye') }
  const BILL27 = { ...BILL, billDate: f('12/01/2027'), printedTotal: f(5250), lineItems: [
    { description: 'Pharmacy', amount: 5000, qty: null, rate: null, quote: null, box: null },
    { description: 'Gloves', amount: 250, qty: null, rate: null, quote: null, box: null }] }

  it('a same-day claim admitted in 2027 is day-care under rules v2, and the hook says so', async () => {
    setPipelineDeps({ reader: () => ({ primary: reader({ pages: [DIS27, BILL27] }), fallback: null }) })
    const id = await newRun('CLM801')
    await advanceLoop(id)
    const run = await getRun(id)
    expect(run?.result?.claim_type).toBe('daycare')
    const [r] = await t.sql`select rules_version from runs where run_id = ${id}`
    expect(r.rules_version).toBe('v2')
  })

  it('a 2026 claim keeps rules v1 and is inpatient', async () => {
    const id = await newRun('CLM802')
    await advanceLoop(id)
    expect((await getRun(id))?.result?.claim_type).toBe('inpatient')
    const [r] = await t.sql`select rules_version from runs where run_id = ${id}`
    expect(r.rules_version).toBe('v1')
  })

  it('a 2027 officer upload with unknown network waits for an officer, then uses the answer', async () => {
    setPipelineDeps({ reader: () => ({ primary: reader({ pages: [DIS27, BILL27] }), fallback: null }) })
    const id = await createRun({ claimId: 'CLM803', policyNumber: 'STH2400074', network: null, source: 'officer', files: [upload('a.jpg'), upload('b.jpg', JPG2)] })
    await advanceLoop(id)
    const before = await getRun(id)
    expect(before?.result?.decision).toBe('query')
    await setNetwork(id, 'officer1', false)
    await advanceLoop(id)
    const after = await getRun(id)
    expect(after?.result?.decision).not.toBe('query')
    expect(after?.network).toBe(false)
  })

  it('the hospital remembers its network status from earlier claims', async () => {
    setPipelineDeps({ reader: () => ({ primary: reader({ pages: [DIS27, BILL27] }), fallback: null }) })
    const known = await createRun({ claimId: 'CLM804', policyNumber: 'STH2400074', network: false, source: 'eval', files: [upload('a.jpg'), upload('b.jpg', JPG2)] })
    await advanceLoop(known)
    const unknown = await createRun({ claimId: 'CLM805', policyNumber: 'STH2400074', network: null, source: 'officer', files: [upload('a.jpg'), upload('b.jpg', JPG2)] })
    await advanceLoop(unknown)
    const run = await getRun(unknown)
    expect(run?.network).toBe(false) // taken from the hospital, so no officer question
    const [m] = await t.sql`select missing from runs where run_id = ${unknown}`
    expect(m.missing).not.toContain('network')
  })
})
