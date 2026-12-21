// Where claim documents are kept. Supabase Storage (Mumbai) on the hosted deployment; a local directory on a
// Docker volume for the on-prem install (STORAGE_DRIVER=fs). Both behave the same (tests/storage.test.ts).
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

export interface Storage {
  put(path: string, bytes: Uint8Array, contentType: string): Promise<void>
  get(path: string): Promise<Uint8Array>
}

const BUCKET = 'claims'

export function supabaseStorage(client: Pick<SupabaseClient, 'storage'>): Storage {
  const bucket = () => client.storage.from(BUCKET)
  return {
    async put(p, bytes, contentType) {
      const { error } = await bucket().upload(p, bytes, { contentType, upsert: true })
      if (error) throw new Error(`storage put ${p}: ${error.message}`)
    },
    async get(p) {
      const { data, error } = await bucket().download(p)
      if (error || !data) throw new Error(`storage get ${p}: ${error?.message ?? 'not found'}`)
      return new Uint8Array(await data.arrayBuffer())
    },
  }
}

export function fsStorage(root: string): Storage {
  const resolve = (p: string) => {
    const full = path.resolve(root, p)
    if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error(`storage: path ${p} escapes the storage directory`)
    return full
  }
  return {
    async put(p, bytes) {
      const full = resolve(p)
      await mkdir(path.dirname(full), { recursive: true })
      await writeFile(full, bytes)
    },
    async get(p) {
      try { return new Uint8Array(await readFile(resolve(p))) } catch (e) {
        throw new Error(`storage get ${p}: ${(e as Error).message}`)
      }
    },
  }
}

let current: Storage | null = null
function storage(): Storage {
  if (!current) {
    if (process.env.STORAGE_DRIVER === 'fs') current = fsStorage(process.env.STORAGE_DIR ?? '/data/claims')
    else {
      const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY
      if (!url || !key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set')
      current = supabaseStorage(createClient(url, key, { auth: { persistSession: false } }))
    }
  }
  return current
}

export const putObject = (p: string, bytes: Uint8Array, contentType: string) => storage().put(p, bytes, contentType)
export const getObject = (p: string) => storage().get(p)
