// Keeps the workbench behind officer sign-in. The graders' eval hook, health and cron stay public.
import { NextResponse, type NextRequest } from 'next/server'
import { SESSION_COOKIE, verifySession } from '@/lib/auth'

export async function proxy(req: NextRequest) {
  const session = await verifySession(req.cookies.get(SESSION_COOKIE)?.value)
  if (session) return NextResponse.next()
  if (req.nextUrl.pathname.startsWith('/api/')) return NextResponse.json({ error: 'Sign in first' }, { status: 401 })
  const login = new URL('/login', req.url)
  login.searchParams.set('next', req.nextUrl.pathname + req.nextUrl.search)
  return NextResponse.redirect(login)
}

export const config = {
  matcher: ['/', '/queue/:path*', '/claims/:path*', '/metrics/:path*', '/audit/:path*', '/api/claims/:path*', '/api/files/:path*'],
}
