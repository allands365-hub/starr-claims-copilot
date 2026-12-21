import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readdirSync } from 'node:fs'
import { startTestDb, type TestDb } from './helpers/pgTest'
import { migrate } from '@/scripts/migrate'
import { audit } from '@/lib/audit'

let t: TestDb
beforeAll(async () => { t = await startTestDb() })
afterAll(async () => { await t.stop() })

describe('migrations', () => {
  it('records every migration file once', async () => {
    const files = readdirSync('db/migrations').filter(f => f.endsWith('.sql')).sort()
    const rows = await t.sql`select name from _migrations order by name`
    expect(rows.map(r => r.name)).toEqual(files)
  })

  it('is idempotent', async () => {
    expect(await migrate(t.sql)).toEqual([])
  })

  it('creates the tables the pipeline relies on', async () => {
    const want = ['claims', 'runs', 'files', 'pages', 'claim_state', 'jobs', 'officers', 'officer_actions',
      'core_sessions', 'core_submissions', 'audit_events', 'llm_calls', 'llm_cache']
    const rows = await t.sql`select table_name from information_schema.tables where table_schema = 'public'`
    const have = new Set(rows.map(r => r.table_name))
    for (const name of want) expect(have.has(name), name).toBe(true)
  })

  it('audit() appends a row with JSON before/after', async () => {
    await audit({ actor: 'system', claimId: 'CLM001', runId: null, event: 'test', before: { a: 1 }, after: { a: 2 } })
    const [row] = await t.sql`select actor, event, before, after from audit_events where event = 'test'`
    expect(row).toMatchObject({ actor: 'system', event: 'test', before: { a: 1 }, after: { a: 2 } })
  })
})
