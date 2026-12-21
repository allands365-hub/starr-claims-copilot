import { describe, it, expect } from 'vitest'
import { coreClient, CoreError, requestIdFor, memoryStore, PLAN_MAP } from '@/lib/core/client'
import { envelope, parseResponse } from '@/lib/core/soap'
import { PLANS } from '@/lib/types'
import { FakeCore, FIXTURES } from './fakeCore'

const noSleep = async () => {}
function setup(now = () => 1_000_000) {
  const core = new FakeCore()
  const client = coreClient({ transport: core, store: memoryStore(), username: 'test', password: 'test', sleep: noSleep, now, audit: async () => {} })
  return { core, client }
}

describe('soap envelope and parsing', () => {
  it('builds a namespaced SOAP 1.1 envelope with escaped values', () => {
    const xml = envelope('GetPolicy', { SessionToken: 'a&b', PolicyNumber: 'STH1' })
    expect(xml).toContain('<c:GetPolicy>')
    expect(xml).toContain('<c:SessionToken>a&amp;b</c:SessionToken>')
    expect(xml).toContain('xmlns:c="http://starrhealth.example/core/v1"')
  })

  it('parses a fault into its error code', () => {
    expect(parseResponse(FIXTURES.fault('SYSTEM_BUSY', 'busy'))).toEqual({ ok: false, fault: 'SYSTEM_BUSY', message: 'busy' })
  })

  it('parses a GetPolicy response with prefixes stripped', () => {
    const r = parseResponse(FIXTURES.getPolicy())
    expect(r.ok && (r.data.Policy as Record<string, unknown>).Plan).toBe('SMART')
  })
})

describe('core client', () => {
  it('maps GetPolicy to a PolicyRecord', async () => {
    const { client } = setup()
    expect(await client.getPolicy('STH2400074')).toEqual({
      policyNumber: 'STH2400074', plan: 'smart', memberName: 'Geeta Menon', age: 52, gender: 'F',
      dateOfBirth: '1974-03-09', sumInsured: 500000, firstPolicyStartDate: '2024-01-20',
    })
  })

  it('logs in again before the 24th call on one session', async () => {
    const { core, client } = setup()
    for (let i = 0; i < 24; i++) await client.getPolicy('STH2400074')
    expect(core.count('Login')).toBe(2)
    const loginIdx = core.calls.map(c => c.op).lastIndexOf('Login')
    expect(core.calls.slice(0, loginIdx).filter(c => c.op === 'GetPolicy')).toHaveLength(23)
  })

  it('logs in again once the session is 270 seconds old', async () => {
    let t = 0
    const { core, client } = setup(() => t)
    await client.getPolicy('STH2400074')
    t = 270_000
    await client.getPolicy('STH2400074')
    expect(core.count('Login')).toBe(2)
  })

  it('recovers from SESSION_EXPIRED with exactly one extra login', async () => {
    const { core, client } = setup()
    core.script('GetPolicy', FIXTURES.fault('SESSION_EXPIRED'))
    const p = await client.getPolicy('STH2400074')
    expect(p.plan).toBe('smart')
    expect(core.count('Login')).toBe(2)
  })

  it('retries SYSTEM_BUSY three times then succeeds', async () => {
    const { core, client } = setup()
    core.script('GetPolicy', FIXTURES.fault('SYSTEM_BUSY'), FIXTURES.fault('SYSTEM_BUSY'), FIXTURES.fault('SYSTEM_BUSY'))
    expect((await client.getPolicy('STH2400074')).plan).toBe('smart')
    expect(core.count('GetPolicy')).toBe(4)
  })

  it('gives up after four SYSTEM_BUSY replies', async () => {
    const { core, client } = setup()
    core.script('GetPolicy', ...Array(4).fill(FIXTURES.fault('SYSTEM_BUSY')))
    await expect(client.getPolicy('STH2400074')).rejects.toMatchObject({ fault: 'SYSTEM_BUSY' })
  })

  it('retries network errors like SYSTEM_BUSY', async () => {
    const { core, client } = setup()
    core.script('GetPolicy', new Error('ECONNRESET'))
    expect((await client.getPolicy('STH2400074')).plan).toBe('smart')
  })

  it('also retries SYSTEM_BUSY on login', async () => {
    const { core, client } = setup()
    core.script('Login', FIXTURES.fault('SYSTEM_BUSY'))
    expect((await client.getPolicy('STH2400074')).plan).toBe('smart')
    expect(core.count('Login')).toBe(2)
  })

  it('does not retry POLICY_NOT_FOUND', async () => {
    const { core, client } = setup()
    core.script('GetPolicy', FIXTURES.fault('POLICY_NOT_FOUND', 'No such policy'))
    const err = await client.getPolicy('NOPE').catch(e => e)
    expect(err).toBeInstanceOf(CoreError)
    expect(err.fault).toBe('POLICY_NOT_FOUND')
    expect(core.count('GetPolicy')).toBe(1)
  })

  it('sends the RequestId on SubmitClaimDecision', async () => {
    const { core, client } = setup()
    const r = await client.submitDecision({ claimId: 'CLM001', decision: 'partial', payable: 1234, remarks: 'x', requestId: 'rid-1' })
    expect(r).toEqual({ referenceNumber: 'REF-1', status: 'RECEIVED' })
    const xml = core.calls.find(c => c.op === 'SubmitClaimDecision')!.xml
    expect(xml).toContain('<c:Decision>PARTIAL</c:Decision>')
    expect(xml).toContain('<c:RequestId>rid-1</c:RequestId>')
    expect(xml).toContain('<c:PayableAmount>1234</c:PayableAmount>')
  })

  it('reads claim status with empty fields as nulls', async () => {
    const { client } = setup()
    expect(await client.getClaimStatus('CLM001')).toEqual({ status: 'PENDING', referenceNumber: null, payableAmount: null })
  })
})

describe('request ids and plan map', () => {
  it('requestIdFor is stable per (run, decision version)', () => {
    expect(requestIdFor('r1', 1)).toBe(requestIdFor('r1', 1))
    expect(requestIdFor('r1', 1)).not.toBe(requestIdFor('r1', 2))
    expect(requestIdFor('r1', 1)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('every plan is reachable from a core plan string', () => {
    const reachable = new Set(Object.values(PLAN_MAP))
    for (const p of PLANS) expect(reachable.has(p), p).toBe(true)
  })
})
