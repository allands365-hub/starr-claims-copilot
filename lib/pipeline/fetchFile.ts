// Downloads a claim file named by the eval hook. The hook accepts arbitrary URLs, so: https only, public
// unicast addresses only (no SSRF into metadata or private networks), PDF/JPEG/PNG by content, bounded size and time.
// The address check runs inside the connection's own DNS lookup, so a hostile DNS server can't pass the check
// with one answer and then connect us somewhere private with another (DNS rebinding).
import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import { lookup as dnsLookupAsync } from 'node:dns/promises'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { Agent, fetch as undiciFetch } from 'undici'
import { sniffMime, type PageMime } from '@/lib/reader/prepare'

export const MAX_BYTES = 15 * 1024 * 1024
const TIMEOUT_MS = 20_000

// Public = globally routable unicast. IPv4 embedded in IPv6 (mapped, compatible, NAT64, 6to4) is unwrapped and checked as IPv4.
export function isPublicAddress(ip: string): boolean {
  let a: ipaddr.IPv4 | ipaddr.IPv6
  try { a = ipaddr.parse(ip) } catch { return false }
  if (a.kind() === 'ipv6') {
    const v6 = a as ipaddr.IPv6
    if (v6.isIPv4MappedAddress()) return isPublicAddress(v6.toIPv4Address().toString())
    const range = v6.range()
    const parts = v6.toByteArray()
    if (range === 'rfc6052' || range === 'rfc6145') return isPublicAddress(ipaddr.fromByteArray(parts.slice(12)).toString()) // NAT64
    if (range === '6to4') return isPublicAddress(ipaddr.fromByteArray(parts.slice(2, 6)).toString())
    if (parts.slice(0, 12).every(b => b === 0)) return false // ::/96 IPv4-compatible, ::, ::1
    return range === 'unicast'
  }
  return a.range() === 'unicast'
}

type Resolver = (host: string, opts: object, cb: (err: NodeJS.ErrnoException | null, addrs: LookupAddress[]) => void) => void
const systemResolver: Resolver = (host, opts, cb) => dnsLookup(host, { ...opts, all: true }, cb)

// A net.connect-compatible lookup that refuses non-public answers.
export function guardedLookup(resolve: Resolver = systemResolver) {
  return (host: string, opts: { all?: boolean }, cb: (err: Error | null, address: unknown, family?: number) => void) => {
    resolve(host, opts, (err, addrs) => {
      if (err) return cb(err, undefined)
      if (!addrs.length || !addrs.every(a => isPublicAddress(a.address))) return cb(new Error(`Refusing to connect to a non-public address for ${host}`), undefined)
      if (opts.all) cb(null, addrs)
      else cb(null, addrs[0].address, addrs[0].family)
    })
  }
}

const pinnedAgent = new Agent({ connect: { lookup: guardedLookup() as never } })

interface FetchDeps {
  fetch?: (url: string, init: { redirect: 'manual'; signal: AbortSignal }) => Promise<Response>
  lookup?: (host: string) => Promise<{ address: string; family: number }[]>
}

// A failure that retrying cannot fix (refused address, not a document, 4xx): the pipeline gives up on the file at once.
export class PermanentFetchError extends Error {}

const MAX_REDIRECTS = 3

async function checkHost(u: URL, deps: FetchDeps) {
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new PermanentFetchError(`Only http(s) URLs are accepted (${u.protocol})`)
  const host = u.hostname.replace(/^\[|\]$/g, '')
  // Early, friendly refusal; the pinned agent re-checks at connect time.
  const addrs = isIP(host) ? [{ address: host, family: isIP(host) }] : await (deps.lookup ?? (h => dnsLookupAsync(h, { all: true })))(host)
  if (!addrs.length || !addrs.every(a => isPublicAddress(a.address))) throw new PermanentFetchError(`Refusing to fetch from a non-public address (${host})`)
}

export async function fetchFile(url: string, deps: FetchDeps = {}): Promise<{ bytes: Uint8Array; mime: PageMime }> {
  const doFetch = deps.fetch ?? ((target, init) => undiciFetch(target, { ...init, dispatcher: pinnedAgent }) as unknown as Promise<Response>)
  // Redirects are followed by hand so that every hop's address is checked, not just the first.
  let target = new URL(url)
  let res: Response
  for (let hop = 0; ; hop++) {
    await checkHost(target, deps)
    res = await doFetch(target.toString(), { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      if (hop >= MAX_REDIRECTS) throw new PermanentFetchError('Too many redirects')
      target = new URL(location, target)
      continue
    }
    break
  }
  if (!res.ok) {
    const msg = `Download failed: HTTP ${res.status}`
    throw res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429 ? new PermanentFetchError(msg) : new Error(msg)
  }
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw new PermanentFetchError('File too large')

  // Stream with a hard cap so a lying content-length can't exhaust memory.
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = res.body?.getReader()
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > MAX_BYTES) { await reader.cancel(); throw new PermanentFetchError('File too large') }
      chunks.push(value)
    }
  }
  const bytes = new Uint8Array(size)
  let off = 0
  for (const c of chunks) { bytes.set(c, off); off += c.length }
  const mime = sniffMime(bytes)
  if (!mime) throw new PermanentFetchError('File is not a PDF or image (JPEG/PNG)')
  return { bytes, mime }
}
