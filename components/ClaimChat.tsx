'use client'
import { useState } from 'react'
import type { Source } from '@/lib/types'

type Turn = { q: string; a?: string; cites?: { fileId: string; page: number }[]; error?: string }

// Questions about this claim only. Answers cite pages; clicking a citation opens that page in the viewer.
export function ClaimChat({ runId, onCite, pageName }: { runId: string; onCite: (s: Source) => void; pageName: (fileId: string, page: number) => string }) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)

  async function ask(e: React.FormEvent) {
    e.preventDefault()
    const question = q.trim()
    if (question.length < 3) return
    setBusy(true); setQ('')
    setTurns(t => [...t, { q: question }])
    const res = await fetch(`/api/claims/${runId}/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question }) })
    const out = await res.json().catch(() => ({}))
    setTurns(t => t.map((x, i) => (i === t.length - 1 ? (res.ok ? { ...x, a: out.text, cites: out.cites } : { ...x, error: out.error ?? 'No answer. Try again.' }) : x)))
    setBusy(false)
  }

  return (
    <details className="rounded-lg border border-rule bg-surface">
      <summary className="cursor-pointer px-5 py-3 font-semibold">Ask about this claim</summary>
      <div className="space-y-3 border-t border-rule p-5 text-sm">
        <p className="text-muted">Answers come only from this claim’s documents and policy wording, and cite the pages used. They never change the payable amount.</p>
        {turns.map((t, i) => (
          <div key={i} className="space-y-1">
            <p className="font-medium">{t.q}</p>
            {t.a && <p>{t.a}</p>}
            {t.error && <p className="text-bad">{t.error}</p>}
            {!t.a && !t.error && <p className="text-muted">Reading the claim…</p>}
            {t.cites && t.cites.length > 0 && (
              <p className="flex flex-wrap gap-1">{t.cites.map((c, j) => (
                <button key={j} onClick={() => onCite({ fileId: c.fileId, page: c.page, box: null, quote: '' })}
                  className="rounded border border-rule px-1.5 text-xs text-stamp hover:border-stamp">{pageName(c.fileId, c.page)}</button>
              ))}</p>
            )}
          </div>
        ))}
        <form onSubmit={ask} className="flex gap-2">
          <input value={q} onChange={e => setQ(e.target.value)} maxLength={500} placeholder="For example: was the patient in ICU, and for how many days?"
            aria-label="Your question" className="flex-1 rounded border border-rule px-3 py-1.5" />
          <button disabled={busy} className="rounded bg-ink px-3 py-1.5 text-white disabled:opacity-60">Ask</button>
        </form>
      </div>
    </details>
  )
}
