import { describe, it, expect } from 'vitest'
import { readClaim, type ReaderProvider } from '@/lib/reader'
import type { PreparedPage } from '@/lib/reader/prepare'
import { memoryCache } from '@/lib/llm'
import { PAGE_TYPES } from '@/lib/types'

const page = (fileId: string, n: number, sha: string): PreparedPage =>
  ({ fileId, page: n, mime: 'image/jpeg', bytes: new Uint8Array([n]), sha })

const field = (value: unknown) => ({ value, quote: value === null ? null : String(value), box: null })
const EMPTY = { patientName: field(null), age: field(null), gender: field(null), admissionDate: field(null),
  dischargeDate: field(null), diagnosis: field(null), hospital: field(null), billNumber: field(null),
  billDate: field(null), printedTotal: field(null), roomType: field(null), roomRate: field(null), roomDays: field(null) }

function rawPage(ref: string, over: Record<string, unknown> = {}) {
  return { ref, pageType: 'bill', subtype: null, language: 'en', handwritten: false, ...EMPTY, lineItems: [], tamperSigns: [], ...over }
}

// A provider that answers every page it is sent, with optional per-ref overrides.
function provider(name: string, over: Record<string, Record<string, unknown>> = {}, fail: unknown[] = []): ReaderProvider & { calls: number } {
  const p = {
    name, model: `${name}-model`, calls: 0,
    async read(pages: PreparedPage[], refs: string[]) {
      p.calls++
      const f = fail.shift()
      if (f) throw f
      return { json: { pages: refs.map(r => rawPage(r, over[r])) }, inTokens: 100, outTokens: 50 }
    },
  }
  return p
}

const err = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status })
const noSleep = async () => {}

describe('readClaim', () => {
  const pages = [page('f1', 1, 'sha-a'), page('f2', 1, 'sha-b')]

  it('maps provider output back to file and page, with stable line ids', async () => {
    const primary = provider('gemini', {
      P2: { patientName: field('Geeta Menon'), lineItems: [{ description: 'Room Rent', amount: 6000, qty: 2, rate: 3000, quote: 'Room Rent 6,000', box: [1, 2, 3, 4] }] },
    })
    const r = await readClaim(pages, { primary, fallback: null, cache: memoryCache(), sleep: noSleep })
    expect(r.reads.map(x => [x.fileId, x.page, x.pageSha])).toEqual([['f1', 1, 'sha-a'], ['f2', 1, 'sha-b']])
    expect(r.reads[1].patientName).toEqual({ value: 'Geeta Menon', source: { fileId: 'f2', page: 1, box: null, quote: 'Geeta Menon' } })
    expect(r.reads[1].lineItems[0]).toMatchObject({ id: 'f2#1#0', amount: 6000, qty: 2, rate: 3000, source: { box: [1, 2, 3, 4] } })
    expect(r.provider).toBe('gemini')
  })

  it('carries the room header (type, rate, days) through to the page read', async () => {
    const primary = provider('gemini', { P1: { roomType: field('ICU'), roomRate: field(5400), roomDays: field(2) } })
    const r = await readClaim(pages, { primary, fallback: null, cache: memoryCache(), sleep: noSleep })
    expect([r.reads[0].roomType.value, r.reads[0].roomRate.value, r.reads[0].roomDays.value]).toEqual(['ICU', 5400, 2])
  })

  it('serves a repeat read from the cache, even under new file ids', async () => {
    const cache = memoryCache()
    const primary = provider('gemini')
    await readClaim(pages, { primary, fallback: null, cache, sleep: noSleep })
    const again = await readClaim([page('g1', 1, 'sha-a'), page('g2', 1, 'sha-b')], { primary, fallback: null, cache, sleep: noSleep })
    expect(primary.calls).toBe(1)
    expect(again.reads.map(x => x.fileId)).toEqual(['g1', 'g2'])
    expect(again.cached).toBe(true)
  })

  it('a different reader variant (e.g. thinking level) never reuses a cached read of another variant', async () => {
    const cache = memoryCache()
    const low = Object.assign(provider('gemini'), { variant: 'low' })
    await readClaim(pages, { primary: provider('gemini'), fallback: null, cache, sleep: noSleep })
    await readClaim(pages, { primary: low, fallback: null, cache, sleep: noSleep })
    expect(low.calls).toBe(1)
  })

  it('falls back after the primary is rate-limited three times', async () => {
    const primary = provider('gemini', {}, [err(429), err(429), err(429)])
    const fallback = provider('openai')
    const r = await readClaim(pages, { primary, fallback, cache: memoryCache(), sleep: noSleep })
    expect(r.provider).toBe('openai')
    expect(primary.calls).toBe(3)
  })

  it('never accepts a Hindi page from the fallback', async () => {
    const primary = provider('gemini', {}, [err(503), err(503), err(503)])
    const fallback = provider('openai', { P1: { language: 'hi' } })
    const r = await readClaim(pages, { primary, fallback, cache: memoryCache(), sleep: noSleep })
    expect(r.deferredHindi).toEqual(['f1#1'])
    expect(r.reads.map(x => x.fileId)).toEqual(['f2'])
  })

  it('does not cache a fallback read (Gemini should get the next chance)', async () => {
    const cache = memoryCache()
    const primary = provider('gemini', {}, [err(429), err(429), err(429)])
    await readClaim(pages, { primary, fallback: provider('openai'), cache, sleep: noSleep })
    await readClaim(pages, { primary, fallback: null, cache, sleep: noSleep })
    expect(primary.calls).toBe(4)
  })

  it('marks pages unreadable after two invalid responses', async () => {
    const bad = { name: 'gemini', model: 'm', async read() { return { json: { nope: true }, inTokens: 1, outTokens: 1 } } }
    const r = await readClaim(pages, { primary: bad, fallback: null, cache: memoryCache(), sleep: noSleep })
    expect(r.unreadable).toEqual(['f1#1', 'f2#1'])
    expect(r.reads).toEqual([])
  })

  it('marks a page unreadable when the provider skips it', async () => {
    const skipper = { name: 'gemini', model: 'm', async read() { return { json: { pages: [rawPage('P1')] }, inTokens: 1, outTokens: 1 } } }
    const r = await readClaim(pages, { primary: skipper, fallback: null, cache: memoryCache(), sleep: noSleep })
    expect(r.unreadable).toEqual(['f2#1'])
  })

  it('rethrows non-retryable errors without trying the fallback', async () => {
    const primary = provider('gemini', {}, [err(400)])
    const fallback = provider('openai')
    await expect(readClaim(pages, { primary, fallback, cache: memoryCache(), sleep: noSleep })).rejects.toThrow('HTTP 400')
    expect(fallback.calls).toBe(0)
  })

  it('coerces any page type outside the brief to other, keeping it as subtype', async () => {
    const types = [...PAGE_TYPES, 'lab', 'Lab Report', '']
    const ps = types.map((_, i) => page('f', i + 1, `s${i}`))
    const over = Object.fromEntries(types.map((t, i) => [`P${i + 1}`, { pageType: t }]))
    const r = await readClaim(ps, { primary: provider('gemini', over), fallback: null, cache: memoryCache(), sleep: noSleep })
    for (const x of r.reads) expect(PAGE_TYPES).toContain(x.pageType)
    expect(r.reads[PAGE_TYPES.length]).toMatchObject({ pageType: 'other', subtype: 'lab' })
  })

  it('splits more than 12 pages into several calls', async () => {
    const primary = provider('gemini')
    const ps = Array.from({ length: 13 }, (_, i) => page('f', i + 1, `big${i}`))
    const r = await readClaim(ps, { primary, fallback: null, cache: memoryCache(), sleep: noSleep })
    expect(primary.calls).toBe(2)
    expect(r.reads).toHaveLength(13)
  })
})
