// LLM judges, used only by the evals and only where equality can't judge: is an extracted diagnosis the same
// condition as the gold one, and does the cited clause actually support a line's reason? Never on the claim path.
import { z } from 'zod'
import { hashKey, type Cache } from '@/lib/llm'
import type { TextLLM } from '@/lib/reason/categorise'

export const JUDGE_PROMPT_VERSION = 'judge-v1'
export class JudgeCacheMiss extends Error {}

type Deps = { llm: TextLLM | null; cache: Cache }
export type DiagnosisVerdict = 'same' | 'broader' | 'narrower' | 'different'

async function cached<T>(key: string, deps: Deps, ask: (llm: TextLLM) => Promise<T>): Promise<T> {
  const hit = await deps.cache.get(key)
  if (hit !== null) return hit as T
  if (!deps.llm) throw new JudgeCacheMiss(`No cached judgement for ${key.slice(0, 12)}; run the eval with --record`)
  const v = await ask(deps.llm)
  await deps.cache.set(key, v)
  return v
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

export async function judgeDiagnosis(pred: string, gold: string, deps: Deps): Promise<DiagnosisVerdict> {
  if (norm(pred) === norm(gold)) return 'same'
  return cached(hashKey(JUDGE_PROMPT_VERSION, 'dx', pred, gold), deps, async llm => {
    const r = await llm.json(
      `Compare two diagnoses for the same hospital stay.\nExtracted: "${pred}"\nReference: "${gold}"\n`
      + 'Answer "same" if they name the same condition (wording, abbreviations or codes aside), "narrower" if the extracted one is the same condition with extra detail, '
      + '"broader" if it is less specific, "different" if it is another condition.',
      z.toJSONSchema(z.object({ verdict: z.string() })))
    const v = (r.json as { verdict?: string } | null)?.verdict
    return (['same', 'broader', 'narrower', 'different'].includes(v ?? '') ? v : 'different') as DiagnosisVerdict
  })
}

export async function judgeCitation(line: string, reason: string, clauseText: string, deps: Deps): Promise<{ supports: boolean; why: string }> {
  return cached(hashKey(JUDGE_PROMPT_VERSION, 'cite', line, reason, clauseText), deps, async llm => {
    const r = await llm.json(
      `A claims system deducted money from a hospital bill line and cited a policy clause.\nBill line: "${line}"\nReason given: "${reason}"\nCited clause text: "${clauseText}"\n`
      + 'Does the clause text, read plainly, support the reason for this line? Answer supports true or false, with a one-sentence why.',
      z.toJSONSchema(z.object({ supports: z.boolean(), why: z.string() })))
    const j = r.json as { supports?: unknown; why?: unknown } | null
    return { supports: j?.supports === true, why: typeof j?.why === 'string' ? j.why : '' }
  })
}
