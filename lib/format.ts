export const inr = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `₹${Math.round(n).toLocaleString('en-IN')}`

export const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'

export const ago = (iso: string, now = Date.now()) => {
  const m = Math.round((now - Date.parse(iso)) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min`
  const h = Math.round(m / 60)
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`
}

export const decisionLabel: Record<string, string> = { approve: 'Approve', partial: 'Partial', reject: 'Reject', query: 'Query' }

export const flagLabel: Record<string, string> = {
  duplicate_bill: 'Duplicate bill', impossible_dates: 'Impossible dates', total_mismatch: 'Total mismatch', name_age_mismatch: 'Name or age mismatch',
}

export const missingLabel: Record<string, string> = {
  bill: 'No bill read', dates: 'Dates missing', policy: 'Policy not in core', hindi_page: 'Waiting for Hindi reader',
  unreadable: 'A file could not be read', network: 'Network status unknown', reasoning: 'Line categories unavailable', adjudication: 'Not adjudicated', fraud_check: 'Fraud check skipped',
}
