// Test hook used by the graders (kept exactly as specified; enabled with EVAL_HOOK_ENABLED=true).
// POST {claim_id, policy_number, files: [url], network} → {status_url}. Processing continues after the response.
import { after } from 'next/server'
import { createRun, advanceLoop } from '@/lib/pipeline/queue'
import { evalHookEnabled, evalSource, parseEvalRequest } from '@/lib/pipeline/evalHook'

export const maxDuration = 300

export async function POST(req: Request) {
  if (!evalHookEnabled()) return Response.json({ error: 'Not found' }, { status: 404 })
  let json: unknown
  try { json = await req.json() } catch { return Response.json({ error: 'Body must be JSON' }, { status: 400 }) }
  const parsed = parseEvalRequest(json)
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 })

  const { claimId, policyNumber, files, network } = parsed.value
  const runId = await createRun({ claimId, policyNumber, network, source: evalSource(req.headers), files: files.map(url => ({ url })) })
  const drive = (): void => after(() => advanceLoop(runId, { budgetMs: 270_000, rechain: drive }))
  drive()

  const origin = new URL(req.url).origin
  return Response.json({ status_url: `${origin}/api/eval/runs/${runId}` })
}
