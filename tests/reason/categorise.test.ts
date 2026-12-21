import { describe, it, expect } from 'vitest'
import { categorise, keywordCategory, keywordDiagnosis, type TextLLM } from '@/lib/reason/categorise'
import { loadRules, clauseText } from '@/lib/rules/config'
import { memoryCache } from '@/lib/llm'
import type { LineItem } from '@/lib/types'

const cfg = loadRules('v1')
let n = 0
const li = (description: string, amount = 1000): LineItem =>
  ({ id: `L${++n}`, description, amount, qty: null, rate: null, billKey: 'B', source: { fileId: 'f', page: 1, box: null, quote: description } })

function fakeLLM(answer: (prompt: string) => unknown): TextLLM & { calls: number } {
  const f = { name: 'gemini', model: 'm', calls: 0, async json(prompt: string) { f.calls++; return { json: answer(prompt), inTokens: 10, outTokens: 5 } } }
  return f
}

describe('keywordCategory', () => {
  it('every non-payable keyword in the config maps to non_payable', () => {
    for (const k of cfg.nonPayableKeywords) expect(keywordCategory(`${k} charges`, cfg), k).toBe('non_payable')
  })

  it('reads the line descriptions seen on the gold bills', () => {
    const seen: Record<string, string> = {
      'Room rent': 'room_rent', 'ICU room rent': 'icu_room_rent', 'Nursing charges': 'nursing',
      'Doctor visit charges': 'doctor_visit', 'Pharmacy': 'pharmacy', 'Diagnostics': 'diagnostic',
      'Consumables': 'consumable', 'Diet charges for attendant': 'non_payable', 'Gloves': 'non_payable',
      'Admission kit': 'non_payable', 'Cosmetic charges': 'non_payable', 'Attendant charges': 'non_payable',
      'Telephone charges': 'non_payable', 'Surgeon fees': 'surgeon', 'Anaesthetist fees': 'anaesthetist', 'OT charges': 'ot',
    }
    for (const [d, c] of Object.entries(seen)) expect(keywordCategory(d, cfg), d).toBe(c)
  })

  it('returns null for something it does not recognise', () => {
    expect(keywordCategory('Miscellaneous service charge', cfg)).toBeNull()
  })
})

describe('keywordDiagnosis', () => {
  it('maps waiting-period conditions and accidents', () => {
    expect(keywordDiagnosis('Senile cataract, right eye')).toMatchObject({ waitingGroup: 'cataract', cataractEyes: 1 })
    expect(keywordDiagnosis('Bilateral cataract')).toMatchObject({ waitingGroup: 'cataract', cataractEyes: 2 })
    expect(keywordDiagnosis('Right inguinal hernia')).toMatchObject({ waitingGroup: 'hernia' })
    expect(keywordDiagnosis('Renal calculus')).toMatchObject({ waitingGroup: 'kidney_stone' })
    expect(keywordDiagnosis('Fracture of radius')).toMatchObject({ waitingGroup: 'none', accident: true })
    expect(keywordDiagnosis('Dengue fever')).toMatchObject({ waitingGroup: 'none', accident: false })
  })
  it('flags surgical wording it cannot place, so the LLM gets asked', () => {
    expect(keywordDiagnosis('Laparoscopic cholecystectomy')?.certain).toBe(false)
    expect(keywordDiagnosis('Dengue fever')?.certain).toBe(true)
  })
})

describe('categorise', () => {
  it('needs no LLM when every line and the diagnosis are recognised', async () => {
    const llm = fakeLLM(() => { throw new Error('should not be called') })
    const r = await categorise([li('Room rent'), li('Gloves')], 'Dengue fever', 'smart', cfg, { llm, cache: memoryCache() })
    expect(r.llmCalled).toBe(false)
    expect(r.diagnosis.waitingGroup).toBe('none')
    expect(r.lines.map(l => [l.category, l.by])).toEqual([['room_rent', 'rule'], ['non_payable', 'rule']])
    expect(r.lines[1].clauseIds).toEqual(['5.1'])
    expect(r.lines[1].citation).toBe(clauseText(cfg, 'smart', '5.1'))
  })

  it('asks the LLM only about unrecognised lines, and caches the answer', async () => {
    const cache = memoryCache()
    const lines = [li('Room rent'), li('Bio-medical waste handling')]
    const llm = fakeLLM(() => ({
      lines: [{ id: 'L1', category: 'consumable', clauseIds: ['4.2'], citation: 'Pharmacy, implants, consumables and diagnostics are not reduced.' }],
      diagnosis: null,
    }))
    const r = await categorise(lines, 'Dengue fever', 'family', cfg, { llm, cache })
    expect(r.llmCalled).toBe(true)
    expect(r.lines[1]).toMatchObject({ category: 'consumable', by: 'llm', clauseIds: ['4.2'] })
    await categorise(lines, 'Dengue fever', 'family', cfg, { llm, cache })
    expect(llm.calls).toBe(1)
  })

  it('the cache hits for the same bill lines in a different run (line ids carry random file ids)', async () => {
    const cache = memoryCache()
    const runA = [{ ...li('Bio-medical waste handling', 700), id: 'fileA#1#0' }]
    const runB = [{ ...li('Bio-medical waste handling', 700), id: 'fileB#1#0' }]
    const llm = fakeLLM(p => ({ lines: [{ id: p.includes('L1') ? 'L1' : 'x', category: 'consumable', clauseIds: [], citation: '' }], diagnosis: null }))
    const a = await categorise(runA, 'Dengue fever', 'family', cfg, { llm, cache })
    const b = await categorise(runB, 'Dengue fever', 'family', cfg, { llm, cache })
    expect(llm.calls).toBe(1)
    expect([a.lines[0].category, b.lines[0].category]).toEqual(['consumable', 'consumable'])
    expect(b.lines[0].id).toBe('fileB#1#0')
  })

  it('never lets the LLM override a non-payable keyword', async () => {
    const llm = fakeLLM(() => { throw new Error('should not be called') })
    const r = await categorise([li('Attendant charges')], null, 'senior', cfg, { llm, cache: memoryCache() })
    expect(r.lines[0].category).toBe('non_payable')
  })

  it('replaces a citation that is not real policy text with the verbatim clause', async () => {
    const lines = [li('Mystery item')]
    const llm = fakeLLM(() => ({ lines: [{ id: 'L1', category: 'non_payable', clauseIds: ['5.1'], citation: 'Mystery items are excluded.' }], diagnosis: null }))
    const r = await categorise(lines, null, 'senior', cfg, { llm, cache: memoryCache() })
    expect(r.lines[0].citation).toBe(clauseText(cfg, 'senior', '5.1'))
  })

  it('drops clause ids that do not exist and categories outside the list', async () => {
    const lines = [li('Mystery item')]
    const llm = fakeLLM(() => ({ lines: [{ id: 'L1', category: 'luxury', clauseIds: ['9.9'], citation: '' }], diagnosis: null }))
    const r = await categorise(lines, null, 'family', cfg, { llm, cache: memoryCache() })
    expect(r.lines[0]).toMatchObject({ category: 'other_payable', clauseIds: [] })
  })

  it('uses the LLM diagnosis mapping when keywords are unsure', async () => {
    const llm = fakeLLM(() => ({ lines: [], diagnosis: { waitingGroup: 'kidney_stone', accident: false, cataractEyes: 0, clauseIds: ['3.2'], citation: 'kidney stones' } }))
    const r = await categorise([li('Room rent')], 'Ureteroscopic lithotripsy', 'family', cfg, { llm, cache: memoryCache() })
    expect(r.diagnosis).toMatchObject({ waitingGroup: 'kidney_stone', clauseIds: ['3.2'] })
  })
})
