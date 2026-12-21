// Ask a question about one claim. The value of [id] is a run id.
import { z } from 'zod'
import { answer, ChatLimit } from '@/lib/chat'
import { geminiText } from '@/lib/reason/gemini'
import { currentOfficer } from '@/lib/session'

export const maxDuration = 60
const body = z.object({ question: z.string().trim().min(3).max(500) })

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const officer = await currentOfficer()
  if (!officer) return Response.json({ error: 'Sign in first' }, { status: 401 })
  const { id } = await params
  const parsed = body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Ask a question of 3 to 500 characters' }, { status: 400 })
  try {
    return Response.json(await answer(id, officer.officerId, parsed.data.question, { llm: geminiText() }))
  } catch (e) {
    if (e instanceof ChatLimit) return Response.json({ error: e.message }, { status: 429 })
    throw e
  }
}
