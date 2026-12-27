import { Suspense } from 'react'
import { connection } from 'next/server'
import { db } from '@/lib/db'
import { turnaround, type MetricsRun } from '@/lib/metrics'
import { decisionLabel, inr } from '@/lib/format'
import { DECISIONS } from '@/lib/types'

const dur = (s: number | null) => {
  if (s === null) return '—'
  if (s < 90) return `${Math.round(s)} s`
  if (s < 5400) return `${Math.round(s / 60)} min`
  if (s < 172800) return `${(s / 3600).toFixed(1)} h`
  return `${(s / 86400).toFixed(1)} days`
}

async function Metrics() {
  await connection() // live numbers on every request, never a build-time snapshot
  const sql = db()
  const rows = await sql`
    select r.received_at, r.ready_at, r.decided_at, r.pushed_at, r.result->>'decision' as decision,
      exists(select 1 from officer_actions a where a.run_id = r.run_id and a.kind = 'override') as overridden,
      (select reconcile_ok from core_submissions c where c.run_id = r.run_id order by at desc limit 1) as reconcile_ok
    from runs r where r.source <> 'internal_eval'`
  const runs: MetricsRun[] = rows.map(r => ({
    receivedAt: new Date(r.received_at).toISOString(), readyAt: r.ready_at && new Date(r.ready_at).toISOString(),
    decidedAt: r.decided_at && new Date(r.decided_at).toISOString(), pushedAt: r.pushed_at && new Date(r.pushed_at).toISOString(),
    overridden: r.overridden, decision: r.decision, reconcileOk: r.reconcile_ok,
  }))
  const calls = await sql`select cost_usd::float as cost from llm_calls c join runs r on r.run_id = c.run_id where r.source <> 'internal_eval'`
  const m = turnaround(runs, calls.map(c => ({ costUsd: c.cost })), Number(process.env.USD_INR ?? 85))
  const max = Math.max(1, ...m.perDay.map(d => d.count))

  const stages: [string, string, string][] = [
    ['Documents read and adjudicated', dur(m.p50ReceivedToReadyS), 'from upload to a proposed decision'],
    ['Officer decides', dur(m.p50ReadyToDecidedS), 'from proposal to an officer’s approve or override'],
    ['Sent to the core system', dur(m.p50DecidedToPushedS), 'from decision to the core’s reference number'],
    ['Claim turnaround', dur(m.p50ReceivedToDecidedS), 'upload to decision, against today’s 4 days'],
  ]
  return (
    <div className="space-y-6">
      <ol className="grid gap-px overflow-hidden rounded-lg border border-rule bg-rule sm:grid-cols-2 lg:grid-cols-4">
        {stages.map(([label, value, help], i) => (
          <li key={label} className={`bg-surface p-5 ${i === 3 ? 'bg-stamp-soft' : ''}`}>
            <p className="text-sm text-muted">{label}</p>
            <p className="mt-1 text-3xl font-bold">{value}</p>
            <p className="mt-1 text-xs text-muted">Median, {help}</p>
          </li>
        ))}
      </ol>

      <div className="grid gap-6 lg:grid-cols-3">
        <section className="rounded-lg border border-rule bg-surface p-5">
          <h2 className="font-semibold">Officer agreement</h2>
          {/* A rate over a handful of decisions says nothing; show it from 10 decided claims. */}
          <p className="mt-3 text-3xl font-bold">{m.decided >= 10 ? `${(100 - m.overrideRatePct).toFixed(1)}%` : '—'}</p>
          <p className="text-sm text-muted">{m.decided >= 10 ? `of ${m.decided} decided claims kept the copilot’s decision and amount.` : `Too few decided claims to measure yet (${m.decided}). Shown from 10.`} Pilot target: 90%.</p>
          <p className="mt-4 text-sm"><span className="text-muted">Core records that disagree after sending:</span> <span className="font-semibold">{m.reconcileMismatches}</span></p>
          <p className="text-sm"><span className="text-muted">Model spend so far:</span> <span className="font-semibold">{inr(m.llmCostInr)}</span>{m.received > 0 && <span className="text-muted"> ({inr(m.llmCostInr / m.received)} per claim)</span>}</p>
        </section>

        <section className="rounded-lg border border-rule bg-surface p-5">
          <h2 className="font-semibold">What the copilot proposed</h2>
          <dl className="mt-3 space-y-2 text-sm">
            {DECISIONS.map(d => (
              <div key={d} className="flex justify-between"><dt>{decisionLabel[d]}</dt><dd className="amount font-semibold">{m.byDecision[d]}</dd></div>
            ))}
            <div className="flex justify-between border-t border-rule pt-2 text-muted"><dt>Still being read</dt><dd className="amount">{m.received - m.ready}</dd></div>
          </dl>
        </section>

        <section className="rounded-lg border border-rule bg-surface p-5">
          <h2 className="font-semibold">Claims received per day</h2>
          <ul className="mt-3 space-y-1.5 text-sm">
            {m.perDay.slice(-10).map(d => (
              <li key={d.date} className="grid grid-cols-[5.5rem_1fr_2.5rem] items-center gap-2">
                <span className="text-muted">{new Date(d.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>
                <span className="h-2.5 rounded-sm bg-stamp/70" style={{ width: `${(d.count / max) * 100}%` }} />
                <span className="amount">{d.count}</span>
              </li>
            ))}
            {m.perDay.length === 0 && <li className="text-muted">No claims yet.</li>}
          </ul>
        </section>
      </div>
    </div>
  )
}

export default function MetricsPage() {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Turnaround</h1>
        <p className="mt-1 text-sm text-muted">How long claims take at each stage, and how often officers change what the copilot proposed.</p>
      </div>
      <Suspense fallback={<p className="text-muted">Working out the numbers…</p>}><Metrics /></Suspense>
    </div>
  )
}
