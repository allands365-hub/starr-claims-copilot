// LLM bookkeeping shared by the reader, the reasoning step and the evals: a content-addressed cache,
// a call log with cost, and the price table.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { db } from '@/lib/db'

export interface Cache { get(key: string): Promise<unknown | null>; set(key: string, v: unknown): Promise<void> }

export function memoryCache(): Cache {
  const m = new Map<string, unknown>()
  return { async get(k) { return m.has(k) ? m.get(k)! : null }, async set(k, v) { m.set(k, v) } }
}

export function dbCache(): Cache {
  return {
    async get(k) {
      const [row] = await db()`select value from llm_cache where key = ${k}`
      return row ? row.value : null
    },
    async set(k, v) {
      await db()`insert into llm_cache (key, value) values (${k}, ${db().json(v as never)}) on conflict (key) do update set value = excluded.value, at = now()`
    },
  }
}

// Committed cache for the offline evals (evals/cache): one JSON file per key, synthetic data only.
export function fileCache(dir: string): Cache {
  return {
    async get(k) {
      try { return JSON.parse(readFileSync(path.join(dir, `${k}.json`), 'utf8')) } catch { return null }
    },
    async set(k, v) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(path.join(dir, `${k}.json`), JSON.stringify(v, null, 1))
    },
  }
}

// First hit wins on read; writes go to every layer (e.g. database + committed eval cache).
export function layeredCache(...layers: Cache[]): Cache {
  return {
    async get(k) {
      for (const l of layers) { const v = await l.get(k); if (v !== null) return v }
      return null
    },
    async set(k, v) { for (const l of layers) await l.set(k, v) },
  }
}

export const hashKey = (...parts: string[]) => createHash('sha256').update(parts.join('\u0000')).digest('hex')

// USD per million tokens (input, output incl. thinking). Unknown models cost n/a, never a guess.
export const PRICES: Record<string, { inPerM: number; outPerM: number }> = {
  'gemini-3.5-flash': { inPerM: 1.5, outPerM: 9.0 }, // same rate as tools/ocr-eval PRICES
}

export function costUsd(model: string, inTokens: number, outTokens: number): number | null {
  const p = PRICES[model]
  return p ? (inTokens * p.inPerM + outTokens * p.outPerM) / 1e6 : null
}

export interface LlmCall {
  runId: string | null; purpose: 'read' | 'reason' | 'chat' | 'judge'; provider: string; model: string
  inTokens: number; outTokens: number; ms: number; cached: boolean
}

export async function logLlmCall(c: LlmCall): Promise<void> {
  const cost = c.cached ? 0 : costUsd(c.model, c.inTokens, c.outTokens) ?? 0
  await db()`insert into llm_calls (run_id, purpose, provider, model, in_tokens, out_tokens, ms, cached, cost_usd)
    values (${c.runId}, ${c.purpose}, ${c.provider}, ${c.model}, ${c.inTokens}, ${c.outTokens}, ${c.ms}, ${c.cached}, ${cost})`
}
