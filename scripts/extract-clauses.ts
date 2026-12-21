// Prints {clauseId: verbatim text} for a policy wording PDF, for pasting into lib/rules/vN.json.
// Usage: npx tsx scripts/extract-clauses.ts <policy.pdf>   (needs `pdftotext` from poppler on PATH)
import { execFileSync } from 'node:child_process'

export function splitClauses(text: string): Record<string, string> {
  // Join wrapped lines, then split wherever a clause number like "4.2 " starts a sentence.
  const flat = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).join(' ')
  const parts = flat.split(/(?=\b\d\.\d \p{Lu})/u)
  const out: Record<string, string> = {}
  for (const p of parts) {
    const m = p.match(/^(\d\.\d) (.*)$/s)
    // Drop a trailing section heading such as "5. Exclusions" that belongs to the next clause.
    if (m) out[m[1]] = m[2].replace(/\s+\d\. [A-Z][a-z]+(?: [a-z]+)*\s*$/, '').trim()
  }
  return out
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/extract-clauses.ts')) {
  const text = execFileSync('pdftotext', ['-layout', process.argv[2], '-'], { encoding: 'utf8' })
  console.log(JSON.stringify(splitClauses(text), null, 2))
}
