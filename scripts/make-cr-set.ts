// Builds evals/cr: synthetic claims for the M7 change request (day-care, non-network co-pay, both, and the
// 1 Jan 2027 cut-off), each for a real policy in the core sandbox, with the answer worked out by hand.
// Usage: npx tsx scripts/make-cr-set.ts
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

interface Case {
  id: string; policy: string; network: boolean; hospital: string; city: string; billNo: string
  name: string; age: number; gender: string; dob: string; plan: string; sumInsured: string
  admitted: string; discharged: string; diagnosis: string; dayCareText?: string; room?: string
  lines: [string, number][]
  expect: { decision: string; payable: number; claim_type: 'inpatient' | 'daycare'; clauses: string[]; why: string }
}

const CASES: Case[] = [
  {
    id: 'CR01-daycare-cataract', policy: 'STH2400074', network: true, hospital: 'Sunrise Multispeciality Hospital', city: 'Pune', billNo: 'SUN/2027/10011',
    name: 'Geeta Menon', age: 52, gender: 'F', dob: '1974-03-09', plan: 'Starr Smart Health', sumInsured: 'Rs 500,000',
    admitted: '2027-01-12', discharged: '2027-01-12', diagnosis: 'Senile cataract', dayCareText: 'Day care procedure: phacoemulsification with IOL, right eye',
    lines: [['Cataract package', 52000], ['Pharmacy', 3000], ['Gloves', 200]],
    expect: { decision: 'partial', payable: 40000, claim_type: 'daycare', clauses: ['1.4', '4.3', '5.1'], why: 'Same-day: day-care. 55,000 after 5.1, cataract sub-limit 40,000 (Smart).' },
  },
  {
    id: 'CR02-daycare-by-summary', policy: 'STH2402516', network: true, hospital: 'Sunrise Multispeciality Hospital', city: 'Pune', billNo: 'SUN/2027/10012',
    name: 'Anita Iyer', age: 60, gender: 'F', dob: '1966-08-02', plan: 'Starr Family Floater', sumInsured: 'Rs 300,000',
    admitted: '2027-01-08', discharged: '2027-01-09', diagnosis: 'Chronic kidney disease', dayCareText: 'Type of admission: Day care (haemodialysis)',
    lines: [['Room charges', 9000], ['Nursing charges', 2000], ['Dialysis charges', 18000], ['Pharmacy', 3000], ['Toiletries', 300]],
    expect: { decision: 'approve', payable: 32000, claim_type: 'daycare', clauses: ['1.4', '5.1'], why: 'Summary says day care: no room cap (would be 6,000/day under v1 rules). 300 toiletries is 0.9% of the bill.' },
  },
  {
    id: 'CR03-nonnetwork-family', policy: 'STH2400222', network: false, hospital: 'Lotus Care Hospital', city: 'Nashik', billNo: 'LCH/2027/2031',
    name: 'Lalitha Bhatt', age: 38, gender: 'F', dob: '1988-01-10', plan: 'Starr Family Floater', sumInsured: 'Rs 1,000,000',
    admitted: '2027-01-05', discharged: '2027-01-08', diagnosis: 'Dengue fever', room: 'General ward @ Rs 5,000/day x 3',
    lines: [['Room rent', 15000], ['Nursing charges', 3000], ['Doctor visit charges', 4500], ['Pharmacy', 6000], ['Diagnostics', 4500], ['Diet charges for attendant', 500]],
    expect: { decision: 'partial', payable: 28050, claim_type: 'inpatient', clauses: ['5.1', '6.2'], why: '33,000 after 5.1, 15% non-network co-pay.' },
  },
  {
    id: 'CR04-nonnetwork-senior-cap', policy: 'STH2400814', network: false, hospital: 'Shanti Nursing Home', city: 'Nagpur', billNo: 'SNH/2027/0457',
    name: 'Lalitha Joshi', age: 68, gender: 'F', dob: '1958-05-13', plan: 'Starr Senior Care', sumInsured: 'Rs 1,000,000',
    admitted: '2027-01-10', discharged: '2027-01-13', diagnosis: 'Pneumonia', room: 'General ward @ Rs 4,500/day x 3',
    lines: [['Room rent', 13500], ['Nursing charges', 3000], ['Doctor visit charges', 4500], ['Pharmacy', 15000], ['Diagnostics', 14000]],
    expect: { decision: 'partial', payable: 35000, claim_type: 'inpatient', clauses: ['6.1', '6.2'], why: 'The change request example: 20% + 15% = 35%, capped at 30%, on 50,000.' },
  },
  {
    id: 'CR05-daycare-and-nonnetwork', policy: 'STH2400962', network: false, hospital: 'Shanti Nursing Home', city: 'Nagpur', billNo: 'SNH/2027/0462',
    name: 'Geeta Saxena', age: 72, gender: 'F', dob: '1955-01-08', plan: 'Starr Senior Care', sumInsured: 'Rs 1,000,000',
    admitted: '2027-01-15', discharged: '2027-01-15', diagnosis: 'Senile cataract', dayCareText: 'Day care procedure: phacoemulsification with IOL, left eye',
    lines: [['Cataract package', 28000], ['Pharmacy', 2000], ['Admission kit', 500]],
    expect: { decision: 'partial', payable: 21000, claim_type: 'daycare', clauses: ['1.4', '4.3', '5.1', '6.1', '6.2'], why: '30,000 after 5.1, within the 30,000 sub-limit (Senior); co-pay 20% + 15% capped at 30%.' },
  },
  {
    id: 'CR06-before-cutoff', policy: 'STH2402405', network: false, hospital: 'Lotus Care Hospital', city: 'Nashik', billNo: 'LCH/2026/1988',
    name: 'Venkat Pillai', age: 50, gender: 'M', dob: '1976-04-23', plan: 'Starr Smart Health', sumInsured: 'Rs 1,000,000',
    admitted: '2026-12-28', discharged: '2026-12-28', diagnosis: 'Ureteric calculus', room: 'Single room @ Rs 12,000/day x 1',
    lines: [['Room rent', 12000], ['Surgeon fees', 20000], ['OT charges', 8000], ['Pharmacy', 4000]],
    expect: { decision: 'partial', payable: 37334, claim_type: 'inpatient', clauses: ['4.1', '4.2'], why: 'Admitted 28 Dec 2026: rules v1. Same-day and non-network, but no day-care type and no 15% before 1 Jan 2027. Room capped at 10,000 (1% of 10 lakh), 4.2 proportion on surgeon and OT.' },
  },
]

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2 })

function page(rows: string[], height = 1123) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="794" height="${height}"><rect width="100%" height="100%" fill="#ffffff"/>${rows.join('')}</svg>`)
}
const text = (x: number, y: number, s: string, o: { size?: number; bold?: boolean; anchor?: string; family?: string } = {}) =>
  `<text x="${x}" y="${y}" font-family="${o.family ?? 'Arial'}" font-size="${o.size ?? 17}"${o.bold ? ' font-weight="bold"' : ''}${o.anchor ? ` text-anchor="${o.anchor}"` : ''} fill="#111">${esc(s)}</text>`
const rule = (y: number) => `<line x1="60" x2="734" y1="${y}" y2="${y}" stroke="#222" stroke-width="1.5"/>`

function bill(c: Case) {
  const r = [text(60, 80, c.hospital, { size: 28, bold: true }), text(60, 106, `${c.city}  |  GSTIN 27AAACL${c.billNo.slice(-4)}Q1Z5`, { size: 14 }),
    text(60, 160, 'FINAL BILL / INVOICE', { size: 21, bold: true })]
  const kv: [string, string][] = [['Bill No:', c.billNo], ['Bill Date:', c.discharged], ['Patient:', c.name], ['Age / Sex:', `${c.age} / ${c.gender}`],
    ['Policy No:', c.policy], ['Admitted:', c.admitted], ['Discharged:', c.discharged]]
  if (c.room) kv.push(['Room:', c.room])
  kv.forEach(([k, v], i) => { r.push(text(60, 205 + i * 30, k, { bold: true }), text(270, 205 + i * 30, v)) })
  let y = 205 + kv.length * 30 + 20
  r.push(rule(y)); y += 30
  r.push(text(60, y, 'Particulars', { bold: true }), text(734, y, 'Amount (Rs)', { bold: true, anchor: 'end' })); y += 32
  for (const [d, a] of c.lines) { r.push(text(60, y, d), text(734, y, money(a), { anchor: 'end', family: 'Courier New' })); y += 30 }
  r.push(rule(y)); y += 32
  r.push(text(60, y, 'TOTAL', { bold: true }), text(734, y, money(c.lines.reduce((s, l) => s + l[1], 0)), { bold: true, anchor: 'end', family: 'Courier New' }))
  r.push(text(60, y + 70, 'Authorised signatory', { size: 14 }))
  return page(r)
}

function discharge(c: Case) {
  const r = [text(60, 80, c.hospital, { size: 28, bold: true }), text(60, 106, c.city, { size: 14 }), text(60, 160, 'DISCHARGE SUMMARY', { size: 21, bold: true })]
  const kv: [string, string][] = [['Patient name:', c.name], ['Age / Sex:', `${c.age} / ${c.gender}`], ['Date of admission:', c.admitted],
    ['Date of discharge:', c.discharged], ['Diagnosis:', c.diagnosis]]
  if (c.dayCareText) kv.push(['Admission type:', c.dayCareText])
  kv.forEach(([k, v], i) => { r.push(text(60, 205 + i * 32, k, { bold: true }), text(270, 205 + i * 32, v)) })
  const y = 205 + kv.length * 32 + 40
  r.push(text(60, y, 'Course in hospital', { bold: true }), text(60, y + 30, 'Treated as planned. Condition at discharge: stable.'),
    text(60, y + 56, 'Advice: review in outpatient clinic after one week.'), text(60, y + 120, 'Treating doctor: Dr. R. Kulkarni', { size: 15 }))
  return page(r)
}

function idCard(c: Case) {
  const r = [`<rect x="40" y="40" width="620" height="300" rx="14" fill="#fff" stroke="#333" stroke-width="2"/>`,
    `<rect x="40" y="40" width="620" height="64" rx="14" fill="#333"/>`, `<text x="64" y="83" font-family="Arial" font-size="26" font-weight="bold" fill="#fff">STARR HEALTH INSURANCE</text>`]
  const kv: [string, string][] = [['Member:', c.name], ['Policy No:', c.policy], ['Plan:', c.plan], ['DOB:', c.dob], ['Sum insured:', c.sumInsured]]
  kv.forEach(([k, v], i) => { r.push(text(64, 150 + i * 38, k, { bold: true, size: 19 }), text(250, 150 + i * 38, v, { size: 19 })) })
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="700" height="380"><rect width="100%" height="100%" fill="#e9e6df"/>${r.join('')}</svg>`)
}

async function main() {
  const gold: unknown[] = [], index: unknown[] = []
  for (const c of CASES) {
    const dir = path.join('evals/cr/claims', c.id)
    mkdirSync(dir, { recursive: true })
    await sharp(bill(c)).jpeg({ quality: 88 }).toFile(path.join(dir, 'bill.jpg'))
    await sharp(discharge(c)).jpeg({ quality: 88 }).toFile(path.join(dir, 'discharge.jpg'))
    await sharp(idCard(c)).jpeg({ quality: 88 }).toFile(path.join(dir, 'id.jpg'))
    index.push({ claim_id: c.id, policy_number: c.policy, network: c.network, files: ['bill.jpg', 'discharge.jpg', 'id.jpg'] })
    gold.push({
      claim_id: c.id, decision: c.expect.decision, payable_amount: c.expect.payable, claim_type: c.expect.claim_type,
      reason: c.expect.why, policy_clauses: c.expect.clauses, patient_name: c.name, admission_date: c.admitted,
      discharge_date: c.discharged, diagnosis: c.diagnosis, total_billed: c.lines.reduce((s, l) => s + l[1], 0),
    })
    console.log(c.id)
  }
  writeFileSync('evals/cr/gold_set.json', JSON.stringify(gold, null, 1))
  writeFileSync('evals/cr/claims_index.json', JSON.stringify(index, null, 1))
}

main().catch(e => { console.error(e); process.exit(1) })
