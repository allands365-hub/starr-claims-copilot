import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { claimView } from '@/lib/workbench/data'
import { loadRules } from '@/lib/rules/config'
import { ClaimWorkspace } from '@/components/ClaimWorkspace'
import { AutoRefresh } from '@/components/AutoRefresh'

async function Claim({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const view = await claimView(id)
  if (!view) notFound()
  const plan = view.policy?.plan
  const clauses = plan ? loadRules(view.run.rulesVersion ?? 'v1').plans[plan].clauses : {}
  const busy = view.run.status === 'queued' || view.run.status === 'processing'
    || (view.run.decidedAt !== null && view.submissions.every(s => s.decisionVersion !== view.run.decisionVersion))
  return (
    <>
      {busy && <AutoRefresh seconds={4} />}
      <ClaimWorkspace view={view} clauses={clauses} />
    </>
  )
}

export default function ClaimPage(props: { params: Promise<{ id: string }> }) {
  return <Suspense fallback={<p className="text-muted">Loading claim…</p>}><Claim {...props} /></Suspense>
}
