// Gemini reader: all of a claim's pages in one call, each page as an inline part, JSON out.
import { GoogleGenAI } from '@google/genai'
import type { ReaderProvider } from './index'
import { claimReadJsonSchema, READ_PROMPT } from './schema'

export function geminiReader(apiKey = process.env.GEMINI_API_KEY!, model = process.env.GEMINI_MODEL || 'gemini-3.5-flash'): ReaderProvider {
  const ai = new GoogleGenAI({ apiKey })
  return {
    name: 'gemini', model,
    async read(pages, refs) {
      const parts: object[] = [{ text: READ_PROMPT }]
      pages.forEach((p, i) => {
        parts.push({ text: `Page ${refs[i]}:` })
        parts.push({ inlineData: { mimeType: p.mime, data: Buffer.from(p.bytes).toString('base64') } })
      })
      const res = await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts }],
        config: { temperature: 0, responseMimeType: 'application/json', responseJsonSchema: claimReadJsonSchema() },
      })
      const u = res.usageMetadata
      let json: unknown = null
      try { json = JSON.parse(res.text ?? '') } catch { /* invalid JSON is handled by the caller's validation */ }
      return { json, inTokens: u?.promptTokenCount ?? 0, outTokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0) }
    },
  }
}
