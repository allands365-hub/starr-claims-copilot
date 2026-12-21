// Everything the pipeline talks to, behind one swappable object: production wiring by default,
// fakes in tests and the offline eval.
import type { Cache } from '@/lib/llm'
import type { CoreClient } from '@/lib/core/client'
import type { ReaderProvider } from '@/lib/reader'
import type { TextLLM } from '@/lib/reason/categorise'
import type { PageMime } from '@/lib/reader/prepare'

export interface PipelineDeps {
  storage: { put(path: string, bytes: Uint8Array, mime: string): Promise<void>; get(path: string): Promise<Uint8Array> }
  fetchFile(url: string): Promise<{ bytes: Uint8Array; mime: PageMime }>
  reader(): { primary: ReaderProvider; fallback: ReaderProvider | null }
  llm(): TextLLM | null
  core(ctx: { runId: string; claimId: string }): CoreClient
  cache: Cache
  today(): string // ISO date, for "date in the future" checks
  sleep(ms: number): Promise<void>
  backoffMs: number[] // wait before retry n of a failed step
  deferMs: number[] // waits for Gemini to come back for a Hindi page
}

let current: PipelineDeps | null = null
let overrides: Partial<PipelineDeps> = {}

async function productionDeps(): Promise<PipelineDeps> {
  const [{ putObject, getObject }, { fetchFile }, { geminiReader }, { fallbackReader }, { geminiText }, { defaultCore }, { dbCache }] = await Promise.all([
    import('@/lib/storage'), import('./fetchFile'), import('@/lib/reader/gemini'), import('@/lib/reader/openai'),
    import('@/lib/reason/gemini'), import('@/lib/core/default'), import('@/lib/llm'),
  ])
  return {
    storage: { put: putObject, get: getObject },
    fetchFile: url => fetchFile(url),
    reader: () => ({ primary: geminiReader(), fallback: fallbackReader() }),
    llm: () => geminiText(),
    core: ({ runId, claimId }) => defaultCore({ runId, claimId }),
    cache: dbCache(),
    today: () => new Date().toISOString().slice(0, 10),
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    backoffMs: [2_000, 8_000, 30_000],
    deferMs: [60_000, 300_000, 900_000],
  }
}

export async function deps(): Promise<PipelineDeps> {
  current ??= await productionDeps() // a failed import throws and is retried on the next call, never cached
  return { ...current, ...overrides }
}

export function setPipelineDeps(d: Partial<PipelineDeps>) {
  overrides = { ...overrides, ...d }
}

export function resetPipelineDeps() {
  overrides = {}
}
