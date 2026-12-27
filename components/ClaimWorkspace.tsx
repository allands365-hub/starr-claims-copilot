'use client'
import { useMemo, useState } from 'react'
import type { ClaimView } from '@/lib/workbench/data'
import type { Source } from '@/lib/types'
import { decisionLabel, flagLabel, inr, missingLabel, when } from '@/lib/format'
import { PageViewer } from './PageViewer'
import { DecisionPanel } from './DecisionPanel'
import { ClaimChat } from './ClaimChat'
import { ClaimTypeAndNetwork } from './ClaimTypeAndNetwork'

const FIELD_LABELS: [keyof NonNullable<ClaimView['fields']>, string][] = [
  ['patient_name', 'Patient'], ['age', 'Age'], ['admission_date', 'Admitted'], ['discharge_date', 'Discharged'],
  ['diagnosis', 'Diagnosis'], ['hospital', 'Hospital'], ['bill_number', 'Bill number'], ['total_billed', 'Total billed'],
]

const PAGE_TYPE: Record<string, string> = { bill: 'Bill', discharge: 'Discharge summary', prescription: 'Prescription', id: 'ID card', other: 'Other' }

export function ClaimWorkspace({ view, clauses }: { view: ClaimView; clauses: Record<string, string> }) {
  const { run, fields, adjudication: adj, fraud, policy } = view
  // Open on the bill: it is where most of the numbers come from.
  const ORDER = ['bill', 'discharge', 'id', 'prescription', 'other']
  const opening = [...view.pages].sort((x, y) => ORDER.indexOf(x.pageType ?? 'other') - ORDER.indexOf(y.pageType ?? 'other'))[0]
  const firstPage = opening ? { fileId: opening.fileId, page: opening.page, box: null, quote: '' } : null
  const [focus, setFocus] = useState<Source | null>(firstPage)
  const [clause, setClause] = useState<string | null>(null)
  const lineById = useMemo(() => new Map(view.lines.map(l => [l.id, l])), [view.lines])

  const show = (s: Source | null | undefined) => { if (s) setFocus(s) }
  const ClauseChips = ({ ids }: { ids: string[] }) => (
    <span className="inline-flex flex-wrap gap-1">
      {ids.map(id => (
        <button key={id} onClick={() => setClause(id)} title={`Read clause ${id}`}
          className="rounded border border-stamp/30 bg-stamp-soft px-1.5 text-xs font-semibold text-stamp hover:border-stamp">{id}</button>
      ))}
    </span>
  )

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      {/* Left: the documents, with the source of whatever was clicked highlighted. */}
      <section className="lg:sticky lg:top-4 lg:self-start">
        <div className="mb-2 flex flex-wrap gap-1.5">
          {view.pages.map(p => {
            const active = focus?.fileId === p.fileId && focus.page === p.page
            return (
              <button key={`${p.fileId}#${p.page}`} onClick={() => setFocus({ fileId: p.fileId, page: p.page, box: null, quote: '' })}
                className={`rounded border px-2 py-1 text-xs ${active ? 'border-ink bg-ink text-white' : 'border-rule bg-surface text-muted hover:text-ink'}`}>
                {PAGE_TYPE[p.pageType ?? ''] ?? (p.status === 'read' ? 'Page' : 'Unread')}{p.handwritten ? ', handwritten' : ''}
                {p.tamperSigns.length > 0 && <span className="ml-1 text-warn" title={p.tamperSigns.join('; ')}>!</span>}
              </button>
            )
          })}
        </div>
        {focus ? <PageViewer source={focus} pageLabel={view.pages.find(p => p.fileId === focus.fileId && p.page === focus.page)} />
          : <div className="rounded-lg border border-dashed border-rule p-10 text-center text-muted">No pages have been read yet.</div>}
      </section>

      {/* Right: what the copilot concluded, and why. */}
      <section className="space-y-5">
        <header className="rounded-lg border border-rule bg-surface p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold">{run.claimId}</h1>
              <p className="mt-1 text-sm text-muted">
                Policy {run.policyNumber}{policy && <>, {policy.plan === 'smart' ? 'Smart Health' : policy.plan === 'family' ? 'Family Floater' : 'Senior Care'}, sum insured {inr(policy.sumInsured)}, member {policy.memberName}</>}
              </p>
              <p className="text-sm text-muted">Received {when(run.receivedAt)}{run.rulesVersion && <>, rules {run.rulesVersion}</>}</p>
              <ClaimTypeAndNetwork runId={run.runId} claimType={run.claimType} network={run.network} rulesVersion={run.rulesVersion} />
            </div>
            {run.status === 'ready' && run.result ? (
              <div className="flex flex-col items-end text-right">
                <span className="stamp" data-decision={run.result.decision}>{decisionLabel[run.result.decision]}</span>
                <p className="mt-3 text-sm text-muted">Payable</p>
                <p className="amount text-3xl font-bold">{inr(run.result.payable_amount)}</p>
                <p className="amount text-sm text-muted">of {inr(adj?.totalBilled ?? run.result.fields.total_billed)} billed</p>
              </div>
            ) : run.status === 'failed' ? <p className="max-w-xs rounded bg-bad-soft p-3 text-sm text-bad">Could not process this claim: {run.error}</p>
              : <p className="text-sm text-muted">Reading the documents…</p>}
          </div>
          {(fraud.length > 0 || run.missing.length > 0) && (
            <ul className="mt-4 space-y-1.5">
              {fraud.map(f => (
                <li key={f.flag}>
                  <button onClick={() => show(f.sources[0])} className="w-full rounded bg-warn-soft px-3 py-2 text-left text-sm text-warn hover:outline hover:outline-warn/40">
                    <span className="font-semibold">{flagLabel[f.flag]}.</span> {f.evidence}. <span className="underline">Show on page</span>
                  </button>
                </li>
              ))}
              {run.missing.map(m => <li key={m} className="rounded bg-paper px-3 py-2 text-sm text-muted">{missingLabel[m] ?? m}</li>)}
            </ul>
          )}
          {view.reasons.length > 0 && run.result?.decision !== 'approve' && (
            <p className="mt-3 text-sm"><span className="text-muted">Why:</span> {view.reasons.join(' ')}</p>
          )}
        </header>

        {fields && (
          <div className="rounded-lg border border-rule bg-surface">
            <h2 className="border-b border-rule px-5 py-3 font-semibold">What the documents say</h2>
            <dl className="grid grid-cols-1 sm:grid-cols-2">
              {FIELD_LABELS.map(([k, label]) => {
                const f = fields[k]
                const active = f?.source && focus === f.source
                return (
                  <button key={k} disabled={!f?.source} onClick={() => show(f?.source)}
                    className={`flex justify-between gap-3 border-b border-rule px-5 py-2.5 text-left text-sm last:border-0 enabled:hover:bg-paper ${active ? 'bg-marker/30' : ''}`}>
                    <dt className="text-muted">{label}</dt>
                    <dd className={`text-right font-medium ${f?.value === null ? 'text-muted' : ''}`}>
                      {f?.value === null || f?.value === undefined ? 'Not found' : k === 'total_billed' ? inr(Number(f.value)) : String(f.value)}
                    </dd>
                  </button>
                )
              })}
            </dl>
            {view.room?.icu !== null && view.room && (
              <button onClick={() => show(view.room?.source)} className="w-full border-t border-rule px-5 py-2.5 text-left text-sm hover:bg-paper">
                <span className="text-muted">Room</span> <span className="font-medium">{view.room.icu ? 'ICU' : 'Ward or private room'}{view.room.ratePerDay ? `, ${inr(view.room.ratePerDay)}/day` : ''}{view.room.days ? ` for ${view.room.days} days` : ''}</span>
              </button>
            )}
          </div>
        )}

        {adj && (
          <div className="rounded-lg border border-rule bg-surface">
            <h2 className="border-b border-rule px-5 py-3 font-semibold">How the payable amount was worked out</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-muted">
                  <tr><th className="px-5 py-2 font-medium">Bill line</th><th className="px-3 py-2 text-right font-medium">Billed</th><th className="px-3 py-2 text-right font-medium">Paid</th><th className="px-5 py-2 font-medium">Why</th></tr>
                </thead>
                <tbody>
                  {adj.lines.map(l => {
                    const src = lineById.get(l.lineId)
                    const cut = l.payable < l.billed
                    return (
                      <tr key={l.lineId} className={`border-t border-rule align-top ${focus === src?.source ? 'bg-marker/30' : ''}`}>
                        <td className="px-5 py-2"><button onClick={() => show(src?.source)} className="text-left hover:underline">{src?.description ?? l.category}</button>
                          {src?.by === 'llm' && <span className="ml-1 text-xs text-muted" title="Category suggested by the model, checked against the clause text">model</span>}</td>
                        <td className="amount px-3 py-2">{inr(l.billed)}</td>
                        <td className={`amount px-3 py-2 font-semibold ${cut ? 'text-bad' : ''}`}>{inr(l.payable)}</td>
                        <td className="px-5 py-2 text-muted"><span className="text-ink">{l.reason}</span> <ClauseChips ids={l.clauseIds} /></td>
                      </tr>
                    )
                  })}
                  {adj.adjustments.map(a => (
                    <tr key={a.kind} className="border-t border-rule bg-paper/60 align-top">
                      <td className="px-5 py-2 font-medium">{a.kind === 'co_pay' ? 'Co-payment' : a.kind === 'sub_limit' ? 'Sub-limit' : 'Sum insured cap'}</td>
                      <td className="px-3 py-2" /><td className="amount px-3 py-2 font-semibold text-bad">−{inr(a.amount)}</td>
                      <td className="px-5 py-2"><span>{a.reason}</span> <ClauseChips ids={a.clauseIds} /></td>
                    </tr>
                  ))}
                  {adj.rejection && (
                    <tr className="border-t border-rule bg-bad-soft"><td colSpan={4} className="px-5 py-2 text-bad">Not payable: {adj.rejection.reason} <ClauseChips ids={adj.rejection.clauseIds} /></td></tr>
                  )}
                  <tr className="border-t-2 border-ink/70 font-bold">
                    <td className="px-5 py-2.5">Payable</td><td className="amount px-3 py-2.5">{inr(adj.totalBilled)}</td>
                    <td className="amount px-3 py-2.5">{inr(adj.payable)}</td><td className="px-5 py-2.5 text-sm font-normal text-muted">Computed by the rules engine, not the model.</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}

        <DecisionPanel view={view} />

        {run.status === 'ready' && (
          <ClaimChat runId={run.runId} onCite={setFocus} pageName={(fileId, page) => {
            const p = view.pages.find(x => x.fileId === fileId && x.page === page)
            return p ? `${PAGE_TYPE[p.pageType ?? ''] ?? 'Page'}, ${p.fileName}` : 'Page'
          }} />
        )}

        <details className="rounded-lg border border-rule bg-surface">
          <summary className="cursor-pointer px-5 py-3 font-semibold">Audit trail ({view.audit.length} events)</summary>
          <ol className="max-h-96 overflow-y-auto border-t border-rule text-sm">
            {view.audit.map((a, i) => (
              <li key={i} className="grid grid-cols-[7rem_6rem_1fr] gap-3 border-b border-rule px-5 py-2 last:border-0">
                <span className="text-muted">{when(a.at)}</span><span className="truncate">{a.actor}</span>
                <span><span className="font-medium">{a.event}</span>{a.reason && <span className="text-muted"> {a.reason}</span>}{a.model && <span className="text-muted"> ({a.model})</span>}</span>
              </li>
            ))}
          </ol>
        </details>
      </section>

      {clause && (
        <div role="dialog" aria-modal="true" aria-label={`Clause ${clause}`} className="fixed inset-0 z-20 flex items-end justify-center bg-ink/30 p-4 sm:items-center" onClick={() => setClause(null)}>
          <div className="max-w-lg rounded-lg bg-surface p-6 shadow-xl" onClick={e => e.stopPropagation()}>
            <p className="text-sm text-muted">Policy wording, clause {clause}</p>
            <p className="mt-2 leading-relaxed">{clauses[clause] ?? 'Clause text not available for this plan.'}</p>
            <button autoFocus onClick={() => setClause(null)} className="mt-5 rounded border border-rule px-3 py-1.5 text-sm hover:bg-paper">Close</button>
          </div>
        </div>
      )}
    </div>
  )
}
