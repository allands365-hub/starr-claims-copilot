// Downloads a claim file named by the eval hook. The hook accepts arbitrary URLs, so: https only, public
// addresses only (no SSRF into metadata or private networks), PDF/JPEG/PNG by content, bounded size and time.
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { sniffMime, type PageMime } from '@/lib/reader/prepare'

export const MAX_BYTES = 15 * 1024 * 1024
const TIMEOUT_MS = 20_000

export function isPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number)
    return !(a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224)
  }
  const v6 = ip.toLowerCase()
  if (v6 === '::1' || v6 === '::') return false
  if (v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe8') || v6.startsWith('fe9') || v6.startsWith('fea') || v6.startsWith('feb')) return false
  if (v6.startsWith('::ffff:')) return isPublicAddress(v6.slice(7))
  return true
}

interface FetchDeps {
  fetch?: typeof fetch
  lookup?: (host: string) => Promise<{ address: string; family: number }[]>
}

export async function fetchFile(url: string, deps: FetchDeps = {}): Promise<{ bytes: Uint8Array; mime: PageMime }> {
  const u = new URL(url)
  if (u.protocol !== 'https:') throw new Error(`Only https URLs are accepted (${u.protocol})`)
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const addrs = isIP(host) ? [{ address: host, family: isIP(host) }] : await (deps.lookup ?? (h => dnsLookup(h, { all: true })))(host)
  if (!addrs.length || !addrs.every(a => isPublicAddress(a.address))) throw new Error(`Refusing to fetch from a non-public address (${host})`)

  const res = await (deps.fetch ?? fetch)(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`)
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error('File too large')

  // Stream with a hard cap so a lying content-length can't exhaust memory.
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = res.body?.getReader()
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > MAX_BYTES) { await reader.cancel(); throw new Error('File too large') }
      chunks.push(value)
    }
  }
  const bytes = new Uint8Array(size)
  let off = 0
  for (const c of chunks) { bytes.set(c, off); off += c.length }
  const mime = sniffMime(bytes)
  if (!mime) throw new Error('File is not a PDF or image (JPEG/PNG)')
  return { bytes, mime }
}
