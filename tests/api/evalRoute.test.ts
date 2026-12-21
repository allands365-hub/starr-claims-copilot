import { describe, it, expect, afterEach, vi } from 'vitest'
import { parseEvalRequest, evalSource } from '@/lib/pipeline/evalHook'

afterEach(() => { vi.unstubAllEnvs() })

describe('eval hook request', () => {
  it('accepts the brief shape', () => {
    const r = parseEvalRequest({ claim_id: 'CLM900', policy_number: 'STH2400074', files: ['https://x.example/a.pdf'], network: true })
    expect(r).toEqual({ ok: true, value: { claimId: 'CLM900', policyNumber: 'STH2400074', files: ['https://x.example/a.pdf'], network: true } })
  })

  it('defaults network to false when omitted', () => {
    const r = parseEvalRequest({ claim_id: 'C', policy_number: 'P', files: ['https://x.example/a.pdf'] })
    expect(r.ok && r.value.network).toBe(false)
  })

  it.each([
    ['no files', { claim_id: 'C', policy_number: 'P', files: [] }],
    ['too many files', { claim_id: 'C', policy_number: 'P', files: Array(11).fill('https://x.example/a.pdf') }],
    ['not a url', { claim_id: 'C', policy_number: 'P', files: ['a.pdf'] }],
    ['missing claim id', { policy_number: 'P', files: ['https://x.example/a.pdf'] }],
    ['not an object', 'hello'],
  ])('rejects %s', (_name, body) => {
    expect(parseEvalRequest(body).ok).toBe(false)
  })
})

describe('eval source', () => {
  it('is a normal eval run without the internal header', () => {
    vi.stubEnv('EVAL_INTERNAL_TOKEN', 'secret')
    expect(evalSource(new Headers())).toBe('eval')
  })
  it('is internal only with the right token', () => {
    vi.stubEnv('EVAL_INTERNAL_TOKEN', 'secret')
    expect(evalSource(new Headers({ 'x-eval-internal-token': 'secret' }))).toBe('internal_eval')
    expect(evalSource(new Headers({ 'x-eval-internal-token': 'wrong' }))).toBe('eval')
  })
  it('is never internal when no token is configured', () => {
    vi.stubEnv('EVAL_INTERNAL_TOKEN', '')
    expect(evalSource(new Headers({ 'x-eval-internal-token': '' }))).toBe('eval')
  })
})
