// Officer sign-in for the pilot: five seeded officer accounts, bcrypt passwords, a signed HS256 session cookie.
import { SignJWT, jwtVerify } from 'jose'
import bcrypt from 'bcryptjs'
import { db } from '@/lib/db'

export const SESSION_COOKIE = 'starr_session'
const TTL_SECONDS = 12 * 3600

export interface Session { officerId: string; name: string }

const key = () => {
  const s = process.env.SESSION_SECRET
  if (!s || s.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters')
  return new TextEncoder().encode(s)
}

export async function signSession(s: Session): Promise<string> {
  return new SignJWT({ name: s.name }).setProtectedHeader({ alg: 'HS256' }).setSubject(s.officerId)
    .setIssuedAt().setExpirationTime(`${TTL_SECONDS}s`).sign(key())
}

export async function verifySession(token: string | undefined | null): Promise<Session | null> {
  if (!token) return null
  try {
    const { payload } = await jwtVerify(token, key(), { algorithms: ['HS256'] })
    return payload.sub ? { officerId: payload.sub, name: String(payload.name ?? payload.sub) } : null
  } catch { return null }
}

// The pilot's five officers, created on first use with OFFICER_PASSWORD (see README for the test logins).
export async function ensureOfficers(): Promise<void> {
  const [{ n }] = await db()`select count(*)::int as n from officers`
  if (n > 0) return
  const password = process.env.OFFICER_PASSWORD
  if (!password) throw new Error('OFFICER_PASSWORD is not set')
  const hash = await bcrypt.hash(password, 10)
  for (let i = 1; i <= 5; i++) {
    await db()`insert into officers (officer_id, display_name, password_hash) values (${`officer${i}`}, ${`Officer ${i}`}, ${hash}) on conflict do nothing`
  }
}

export async function checkLogin(officerId: string, password: string): Promise<Session | null> {
  const [o] = await db()`select officer_id, display_name, password_hash from officers where officer_id = ${officerId}`
  if (!o || !(await bcrypt.compare(password, o.password_hash))) return null
  return { officerId: o.officer_id, name: o.display_name }
}

// Where to go after sign-in: only a path on this site. Resolving first and comparing origins catches
// "//host", "/\host" (browsers read the backslash as a slash) and absolute URLs alike.
export function safeNext(next: string, requestUrl: string): string {
  if (!next || /[\\\u0000-\u001f]/.test(next)) return '/queue'
  try {
    const base = new URL(requestUrl)
    const target = new URL(next, base)
    return target.origin === base.origin && next.startsWith('/') ? target.pathname + target.search : '/queue'
  } catch { return '/queue' }
}

// Secure cookies only over https (behind a TLS proxy too); an on-prem install reached over plain http still works.
export function cookieOptionsFor(req: Request) {
  const https = new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https'
  return { httpOnly: true, secure: https, sameSite: 'lax' as const, path: '/', maxAge: TTL_SECONDS }
}
