// Approve or override a claim's decision. The value of [id] is a run id.
import { after } from 'next/server'
import { ActionError, handleAction } from '@/lib/workbench/actions'
import { advanceLoop } from '@/lib/pipeline/queue'
import { currentOfficer } from '@/lib/session'

export const maxDuration = 120

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const officer = await currentOfficer()
  if (!officer) return Response.json({ error: 'Sign in first' }, { status: 401 })
  const { id } = await params
  try {
    await handleAction(id, officer.officerId, await req.json())
  } catch (e) {
    if (e instanceof ActionError) return Response.json({ error: e.message }, { status: 400 })
    throw e
  }
  after(() => advanceLoop(id, { budgetMs: 100_000 })) // pushes the decision to the core and reconciles
  return Response.json({ ok: true })
}
