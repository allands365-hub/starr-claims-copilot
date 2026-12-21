import { it, expect } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { preparePages, sniffMime } from '@/lib/reader/prepare'

async function pdfWithPages(n: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  for (let i = 0; i < n; i++) doc.addPage([200 + i, 300]).drawText(`page ${i + 1}`)
  return doc.save()
}

it('splits a PDF into one single-page PDF per page with distinct hashes', async () => {
  const pages = await preparePages('f1', await pdfWithPages(3), 'application/pdf')
  expect(pages.map(p => p.page)).toEqual([1, 2, 3])
  expect(new Set(pages.map(p => p.sha)).size).toBe(3)
  for (const p of pages) {
    expect(p.mime).toBe('application/pdf')
    expect((await PDFDocument.load(p.bytes)).getPageCount()).toBe(1)
  }
})

it('passes an image through as one page', async () => {
  const jpg = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#fff' } }).jpeg().toBuffer()
  const pages = await preparePages('f2', new Uint8Array(jpg), 'image/jpeg')
  expect(pages).toHaveLength(1)
  expect(pages[0]).toMatchObject({ fileId: 'f2', page: 1, mime: 'image/jpeg' })
})

it('applies EXIF rotation so sideways phone photos are read upright', async () => {
  // 40x20 image tagged "rotate 90° clockwise" (orientation 6) should come out 20x40.
  const jpg = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#fff' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer()
  const [page] = await preparePages('f3', new Uint8Array(jpg), 'image/jpeg')
  const meta = await sharp(Buffer.from(page.bytes)).metadata()
  expect([meta.width, meta.height]).toEqual([20, 40])
})

it('the same file always gives the same page hashes (so the read cache hits)', async () => {
  const pdf = await pdfWithPages(2)
  const a = await preparePages('x', pdf, 'application/pdf')
  const b = await preparePages('y', pdf, 'application/pdf')
  expect(a.map(p => p.sha)).toEqual(b.map(p => p.sha))
})

it('sniffs file types from magic bytes, not names', () => {
  expect(sniffMime(new TextEncoder().encode('%PDF-1.7 ...'))).toBe('application/pdf')
  expect(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
  expect(sniffMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
  expect(sniffMime(new TextEncoder().encode('<html>'))).toBeNull()
})
