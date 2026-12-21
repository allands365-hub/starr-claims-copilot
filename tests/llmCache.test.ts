import { it, expect } from 'vitest'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileCache, layeredCache, memoryCache } from '@/lib/llm'

it('fileCache round-trips values across instances, one JSON file per key', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cache-'))
  await fileCache(dir).set('abc', { a: [1, 2] })
  expect(await fileCache(dir).get('abc')).toEqual({ a: [1, 2] })
  expect(await fileCache(dir).get('missing')).toBeNull()
  expect(readdirSync(dir)).toEqual(['abc.json'])
})

it('layeredCache reads through the layers and writes to all of them', async () => {
  const a = memoryCache(), b = memoryCache()
  await b.set('k', 1)
  const both = layeredCache(a, b)
  expect(await both.get('k')).toBe(1)
  await both.set('n', 2)
  expect([await a.get('n'), await b.get('n')]).toEqual([2, 2])
})
