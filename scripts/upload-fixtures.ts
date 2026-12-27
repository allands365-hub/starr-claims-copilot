// Uploads pack claims to the public `eval-fixtures` bucket so the eval hook can be exercised with real URLs.
// Usage: npx tsx --env-file=.env.local scripts/upload-fixtures.ts CLM001 [CLM002 ...]   → prints hook request bodies
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { sniffMime } from '../lib/reader/prepare'

export async function uploadClaim(claimId: string, pack = 'data/pack') {
  const sb = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const index = JSON.parse(readFileSync(path.join(pack, 'claims_index.json'), 'utf8')) as { claim_id: string; policy_number: string; files: string[] }[]
  const entry = index.find(c => c.claim_id === claimId)
  if (!entry) throw new Error(`${claimId} not in index`)
  const urls: string[] = []
  for (const name of entry.files) {
    const bytes = readFileSync(path.join(pack, 'claims', claimId, name))
    const key = `${claimId}/${name}`
    const { error } = await sb.storage.from('eval-fixtures').upload(key, bytes, { contentType: sniffMime(new Uint8Array(bytes)) ?? undefined, upsert: true })
    if (error) throw new Error(`${key}: ${error.message}`)
    urls.push(sb.storage.from('eval-fixtures').getPublicUrl(key).data.publicUrl)
  }
  return { claim_id: claimId, policy_number: entry.policy_number, files: urls, network: (entry as { network?: boolean }).network ?? true }
}

async function main() {
  for (const id of process.argv.slice(2)) console.log(JSON.stringify(await uploadClaim(id)))
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/upload-fixtures.ts')) main().catch(e => { console.error(e); process.exit(1) })
