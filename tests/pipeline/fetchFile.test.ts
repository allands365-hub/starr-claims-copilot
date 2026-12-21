import { describe, it, expect } from 'vitest'
import { fetchFile, isPublicAddress } from '@/lib/pipeline/fetchFile'

const PDF = new TextEncoder().encode('%PDF-1.7\n...')
const okFetch = (body: Uint8Array, headers: Record<string, string> = {}) =>
  (async () => new Response(Buffer.from(body), { status: 200, headers })) as unknown as typeof fetch
const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]

describe('isPublicAddress', () => {
  it('rejects private, loopback, link-local and metadata addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', 'fc00::1', 'fe80::1', '100.64.0.1'])
      expect(isPublicAddress(ip), ip).toBe(false)
  })
  it('accepts public addresses', () => {
    for (const ip of ['93.184.216.34', '13.35.1.1', '2606:4700::6810:84e5']) expect(isPublicAddress(ip), ip).toBe(true)
  })
})

describe('fetchFile', () => {
  it('rejects plain http', async () => {
    await expect(fetchFile('http://example.com/a.pdf', { fetch: okFetch(PDF), lookup: publicDns })).rejects.toThrow(/https/)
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
