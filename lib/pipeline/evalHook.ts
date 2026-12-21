// Parsing for the graders' test hook: POST /api/eval/claims {claim_id, policy_number, files, network}.
import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { MAX_FILES } from './queue'

const body = z.object({
  claim_id: z.string().trim().min(1).max(64),
  policy_number: z.string().trim().min(1).max(64),
  files: z.array(z.url()).min(1).max(MAX_FILES),
  network: z.boolean().optional().default(false),
})

export type EvalRequest = { claimId: string; policyNumber: string; files: string[]; network: boolean }

export function parseEvalRequest(input: unknown): { ok: true; value: EvalRequest } | { ok: false; error: string } {
  const r = body.safeParse(input)
  if (!r.success) return { ok: false, error: r.error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') }
  return { ok: true, value: { claimId: r.data.claim_id, policyNumber: r.data.policy_number, files: r.data.files, network: r.data.network } }
}

// Our own eval runs (npm run eval --live) are tagged so they never enter the duplicate-bill pool.
export function evalSource(headers: Headers): 'eval' | 'internal_eval' {
  const want = process.env.EVAL_INTERNAL_TOKEN ?? '', got = headers.get('x-eval-internal-token') ?? ''
  if (!want || got.length !== want.length) return 'eval'
  return timingSafeEqual(Buffer.from(got), Buffer.from(want)) ? 'internal_eval' : 'eval'
}

export const evalHookEnabled = () => process.env.EVAL_HOOK_ENABLED === 'true'
