import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { startTestDb, type TestDb } from './helpers/pgTest'
import { buildChatContext, answer, ChatLimit, CHAT_LIMIT } from '@/lib/chat'
import type { TextLLM } from '@/lib/reason/categorise'

let t: TestDb
beforeAll(async () => { t = await startTestDb() })
afterAll(async () => { await t.stop() })
beforeEach(async () => { await t.sql`truncate claims, runs, files, pages, claim_state, audit_events cascade` })

async function runWithPage(claimId: string, patient: string, fileId: string) {
  const runId = crypto.randomUUID()
  await t.sql`insert into claims (claim_id) values (${claimId}) on conflict do nothing`
  await t.sql`insert into runs (run_id, claim_id, source, policy_number, total_steps, status) values (${runId}, ${claimId}, 'seed', 'STH1', 9, 'ready')`
  await t.sql`insert into files (file_id, run_id, name) values (${fileId}, ${runId}, 'bill.pdf')`
  const read = { pageType: 'bill', patientName: { value: patient }, lineItems: [{ description: 'Room rent', amount: 6000 }] }
  await t.sql`insert into pages (run_id, file_id, page, page_sha, page_type, status, read) values (${runId}, ${fileId}, 1, ${'sha' + fileId}, 'bill', 'read', ${t.sql.json(read as never)})`
  await t.sql`insert into claim_state (run_id, policy) values (${runId}, ${t.sql.json({ plan: 'family' } as never)})`
  return runId
}

const llm = (json: unknown): TextLLM & { prompts: string[] } => {
  const f = { name: 'gemini', model: 'm', prompts: [] as string[], async json(p: string) { f.prompts.push(p); return { json, inTokens: 1, outTokens: 1 } } }
  return f
}

describe('claim chat', () => {
  it('the context holds this claim only', async () => {
    const a = await runWithPage('CLM1', 'Geeta Menon', '11111111-1111-1111-1111-111111111111')
    await runWithPage('CLM2', 'Rakesh Sharma', '22222222-2222-2222-2222-222222222222')
    const ctx = await buildChatContext(a)
    expect(ctx).toContain('Geeta Menon')
    expect(ctx).not.toContain('Rakesh Sharma')
    expect(ctx).toContain('Room rent limit') // the plan's clause text is included
  })

  it('keeps only citations to pages of this claim', async () => {
    const a = await runWithPage('CLM1', 'Geeta Menon', '11111111-1111-1111-1111-111111111111')
    const fake = llm({ text: 'The room was charged at 6000.', cites: [{ fileId: '11111111-1111-1111-1111-111111111111', page: 1 }, { fileId: '22222222-2222-2222-2222-222222222222', page: 1 }, { fileId: '11111111-1111-1111-1111-111111111111', page: 9 }] })
    const r = await answer(a, 'officer1', 'What was the room charge?', { llm: fake })
    expect(r.cites).toEqual([{ fileId: '11111111-1111-1111-1111-111111111111', page: 1 }])
    expect(fake.prompts[0]).toContain('What was the room charge?')
  })

  it('records each question and answer in the audit trail', async () => {
    const a = await runWithPage('CLM1', 'Geeta Menon', '11111111-1111-1111-1111-111111111111')
    await answer(a, 'officer1', 'Who is the patient?', { llm: llm({ text: 'Geeta Menon.', cites: [] }) })
    const ev = await t.sql`select actor, event, reason from audit_events where run_id = ${a} order by id`
    expect(ev.map(e => e.event)).toEqual(['chat.question', 'chat.answer'])
  })

  it(`stops after ${CHAT_LIMIT} questions per officer per claim`, async () => {
    const a = await runWithPage('CLM1', 'Geeta Menon', '11111111-1111-1111-1111-111111111111')
    const fake = llm({ text: 'ok', cites: [] })
    for (let i = 0; i < CHAT_LIMIT; i++) await answer(a, 'officer1', `q${i}`, { llm: fake })
    await expect(answer(a, 'officer1', 'one more', { llm: fake })).rejects.toBeInstanceOf(ChatLimit)
    await expect(answer(a, 'officer2', 'my first', { llm: fake })).resolves.toBeTruthy()
  })
})
