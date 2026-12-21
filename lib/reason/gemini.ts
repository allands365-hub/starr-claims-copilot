// Gemini text-in, JSON-out call used for line categorisation (and the eval judges).
import { GoogleGenAI } from '@google/genai'
import type { TextLLM } from './categorise'

export function geminiText(apiKey = process.env.GEMINI_API_KEY!, model = process.env.GEMINI_MODEL || 'gemini-3.5-flash'): TextLLM {
  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: 60_000 } })
  return {
    name: 'gemini', model,
    async json(prompt, schema) {
      const s = { ...(schema as Record<string, unknown>) }
      delete s.$schema
      const res = await ai.models.generateContent({
        model, contents: prompt,
        config: { temperature: 0, responseMimeType: 'application/json', responseJsonSchema: s },
      })
      const u = res.usageMetadata
      let json: unknown = null
      try { json = JSON.parse(res.text ?? '') } catch { /* caller validates */ }
      return { json, inTokens: u?.promptTokenCount ?? 0, outTokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0) }
    },
  }
}
