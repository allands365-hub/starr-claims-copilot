// Live smoke test of the core adapter: npx tsx --env-file=.env.local scripts/probe-core.ts STH2400074 [STH...]
import { coreClient, httpTransport, memoryStore } from '../lib/core/client'

async function main() {
  const client = coreClient({
    transport: httpTransport(process.env.CORE_URL ?? 'https://d1zpa9eaxy19y4.cloudfront.net/core'),
    store: memoryStore(),
    username: process.env.CORE_USERNAME, password: process.env.CORE_PASSWORD,
    audit: async (op, ms, outcome) => console.error(`  ${op} ${ms}ms ${outcome}`),
  })
  for (const p of process.argv.slice(2)) console.log(await client.getPolicy(p).catch(e => String(e)))
}

main().catch(e => { console.error(e); process.exit(1) })
