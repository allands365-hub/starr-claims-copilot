import { Suspense } from 'react'

async function LoginForm({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const sp = await searchParams
  return (
    <form action="/api/login" method="post" className="w-full max-w-sm space-y-4 rounded-lg border border-rule bg-surface p-7">
      <div>
        <h1 className="text-xl font-bold">Sign in to the claims workbench</h1>
        <p className="mt-1 text-sm text-muted">Starr Health pilot. Use your officer id, for example officer1.</p>
        {/* Only on a demo deployment holding synthetic data: the hint comes from the environment, never the code. */}
        {process.env.DEMO_LOGIN_HINT && <p className="mt-2 rounded bg-paper px-3 py-2 text-sm">{process.env.DEMO_LOGIN_HINT}</p>}
      </div>
      {sp.error && <p className="rounded bg-bad-soft px-3 py-2 text-sm text-bad">That officer id and password don&apos;t match. Check both and try again.</p>}
      <input type="hidden" name="next" value={sp.next ?? '/queue'} />
      <label className="block text-sm font-medium">Officer id
        <input name="officer" required autoComplete="username" className="mt-1 w-full rounded border border-rule px-3 py-2" />
      </label>
      <label className="block text-sm font-medium">Password
        <input name="password" type="password" required autoComplete="current-password" className="mt-1 w-full rounded border border-rule px-3 py-2" />
      </label>
      <button className="w-full rounded bg-stamp px-4 py-2 font-semibold text-white hover:brightness-110">Sign in</button>
    </form>
  )
}

export default function LoginPage(props: { searchParams: Promise<{ error?: string; next?: string }> }) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <Suspense><LoginForm {...props} /></Suspense>
    </main>
  )
}
