// The signed-in officer for the current request (route handlers and server components).
import { cookies } from 'next/headers'
import { SESSION_COOKIE, verifySession, type Session } from '@/lib/auth'

export async function currentOfficer(): Promise<Session | null> {
  return verifySession((await cookies()).get(SESSION_COOKIE)?.value)
}
