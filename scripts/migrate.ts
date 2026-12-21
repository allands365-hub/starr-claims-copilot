// Applies db/migrations/*.sql in name order, once each. Usage: npx tsx --env-file=.env.local scripts/migrate.ts
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type postgres from 'postgres'

export async function migrate(sql: postgres.Sql, dir = path.join(process.cwd(), 'db/migrations')): Promise<string[]> {
  await sql`create table if not exists _migrations (name text primary key, at timestamptz not null default now())`
  const done = new Set((await sql`select name from _migrations`).map(r => r.name as string))
  const applied: string[] = []
  for (const name of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue
    await sql.begin(async tx => {
      await tx.unsafe(readFileSync(path.join(dir, name), 'utf8'))
      await tx`insert into _migrations (name) values (${name})`
    })
    applied.push(name)
  }
  return applied
}

async function main() {
  const { db } = await import('../lib/db')
  const sql = db()
  const applied = await migrate(sql)
  console.log(applied.length ? `applied: ${applied.join(', ')}` : 'up to date')
  await sql.end()
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/migrate.ts')) {
  main().catch(e => { console.error(e); process.exit(1) })
}
