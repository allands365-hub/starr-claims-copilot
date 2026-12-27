// Gold-set evals. Three modes:
//   npm run eval                      offline: in-process pipeline on an in-memory Postgres, LLM answers and core
//                                     responses from the committed caches. No keys, no network, same numbers every time.
//   npm run eval -- --record          live Gemini + live SOAP core, in-process; writes the caches the offline mode reads.
//   npm run eval -- --target <url>    black-box: sends every gold claim through a deployed /api/eval/claims hook.
// Options: --only CLM001,CLM003   --label <text>
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startTestDb } from '../tests/helpers/pgTest'
import { createRun, advanceLoop, getRun, setPipelineDeps } from '../lib/pipeline/queue'
import { coreClient, httpTransport, memoryStore, type CoreTransport } from '../lib/core/client'
import { fileCache, costUsd, type Cache } from '../lib/llm'
import { sniffMime } from '../lib/reader/prepare'
import { summarise, type EvalRow, type Judgements } from '../lib/evals/metrics'
import { judgeCitation, judgeDiagnosis } from '../lib/evals/judge'
import { clauseText, loadRules } from '../lib/rules/config'
import type { ReaderProvider } from '../lib/reader'
import type { TextLLM } from '../lib/reason/categorise'
import type { EvalResult, GoldClaim, Plan } from '../lib/types'

// --set hindi switches to evals/hindi (synthetic Hindi claims); the default is the pack's 20-claim gold set.
const SET = process.argv.includes('--set') ? process.argv[process.argv.indexOf('--set') + 1] : 'gold'
const GOLD_DIR = `evals/${SET}`, CACHE = 'evals/cache/llm', JUDGE_CACHE = 'evals/cache/judge', CORE_FX = 'evals/core-fixtures'
const COSTS = 'evals/cache/costs.json'
const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
const USD_INR = Number(process.env.USD_INR ?? 85)

class CacheMiss extends Error {}
// The reader variant (thinking level) the committed reads were recorded with; offline mode must use the same cache key.
const META = 'evals/cache/meta.json'
const recordedVariant = (() => { try { return JSON.parse(readFileSync(META, 'utf8')).readerVariant as string | undefined } catch { return undefined } })()
const offlineReader: ReaderProvider = { name: 'offline', model: 'none', variant: process.env.GEMINI_THINKING || recordedVariant || undefined, async read() { throw new CacheMiss('page not in evals/cache — run with --record') } }
const offlineLLM: TextLLM = { name: 'offline', model: 'none', async json() { throw new CacheMiss('reasoning not in evals/cache — run with --record') } }

// Serves recorded GetPolicy responses; records them in --record mode.
function fixtureCore(record: boolean): CoreTransport {
  const live = httpTransport(process.env.CORE_URL ?? 'https://d1zpa9eaxy19y4.cloudfront.net/core')
  return {
    async post(op, xml) {
      const policy = xml.match(/<c:PolicyNumber>([^<]+)</)?.[1]
      const file = policy && path.join(CORE_FX, `${policy}.xml`)
      if (record) {
        const res = await live.post(op, xml)
        if (op === 'GetPolicy' && file && res.includes('GetPolicyResponse')) writeFileSync(file, res)
        return res
      }
      if (op === 'Login') return '<Envelope><Body><LoginResponse><SessionToken>offline</SessionToken></LoginResponse></Body></Envelope>'
      if (op === 'GetPolicy' && file) return readFileSync(file, 'utf8')
      throw new CacheMiss(`no recorded core response for ${op} ${policy ?? ''}`)
    },
  }
}

function goldFiles(claimId: string) {
  const dir = path.join(GOLD_DIR, 'claims', claimId)
  return readdirSync(dir).sort().map(name => {
    const bytes = new Uint8Array(readFileSync(path.join(dir, name)))
    return { upload: { name, bytes, mime: sniffMime(bytes) ?? 'application/octet-stream' } }
  })
}

async function inProcess(gold: GoldClaim[], index: Map<string, { policy_number: string; network?: boolean }>, record: boolean) {
  const tdb = await startTestDb()
  const storage = new Map<string, Uint8Array>()
  const cache: Cache = fileCache(CACHE)
  const { geminiReader } = await import('../lib/reader/gemini')
  const { geminiText } = await import('../lib/reason/gemini')
  setPipelineDeps({
    storage: { async put(p, b) { storage.set(p, b) }, async get(p) { return storage.get(p)! } },
    fetchFile: async () => { throw new Error('eval uses uploads') },
    reader: () => ({ primary: record ? geminiReader() : offlineReader, fallback: null }),
    llm: () => (record ? geminiText() : offlineLLM),
    core: () => coreClient({ transport: fixtureCore(record), store: memoryStore(), username: process.env.CORE_USERNAME || 'offline', password: process.env.CORE_PASSWORD || 'offline' }),
    cache, today: () => '2026-12-21', sleep: ms => new Promise(r => setTimeout(r, ms)),
    backoffMs: [1000, 2000, 4000], deferMs: [0, 0, 0],
  })
  const costs: Record<string, { usd: number; stepMs: Record<string, number> }> = (() => { try { return JSON.parse(readFileSync(COSTS, 'utf8')) } catch { return {} } })()
  const judgeLLM = record ? (await import('../lib/reason/gemini')).geminiText() : null
  const judgeDeps = { llm: judgeLLM, cache: fileCache(JUDGE_CACHE) }
  const rows: EvalRow[] = [], judged: Required<Judgements> = { diagnosis: {}, citations: [] }
  const misses: string[] = []

  for (const g of gold) {
    const entry = index.get(g.claim_id)!
    const runId = await createRun({ claimId: g.claim_id, policyNumber: entry.policy_number, network: entry.network ?? true, source: 'internal_eval', files: goldFiles(g.claim_id) })
    await advanceLoop(runId)
    const run = await getRun(runId)
    const errors = await tdb.sql`select step, last_error from jobs where run_id = ${runId} and last_error is not null`
    // A cache miss can surface as a failed run or as a step that gave up (e.g. policy → "query"): either way it is a miss.
    const why = [run?.error, ...errors.map(e => `${e.step}: ${e.last_error}`)].filter(Boolean).join('; ')
    if (/not in evals\/cache|no recorded core/.test(why)) {
      misses.push(g.claim_id)
      if (process.argv.includes('--explain')) console.error(`  ${g.claim_id}: ${why}`)
      continue
    }
    if (run?.status !== 'ready') console.error(`${g.claim_id} ${run?.status}: ${why}`)
    else if (why) console.error(`  ${g.claim_id} step errors: ${why}`)
    const timing = await tdb.sql`select step, extract(epoch from (done_at - started_at)) * 1000 as ms from jobs where run_id = ${runId} and done_at is not null`
    const [{ usd }] = await tdb.sql`select coalesce(sum(cost_usd), 0)::float as usd from llm_calls where run_id = ${runId}`
    if (record && usd > 0) costs[g.claim_id] = { usd, stepMs: Object.fromEntries(timing.map(t => [t.step, Math.round(Number(t.ms))])) }
    const c = costs[g.claim_id]
    const pred: EvalResult = run?.result ?? { decision: 'query', payable_amount: 0, claim_type: 'inpatient', fields: { patient_name: null, admission_date: null, discharge_date: null, diagnosis: null, total_billed: null }, fraud_flags: [] }
    rows.push({ claimId: g.claim_id, pred, gold: g, costInr: (c?.usd ?? 0) * USD_INR, stepMs: c?.stepMs ?? {} })

    // Judges: diagnosis meaning, and whether each deduction's clause supports its reason.
    try {
      if (pred.fields.diagnosis) judged.diagnosis[g.claim_id] = await judgeDiagnosis(pred.fields.diagnosis, g.diagnosis, judgeDeps)
      const [st] = await tdb.sql`select adjudication, categorised, policy from claim_state where run_id = ${runId}`
      const plan = st?.policy?.plan as Plan | undefined
      for (const l of st?.adjudication?.lines ?? []) {
        if (l.payable >= l.billed || !plan) continue
        const desc = st.categorised.find((x: { id: string }) => x.id === l.lineId)?.description ?? l.category
        const text = l.clauseIds.map((id: string) => `${id} ${clauseText(loadRules(st.adjudication.rulesVersion), plan, id)}`).join(' ')
        judged.citations.push(await judgeCitation(desc, l.reason, text, judgeDeps))
      }
    } catch (e) { misses.push(`${g.claim_id} (judge: ${(e as Error).message})`) }
    if (process.argv.includes('--explain')) {
      const [st] = await tdb.sql`select policy, categorised, diagnosis_map, adjudication, fields from claim_state where run_id = ${runId}`
      console.log(`
== ${g.claim_id} plan=${st?.policy?.plan} SI=${st?.policy?.sumInsured} dob=${st?.policy?.dateOfBirth} start=${st?.policy?.firstPolicyStartDate} stay=${st?.fields?.admission_date?.value}→${st?.fields?.discharge_date?.value} dx=${JSON.stringify(st?.diagnosis_map)}`)
      for (const l of st?.adjudication?.lines ?? []) {
        const c = st.categorised.find((x: { id: string }) => x.id === l.lineId)
        console.log(`   ${String(c?.description).padEnd(32)} ${String(c?.qty ?? '').padStart(3)}x${String(c?.rate ?? '').padEnd(6)} ${l.category.padEnd(14)} ${String(l.billed).padStart(7)} → ${String(l.payable).padStart(9)}  ${l.clauseIds.join(',')}`)
      }
      for (const p of await tdb.sql`select page_type, read from pages where run_id = ${runId} and read is not null`) console.log(`   page ${p.page_type}: adm=${p.read.admissionDate.value} dis=${p.read.dischargeDate.value} billDate=${p.read.billDate.value} name=${p.read.patientName.value} age=${p.read.age.value}`)
      for (const a of st?.adjudication?.adjustments ?? []) console.log(`   adjustment ${a.kind} -${a.amount} ${a.clauseIds}`)
      console.log(`   gold: ${g.decision} ${g.payable_amount} clauses=${g.policy_clauses} reason="${g.reason}"`)
    }
    const ok = pred.decision === g.decision && pred.payable_amount === g.payable_amount
    console.log(`${ok ? '✓' : '✗'} ${g.claim_id} ${pred.decision}/${g.decision} ${pred.payable_amount}/${g.payable_amount} flags=[${pred.fraud_flags}]`)
  }
  if (record) {
    writeFileSync(COSTS, JSON.stringify(costs, null, 1))
    writeFileSync(META, JSON.stringify({ readerVariant: process.env.GEMINI_THINKING || null, model: process.env.GEMINI_MODEL, recordedAt: new Date().toISOString() }, null, 1))
  }
  await tdb.stop()
  return { rows, judged, misses }
}

async function blackBox(gold: GoldClaim[], target: string) {
  const { uploadClaim } = await import('./upload-fixtures')
  const rows: EvalRow[] = []
  for (const g of gold) {
    const body = await uploadClaim(g.claim_id, SET === 'gold' ? 'data/pack' : GOLD_DIR)
    const t0 = Date.now()
    const res = await fetch(`${target}/api/eval/claims`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-eval-internal-token': process.env.EVAL_INTERNAL_TOKEN ?? '' }, body: JSON.stringify(body) })
    const { status_url } = await res.json() as { status_url: string }
    let out: { status: string; result: EvalResult | null } = { status: 'queued', result: null }
    while (Date.now() - t0 < 300_000) {
      out = await (await fetch(status_url)).json() as typeof out
      if (out.status === 'ready' || out.status === 'failed') break
      await new Promise(r => setTimeout(r, 3000))
    }
    const pred = out.result ?? { decision: 'query' as const, payable_amount: 0, claim_type: 'inpatient' as const, fields: { patient_name: null, admission_date: null, discharge_date: null, diagnosis: null, total_billed: null }, fraud_flags: [] }
    rows.push({ claimId: g.claim_id, pred, gold: g, costInr: 0, stepMs: { end_to_end: Date.now() - t0 } })
    console.log(`${pred.decision === g.decision && pred.payable_amount === g.payable_amount ? '✓' : '✗'} ${g.claim_id} ${out.status} ${pred.decision}/${g.decision} ${pred.payable_amount}/${g.payable_amount} ${Date.now() - t0}ms`)
  }
  return { rows, judged: {}, misses: [] as string[] }
}

function markdown(s: ReturnType<typeof summarise>, rows: EvalRow[], mode: string, label: string) {
  const f = (n: number) => (n * 100).toFixed(1)
  const lines = [
    `# Gold-set eval — ${new Date().toISOString().slice(0, 16)}Z (${mode}${label ? `, ${label}` : ''})`, '',
    `Claims: ${s.claims}`, '',
    '| Metric | Value |', '|---|---|',
    `| Decision accuracy | ${s.decisionAcc}% |`,
    `| Payable exact match | ${s.payableExactPct}% |`,
    ...(s.claimTypeAcc === null ? [] : [`| Claim type (M7) | ${s.claimTypeAcc}% |`]),
    `| Payable mean absolute error | INR ${s.payableMae} |`,
    `| Field F1 (overall) | ${f(s.fieldF1.overall)}% |`,
    ...(['patient_name', 'admission_date', 'discharge_date', 'diagnosis', 'total_billed'] as const).map(k => `| Field F1 ${k} | ${f(s.fieldF1[k])}% |`),
    `| Diagnosis, judged same/narrower | ${s.diagnosisJudgedPct ?? 'n/a'}% |`,
    `| Citations supporting their deduction (judged) | ${s.citationSupportPct ?? 'n/a'}% |`,
    `| Fraud flags precision / recall | ${s.fraud.precision ?? 'n/a'}${s.fraud.precision === null ? '' : '%'} / ${s.fraud.recall ?? 'n/a'}${s.fraud.recall === null ? '' : '%'} (tp ${s.fraud.tp}, fp ${s.fraud.fp}, fn ${s.fraud.fn}) |`,
    `| Cost per claim (first read, uncached) | INR ${s.costPerClaimInr} |`,
    ...Object.entries(s.p50StepMs).map(([k, v]) => `| Median latency ${k} | ${(v / 1000).toFixed(1)} s |`),
    '', '| Claim | Type | Decision (got / gold) | Payable (got / gold) | Flags |', '|---|---|---|---|---|',
    ...rows.map(r => `| ${r.claimId} | ${r.pred.claim_type ?? ''} | ${r.pred.decision} / ${r.gold.decision} | ${r.pred.payable_amount} / ${r.gold.payable_amount} | ${r.pred.fraud_flags.join(', ')} |`),
  ]
  return lines.join('\n') + '\n'
}

async function main() {
  const record = process.argv.includes('--record'), target = arg('--target'), only = arg('--only')?.split(',')
  const mode = target ? `target ${target}` : record ? 'record' : 'offline'
  let gold = JSON.parse(readFileSync(path.join(GOLD_DIR, SET === 'gold' ? 'gold_set_20.json' : 'gold_set.json'), 'utf8')) as GoldClaim[]
  if (only) gold = gold.filter(g => only.includes(g.claim_id))
  // network: per claim in the index (M7 cases); the pack's claims are network claims.
  const index = new Map((JSON.parse(readFileSync(path.join(GOLD_DIR, 'claims_index.json'), 'utf8')) as { claim_id: string; policy_number: string; network?: boolean }[]).map(c => [c.claim_id, c]))
  mkdirSync(CORE_FX, { recursive: true })

  const { rows, judged, misses } = target ? await blackBox(gold, target) : await inProcess(gold, index, record)
  if (misses.length) {
    console.error(`\nMissing from the committed caches: ${misses.join(', ')}. Run: npm run eval -- --record --only ${misses.map(m => m.split(' ')[0]).join(',')}`)
    if (!record) process.exit(2)
  }
  const s = summarise(rows, judged)
  const md = markdown(s, rows, mode, arg('--label') ?? '')
  console.log('\n' + md)
  if (!only && SET === 'gold') {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    mkdirSync('evals/results', { recursive: true })
    writeFileSync(`evals/results/${stamp}.json`, JSON.stringify({ mode, summary: s, rows }, null, 1))
    writeFileSync(`evals/results/${stamp}.md`, md)
    writeFileSync('evals/results/latest.md', md)
  }
}

main().catch(e => { console.error(e); process.exit(1) })
