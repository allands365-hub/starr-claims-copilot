import { NextResponse } from 'next/server'
import { checkLogin, cookieOptionsFor, ensureOfficers, safeNext, SESSION_COOKIE, signSession } from '@/lib/auth'
import { audit } from '@/lib/audit'

export async function POST(req: Request) {
  const form = await req.formData()
  const officerId = String(form.get('officer') ?? '').trim().toLowerCase()
  const next = String(form.get('next') ?? '/queue')
  await ensureOfficers()
  const session = await checkLogin(officerId, String(form.get('password') ?? ''))
  const back = new URL('/login', req.url)
  if (!session) {
    back.searchParams.set('error', '1')
    return NextResponse.redirect(back, 303)
  }
  await audit({ actor: session.officerId, claimId: null, runId: null, event: 'officer.signed_in' })
  const res = NextResponse.redirect(new URL(safeNext(next, req.url), req.url), 303)
  res.cookies.set(SESSION_COOKIE, await signSession(session), cookieOptionsFor(req))
  return res
}
