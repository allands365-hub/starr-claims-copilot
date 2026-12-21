// Scriptable in-memory SOAP core for adapter tests. Each operation answers from a queue of scripted
// replies, falling back to a success fixture; every call is recorded.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { CoreTransport } from '@/lib/core/client'

const fx = (name: string) => readFileSync(path.join(__dirname, 'fixtures', name), 'utf8')
export const FIXTURES = {
  login: (token = 'T1') => fx('login.xml').replace('TOKEN', token),
  getPolicy: () => fx('getPolicy.xml'),
  getClaimStatus: () => fx('getClaimStatus.xml'),
  fault: (code: string, message = code) => fx('fault.xml').replace('CODE', code).replace('MESSAGE', message),
  submit: (ref = 'REF-1', status = 'RECEIVED') =>
    `<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:core="http://starrhealth.example/core/v1"><soapenv:Body><core:SubmitClaimDecisionResponse><core:ReferenceNumber>${ref}</core:ReferenceNumber><core:Status>${status}</core:Status></core:SubmitClaimDecisionResponse></soapenv:Body></soapenv:Envelope>`,
}

export class FakeCore implements CoreTransport {
  calls: { op: string; xml: string }[] = []
  private scripted = new Map<string, (string | Error)[]>()
  private logins = 0

  script(op: string, ...replies: (string | Error)[]) {
    this.scripted.set(op, [...(this.scripted.get(op) ?? []), ...replies])
    return this
  }

  count(op: string) {
    return this.calls.filter(c => c.op === op).length
  }

  async post(op: string, xml: string): Promise<string> {
    this.calls.push({ op, xml })
    const next = this.scripted.get(op)?.shift()
    if (next instanceof Error) throw next
    if (next !== undefined) return next
    switch (op) {
      case 'Login': return FIXTURES.login(`T${++this.logins}`)
      case 'GetPolicy': return FIXTURES.getPolicy()
      case 'GetClaimStatus': return FIXTURES.getClaimStatus()
      case 'SubmitClaimDecision': return FIXTURES.submit()
      default: throw new Error(`FakeCore: unknown op ${op}`)
    }
  }
}
