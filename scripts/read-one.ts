// Reads one pack claim with the real reader and prints what it found next to the gold answer.
// Usage: npx tsx --env-file=.env.local scripts/read-one.ts CLM001 [--pack data/pack]
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { preparePages, sniffMime } from '../lib/reader/prepare'
import { readClaim } from '../lib/reader'
import { geminiReader } from '../lib/reader/gemini'
import { fileCache } from '../lib/llm'
import { costUsd } from '../lib/llm'

async function main() {
  const claimId = process.argv[2]
  const pack = process.argv.includes('--pack') ? process.argv[process.argv.indexOf('--pack') + 1] : 'data/pack'
  const index = JSON.parse(readFileSync(path.join(pack, 'claims_index.json'), 'utf8')) as { claim_id: string; files: string[] }[]
  const entry = index.find(c => c.claim_id === claimId)
  if (!entry) throw new Error(`${claimId} not in index`)

  const pages = []
  for (const name of entry.files) {
    const bytes = new Uint8Array(readFileSync(path.join(pack, 'claims', claimId, name)))
    pages.push(...await preparePages(name, bytes, sniffMime(bytes) ?? 'unknown'))
  }

  let usd = 0
  const r = await readClaim(pages, {
    primary: geminiReader(), fallback: null, cache: fileCache('evals/cache/read'),
    onCall: async c => {
      usd += costUsd(c.model, c.inTokens, c.outTokens) ?? 0
      console.error(`  call ${c.provider} ${c.ms}ms in=${c.inTokens} out=${c.outTokens}`)
    },
  })
  console.log(`${claimId}: ${pages.length} pages, ${r.cached ? 'cached' : `read by ${r.provider}, $${usd.toFixed(4)}`}, unreadable=${r.unreadable.length}`)
  for (const p of r.reads) {
    const v = (f: { value: unknown }) => f.value ?? '-'
    console.log(`  ${p.fileId}#${p.page} ${p.pageType}${p.subtype ? `/${p.subtype}` : ''} lang=${p.language}${p.handwritten ? ' handwritten' : ''}`
      + ` name=${v(p.patientName)} age=${v(p.age)} adm=${v(p.admissionDate)} dis=${v(p.dischargeDate)} dx=${v(p.diagnosis)}`
      + ` bill=${v(p.billNumber)} total=${v(p.printedTotal)} lines=${p.lineItems.length}${p.tamperSigns.length ? ` TAMPER:${p.tamperSigns.join('|')}` : ''}`)
    for (const l of p.lineItems) console.log(`      ${l.description} ${l.amount}${l.qty ? ` (${l.qty} x ${l.rate})` : ''}`)
  }
  const gold = (JSON.parse(readFileSync(path.join(pack, 'gold_set_20.json'), 'utf8')) as Record<string, unknown>[]).find(g => g.claim_id === claimId)
  if (gold) console.log('  GOLD', JSON.stringify(gold))
}

main().catch(e => { console.error(e); process.exit(1) })
