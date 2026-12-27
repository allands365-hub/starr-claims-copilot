import Link from 'next/link'
import { Suspense } from 'react'
import { currentOfficer } from '@/lib/session'

async function Officer() {
  const o = await currentOfficer()
  return (
    <form action="/api/logout" method="post" className="flex items-center gap-3 text-sm">
      <span className="text-muted">{o?.name}</span>
      <button className="rounded px-2 py-1 text-muted hover:bg-rule/60 hover:text-ink">Sign out</button>
    </form>
  )
}

export default function WorkbenchLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen">
      <header className="border-b border-rule bg-surface">
        <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-x-8 gap-y-2 px-5 py-3">
          <Link href="/queue" className="text-[15px] font-extrabold tracking-tight">
            Starr <span className="font-medium text-muted">claims copilot</span>
          </Link>
          <nav className="flex gap-1 text-sm">
            {[['/queue', 'Queue'], ['/metrics', 'Turnaround'], ['/audit', 'Audit trail']].map(([href, label]) => (
              <Link key={href} href={href} className="rounded px-3 py-1.5 text-muted hover:bg-paper hover:text-ink">{label}</Link>
            ))}
          </nav>
          <div className="ml-auto"><Suspense><Officer /></Suspense></div>
        </div>
      </header>
      <main className="mx-auto max-w-[1500px] px-5 py-6">{children}</main>
    </div>
  )
}
