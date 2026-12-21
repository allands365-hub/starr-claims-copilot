import { connection } from 'next/server'
import { db } from '@/lib/db'

export async function GET() {
  // Cache Components would otherwise prerender this GET at build time; connection() forces request time.
  await connection()
  try {
    const [row] = await db()`select 1 as ok`
    return Response.json({ ok: true, db: row.ok === 1 })
  } catch (e) {
    return Response.json({ ok: false, error: String(e) }, { status: 503 })
  }
}
