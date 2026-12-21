import Link from 'next/link'
import { Suspense } from 'react'
import { queue } from '@/lib/workbench/data'
import { ago, decisionLabel, flagLabel, inr, missingLabel } from '@/lib/format'
import { UploadClaim } from '@/components/UploadClaim'
import { AutoRefresh } from '@/components/AutoRefresh'

type Search = { view?: string; q?: string }

const VIEWS: [string, string][] = [['open', 'Waiting for an officer'], ['flagged', 'Flagged or queried'], ['decided', 'Decided'], ['all', 'All claims']]

async function Queue({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  const view = sp.view ?? 'open'
  const rows = await queue({ status: view === 'open' || view === 'decided' ? view : undefined, flagged: view === 'flagged', q: sp.q })
  const busy = rows.some(r => r.status === 'queued' || r.status === 'processing')
  return (
    <>
      {busy && <AutoRefresh seconds={5} />}
      <div className="flex flex-wrap items-end gap-3">
        <nav className="flex gap-1 rounded-lg border border-rule bg-surface p-1 text-sm">
          {VIEWS.map(([v, label]) => (
            <Link key={v} href={`/queue?view=${v}`} aria-current={v === view ? 'page' : undefined}
              className={`rounded-md px-3 py-1.5 ${v === view ? 'bg-ink text-white' : 'text-muted hover:text-ink'}`}>{label}</Link>
          ))}
        </nav>
        <form className="ml-auto">
          <input type="hidden" name="view" value={view} />
          <input name="q" defaultValue={sp.q} placeholder="Find a claim id or patient" aria-label="Find a claim id or patient"
            className="w-64 rounded border border-rule bg-surface px-3 py-1.5 text-sm" />
        </form>
      </div>

      <div className="mt-4 overflow-x-auto rounded-lg border border-rule bg-surface">
        <table className="w-full text-sm">
          <thead className="border-b border-rule text-left text-muted">
            <tr>
              <th className="px-4 py-2.5 font-medium">Claim</th>
              <th className="px-4 py-2.5 font-medium">Patient</th>
              <th className="px-4 py-2.5 font-medium">Copilot says</th>
              <th className="px-4 py-2.5 text-right font-medium">Billed</th>
              <th className="px-4 py-2.5 text-right font-medium">Payable</th>
              <th className="px-4 py-2.5 font-medium">Needs attention</th>
              <th className="px-4 py-2.5 font-medium">Officer</th>
              <th className="px-4 py-2.5 text-right font-medium">Waiting</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={8} className="px-4 py-10 text-center text-muted">No claims here. Upload one above, or switch to All claims.</td></tr>
            )}
            {rows.map(r => (
              <tr key={r.runId} className="border-b border-rule last:border-0 hover:bg-paper">
                <td className="px-4 py-2.5"><Link href={`/claims/${r.runId}`} className="font-semibold text-stamp hover:underline">{r.claimId}</Link>
                  {r.source !== 'eval' && <span className="ml-2 text-xs text-muted">{r.source === 'seed' ? 'pack' : r.source}</span>}</td>
                <td className="px-4 py-2.5">{r.patient ?? '—'}</td>
                <td className="px-4 py-2.5">
                  {r.status === 'ready' ? <span className={r.decision === 'query' ? 'font-semibold text-warn' : r.decision === 'reject' ? 'font-semibold text-bad' : 'font-semibold'}>{decisionLabel[r.decision!]}</span>
                    : r.status === 'failed' ? <span className="font-semibold text-bad">Failed</span>
                      : <span className="text-muted">Reading {r.progress}/{r.totalSteps}</span>}
                </td>
                <td className="amount px-4 py-2.5">{inr(r.billed)}</td>
                <td className="amount px-4 py-2.5 font-semibold">{r.status === 'ready' ? inr(r.payable) : '—'}</td>
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap gap-1">
                    {r.flags.map(f => <span key={f} className="rounded bg-warn-soft px-1.5 py-0.5 text-xs text-warn">{flagLabel[f] ?? f}</span>)}
                    {r.missing.map(m => <span key={m} className="rounded bg-paper px-1.5 py-0.5 text-xs text-muted">{missingLabel[m] ?? m}</span>)}
                  </div>
                </td>
                <td className="px-4 py-2.5">{r.officerDecision ? decisionLabel[r.officerDecision] : <span className="text-muted">Not yet</span>}</td>
                <td className="amount px-4 py-2.5 text-muted">{r.decidedAt ? 'done' : ago(r.receivedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

export default function QueuePage(props: { searchParams: Promise<Search> }) {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Claims queue</h1>
          <p className="mt-1 text-sm text-muted">The copilot reads the documents and proposes a payable amount. Every number links back to the page it came from.</p>
        </div>
        <UploadClaim />
      </div>
      <Suspense fallback={<p className="text-muted">Loading claims…</p>}><Queue {...props} /></Suspense>
    </div>
  )
}
