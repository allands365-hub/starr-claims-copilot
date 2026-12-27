'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

// M7: the claim type, and whether the hospital is in Starr's network. An officer can set the network status, which
// re-runs the claim's adjudication (the co-pay depends on it for claims admitted from 1 Jan 2027).
export function ClaimTypeAndNetwork({ runId, claimType, network, rulesVersion }:
  { runId: string; claimType: 'inpatient' | 'daycare'; network: boolean | null; rulesVersion: string | null }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function set(value: boolean) {
    setBusy(true); setError(null)
    const res = await fetch(`/api/claims/${runId}/network`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ network: value }) })
    setBusy(false)
    if (!res.ok) { setError((await res.json().catch(() => ({}))).error ?? 'Could not save. Try again.'); return }
    router.refresh()
  }

  const chip = 'rounded border px-2 py-0.5 text-xs font-semibold'
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
      <span className={`${chip} ${claimType === 'daycare' ? 'border-stamp/40 bg-stamp-soft text-stamp' : 'border-rule text-muted'}`}>
        {claimType === 'daycare' ? 'Day-care claim' : 'In-patient claim'}
      </span>
      {network === true && <span className={`${chip} border-good/30 bg-good-soft text-good`}>Network hospital</span>}
      {network === false && <span className={`${chip} border-warn/30 bg-warn-soft text-warn`}>Non-network hospital</span>}
      {network === null && <span className={`${chip} border-warn/30 bg-warn-soft text-warn`}>Network status unknown</span>}
      {(network === null || rulesVersion === 'v2') && (
        <span className="flex items-center gap-1 text-muted">
          {network === null ? 'Set it:' : 'Change:'}
          <button disabled={busy || network === true} onClick={() => set(true)} className="rounded border border-rule px-2 py-0.5 text-xs hover:bg-paper disabled:opacity-50">In network</button>
          <button disabled={busy || network === false} onClick={() => set(false)} className="rounded border border-rule px-2 py-0.5 text-xs hover:bg-paper disabled:opacity-50">Not in network</button>
        </span>
      )}
      {error && <span className="text-bad">{error}</span>}
    </div>
  )
}
