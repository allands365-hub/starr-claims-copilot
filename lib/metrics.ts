// Turnaround metrics for the pilot: how long each stage takes, how often officers disagree with the copilot,
// and what the model calls cost. Pure, so the numbers on the dashboard are testable.
import { DECISIONS, type Decision } from '@/lib/types'

export interface MetricsRun {
  receivedAt: string; readyAt: string | null; decidedAt: string | null; pushedAt: string | null
  overridden: boolean; decision: Decision | null; reconcileOk: boolean | null
}

const secs = (a: string | null, b: string | null) => (a && b ? (Date.parse(b) - Date.parse(a)) / 1000 : null)
function median(xs: (number | null)[]): number | null {
  const v = xs.filter((x): x is number => x !== null).sort((a, b) => a - b)
  if (!v.length) return null
  const m = Math.floor(v.length / 2)
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2
}

export function turnaround(runs: MetricsRun[], llmCalls: { costUsd: number }[], usdInr = 85) {
  const decided = runs.filter(r => r.decidedAt)
  const perDay = new Map<string, number>()
  for (const r of runs) perDay.set(r.receivedAt.slice(0, 10), (perDay.get(r.receivedAt.slice(0, 10)) ?? 0) + 1)
  const byDecision = Object.fromEntries(DECISIONS.map(d => [d, runs.filter(r => r.decision === d).length])) as Record<Decision, number>
  return {
    received: runs.length,
    ready: runs.filter(r => r.readyAt).length,
    decided: decided.length,
    p50ReceivedToReadyS: median(runs.map(r => secs(r.receivedAt, r.readyAt))),
    p50ReadyToDecidedS: median(runs.map(r => secs(r.readyAt, r.decidedAt))),
    p50DecidedToPushedS: median(runs.map(r => secs(r.decidedAt, r.pushedAt))),
    p50ReceivedToDecidedS: median(runs.map(r => secs(r.receivedAt, r.decidedAt))),
    overrideRatePct: decided.length ? Math.round((decided.filter(r => r.overridden).length / decided.length) * 1000) / 10 : 0,
    byDecision,
    perDay: [...perDay.entries()].sort().map(([date, count]) => ({ date, count })),
    reconcileMismatches: runs.filter(r => r.reconcileOk === false).length,
    llmCostInr: llmCalls.reduce((s, c) => s + c.costUsd, 0) * usdInr,
  }
}

export type Turnaround = ReturnType<typeof turnaround>
