// M7: whether a hospital is in Starr's network. The test hook sends it with every claim; officer uploads take it
// from what we already know about the hospital, and an officer sets it when it is still unknown.
import { db } from '@/lib/db'

export const hospitalKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

export async function lookupNetwork(hospital: string | null | undefined): Promise<boolean | null> {
  if (!hospital) return null
  const [row] = await db()`select network from hospital_network where hospital_key = ${hospitalKey(hospital)}`
  return row ? row.network : null
}

// An officer's answer always wins over what was learned from claims.
export async function rememberNetwork(hospital: string | null | undefined, network: boolean, source: 'claim' | 'officer') {
  if (!hospital) return
  await db()`insert into hospital_network (hospital_key, hospital, network, source) values (${hospitalKey(hospital)}, ${hospital}, ${network}, ${source})
    on conflict (hospital_key) do update set network = excluded.network, source = excluded.source, updated_at = now()
    where hospital_network.source = 'claim' or excluded.source = 'officer'`
}
