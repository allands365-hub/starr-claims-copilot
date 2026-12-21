import { it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { planSeed } from '@/scripts/seed-pack'

it('plans one seed run for every claim in the pack index, with all its files', () => {
  // The full pack is not committed; a clean clone checks the committed gold subset instead.
  const dir = existsSync('data/pack/claims_index.json') ? 'data/pack' : 'evals/gold'
  const index = JSON.parse(readFileSync(`${dir}/claims_index.json`, 'utf8')) as { claim_id: string; policy_number: string; files: string[] }[]
  const plan = planSeed(index, dir)
  expect(plan).toHaveLength(index.length)
  for (const [i, p] of plan.entries()) {
    expect(p.claimId).toBe(index[i].claim_id)
    expect(p.policyNumber).toBe(index[i].policy_number)
    expect(p.files.map(f => f.split('/').pop())).toEqual(index[i].files)
  }
})
