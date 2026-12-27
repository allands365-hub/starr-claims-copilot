// Audit trail: what changed, in words an officer reads, instead of raw JSON.
const inr = (n: unknown) => `₹${Math.round(Number(n)).toLocaleString('en-IN')}`
type Obj = Record<string, unknown> | null | undefined

const decision = (o: Obj) => (o && 'decision' in o ? `${o.decision}, ${inr(o.payable ?? o.payable_amount ?? 0)}` : null)
const network = (v: unknown) => (v === true ? 'in network' : v === false ? 'not in network' : 'unknown')

export function describeChange(event: string, before: Obj, after: Obj): string {
  if (event === 'core.reconciled' && after) {
    const ref = after.referenceNumber ? `, ref ${after.referenceNumber}` : ''
    return after.ok ? `core says ${after.status}${ref}, matches` : `core says ${after.status}${ref}, MISMATCH: ${(after.problems as string[] | undefined)?.join('; ')}`
  }
  if (event.startsWith('core.') && after && 'ms' in after) {
    const s = (Number(after.ms) / 1000).toFixed(1)
    return after.outcome === 'ok' ? `ok in ${s} s` : `${after.outcome} after ${s} s`
  }
  if (event === 'network.set') return `network: ${network(before?.network)} → ${network(after?.network)}`
  const b = decision(before), a = decision(after)
  if (a) return b ? `${b} → ${a}` : a
  if (!after) return ''
  // Anything else: the few scalar facts it carries, as key: value.
  return Object.entries(after)
    .filter(([, v]) => v !== null && v !== undefined && (typeof v !== 'object' || (Array.isArray(v) && v.length > 0)))
    .slice(0, 4)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.length : String(v).slice(0, 40)}`)
    .join(', ')
}
