import postgres from 'postgres'

// One pool per process. prepare:false because Supabase's transaction pooler (port 6543) can't hold prepared statements.
let pool: postgres.Sql | null = null

export function db(): postgres.Sql {
  if (!pool) {
    const url = process.env.DATABASE_URL
    if (!url) throw new Error('DATABASE_URL is not set')
    pool = postgres(url, { prepare: false, max: 5, idle_timeout: 20, connect_timeout: 15, onnotice: () => {} })
  }
  return pool
}

// Tests swap in a PGlite-backed connection.
export function setDb(sql: postgres.Sql | null) {
  pool = sql
}
