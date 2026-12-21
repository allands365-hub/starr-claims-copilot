// Regression tests for the whole-branch review findings (final review, 21 Dec).
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import sharp from 'sharp'
import { startTestDb, type TestDb } from './helpers/pgTest'
import { FakeCore, FIXTURES } from './core/fakeCore'
import { createRun, advance, advanceLoop, getRun, setPipelineDeps, resetPipelineDeps, LEASE_SECONDS } from '@/lib/pipeline/queue'
import { coreClient, memoryStore } from '@/lib/core/client'
import { fetchFile, PermanentFetchError } from '@/lib/pipeline/fetchFile'
import { memoryCache } from '@/lib/llm'
import { mergeClaim } from '@/lib/extract/merge'
import { adjudicate } from '@/lib/rules/engine'
import { decide } from '@/lib/decide'
import { loadRules } from '@/lib/rules/config'
import { fraudSignals } from '@/lib/fraud/signals'
import { actionSchema } from '@/lib/workbench/actions'
import { cookieOptionsFor } from '@/lib/auth'
import type { CategorisedLine, Field, PageRead } from '@/lib/types'
import type { ReaderProvider } from '@/lib/reader'

let t: TestDb
let JPG: Uint8Array, JPG2: Uint8Array
beforeAll(async () => {
  t = await startTestDb()
  JPG = new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).jpeg().toBuffer())
  JPG2 = new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } }).jpeg().toBuffer())
})
afterAll(async () => { await t.stop() })

const f = (value: unknown) => ({ value, quote: value === null ? null : String(value), box: null })
const NONE = { patientName: f(null), age: f(null), gender: f(null), admissionDate: f(null), dischargeDate: f(null), diagnosis: f(null), hospital: f(null), billNumber: f(null), billDate: f(null), printedTotal: f(null), roomType: f(null), roomRate: f(null), roomDays: f(null) }
const DISCHARGE = { pageType: 'discharge', subtype: null, language: 'en', handwritten: false, ...NONE, patientName: f('Geeta Menon'), age: f(52), admissionDate: f('21/11/2026'), dischargeDate: f('27/11/2026'), diagnosis: f('Dengue fever'), lineItems: [], tamperSigns: [] }
const BILL = { pageType: 'bill', subtype: null, language: 'en', handwritten: false, ...NONE, patientName: f('Geeta Menon'), billNumber: f('APO/9'), hospital: f('Apollo'), billDate: f('27/11/2026'), printedTotal: f(35000), tamperSigns: [],
  lineItems: [{ description: 'Room rent', amount: 30000, qty: 6, rate: 5000, quote: null, box: null }, { description: 'Pharmacy', amount: 5000, qty: null, rate: null, quote: null, box: null }] }

describe('lease (review Important 1)', () => {
  beforeEach(async () => {
    await t.sql`truncate claims, runs, files, pages, claim_state, jobs, officer_actions, core_sessions, core_submissions, audit_events, llm_calls, llm_cache cascade`
    resetPipelineDeps()
  })

  it('outlives any single invocation (maxDuration is 300 s)', () => {
    expect(LEASE_SECONDS).toBeGreaterThan(300)
  })

  it('a worker whose lease was taken over cannot finish or fail the step for the new holder', async () => {
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    let calls = 0
    const slow: ReaderProvider = {
      name: 'gemini', model: 'gemini-3.5-flash',
      async read(_p, refs) { calls++; await gate; return { json: { pages: refs.map((ref, i) => ({ ref, ...(i === 0 ? DISCHARGE : BILL) })) }, inTokens: 1, outTokens: 1 } },
    }
    const core = new FakeCore()
    setPipelineDeps({
      storage: (() => { const m = new Map<string, Uint8Array>(); return { async put(p: string, b: Uint8Array) { m.set(p, b) }, async get(p: string) { return m.get(p)! } } })(),
      reader: () => ({ primary: slow, fallback: null }), llm: () => null,
      core: () => coreClient({ transport: core, store: memoryStore(), username: 'test', password: 'test', sleep: async () => {} }),
      cache: memoryCache(), today: () => '2026-12-21', sleep: async () => {}, backoffMs: [0, 0, 0], deferMs: [0, 0, 0],
    })
    const id = await createRun({ claimId: 'CLM-L', policyNumber: 'STH1', network: true, source: 'seed', files: [
      { upload: { name: 'a.jpg', bytes: JPG, mime: 'image/jpeg' } }, { upload: { name: 'b.jpg', bytes: JPG2, mime: 'image/jpeg' } }] })
    expect(await advance(id)).toBe('progressed') // fetch
    const first = advance(id) // read, blocks inside the reader
    while (calls < 1) await new Promise(r => setTimeout(r, 5))
    await t.sql`update jobs set locked_until = now() - interval '1 second' where run_id = ${id} and step = 'read'` // lease expires
    const second = advance(id) // a poll takes over the expired lease
    while (calls < 2) await new Promise(r => setTimeout(r, 5))
    release()
    await Promise.all([first, second])
    await advanceLoop(id)
    const run = await getRun(id)
    expect(run?.status).toBe('ready')
    expect(run?.result?.payable_amount).toBe(35000)
  })
})

describe('fetching hidden-claim files (review Important 2)', () => {
  const PDF = new TextEncoder().encode('%PDF-1.7 x')
  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
  it('follows a redirect to another public host', async () => {
    const hops: string[] = []
    const fake = async (url: string) => {
      hops.push(url)
      return url.includes('short') ? new Response(null, { status: 302, headers: { location: 'https://cdn.example/real.pdf' } }) : new Response(Buffer.from(PDF))
    }
    const r = await fetchFile('https://short.example/x', { fetch: fake as never, lookup: publicDns })
    expect(r.mime).toBe('application/pdf')
    expect(hops).toEqual(['https://short.example/x', 'https://cdn.example/real.pdf'])
  })
  it('re-checks the address on every hop', async () => {
    const fake = async () => new Response(null, { status: 302, headers: { location: 'https://internal.example/' } })
    const lookup = async (h: string) => [{ address: h === 'internal.example' ? '10.0.0.1' : '93.184.216.34', family: 4 }]
    await expect(fetchFile('https://ok.example/x', { fetch: fake as never, lookup })).rejects.toThrow(/non-public/)
  })
  it('accepts plain http (the address check is what stops SSRF)', async () => {
    const r = await fetchFile('http://files.example/a.pdf', { fetch: (async () => new Response(Buffer.from(PDF))) as never, lookup: publicDns })
    expect(r.mime).toBe('application/pdf')
  })
  it('marks failures that retrying cannot fix as permanent', async () => {
    await expect(fetchFile('ftp://x.example/a', { lookup: publicDns })).rejects.toBeInstanceOf(PermanentFetchError)
    await expect(fetchFile('https://x.example/a', { fetch: (async () => new Response('<html>')) as never, lookup: publicDns })).rejects.toBeInstanceOf(PermanentFetchError)
    await expect(fetchFile('https://x.example/a', { fetch: (async () => new Response('no', { status: 404 })) as never, lookup: publicDns })).rejects.toBeInstanceOf(PermanentFetchError)
  })
  it('a run whose files can never be fetched fails at once, without burning retries', async () => {
    resetPipelineDeps()
    setPipelineDeps({ fetchFile: async () => { throw new PermanentFetchError('Download failed: HTTP 404') }, sleep: async () => {}, backoffMs: [0, 0, 0] })
    const id = await createRun({ claimId: 'CLM-P', policyNumber: 'STH1', network: true, source: 'eval', files: [{ url: 'https://x.example/a.pdf' }] })
    await advanceLoop(id)
    expect((await getRun(id))?.status).toBe('failed')
    const [job] = await t.sql`select attempts from jobs where run_id = ${id} and step = 'fetch'`
    expect(job.attempts).toBe(1)
  })
})

describe('money and fields (review Minors 2-4)', () => {
  const NULLF: Field<never> = { value: null, source: null }
  const src = { fileId: 'b', page: 1, box: null, quote: '' }
  const billPage = (amounts: number[]): PageRead => ({
    fileId: 'b', page: 1, pageSha: 's', pageType: 'bill', subtype: null, language: 'en', handwritten: false,
    patientName: NULLF, age: NULLF, gender: NULLF, admissionDate: NULLF, dischargeDate: NULLF, diagnosis: NULLF, hospital: NULLF,
    billNumber: { value: 'B1', source: src }, billDate: NULLF, printedTotal: NULLF, roomType: NULLF, roomRate: NULLF, roomDays: NULLF,
    lineItems: amounts.map((amount, i) => ({ id: `l${i}`, description: 'x', amount, qty: null, rate: null, billKey: 'B1', source: src })), tamperSigns: [],
  })
  it('total billed is whole rupees even when lines carry paise', () => {
    expect(mergeClaim([billPage([100.5, 200.25])]).fields.total_billed.value).toBe(301)
  })

  const line = (category: CategorisedLine['category'], amount: number, extra: Partial<CategorisedLine> = {}): CategorisedLine =>
    ({ id: `${category}${amount}`, description: category, amount, qty: null, rate: null, billKey: 'B', source: src, category, days: null, by: 'rule', clauseIds: [], citation: '', ...extra })
  const policy = { policyNumber: 'P', plan: 'family' as const, memberName: 'X', age: 40, gender: 'F', dateOfBirth: '1986-01-01', sumInsured: 500000, firstPolicyStartDate: '2020-01-01' }
  const input = (lines: CategorisedLine[]) => ({ cfg: loadRules('v1'), policy, lines, diagnosis: { waitingGroup: 'none' as const, accident: false, cataractEyes: 0, clauseIds: [] },
    admissionDate: '2026-11-21', dischargeDate: '2026-11-23', claimType: 'inpatient', network: true })

  it('a room line with 0 days falls back to the length of stay instead of paying nothing', () => {
    const a = adjudicate(input([line('room_rent', 16000, { qty: 0 }), line('nursing', 4000)]))
    expect(a.payable).toBe(12000 + 3000)
  })
  it('a fractional room charge within the cap is still paid in full and stays an approve', () => {
    const a = adjudicate(input([line('room_rent', 10000.4), line('pharmacy', 2000)]))
    expect(decide({ adjudication: a, fraud: [], missing: [], cfg: loadRules('v1') }).decision).toBe('approve')
  })
})

describe('duplicate bills by number alone (review Minor 8)', () => {
  it('a short bill number from an unknown hospital, for another patient and amount, is not a duplicate', () => {
    const src = { fileId: 'b', page: 1, box: null, quote: '' }
    const fv = <T>(value: T): Field<T> => ({ value, source: src })
    const fields = { patient_name: fv('Geeta Menon'), admission_date: fv('2026-11-21'), discharge_date: fv('2026-11-23'), diagnosis: fv('Fever'),
      total_billed: fv(3000), age: { value: null, source: null }, hospital: { value: null, source: null }, bill_number: fv('1001') }
    const signals = fraudSignals({ claimId: 'NEW', fields, reads: [], bills: [], policy: null, today: '2026-12-21',
      priors: [{ claimId: 'OLD', runId: 'r', hospital: 'City Hospital', billNumber: '1001', patient: 'Rakesh Sharma', admissionDate: '2026-10-01', total: 9000, pageShas: [] }] })
    expect(signals).toEqual([])
  })
})

describe('override validation (review Minor 9)', () => {
  it('a reject pays nothing, an approve or partial pays something', () => {
    const ok = (decision: string, payable: number) => actionSchema.safeParse({ kind: 'override', decision, payable, reason: 'checked the documents' }).success
    expect(ok('reject', 500)).toBe(false)
    expect(ok('approve', 0)).toBe(false)
    expect(ok('partial', 0)).toBe(false)
    expect(ok('reject', 0)).toBe(true)
    expect(ok('query', 0)).toBe(true)
  })
})

describe('session cookie (review Minor 10)', () => {
  it('is secure only when the request arrived over https', () => {
    expect(cookieOptionsFor(new Request('http://10.0.0.5:3000/api/login')).secure).toBe(false)
    expect(cookieOptionsFor(new Request('https://app.example/api/login')).secure).toBe(true)
    expect(cookieOptionsFor(new Request('http://10.0.0.5/api/login', { headers: { 'x-forwarded-proto': 'https' } })).secure).toBe(true)
  })
})

describe('core session under concurrency (review Minor 7)', () => {
  it('survives two SESSION_EXPIRED replies in a row', async () => {
    const core = new FakeCore()
    core.script('GetPolicy', FIXTURES.fault('SESSION_EXPIRED'), FIXTURES.fault('SESSION_EXPIRED'))
    const client = coreClient({ transport: core, store: memoryStore(), username: 'test', password: 'test', sleep: async () => {} })
    expect((await client.getPolicy('STH2400074')).plan).toBe('smart')
  })
})
