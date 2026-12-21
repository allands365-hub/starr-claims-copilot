import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const BUCKET = 'claims'
let client: SupabaseClient | null = null

function sb(): SupabaseClient {
  if (!client) {
    const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!url || !key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set')
    client = createClient(url, key, { auth: { persistSession: false } })
  }
  return client
}

export async function putObject(path: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const { error } = await sb().storage.from(BUCKET).upload(path, bytes, { contentType, upsert: true })
  if (error) throw new Error(`storage put ${path}: ${error.message}`)
}

export async function getObject(path: string): Promise<Uint8Array> {
  const { data, error } = await sb().storage.from(BUCKET).download(path)
  if (error || !data) throw new Error(`storage get ${path}: ${error?.message}`)
  return new Uint8Array(await data.arrayBuffer())
}

export async function signedUrl(path: string, seconds = 600): Promise<string> {
  const { data, error } = await sb().storage.from(BUCKET).createSignedUrl(path, seconds)
  if (error || !data) throw new Error(`storage sign ${path}: ${error?.message}`)
  return data.signedUrl
}
