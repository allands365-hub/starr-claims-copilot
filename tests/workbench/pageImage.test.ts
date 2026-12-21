import { it, expect } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { pageImage } from '@/lib/workbench/pageImage'

const jpeg = (w: number, h: number, bg: string) => sharp({ create: { width: w, height: h, channels: 3, background: bg } }).jpeg().toBuffer()

it('returns the scanned image of the requested PDF page', async () => {
  const doc = await PDFDocument.create()
  for (const [w, h] of [[40, 60], [50, 70]]) {
    const img = await doc.embedJpg(await jpeg(w, h, '#fff'))
    doc.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h })
  }
  const out = await pageImage(await doc.save(), 'application/pdf', 2)
  expect(out?.mime).toBe('image/jpeg')
  expect(await sharp(Buffer.from(out!.bytes)).metadata()).toMatchObject({ width: 50, height: 70 })
})

it('returns null for a PDF page with no scanned image (born-digital)', async () => {
  const doc = await PDFDocument.create()
  doc.addPage([100, 100]).drawText('typed')
  expect(await pageImage(await doc.save(), 'application/pdf', 1)).toBeNull()
})

it('returns a photo upright, as the reader saw it', async () => {
  const sideways = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#fff' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer()
  const out = await pageImage(new Uint8Array(sideways), 'image/jpeg', 1)
  expect(await sharp(Buffer.from(out!.bytes)).metadata()).toMatchObject({ width: 20, height: 40 })
})
