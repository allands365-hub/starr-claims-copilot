// Officer chat about one claim. The model sees only this claim's pages (as read), its computed result and the
// plan's policy wording, must cite the pages it used, and never changes anything: it answers, the officer decides.
import { z } from 'zod'
import { db } from '@/lib/db'
import { audit } from '@/lib/audit'
import { loadRules } from '@/lib/rules/config'
import type { TextLLM } from '@/lib/reason/categorise'
import type { Plan } from '@/lib/types'

export const CHAT_LIMIT = 20
export class ChatLimit extends Error {}

export async function buildChatContext(runId: string): Promise<string> {
  const sql = db()
  const [run] = await sql`select r.claim_id, r.result, r.rules_version, s.policy, s.adjudication, s.fraud, s.reasons
    from runs r left join claim_state s on s.run_id = r.run_id where r.run_id = ${runId}`
  const pages = await sql`select file_id, page, page_type, read from pages where run_id = ${runId} and read is not null order by file_id, page`
  const plan = run?.policy?.plan as Plan | undefined
  const clauses = plan ? loadRules(run.rules_version ?? 'v1').plans[plan].clauses : {}
  const strip = (r: Record<string, unknown>) => JSON.stringify(r, (k, v) => (k === 'box' || k === 'source' || k === 'pageSha' ? undefined : v))
  return [
    `Claim ${run?.claim_id}. Policy: ${JSON.stringify(run?.policy ?? null)}`,
    `Copilot result: ${JSON.stringify(run?.result ?? null)}. Reasons: ${JSON.stringify(run?.reasons ?? [])}`,
    `Line-by-line adjudication: ${JSON.stringify(run?.adjudication?.lines ?? [])} adjustments: ${JSON.stringify(run?.adjudication?.adjustments ?? [])}`,
    `Fraud signals: ${JSON.stringify(run?.fraud ?? [])}`,
    'Policy wording:', ...Object.entries(clauses).map(([id, t]) => `${id} ${t}`),
    'Documents (as read):', ...pages.map(p => `[file ${p.file_id} page ${p.page}, ${p.page_type}] ${strip(p.read)}`),
  ].join('\n')
}

const answerSchema = z.object({ text: z.string(), cites: z.array(z.object({ fileId: z.string(), page: z.number() })) })

export async function answer(runId: string, officerId: string, question: string, deps: { llm: TextLLM }) {
  const sql = db()
  const [{ n }] = await sql`select count(*)::int as n from audit_events where run_id = ${runId} and actor = ${officerId} and event = 'chat.question'`
  if (n >= CHAT_LIMIT) throw new ChatLimit(`You have asked ${CHAT_LIMIT} questions about this claim; that is the limit.`)
  const [run] = await sql`select claim_id from runs where run_id = ${runId}`
  await audit({ actor: officerId, claimId: run?.claim_id ?? null, runId, event: 'chat.question', reason: question.slice(0, 1000) })

  const prompt = `You help a health insurance claims officer understand ONE claim. Use only the material below.
If the material does not answer the question, say so. Never invent amounts or decisions; the payable amount and decision come from the rules engine and the officer.
Cite every document page you rely on as {fileId, page}. Answer in at most 120 words.

${await buildChatContext(runId)}

Officer's question: ${question}`
  const r = await deps.llm.json(prompt, z.toJSONSchema(answerSchema))
  const parsed = answerSchema.safeParse(r.json)
  const out = parsed.success ? parsed.data : { text: 'I could not produce an answer. Try rephrasing the question.', cites: [] }
  // Only citations that point at a page of this claim survive.
  const valid = new Set((await sql`select file_id, page from pages where run_id = ${runId}`).map(p => `${p.file_id}#${p.page}`))
  const cites = out.cites.filter(c => valid.has(`${c.fileId}#${c.page}`))
  await audit({ actor: 'system', claimId: run?.claim_id ?? null, runId, event: 'chat.answer', reason: out.text.slice(0, 2000), model: deps.llm.model, after: { cites } })
  return { text: out.text, cites }
}
