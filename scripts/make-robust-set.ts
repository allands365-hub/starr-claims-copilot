// Builds evals/robust: gold claims re-made as degraded phone photos, to measure extraction on documents worse
// than the pack's. Same expected answers as the gold set; only the images change.
// Usage: npx tsx scripts/make-robust-set.ts
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import sharp, { type Sharp } from 'sharp'
import { pageImage } from '../lib/workbench/pageImage'
import { sniffMime } from '../lib/reader/prepare'

type Transform = { name: string; apply: (img: Sharp) => Sharp }

// One kind of damage per claim, so a failure points at its cause. Rotations are baked into the pixels (no EXIF
// tag), so nothing upstream can quietly undo them.
const TRANSFORMS: Transform[] = [
  { name: 'sideways', apply: i => i.rotate(90) },
  { name: 'upside-down', apply: i => i.rotate(180) },
  { name: 'skewed', apply: i => i.rotate(4, { background: '#d9d6cf' }) },
  { name: 'blurred', apply: i => i.blur(1.6) },
  { name: 'low-res', apply: i => i.resize({ width: 520 }).jpeg({ quality: 30 }) },
  { name: 'dim', apply: i => i.modulate({ brightness: 0.55 }).linear(0.6, 30) },
]

const CLAIMS = ['CLM001', 'CLM002', 'CLM003', 'CLM005', 'CLM008', 'CLM009', 'CLM010', 'CLM012', 'CLM013', 'CLM014', 'CLM016', 'CLM019']

async function main() {
  const gold = JSON.parse(readFileSync('evals/gold/gold_set_20.json', 'utf8')) as { claim_id: string }[]
  const index = JSON.parse(readFileSync('evals/gold/claims_index.json', 'utf8')) as { claim_id: string; policy_number: string }[]
  const outGold: unknown[] = [], outIndex: unknown[] = []
  for (const [n, claimId] of CLAIMS.entries()) {
    const t = TRANSFORMS[n % TRANSFORMS.length]
    const id = `${claimId}-${t.name}`
    const src = path.join('evals/gold/claims', claimId), dst = path.join('evals/robust/claims', id)
    mkdirSync(dst, { recursive: true })
    const files: string[] = []
    for (const name of readdirSync(src).sort()) {
      const bytes = new Uint8Array(readFileSync(path.join(src, name)))
      // Scanned PDFs carry one JPEG per page: degrade that image, as if the page had been photographed instead.
      const page = await pageImage(bytes, sniffMime(bytes) ?? '', 1)
      if (!page) throw new Error(`${claimId}/${name}: no page image`)
      const out = `${path.parse(name).name}.jpg`
      const img = t.apply(sharp(Buffer.from(page.bytes)))
      writeFileSync(path.join(dst, out), t.name === 'low-res' ? await img.toBuffer() : await img.jpeg({ quality: 80 }).toBuffer())
      files.push(out)
    }
    outIndex.push({ claim_id: id, policy_number: index.find(c => c.claim_id === claimId)!.policy_number, files })
    outGold.push({ ...gold.find(g => g.claim_id === claimId)!, claim_id: id })
    console.log(`${id}: ${files.length} pages`)
  }
  writeFileSync('evals/robust/gold_set.json', JSON.stringify(outGold, null, 1))
  writeFileSync('evals/robust/claims_index.json', JSON.stringify(outIndex, null, 1))
}

main().catch(e => { console.error(e); process.exit(1) })
