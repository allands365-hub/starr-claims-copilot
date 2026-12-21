// Status URL returned by the test hook. Every poll also restarts a run whose self-chain was cut off.
import { after, connection } from 'next/server'
import { getRun, toEvalResponse, advanceLoop } from '@/lib/pipeline/queue'
import { evalHookEnabled } from '@/lib/pipeline/evalHook'

export const maxDuration = 300

export async function GET(_req: Request, { params }: { params: Promise<{ runId: string }> }) {
  await connection()
  if (!evalHookEnabled()) return Response.json({ error: 'Not found' }, { status: 404 })
  const { runId } = await params
  const run = await getRun(runId)
  if (!run) return Response.json({ error: 'Unknown run' }, { status: 404 })
  if (run.status === 'queued' || run.status === 'processing') {
    // advanceLoop returns at once if another invocation holds the lease, so polls never double-run a step.
    const drive = (): void => after(() => advanceLoop(runId, { budgetMs: 270_000, rechain: drive }))
    drive()
  }
  return Response.json(toEvalResponse(run), { headers: { 'Cache-Control': 'no-store' } })
}
