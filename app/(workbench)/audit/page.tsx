import Link from 'next/link'
import { Suspense } from 'react'
import { db } from '@/lib/db'
import { when } from '@/lib/format'

type Search = { claim?: string; actor?: string; event?: string }

// What happened, by whom, with the before and after for every automated and human decision.
async function Trail({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  const sql = db()
  const rows = await sql`
    select a.at, a.actor, a.claim_id, a.run_id, a.event, a.reason, a.before, a.after, a.rules_version, a.model
    from audit_events a left join runs r on r.run_id = a.run_id
    where coalesce(r.source, '') <> 'internal_eval'
      ${sp.claim ? sql`and a.claim_id ilike ${'%' + sp.claim + '%'}` : sql``}
      ${sp.actor === 'officers' ? sql`and a.actor <> 'system'` : sp.actor === 'system' ? sql`and a.actor = 'system'` : sql``}
      ${sp.event ? sql`and a.event ilike ${sp.event + '%'}` : sql``}
    order by a.id desc limit 300`
  const brief = (v: unknown) => {
    if (!v) return null
    const o = v as Record<string, unknown>
    if ('decision' in o) return `${o.decision}, ₹${Number(o.payable ?? o.payable_amount ?? 0).toLocaleString('en-IN')}`
    return JSON.stringify(v).slice(0, 120)
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-rule bg-surface">
      <table className="w-full text-sm">
        <thead className="border-b border-rule text-left text-muted">
          <tr><th className="px-4 py-2.5 font-medium">When</th><th className="px-4 py-2.5 font-medium">Who</th><th className="px-4 py-2.5 font-medium">Claim</th>
            <th className="px-4 py-2.5 font-medium">What</th><th className="px-4 py-2.5 font-medium">Change</th><th className="px-4 py-2.5 font-medium">Reason</th></tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={6} className="px-4 py-10 text-center text-muted">Nothing matches these filters.</td></tr>}
          {rows.map((a, i) => (
            <tr key={i} className={`border-b border-rule align-top last:border-0 ${a.actor !== 'system' ? 'bg-stamp-soft/50' : ''}`}>
              <td className="whitespace-nowrap px-4 py-2 text-muted">{when(new Date(a.at).toISOString())}</td>
              <td className="px-4 py-2">{a.actor}</td>
              <td className="px-4 py-2">{a.run_id ? <Link href={`/claims/${a.run_id}`} className="text-stamp hover:underline">{a.claim_id}</Link> : '—'}</td>
              <td className="px-4 py-2 font-medium">{a.event}{a.model && <span className="block text-xs font-normal text-muted">{a.model}</span>}{a.rules_version && <span className="block text-xs font-normal text-muted">rules {a.rules_version}</span>}</td>
              <td className="px-4 py-2">{a.before && <span className="text-muted line-through">{brief(a.before)}</span>} {brief(a.after)}</td>
              <td className="max-w-md px-4 py-2 text-muted">{a.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function AuditPage(props: { searchParams: Promise<Search> }) {
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Audit trail</h1>
          <p className="mt-1 text-sm text-muted">Every reading, rule, decision, override and core call, newest first. Officer actions are tinted.</p>
        </div>
        <form className="flex flex-wrap gap-2 text-sm">
          <input name="claim" placeholder="Claim id" aria-label="Claim id" className="w-32 rounded border border-rule bg-surface px-2 py-1.5" />
          <select name="actor" aria-label="Who" className="rounded border border-rule bg-surface px-2 py-1.5">
            <option value="">Everyone</option><option value="officers">Officers only</option><option value="system">Copilot only</option>
          </select>
          <select name="event" aria-label="What" className="rounded border border-rule bg-surface px-2 py-1.5">
            <option value="">All events</option><option value="decision">Decisions</option><option value="core">Core system calls</option>
            <option value="read">Document reading</option><option value="step.gave_up">Failures</option>
          </select>
          <button className="rounded bg-ink px-3 py-1.5 text-white">Filter</button>
        </form>
      </div>
      <Suspense fallback={<p className="text-muted">Loading…</p>}><Trail {...props} /></Suspense>
    </div>
  )
}
