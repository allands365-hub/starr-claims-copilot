// Puts each bill line in a category the rules engine understands, and maps the diagnosis to the policy's
// waiting-period groups. Keywords from the rules config decide first; the LLM only sees what they can't
// place, and every citation it returns is checked against the real policy text.
import { z } from 'zod'
import { CATEGORIES, type Category, type CategorisedLine, type DiagnosisMap, type LineItem, type Plan } from '@/lib/types'
import { clauseText, type RulesConfig } from '@/lib/rules/config'
import { hashKey, type Cache } from '@/lib/llm'

export interface TextLLM {
  name: string; model: string
  json(prompt: string, schema: object): Promise<{ json: unknown; inTokens: number; outTokens: number }>
}

// Bump when the prompt changes: it is part of the cache key.
export const REASON_PROMPT_VERSION = 'reason-v2'

const words = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `
// Whole-word match, also accepting a plural ("Diagnostics" matches "diagnostic").
const has = (text: string, kw: string) => {
  const t = words(text), k = words(kw)
  return t.includes(k) || t.includes(`${k.trimEnd()}s `)
}

// ICU before room rent ("ICU room rent"), packages before their parts.
const ORDER: Category[] = ['icu_room_rent', 'room_rent', 'cataract_package', 'anaesthetist', 'surgeon', 'ot', 'nursing',
  'doctor_visit', 'implant', 'consumable', 'diagnostic', 'pharmacy']

export function keywordCategory(description: string, cfg: RulesConfig): Category | null {
  if (cfg.nonPayableKeywords.some(k => has(description, k))) return 'non_payable'
  return ORDER.find(c => cfg.categoryKeywords[c].some(k => has(description, k))) ?? null
}

const GROUPS: [DiagnosisMap['waitingGroup'], string[]][] = [
  ['cataract', ['cataract', 'phaco', 'phacoemulsification', 'intraocular lens']],
  ['hernia', ['hernia', 'hernioplasty', 'herniorrhaphy']],
  ['knee', ['knee replacement', 'total knee', 'tkr', 'knee arthroplasty']],
  ['hysterectomy', ['hysterectomy']],
  ['kidney_stone', ['kidney stone', 'renal stone', 'renal calculus', 'calculus', 'nephrolithiasis', 'urolithiasis', 'ureteric stone']],
]
const ACCIDENT = ['fracture', 'accident', 'rta', 'injury', 'trauma', 'dislocation', 'burn']
const SURGICAL = /(ectomy|otomy|ostomy|plasty|scopy|scopic|pexy|tripsy|surgery|surgical|repair|replacement|implant)/i

export function keywordDiagnosis(diagnosis: string | null): (Omit<DiagnosisMap, 'clauseIds'> & { certain: boolean }) | null {
  if (!diagnosis) return null
  const group = GROUPS.find(([, kws]) => kws.some(k => has(diagnosis, k)))?.[0] ?? 'none'
  const accident = ACCIDENT.some(k => has(diagnosis, k))
  const cataractEyes = group === 'cataract' ? (/bilateral|both eyes/i.test(diagnosis) ? 2 : 1) : 0
  // A named procedure we can't place might still be a waiting-period one, so it goes to the LLM.
  const certain = group !== 'none' || accident || !SURGICAL.test(diagnosis)
  return { waitingGroup: group, accident, cataractEyes, certain }
}

const llmAnswer = z.object({
  lines: z.array(z.object({ id: z.string(), category: z.string(), clauseIds: z.array(z.string()), citation: z.string() })),
  diagnosis: z.object({
    waitingGroup: z.string(), accident: z.boolean(), cataractEyes: z.number(), clauseIds: z.array(z.string()), citation: z.string(),
  }).nullable(),
})

function prompt(cfg: RulesConfig, plan: Plan, lines: LineItem[], diagnosis: string | null) {
  const clauses = Object.entries(cfg.plans[plan].clauses).map(([id, t]) => `${id} ${t}`).join('\n')
  return `You classify hospital bill lines for a health insurance policy. You do not compute amounts or decide claims.

Policy clauses:
${clauses}

For each line, choose a category from: ${CATEGORIES.join(', ')}.
- non_payable only for items clause 5.1 lists. room_rent / icu_room_rent for bed or room charges.
- clauseIds: the clause ids that govern the line. citation: a short phrase copied word for word from one of those clauses.
${diagnosis ? `\nAlso map the diagnosis "${diagnosis}": waitingGroup is one of cataract, hernia, knee, hysterectomy, kidney_stone, none (per clause 3.2); accident true if caused by an accident or injury; cataractEyes is the number of eyes operated (0 if not cataract).` : '\nSet diagnosis to null.'}

Lines:
${lines.map((l, i) => `L${i + 1}: ${l.description} (INR ${l.amount})`).join('\n')}`
}

function checkCitation(cfg: RulesConfig, plan: Plan, clauseIds: string[], citation: string) {
  const ids = clauseIds.filter(id => cfg.plans[plan].clauses[id])
  const real = ids.some(id => citation.trim().length >= 4 && clauseText(cfg, plan, id).toLowerCase().includes(citation.trim().toLowerCase()))
  return { clauseIds: ids, citation: real ? citation.trim() : ids[0] ? clauseText(cfg, plan, ids[0]) : '' }
}

export async function categorise(lines: LineItem[], diagnosis: string | null, plan: Plan, cfg: RulesConfig,
  deps: { llm: TextLLM | null; cache: Cache; onCall?: (c: { provider: string; model: string; inTokens: number; outTokens: number; ms: number }) => Promise<void> },
): Promise<{ lines: CategorisedLine[]; diagnosis: DiagnosisMap; llmCalled: boolean }> {
  const out = new Map<string, CategorisedLine>()
  const unknown: LineItem[] = []
  for (const l of lines) {
    const c = keywordCategory(l.description, cfg)
    if (!c) { unknown.push(l); continue }
    const ids = c === 'non_payable' ? ['5.1'] : []
    out.set(l.id, { ...l, category: c, days: null, by: 'rule', clauseIds: ids, citation: ids[0] ? clauseText(cfg, plan, ids[0]) : '' })
  }

  const kd = keywordDiagnosis(diagnosis)
  let dx: DiagnosisMap = kd
    ? { waitingGroup: kd.waitingGroup, accident: kd.accident, cataractEyes: kd.cataractEyes, clauseIds: kd.waitingGroup !== 'none' ? ['3.2'] : [] }
    : { waitingGroup: 'none', accident: false, cataractEyes: 0, clauseIds: [] }
  const askDiagnosis = !!kd && !kd.certain

  let llmCalled = false
  if (unknown.length || askDiagnosis) {
    if (!deps.llm) throw new Error('LLM needed to categorise lines but none configured')
    // Keyed on what the lines say, not their ids (which carry per-run file ids), so a reprocessed or resent claim hits.
    const key = hashKey(REASON_PROMPT_VERSION, cfg.version, plan, JSON.stringify(unknown.map(l => [l.description, l.amount])), askDiagnosis ? diagnosis! : '')
    let answer = (await deps.cache.get(key)) as z.infer<typeof llmAnswer> | null
    if (!answer) {
      const t0 = Date.now()
      const r = await deps.llm.json(prompt(cfg, plan, unknown, askDiagnosis ? diagnosis : null), z.toJSONSchema(llmAnswer))
      await deps.onCall?.({ provider: deps.llm.name, model: deps.llm.model, inTokens: r.inTokens, outTokens: r.outTokens, ms: Date.now() - t0 })
      const parsed = llmAnswer.safeParse(r.json)
      if (!parsed.success) throw new Error('Invalid categorisation answer from LLM')
      answer = parsed.data
      await deps.cache.set(key, answer)
      llmCalled = true
    }
    for (const [i, l] of unknown.entries()) {
      const a = answer.lines.find(x => x.id === `L${i + 1}`)
      const category = (CATEGORIES as readonly string[]).includes(a?.category ?? '') ? (a!.category as Category) : 'other_payable'
      const cite = checkCitation(cfg, plan, a?.clauseIds ?? [], a?.citation ?? '')
      out.set(l.id, { ...l, category, days: null, by: 'llm', ...cite })
    }
    if (askDiagnosis && answer.diagnosis) {
      const d = answer.diagnosis
      const groups = ['cataract', 'hernia', 'knee', 'hysterectomy', 'kidney_stone', 'none']
      dx = {
        waitingGroup: (groups.includes(d.waitingGroup) ? d.waitingGroup : 'none') as DiagnosisMap['waitingGroup'],
        accident: d.accident, cataractEyes: Math.max(0, Math.min(2, Math.round(d.cataractEyes))),
        clauseIds: checkCitation(cfg, plan, d.clauseIds, d.citation).clauseIds,
      }
    }
  }
  return { lines: lines.map(l => out.get(l.id)!), diagnosis: dx, llmCalled }
}
