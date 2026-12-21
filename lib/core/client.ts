// Starr core adapter: session handling, retries and idempotent decision submission.
import { createHash } from 'node:crypto'
import type { Decision, Plan, PolicyRecord } from '@/lib/types'
import { envelope, parseResponse, type CoreFault } from './soap'

export class CoreError extends Error {
  constructor(public fault: CoreFault | 'TIMEOUT' | 'NETWORK', message: string) {
    super(`${fault}: ${message}`)
  }
}

export interface CoreTransport { post(op: string, xml: string): Promise<string> }
export interface Session { token: string; createdAt: number; calls: number }
export interface SessionStore { get(): Promise<Session | null>; set(s: Session | null): Promise<void> }

// Core plan strings → our plan ids. Observed: SMART, SENIOR. FAMILY variants mapped defensively.
export const PLAN_MAP: Record<string, Plan> = {
  SMART: 'smart', SMART_HEALTH: 'smart',
  FAMILY: 'family', FAMILY_FLOATER: 'family', FLOATER: 'family',
  SENIOR: 'senior', SENIOR_CARE: 'senior',
}

// The core allows 5 minutes or 25 calls per session; renew a little early so a call never lands on a dead session.
const MAX_AGE_MS = 270_000
const MAX_CALLS = 23
const BACKOFF_MS = [1000, 3000, 9000]
const TIMEOUT_MS = 10_000

export function requestIdFor(runId: string, decisionVersion: number): string {
  return createHash('sha256').update(`${runId}:${decisionVersion}`).digest('hex')
}

export function memoryStore(): SessionStore {
  let s: Session | null = null
  return { async get() { return s }, async set(v) { s = v } }
}

export function httpTransport(url: string): CoreTransport {
  return {
    async post(op, xml) {
      const res = await fetch(url, {
        method: 'POST', body: xml, signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: op },
      })
      return res.text() // faults arrive as XML bodies, whatever the HTTP status
    },
  }
}

export interface CoreDeps {
  transport: CoreTransport; store: SessionStore; username?: string; password?: string
  sleep?: (ms: number) => Promise<void>; now?: () => number
  audit?: (op: string, ms: number, outcome: string) => Promise<void>
}

export function coreClient(deps: CoreDeps) {
  const { transport, store } = deps
  const sleep = deps.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
  const now = deps.now ?? Date.now
  const log = deps.audit ?? (async () => {})

  // One SOAP call with retries for transient faults. Returns the response element or throws CoreError.
  async function call(op: string, body: Record<string, string | number>): Promise<Record<string, unknown>> {
    let last: CoreError | null = null
    for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
      if (attempt > 0) await sleep(BACKOFF_MS[attempt - 1])
      const started = now()
      let xml: string
      try {
        xml = await transport.post(op, envelope(op, body))
      } catch (e) {
        last = new CoreError((e as Error).name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK', String((e as Error).message))
        await log(op, now() - started, last.fault)
        continue
      }
      const r = parseResponse(xml)
      await log(op, now() - started, r.ok ? 'ok' : r.fault)
      if (r.ok) return r.data
      last = new CoreError(r.fault, r.message)
      if (r.fault !== 'SYSTEM_BUSY' && r.fault !== 'UNKNOWN') throw last
    }
    throw last!
  }

  async function login(): Promise<Session> {
    if (!deps.username || !deps.password) throw new CoreError('INVALID_REQUEST', 'CORE_USERNAME / CORE_PASSWORD are not set')
    const data = await call('Login', { Username: deps.username, Password: deps.password })
    const s = { token: String(data.SessionToken), createdAt: now(), calls: 0 }
    await store.set(s)
    return s
  }

  async function session(): Promise<Session> {
    const s = await store.get()
    if (!s || now() - s.createdAt >= MAX_AGE_MS || s.calls >= MAX_CALLS) return login()
    return s
  }

  // An authenticated call: renews the session proactively, and once more if the core says it expired.
  async function authed(op: string, body: Record<string, string | number>) {
    for (let tries = 0; ; tries++) {
      const s = await session()
      await store.set({ ...s, calls: s.calls + 1 })
      try {
        return await call(op, { SessionToken: s.token, ...body })
      } catch (e) {
        // Another instance may re-login under us, so allow two fresh sessions before giving up.
        if (e instanceof CoreError && e.fault === 'SESSION_EXPIRED' && tries < 2) {
          await store.set(null)
          continue
        }
        throw e
      }
    }
  }

  const str = (v: unknown) => (v === undefined || v === null || v === '' ? null : String(v))

  return {
    async getPolicy(policyNumber: string): Promise<PolicyRecord> {
      const data = await authed('GetPolicy', { PolicyNumber: policyNumber })
      const p = data.Policy as Record<string, unknown>
      const plan = PLAN_MAP[String(p.Plan).toUpperCase().replace(/[\s-]+/g, '_')]
      if (!plan) throw new CoreError('UNKNOWN', `Unrecognised plan ${p.Plan}`)
      return {
        policyNumber: String(p.PolicyNumber), plan, memberName: String(p.MemberName), age: Number(p.Age),
        gender: String(p.Gender), dateOfBirth: String(p.DateOfBirth), sumInsured: Number(p.SumInsured),
        firstPolicyStartDate: String(p.FirstPolicyStartDate),
      }
    },

    async submitDecision(a: { claimId: string; decision: Decision; payable: number; remarks: string; requestId: string }) {
      const data = await authed('SubmitClaimDecision', {
        ClaimId: a.claimId, Decision: a.decision.toUpperCase(), PayableAmount: Math.round(a.payable),
        Remarks: a.remarks.slice(0, 500), RequestId: a.requestId,
      })
      return { referenceNumber: String(data.ReferenceNumber), status: String(data.Status) }
    },

    async getClaimStatus(claimId: string) {
      const data = await authed('GetClaimStatus', { ClaimId: claimId })
      const amount = str(data.PayableAmount)
      return { status: String(data.Status), referenceNumber: str(data.ReferenceNumber), payableAmount: amount === null ? null : Number(amount) }
    },
  }
}

export type CoreClient = ReturnType<typeof coreClient>
