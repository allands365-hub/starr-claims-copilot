'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

export function UploadClaim() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true); setError(null)
    const res = await fetch('/api/claims', { method: 'POST', body: new FormData(e.currentTarget) })
    const body = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(body.error ?? 'Upload failed. Try again.'); return }
    router.push(`/claims/${body.runId}`)
  }

  if (!open) return <button onClick={() => setOpen(true)} className="rounded bg-stamp px-4 py-2 text-sm font-semibold text-white hover:brightness-110">Upload a claim</button>
  return (
    <form onSubmit={submit} className="w-full max-w-md space-y-3 rounded-lg border border-rule bg-surface p-4 text-sm">
      <div className="grid grid-cols-2 gap-3">
        <label className="font-medium">Claim id<input name="claim_id" required pattern="[\w-]{1,40}" className="mt-1 w-full rounded border border-rule px-2 py-1.5" /></label>
        <label className="font-medium">Policy number<input name="policy_number" required pattern="[\w-]{1,40}" className="mt-1 w-full rounded border border-rule px-2 py-1.5" /></label>
      </div>
      <label className="block font-medium">Is the hospital in Starr's network?
        <select name="network" defaultValue="" className="mt-1 w-full rounded border border-rule px-2 py-1.5">
          <option value="">Not sure: look it up from the hospital</option>
          <option value="true">Yes, a network hospital</option>
          <option value="false">No, not in the network</option>
        </select>
      </label>
      <label className="block font-medium">Documents (PDF or photos, up to 10)
        <input name="files" type="file" multiple required accept="application/pdf,image/jpeg,image/png" className="mt-1 block w-full" />
      </label>
      {error && <p className="rounded bg-bad-soft px-3 py-2 text-bad">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => setOpen(false)} className="rounded px-3 py-1.5 text-muted hover:text-ink">Cancel</button>
        <button disabled={busy} className="rounded bg-stamp px-4 py-1.5 font-semibold text-white disabled:opacity-60">{busy ? 'Uploading…' : 'Start reading'}</button>
      </div>
    </form>
  )
}
