// Officer upload: a new claim from several files. Processing continues after the response.
import { after } from 'next/server'
import { advanceLoop, handleUpload, UploadError } from '@/lib/pipeline/queue'
import { currentOfficer } from '@/lib/session'

export const maxDuration = 300

export async function POST(req: Request) {
  const officer = await currentOfficer()
  if (!officer) return Response.json({ error: 'Sign in first' }, { status: 401 })
  try {
    const { runId } = await handleUpload(await req.formData())
    const drive = (): void => after(() => advanceLoop(runId, { budgetMs: 270_000, rechain: drive }))
    drive()
    return Response.json({ runId })
  } catch (e) {
    if (e instanceof UploadError) return Response.json({ error: e.message }, { status: 400 })
    throw e
  }
}
