// Reads every page of a claim in as few model calls as possible, with a content-addressed cache,
// retries, an optional fallback provider, and a guard that keeps Hindi pages for Gemini only.
import { PAGE_TYPES, type Box, type Field, type PageRead, type PageType } from '@/lib/types'
import { hashKey, type Cache } from '@/lib/llm'
import { claimReadSchema, PROMPT_VERSION, type RawPage } from './schema'
import type { PreparedPage } from './prepare'

export interface ReaderProvider {
  name: string; model: string
  variant?: string // e.g. thinking level: part of the cache key, since it changes what the model returns
  read(pages: PreparedPage[], refs: string[]): Promise<{ json: unknown; inTokens: number; outTokens: number }>
}

export interface ReadDeps {
  primary: ReaderProvider; fallback: ReaderProvider | null; cache: Cache
  sleep?: (ms: number) => Promise<void>
  onCall?: (c: { provider: string; model: string; inTokens: number; outTokens: number; ms: number }) => Promise<void>
}

export interface ReadResult {
  reads: PageRead[]; provider: string; cached: boolean
  deferredHindi: string[] // "fileId#page" refs left for Gemini to retry
  unreadable: string[]
}

const CHUNK = 12
const BACKOFF_MS = [2000, 8000, 30000]
const pageRef = (p: PreparedPage) => `${p.fileId}#${p.page}`

function retryable(e: unknown): { yes: boolean; afterMs?: number } {
  const err = e as { status?: number; code?: number; headers?: Record<string, string> }
  const status = err.status ?? err.code
  if (status === 429 || (typeof status === 'number' && status >= 500)) {
    const after = Number(err.headers?.['retry-after'])
    return { yes: true, afterMs: Number.isFinite(after) && after > 0 ? after * 1000 : undefined }
  }
  return { yes: false }
}

function toPageRead(p: PreparedPage, raw: RawPage): PageRead {
  const src = (quote: string | null, box: number[] | null) =>
    ({ fileId: p.fileId, page: p.page, box: (box as Box | null) ?? null, quote: quote ?? '' })
  const f = <T>(x: { value: T | null; quote: string | null; box: number[] | null }): Field<T> =>
    x.value === null || x.value === '' ? { value: null, source: null } : { value: x.value, source: src(x.quote, x.box) }
  const type = raw.pageType.trim().toLowerCase()
  const known = (PAGE_TYPES as readonly string[]).includes(type)
  const billKey = raw.billNumber.value?.trim() || pageRef(p)
  return {
    fileId: p.fileId, page: p.page, pageSha: p.sha,
    pageType: (known ? type : 'other') as PageType,
    subtype: known ? raw.subtype : (raw.subtype ?? (type || null)),
    language: raw.language, handwritten: raw.handwritten,
    patientName: f(raw.patientName), age: f(raw.age), gender: f(raw.gender),
    admissionDate: f(raw.admissionDate), dischargeDate: f(raw.dischargeDate), diagnosis: f(raw.diagnosis),
    hospital: f(raw.hospital), billNumber: f(raw.billNumber), billDate: f(raw.billDate), printedTotal: f(raw.printedTotal),
    roomType: f(raw.roomType), roomRate: f(raw.roomRate), roomDays: f(raw.roomDays), dayCare: raw.dayCare ?? null,
    lineItems: raw.lineItems.map((l, i) => ({
      id: `${pageRef(p)}#${i}`, description: l.description, amount: l.amount, qty: l.qty, rate: l.rate,
      billKey, source: src(l.quote, l.box),
    })),
    tamperSigns: raw.tamperSigns,
  }
}

// One provider call for a chunk of pages, validated; one retry on an invalid answer.
async function callValid(provider: ReaderProvider, chunk: PreparedPage[], deps: ReadDeps): Promise<Map<string, RawPage> | null> {
  const refs = chunk.map((_, i) => `P${i + 1}`)
  for (let attempt = 0; attempt < 2; attempt++) {
    const t0 = Date.now()
    const out = await provider.read(chunk, refs)
    await deps.onCall?.({ provider: provider.name, model: provider.model, inTokens: out.inTokens, outTokens: out.outTokens, ms: Date.now() - t0 })
    const parsed = claimReadSchema.safeParse(out.json)
    if (parsed.success) return new Map(parsed.data.pages.map(pg => [pg.ref, pg]))
  }
  return null
}

// Primary with backoff on 429/5xx; the fallback only when the primary stays unavailable.
async function readChunk(chunk: PreparedPage[], deps: ReadDeps): Promise<{ provider: ReaderProvider; pages: Map<string, RawPage> | null }> {
  const sleep = deps.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
  let lastErr: unknown
  for (let attempt = 0; attempt < BACKOFF_MS.length; attempt++) {
    try {
      return { provider: deps.primary, pages: await callValid(deps.primary, chunk, deps) }
    } catch (e) {
      const r = retryable(e)
      if (!r.yes) throw e
      lastErr = e
      if (attempt < BACKOFF_MS.length - 1) await sleep(r.afterMs ?? BACKOFF_MS[attempt])
    }
  }
  if (!deps.fallback) throw lastErr
  return { provider: deps.fallback, pages: await callValid(deps.fallback, chunk, deps) }
}

export async function readClaim(pages: PreparedPage[], deps: ReadDeps): Promise<ReadResult> {
  const result: ReadResult = { reads: [], provider: deps.primary.name, cached: true, deferredHindi: [], unreadable: [] }
  const rawBySha = new Map<string, RawPage>()

  // Cache is per page content, so the same scan inside a different claim or run is never paid for twice.
  const todo: PreparedPage[] = []
  for (const p of pages) {
    const hit = (await deps.cache.get(hashKey(PROMPT_VERSION, deps.primary.variant ?? '', p.sha))) as RawPage | null
    if (hit) rawBySha.set(p.sha, hit)
    else todo.push(p)
  }

  for (let i = 0; i < todo.length; i += CHUNK) {
    result.cached = false
    const chunk = todo.slice(i, i + CHUNK)
    const { provider, pages: got } = await readChunk(chunk, deps)
    result.provider = provider.name
    const isFallback = provider !== deps.primary
    for (const [idx, p] of chunk.entries()) {
      const raw = got?.get(`P${idx + 1}`)
      if (!raw) { result.unreadable.push(pageRef(p)); continue }
      if (isFallback && raw.language.toLowerCase().startsWith('hi')) { result.deferredHindi.push(pageRef(p)); continue }
      rawBySha.set(p.sha, raw)
      if (!isFallback) await deps.cache.set(hashKey(PROMPT_VERSION, deps.primary.variant ?? '', p.sha), raw) // fallback reads are never cached
    }
  }

  for (const p of pages) {
    const raw = rawBySha.get(p.sha)
    if (raw) result.reads.push(toPageRead(p, raw))
  }
  return result
}
