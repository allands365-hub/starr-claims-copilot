// Loads the 60 pack claims into the database as seed runs (workbench data), using the real pipeline.
// Idempotent: claims that already have a seed run are skipped.
// Usage: npx tsx --env-file=.env.local scripts/seed-pack.ts [--dir data/pack] [--only CLM001,CLM002]
import { readFileSync } from 'node:fs'
import path from 'node:path'

export interface SeedPlan { claimId: string; policyNumber: string; files: string[] }

export function planSeed(index: { claim_id: string; policy_number: string; files: string[] }[], dir: string): SeedPlan[] {
  return index.map(c => ({ claimId: c.claim_id, policyNumber: c.policy_number, files: c.files.map(f => path.posix.join(dir.replace(/\\/g, '/'), 'claims', c.claim_id, f)) }))
}

async function main() {
  const arg = (n: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined)
  const dir = arg('--dir') ?? 'data/pack', only = arg('--only')?.split(',')
  const [{ db }, { createRun, advanceLoop, getRun, setPipelineDeps }, { sniffMime }, { dbCache, fileCache, layeredCache }] = await Promise.all([
    import('../lib/db'), import('../lib/pipeline/queue'), import('../lib/reader/prepare'), import('../lib/llm'),
  ])
  // Reuse the committed eval reads (same page content, same cache key) before paying for a new read.
  setPipelineDeps({ cache: layeredCache(dbCache(), fileCache('evals/cache/llm')) })
  const index = JSON.parse(readFileSync(path.join(dir, 'claims_index.json'), 'utf8'))
  const done = new Set((await db()`select claim_id from runs where source = 'seed' and status = 'ready'`).map(r => r.claim_id))
  for (const p of planSeed(index, dir)) {
    if (only && !only.includes(p.claimId)) continue
    if (done.has(p.claimId)) { console.log(`${p.claimId} already seeded`); continue }
    const files = p.files.map(f => {
      const bytes = new Uint8Array(readFileSync(f))
      return { upload: { name: path.basename(f), bytes, mime: sniffMime(bytes) ?? 'application/octet-stream' } }
    })
    const runId = await createRun({ claimId: p.claimId, policyNumber: p.policyNumber, network: true, source: 'seed', files })
    await advanceLoop(runId, { budgetMs: 600_000 })
    const run = await getRun(runId)
    console.log(`${p.claimId} ${run?.status} ${run?.result?.decision ?? ''} ${run?.result?.payable_amount ?? ''} [${run?.result?.fraud_flags ?? ''}]`)
  }
  await db().end()
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/seed-pack.ts')) main().catch(e => { console.error(e); process.exit(1) })
