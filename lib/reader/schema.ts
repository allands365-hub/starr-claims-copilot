// What the reader asks the model for, and how its answer is validated. The model only transcribes:
// it never adds up, never decides, and returns null for anything not printed.
import { z } from 'zod'

// Bump when the prompt or schema changes: it is part of the read cache key.
export const PROMPT_VERSION = 'read-v3'

const box = z.array(z.number()).length(4).nullable()
const text = z.object({ value: z.string().nullable(), quote: z.string().nullable(), box })
const num = z.object({ value: z.number().nullable(), quote: z.string().nullable(), box })

export const rawPageSchema = z.object({
  ref: z.string(),
  pageType: z.string(), // validated against the brief's five classes after parsing, so a stray label degrades to "other"
  subtype: z.string().nullable(),
  language: z.string(),
  handwritten: z.boolean(),
  patientName: text, age: num, gender: text,
  admissionDate: text, dischargeDate: text, diagnosis: text,
  hospital: text, billNumber: text, billDate: text, printedTotal: num,
  roomType: text, roomRate: num, roomDays: num,
  dayCare: z.boolean().nullable().optional(),
  lineItems: z.array(z.object({
    description: z.string(), amount: z.number(), qty: z.number().nullable(), rate: z.number().nullable(),
    quote: z.string().nullable(), box,
  })),
  tamperSigns: z.array(z.string()),
})
export const claimReadSchema = z.object({ pages: z.array(rawPageSchema) })
export type RawPage = z.infer<typeof rawPageSchema>

// JSON Schema for the provider's structured-output mode. The model sees exactly the brief's page classes.
export function claimReadJsonSchema(): Record<string, unknown> {
  const s = z.toJSONSchema(claimReadSchema) as Record<string, unknown>
  delete s.$schema
  const page = ((s.properties as Record<string, { items: { properties: Record<string, unknown> } }>).pages).items
  page.properties.pageType = { type: 'string', enum: ['bill', 'discharge', 'prescription', 'id', 'other'] }
  return s
}

export const READ_PROMPT = `You are reading the documents of one health insurance claim filed in India.
Each page below is labelled with a reference like P1, P2. Return one entry in "pages" for every page, with its ref.

Rules:
- Return null for anything not printed on the page. Never guess or infer a value.
- Copy values exactly as printed (dates as printed, names as printed). Amounts are numbers in rupees with no commas or currency symbols.
- Never add up amounts and never compute a total. printedTotal is only the grand total printed on a bill.
- pageType must be one of bill, discharge, prescription, id, other. Lab and investigation reports are "other" with subtype "lab_report".
- roomType, roomRate, roomDays: the room the patient stayed in, as printed on the bill or discharge summary (e.g. "Room: ICU @ Rs 5,400/day x 2" gives roomType "ICU", roomRate 5400, roomDays 2). roomType as printed (ICU, General ward, Private, ...).
- dayCare: true if the page describes the treatment as "day care" or "day-care" (a procedure finished the same day), false if it is clearly a regular admission, null if it does not say.
- lineItems: every charge line on a bill, in printed order. qty and rate only when printed (e.g. "3 days @ 8,000" gives qty 3, rate 8000).
- For every value give "quote", the exact text it came from, and "box", its position as [ymin, xmin, ymax, xmax] normalised to 0-1000.
- language: the main language of the page as an ISO code (en, hi, ...). If the page is in Hindi, give values in English (transliterate names, translate the diagnosis) and keep the original text in quote.
- handwritten: true if the important content is handwritten.
- tamperSigns: visible signs of alteration only (overwritten digits, mismatched fonts, pasted-over areas). Empty if none.
- diagnosis: the primary diagnosis as written by the doctor, without extra commentary.`
