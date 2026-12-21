import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fsStorage, supabaseStorage, type Storage } from '@/lib/storage'

// A fake of the Supabase storage client: just enough surface for the driver.
function fakeSupabase() {
  const m = new Map<string, Uint8Array>()
  const bucket = {
    async upload(p: string, b: Uint8Array) { m.set(p, b); return { error: null } },
    async download(p: string) { const b = m.get(p); return b ? { data: new Blob([Buffer.from(b)]), error: null } : { data: null, error: { message: 'not found' } } },
  }
  return { storage: { from: () => bucket } }
}

const DRIVERS: [string, () => Storage][] = [
  ['fs', () => fsStorage(mkdtempSync(path.join(tmpdir(), 'store-')))],
  ['supabase', () => supabaseStorage(fakeSupabase() as never)],
]

describe.each(DRIVERS)('storage driver %s', (_name, make) => {
  it('round-trips bytes under nested paths', async () => {
    const s = make()
    const bytes = new Uint8Array([37, 80, 68, 70, 0, 255])
    await s.put('runs/abc/file-1', bytes, 'application/pdf')
    expect([...await s.get('runs/abc/file-1')]).toEqual([...bytes])
  })
  it('overwrites on a second put', async () => {
    const s = make()
    await s.put('a/b', new Uint8Array([1]), 'image/png')
    await s.put('a/b', new Uint8Array([2]), 'image/png')
    expect([...await s.get('a/b')]).toEqual([2])
  })
  it('fails clearly for a missing object', async () => {
    await expect(make().get('nope/missing')).rejects.toThrow(/nope\/missing/)
  })
})

it('the fs driver refuses paths that escape its directory', async () => {
  const s = fsStorage(mkdtempSync(path.join(tmpdir(), 'store-')))
  await expect(s.put('../escape', new Uint8Array([1]), 'image/png')).rejects.toThrow(/path/)
})
