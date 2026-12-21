// The image the officer looks at for one page. Scanned PDFs wrap a JPEG per page, so we hand back that JPEG
// (no PDF renderer needed, and the reader's boxes line up with exactly what it read). Photos are rotated
// upright the same way the reader saw them. Born-digital PDF pages have no scan, so the viewer falls back.
import { PDFDocument, PDFDict, PDFName, PDFRawStream } from 'pdf-lib'
import sharp from 'sharp'

export async function pageImage(bytes: Uint8Array, mime: string, page: number): Promise<{ bytes: Uint8Array; mime: string } | null> {
  if (mime === 'image/jpeg' || mime === 'image/png') {
    return { bytes: new Uint8Array(await sharp(Buffer.from(bytes)).rotate().jpeg({ quality: 85 }).toBuffer()), mime: 'image/jpeg' }
  }
  if (mime !== 'application/pdf') return null
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true })
  const p = doc.getPages()[page - 1]
  if (!p) return null
  const xobjects = p.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)
  let best: PDFRawStream | null = null
  for (const ref of xobjects?.values() ?? []) {
    const obj = doc.context.lookup(ref)
    if (!(obj instanceof PDFRawStream) || String(obj.dict.get(PDFName.of('Subtype'))) !== '/Image') continue
    if (String(obj.dict.get(PDFName.of('Filter'))) !== '/DCTDecode') continue
    if (!best || obj.contents.length > best.contents.length) best = obj // the page scan is the largest image
  }
  return best ? { bytes: best.contents, mime: 'image/jpeg' } : null
}
