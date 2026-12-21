import { it, expect } from 'vitest'
import { turnaround, type MetricsRun } from '@/lib/metrics'

const t = (min: number) => new Date(Date.UTC(2026, 11, 21, 10, 0) + min * 60_000).toISOString()
const run = (over: Partial<MetricsRun>): MetricsRun => ({
  receivedAt: t(0), readyAt: null, decidedAt: null, pushedAt: null, overridden: false, decision: null, reconcileOk: null, ...over,
})

it('reports median times between each stage, in seconds', () => {
  const m = turnaround([
    run({ readyAt: t(1), decidedAt: t(11), pushedAt: t(12) }),
    run({ readyAt: t(2), decidedAt: t(32), pushedAt: t(34) }),
    run({ readyAt: t(3) }),
  ], [])
  expect(m.p50ReceivedToReadyS).toBe(120)
  expect(m.p50ReadyToDecidedS).toBe(1200) // median of 600 and 1800
  expect(m.p50DecidedToPushedS).toBe(90)
  expect(m.p50ReceivedToDecidedS).toBe(1290) // median of 660 and 1920
})

it('override rate is overrides over decided claims', () => {
  const m = turnaround([
    run({ readyAt: t(1), decidedAt: t(2), overridden: true }),
    run({ readyAt: t(1), decidedAt: t(2) }),
    run({ readyAt: t(1), decidedAt: t(2) }),
    run({ readyAt: t(1), decidedAt: t(2) }),
    run({ readyAt: t(1) }),
  ], [])
  expect(m.decided).toBe(4)
  expect(m.overrideRatePct).toBe(25)
})

it('counts claims per day, decisions, reconcile mismatches and LLM spend', () => {
  const m = turnaround([
    run({ readyAt: t(1), decision: 'approve', reconcileOk: true }),
    run({ receivedAt: t(60 * 24), decision: 'query', reconcileOk: false }),
  ], [{ costUsd: 0.04 }, { costUsd: 0.02 }], 85)
  expect(m.perDay).toEqual([{ date: '2026-12-21', count: 1 }, { date: '2026-12-22', count: 1 }])
  expect(m.byDecision).toEqual({ approve: 1, partial: 0, reject: 0, query: 1 })
  expect(m.reconcileMismatches).toBe(1)
  expect(m.llmCostInr).toBeCloseTo(5.1)
})

it('handles an empty system', () => {
  expect(turnaround([], [])).toMatchObject({ received: 0, decided: 0, p50ReceivedToReadyS: null, overrideRatePct: 0 })
})
