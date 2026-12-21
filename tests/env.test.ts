import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseEnv, envSchema } from '@/lib/env'

const REQUIRED = ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'GEMINI_API_KEY', 'GEMINI_MODEL',
  'CORE_URL', 'CORE_USERNAME', 'CORE_PASSWORD', 'SESSION_SECRET']

describe('env', () => {
  it('names every missing required variable', () => {
    let msg = ''
    try { parseEnv({}) } catch (e) { msg = String(e) }
    for (const k of REQUIRED) expect(msg).toContain(k)
  })

  it('defaults optional flags', () => {
    const full = Object.fromEntries(REQUIRED.map(k => [k, k === 'SUPABASE_URL' || k === 'CORE_URL' ? 'https://x.example' : 'x'.repeat(32)]))
    const env = parseEnv(full)
    expect(env.EVAL_HOOK_ENABLED).toBe(false)
    expect(env.USD_INR).toBe(85)
    expect(env.STORAGE_DRIVER).toBe('supabase')
  })

  it('lists every schema key in .env.example', () => {
    const example = readFileSync('.env.example', 'utf8')
    for (const k of Object.keys(envSchema.shape)) expect(example, k).toMatch(new RegExp(`^${k}=`, 'm'))
  })
})

describe('env from a copied .env.example', () => {
  it('treats empty optional values as unset', () => {
    const full: Record<string, string> = Object.fromEntries(REQUIRED.map(k => [k, k === 'SUPABASE_URL' || k === 'CORE_URL' ? 'https://x.example' : 'x'.repeat(32)]))
    const env = parseEnv({ ...full, FALLBACK_PROVIDER: '', STORAGE_DRIVER: '', USD_INR: '', EVAL_HOOK_ENABLED: '' })
    expect(env.FALLBACK_PROVIDER).toBeUndefined()
    expect(env.STORAGE_DRIVER).toBe('supabase')
    expect(env.USD_INR).toBe(85)
  })
})
