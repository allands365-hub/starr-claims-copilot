// Container start-up migration (plain JS, no build step): applies db/migrations/*.sql once each, in order.
// Same behaviour as scripts/migrate.ts (tests, local development). Named differently so module resolution of
// 'scripts/migrate' never picks this file (it connects on import).
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import postgres from 'postgres'

const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, onnotice: () => {} })
const dir = path.join(process.cwd(), 'db/migrations')
await sql`create table if not exists _migrations (name text primary key, at timestamptz not null default now())`
const done = new Set((await sql`select name from _migrations`).map(r => r.name))
for (const name of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
  if (done.has(name)) continue
  await sql.begin(async tx => {
    await tx.unsafe(readFileSync(path.join(dir, name), 'utf8'))
    await tx`insert into _migrations (name) values (${name})`
  })
  console.log(`migrated ${name}`)
}
await sql.end()
