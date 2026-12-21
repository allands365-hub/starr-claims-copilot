// Production wiring for the core adapter: HTTP transport, session shared through Postgres, calls audited.
import { db } from '@/lib/db'
import { audit } from '@/lib/audit'
import { coreClient, httpTransport, type CoreClient, type CoreTransport, type SessionStore } from './client'

export function dbSessionStore(): SessionStore {
  return {
    async get() {
      const [row] = await db()`select token, created_at, calls from core_sessions where id = 1`
      return row ? { token: row.token, createdAt: new Date(row.created_at).getTime(), calls: row.calls } : null
    },
    async set(s) {
      if (!s) { await db()`delete from core_sessions where id = 1`; return }
      await db()`insert into core_sessions (id, token, created_at, calls) values (1, ${s.token}, ${new Date(s.createdAt)}, ${s.calls})
        on conflict (id) do update set token = excluded.token, created_at = excluded.created_at, calls = excluded.calls`
    },
  }
}

export function defaultCore(opts: { runId?: string | null; claimId?: string | null; transport?: CoreTransport } = {}): CoreClient {
  return coreClient({
    transport: opts.transport ?? httpTransport(process.env.CORE_URL ?? 'https://d1zpa9eaxy19y4.cloudfront.net/core'),
    store: dbSessionStore(),
    username: process.env.CORE_USERNAME,
    password: process.env.CORE_PASSWORD,
    audit: (op, ms, outcome) => audit({
      actor: 'system', claimId: opts.claimId ?? null, runId: opts.runId ?? null,
      event: `core.${op}`, after: { ms, outcome },
    }),
  })
}
