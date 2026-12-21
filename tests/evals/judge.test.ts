import { it, expect } from 'vitest'
import { judgeDiagnosis, judgeCitation, JudgeCacheMiss } from '@/lib/evals/judge'
import { memoryCache } from '@/lib/llm'
import type { TextLLM } from '@/lib/reason/categorise'

const fake = (json: unknown): TextLLM & { calls: number } => {
  const f = { name: 'gemini', model: 'm', calls: 0, async json() { f.calls++; return { json, inTokens: 1, outTokens: 1 } } }
  return f
}

it('exact diagnosis matches need no model', async () => {
  const llm = fake({ verdict: 'different' })
  expect(await judgeDiagnosis('Dengue Fever', 'Dengue fever', { llm, cache: memoryCache() })).toBe('same')
  expect(llm.calls).toBe(0)
})

it('asks the model once for a non-trivial diagnosis pair, then reads the cache', async () => {
  const cache = memoryCache(), llm = fake({ verdict: 'narrower' })
  expect(await judgeDiagnosis('Dengue fever with thrombocytopenia', 'Dengue fever', { llm, cache })).toBe('narrower')
  expect(await judgeDiagnosis('Dengue fever with thrombocytopenia', 'Dengue fever', { llm, cache })).toBe('narrower')
  expect(llm.calls).toBe(1)
})

it('offline mode never calls a model and reports the miss', async () => {
  await expect(judgeDiagnosis('Typhoid', 'Dengue fever', { llm: null, cache: memoryCache() })).rejects.toBeInstanceOf(JudgeCacheMiss)
})

it('judges whether a clause supports a line reason', async () => {
  const llm = fake({ supports: true, why: '5.1 lists gloves' })
  expect(await judgeCitation('Gloves', '"Gloves" is listed as non-payable.', 'Non-payable items. ... gloves ...', { llm, cache: memoryCache() }))
    .toEqual({ supports: true, why: '5.1 lists gloves' })
})

it('an invalid verdict counts as "different", never as a pass', async () => {
  expect(await judgeDiagnosis('X', 'Y', { llm: fake({ verdict: 'maybe' }), cache: memoryCache() })).toBe('different')
})
