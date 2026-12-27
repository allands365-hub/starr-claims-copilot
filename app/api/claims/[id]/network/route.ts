// M7: an officer sets whether the claim's hospital is in Starr's network. The value of [id] is a run id.
import { after } from 'next/server'
import { z } from 'zod'
import { advanceLoop, setNetwork } from '@/lib/pipeline/queue'
import { currentOfficer } from '@/lib/session'

export const maxDuration = 120
const body = z.object({ network: z.boolean() })

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const officer = await currentOfficer()
  if (!officer) return Response.json({ error: 'Sign in first' }, { status: 401 })
  const parsed = body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Send {"network": true | false}' }, { status: 400 })
  const { id } = await params
  try {
    await setNetwork(id, officer.officerId, parsed.data.network)
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 })
  }
  after(() => advanceLoop(id, { budgetMs: 100_000 })) // re-adjudicate with the network status
  return Response.json({ ok: true })
}
