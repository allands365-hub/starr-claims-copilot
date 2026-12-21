import { describe, it, expect } from 'vitest'
import { fetchFile, isPublicAddress, guardedLookup } from '@/lib/pipeline/fetchFile'

const PDF = new TextEncoder().encode('%PDF-1.7\n...')
const okFetch = (body: Uint8Array, headers: Record<string, string> = {}) =>
  (async () => new Response(Buffer.from(body), { status: 200, headers })) as unknown as typeof fetch
const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]

describe('isPublicAddress', () => {
  it('rejects private, loopback, link-local and metadata addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', 'fc00::1', 'fe80::1', '100.64.0.1'])
      expect(isPublicAddress(ip), ip).toBe(false)
  })
  it('rejects private addresses hidden in IPv6 forms (mapped, NAT64, 6to4, compatible, multicast)', () => {
    for (const ip of ['::ffff:7f00:1', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::7f00:1', '2002:7f00:1::', '::7f00:1', 'ff02::1', '2001:db8::1'])
      expect(isPublicAddress(ip), ip).toBe(false)
  })
  it('rejects malformed input', () => {
    expect(isPublicAddress('not-an-ip')).toBe(false)
  })
  it('accepts public addresses', () => {
    for (const ip of ['93.184.216.34', '13.35.1.1', '2606:4700::6810:84e5']) expect(isPublicAddress(ip), ip).toBe(true)
  })
})

describe('fetchFile', () => {
  it('rejects schemes other than http(s)', async () => {
    await expect(fetchFile('file:///etc/passwd', { fetch: okFetch(PDF), lookup: publicDns })).rejects.toThrow(/http/)
    await expect(fetchFile('ftp://example.com/a.pdf', { fetch: okFetch(PDF), lookup: publicDns })).rejects.toThrow(/http/)
  })
  it('rejects a host that resolves to a private address', async () => {
    await expect(fetchFile('https://127.0.0.1/x', { fetch: okFetch(PDF), lookup: async () => [{ address: '127.0.0.1', family: 4 }] })).rejects.toThrow(/address/)
    await expect(fetchFile('https://metadata.example/', { fetch: okFetch(PDF), lookup: async () => [{ address: '169.254.169.254', family: 4 }] })).rejects.toThrow(/address/)
  })
  it('rejects content that is not a PDF or image, whatever the header says', async () => {
    const html = new TextEncoder().encode('<html>hi</html>')
    await expect(fetchFile('https://example.com/a.pdf', { fetch: okFetch(html, { 'content-type': 'application/pdf' }), lookup: publicDns })).rejects.toThrow(/PDF|image/)
  })
  it('rejects a file over the size cap', async () => {
    const big = new Uint8Array(16 * 1024 * 1024); big.set(PDF)
    await expect(fetchFile('https://example.com/a.pdf', { fetch: okFetch(big), lookup: publicDns })).rejects.toThrow(/large/)
  })
  it('rejects a non-200 response', async () => {
    const notFound = (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch
    await expect(fetchFile('https://example.com/a.pdf', { fetch: notFound, lookup: publicDns })).rejects.toThrow(/404/)
  })
  it('returns the bytes and sniffed type of a PDF', async () => {
    const r = await fetchFile('https://example.com/whatever', { fetch: okFetch(PDF), lookup: publicDns })
    expect(r.mime).toBe('application/pdf')
    expect(r.bytes.length).toBe(PDF.length)
  })
})

describe('guardedLookup (pins the connection to a checked address, so DNS cannot be re-pointed after the check)', () => {
  const run = (addrs: { address: string; family: number }[], all: boolean) => new Promise<unknown>((resolve, reject) => {
    const lookup = guardedLookup((_h, _o, cb) => cb(null, addrs))
    lookup('evil.example', { all }, (err: Error | null, a: unknown, f?: number) => (err ? reject(err) : resolve(all ? a : [a, f])))
  })
  it('refuses when any resolved address is private', async () => {
    await expect(run([{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }], true)).rejects.toThrow(/non-public/)
  })
  it('passes public addresses through in both callback shapes', async () => {
    await expect(run([{ address: '93.184.216.34', family: 4 }], true)).resolves.toEqual([{ address: '93.184.216.34', family: 4 }])
    await expect(run([{ address: '93.184.216.34', family: 4 }], false)).resolves.toEqual(['93.184.216.34', 4])
  })
})
