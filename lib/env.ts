import { z } from 'zod'

const bool = z.enum(['true', 'false']).default('false').transform(v => v === 'true')

export const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  GEMINI_API_KEY: z.string().min(1),
  GEMINI_MODEL: z.string().min(1),
  GEMINI_THINKING: z.enum(['minimal', 'low', 'medium', 'high']).optional(),
  CORE_URL: z.url(),
  CORE_USERNAME: z.string().min(1),
  CORE_PASSWORD: z.string().min(1),
  SESSION_SECRET: z.string().min(32),
  EVAL_HOOK_ENABLED: bool,
  EVAL_INTERNAL_TOKEN: z.string().optional(),
  CRON_SECRET: z.string().optional(),
  OFFICER_PASSWORD: z.string().optional(),
  USD_INR: z.coerce.number().default(85),
  FALLBACK_PROVIDER: z.enum(['openai']).optional(),
  FALLBACK_MODEL: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  DUPLICATE_POOL_INCLUDES_SEED: bool,
  DEMO_LOGIN_HINT: z.string().optional(),
  STORAGE_DRIVER: z.enum(['supabase', 'fs']).default('supabase'),
  STORAGE_DIR: z.string().optional(),
})

export type Env = z.infer<typeof envSchema>

export function parseEnv(src: Record<string, string | undefined>): Env {
  // A blank line copied from .env.example means "unset", not "empty string".
  const cleaned = Object.fromEntries(Object.entries(src).filter(([, v]) => v !== undefined && v !== ''))
  const r = envSchema.safeParse(cleaned)
  if (!r.success) {
    const bad = r.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')
    throw new Error(`Invalid environment: ${bad}`)
  }
  return r.data
}

// Parsed lazily so importing a module never crashes a test that doesn't need the full environment.
let cached: Env | null = null
export function env(): Env {
  return (cached ??= parseEnv(process.env))
}
