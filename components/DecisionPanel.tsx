'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import type { ClaimView } from '@/lib/workbench/data'
import { decisionLabel, inr, when } from '@/lib/format'

export function DecisionPanel({ view }: { view: ClaimView }) {
  const router = useRouter()
  const { run } = view
  const [mode, setMode] = useState<'idle' | 'override'>('idle')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [decision, setDecision] = useState(run.result?.decision ?? 'partial')
  const [payable, setPayable] = useState(String(run.result?.payable_amount ?? 0))
  const [reason, setReason] = useState('')

  async function send(body: object) {
    setBusy(true); setError(null)
    const res = await fetch(`/api/claims/${run.runId}/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const out = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(out.error ?? 'Could not save the decision. Try again.'); return }
    setMode('idle'); setReason('')
    router.refresh()
  }

  const latest = view.submissions.at(-1)
  return (
    <div className="rounded-lg border border-rule bg-surface">
      <h2 className="border-b border-rule px-5 py-3 font-semibold">Officer decision</h2>
      <div className="space-y-4 p-5 text-sm">
        {view.actions.length > 0 && (
          <ol className="space-y-1.5">
            {view.actions.map((a, i) => (
              <li key={i}>
                <span className="font-medium">{a.officerId}</span> {a.kind === 'approve' ? 'approved' : 'overrode to'} {decisionLabel[a.decision]}, {inr(a.payable)}
                <span className="text-muted">, {when(a.at)}</span>{a.reason && <span className="block text-muted">“{a.reason}”</span>}
              </li>
            ))}
          </ol>
        )}

        {run.status === 'ready' && mode === 'idle' && (
          <div className="flex flex-wrap gap-2">
            <button disabled={busy} onClick={() => send({ kind: 'approve' })} className="rounded bg-stamp px-4 py-2 font-semibold text-white disabled:opacity-60">
              Approve {decisionLabel[run.result!.decision].toLowerCase()}, {inr(run.result!.payable_amount)}
            </button>
            <button onClick={() => setMode('override')} className="rounded border border-rule px-4 py-2 font-semibold hover:bg-paper">Override</button>
          </div>
        )}

        {mode === 'override' && (
          <form onSubmit={e => { e.preventDefault(); send({ kind: 'override', decision, payable: Math.round(Number(payable)), reason }) }} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <label className="font-medium">Decision
                <select value={decision} onChange={e => setDecision(e.target.value as typeof decision)} className="mt-1 w-full rounded border border-rule px-2 py-1.5">
                  {Object.entries(decisionLabel).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              <label className="font-medium">Payable (₹)
                <input type="number" min={0} step={1} value={payable} onChange={e => setPayable(e.target.value)} className="amount mt-1 w-full rounded border border-rule px-2 py-1.5" />
              </label>
            </div>
            <label className="block font-medium">Reason (kept in the audit trail)
              <textarea required minLength={10} value={reason} onChange={e => setReason(e.target.value)} rows={3}
                placeholder="What you checked and why the copilot's figure is wrong" className="mt-1 w-full rounded border border-rule px-2 py-1.5" />
            </label>
            <div className="flex gap-2">
              <button disabled={busy} className="rounded bg-stamp px-4 py-2 font-semibold text-white disabled:opacity-60">{busy ? 'Saving…' : 'Save override'}</button>
              <button type="button" onClick={() => setMode('idle')} className="rounded px-3 py-2 text-muted hover:text-ink">Cancel</button>
            </div>
          </form>
        )}
        {error && <p className="rounded bg-bad-soft px-3 py-2 text-bad">{error}</p>}

        <div className="border-t border-rule pt-3 text-muted">
          {latest ? (
            <p>Sent to the core system as {decisionLabel[latest.decision.toLowerCase()] ?? latest.decision}, {inr(latest.payable)}: reference <span className="font-medium text-ink">{latest.referenceNumber}</span>, status {latest.coreStatus}.
              {latest.reconcileOk === true && <span className="text-good"> Core record matches.</span>}
              {latest.reconcileOk === false && <span className="text-bad"> Core record differs: {latest.reconcileNote}.</span>}
            </p>
          ) : run.source === 'officer' && !run.decidedAt ? <p>Goes to the core system once an officer decides.</p>
            : run.source === 'seed' && !run.decidedAt ? <p>Pack claim: goes to the core system once an officer decides.</p> : <p>Waiting to be sent to the core system.</p>}
        </div>
      </div>
    </div>
  )
}
