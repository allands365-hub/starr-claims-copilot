import { it, expect, beforeAll, afterAll } from 'vitest'
import { startTestDb, type TestDb } from '../helpers/pgTest'
import { dbSessionStore } from '@/lib/core/default'

let t: TestDb
beforeAll(async () => { t = await startTestDb() })
afterAll(async () => { await t.stop() })

it('persists, updates and clears the shared core session', async () => {
  const store = dbSessionStore()
  expect(await store.get()).toBeNull()
  await store.set({ token: 'abc', createdAt: 1_700_000_000_000, calls: 0 })
  await store.set({ token: 'abc', createdAt: 1_700_000_000_000, calls: 5 })
  expect(await store.get()).toEqual({ token: 'abc', createdAt: 1_700_000_000_000, calls: 5 })
  await store.set(null)
  expect(await store.get()).toBeNull()
})
