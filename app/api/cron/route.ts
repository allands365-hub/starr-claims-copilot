// Daily Vercel cron: a real query keeps the free Supabase project from pausing, and stalled runs are restarted.
import { connection } from 'next/server'
import { db } from '@/lib/db'
import { advanceLoop, dueRuns } from '@/lib/pipeline/queue'

export const maxDuration = 300

export async function GET(req: Request) {
  await connection()
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const [{ runs }] = await db()`select count(*)::int as runs from runs`
  const due = await dueRuns(20)
  const deadline = Date.now() + 240_000
  for (const id of due) {
    if (Date.now() > deadline) break
    await advanceLoop(id, { budgetMs: Math.max(10_000, deadline - Date.now()) })
  }
  return Response.json({ ok: true, runs, healed: due.length })
}
