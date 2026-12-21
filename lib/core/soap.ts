// SOAP 1.1 envelope building and response parsing for the Starr core. Hand-rolled on purpose:
// four operations don't justify WSDL code generation, and this way every byte on the wire is visible.
import { XMLParser } from 'fast-xml-parser'

export const CORE_NS = 'http://starrhealth.example/core/v1'
export type CoreFault = 'SESSION_EXPIRED' | 'POLICY_NOT_FOUND' | 'INVALID_REQUEST' | 'SYSTEM_BUSY' | 'UNKNOWN'
const KNOWN: CoreFault[] = ['SESSION_EXPIRED', 'POLICY_NOT_FOUND', 'INVALID_REQUEST', 'SYSTEM_BUSY']

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function envelope(op: string, body: Record<string, string | number>): string {
  const fields = Object.entries(body).map(([k, v]) => `<c:${k}>${escape(String(v))}</c:${k}>`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>`
    + `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:c="${CORE_NS}">`
    + `<soapenv:Body><c:${op}>${fields}</c:${op}></soapenv:Body></soapenv:Envelope>`
}

// Values stay strings (a numeric-looking token must not become a number); callers convert.
const parser = new XMLParser({ removeNSPrefix: true, parseTagValue: false, ignoreAttributes: true })

export type Parsed =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; fault: CoreFault; message: string }

export function parseResponse(xml: string): Parsed {
  let doc: Record<string, unknown>
  try { doc = parser.parse(xml) } catch { return { ok: false, fault: 'UNKNOWN', message: 'Unparseable response' } }
  const body = (doc.Envelope as Record<string, unknown> | undefined)?.Body as Record<string, unknown> | undefined
  if (!body) return { ok: false, fault: 'UNKNOWN', message: 'No SOAP body' }
  const fault = body.Fault as Record<string, unknown> | undefined
  if (fault) {
    const code = String((fault.detail as Record<string, unknown> | undefined)?.ErrorCode ?? '')
    return { ok: false, fault: (KNOWN as string[]).includes(code) ? (code as CoreFault) : 'UNKNOWN', message: String(fault.faultstring ?? code) }
  }
  const [response] = Object.values(body)
  return { ok: true, data: (response ?? {}) as Record<string, unknown> }
}
