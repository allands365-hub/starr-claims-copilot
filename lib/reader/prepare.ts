// Turns an uploaded file into pages the reader can send one by one: PDFs split into single-page PDFs
// (pure JS, no rendering), photos rotated upright from their EXIF tag.
import { createHash } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'

export type PageMime = 'application/pdf' | 'image/jpeg' | 'image/png'
export interface PreparedPage { fileId: string; page: number; mime: PageMime; bytes: Uint8Array; sha: string }

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

export function sniffMime(b: Uint8Array): PageMime | null {
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'application/pdf' // %PDF
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  return null
}

export async function preparePages(fileId: string, bytes: Uint8Array, mime: string): Promise<PreparedPage[]> {
  if (mime === 'application/pdf') {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true })
    const out: PreparedPage[] = []
    for (let i = 0; i < src.getPageCount(); i++) {
      // Deterministic output (fixed dates, no object streams) so the same page always hashes the same.
      const one = await PDFDocument.create({ updateMetadata: false })
      const [copied] = await one.copyPages(src, [i])
      one.addPage(copied)
      const b = await one.save({ useObjectStreams: false })
      out.push({ fileId, page: i + 1, mime: 'application/pdf', bytes: b, sha: sha256(b) })
    }
    return out
  }
  if (mime === 'image/jpeg' || mime === 'image/png') {
    const img = sharp(Buffer.from(bytes)).rotate() // honour EXIF orientation, then drop the tag
    const b = new Uint8Array(mime === 'image/png' ? await img.png().toBuffer() : await img.jpeg({ quality: 90 }).toBuffer())
    return [{ fileId, page: 1, mime, bytes: b, sha: sha256(b) }]
  }
  throw new Error(`Unsupported file type ${mime}`)
}
