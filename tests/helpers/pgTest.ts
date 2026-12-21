// In-process Postgres for tests: PGlite behind a wire-protocol socket, so lib/db.ts uses the same `postgres` client as production.
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import postgres from 'postgres'
import type { AddressInfo } from 'node:net'
import { migrate } from '@/scripts/migrate'
import { setDb } from '@/lib/db'

export interface TestDb { sql: postgres.Sql; stop(): Promise<void> }

export async function startTestDb(): Promise<TestDb> {
  const pg = await PGlite.create()
  const server = new PGLiteSocketServer({ db: pg, port: 0, host: '127.0.0.1' })
  await server.start()
  const port = ((server as unknown as { server: { address(): AddressInfo } }).server.address()).port
  // PGlite is single-connection; max:1 makes the client queue instead of multiplexing.
  const sql = postgres({ host: '127.0.0.1', port, user: 'postgres', password: 'postgres', database: 'postgres', prepare: false, max: 1 })
  await migrate(sql)
  setDb(sql)
  return {
    sql,
    async stop() {
      setDb(null)
      await sql.end({ timeout: 1 })
      await server.stop()
      await pg.close()
    },
  }
}
