import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'

const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : '')
const headings = (md: string) => [...md.matchAll(/^#{1,4} (.+)$/gm)].map(m => m[1].toLowerCase())

describe('submission docs', () => {
  it('README has every section the brief asks for', () => {
    const h = headings(read('README.md'))
    for (const want of ['setup', 'environment', 'test logins', 'feature status', 'ai usage log', 'evals'])
      expect(h.some(x => x.includes(want)), want).toBe(true)
  })

  it('README feature status covers every requirement id', () => {
    const md = read('README.md')
    for (const id of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'G1', 'G2']) expect(md, id).toMatch(new RegExp(`\\|\\s*${id}\\b`))
  })

  it('README documents every environment variable in .env.example', () => {
    const md = read('README.md')
    const keys = [...read('.env.example').matchAll(/^([A-Z_]+)=/gm)].map(m => m[1])
    expect(keys.length).toBeGreaterThan(10)
    for (const k of keys) expect(md, k).toContain(k)
  })

  it('ARCHITECTURE has a diagram, the data model and the trade-offs', () => {
    const md = read('ARCHITECTURE.md')
    expect(md).toContain('```mermaid')
    const h = headings(md)
    for (const want of ['data model', 'trade-offs']) expect(h.some(x => x.includes(want)), want).toBe(true)
  })

  it('rollout plan covers the pilot, metrics, risks and data residency', () => {
    const h = headings(read('docs/ROLLOUT.md'))
    for (const want of ['pilot', 'success metrics', 'risks', 'data residency']) expect(h.some(x => x.includes(want)), want).toBe(true)
  })

  it('every table in the schema appears in the ARCHITECTURE data model', () => {
    const sql = ['db/migrations/001_init.sql'].map(read).join('\n')
    const tables = [...sql.matchAll(/create table (\w+)/g)].map(m => m[1])
    const md = read('ARCHITECTURE.md')
    for (const t of tables) expect(md, t).toContain(`\`${t}\``)
  })
})
