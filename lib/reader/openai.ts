// OpenAI fallback reader. Used only when Gemini stays rate-limited or down; never trusted with Hindi pages.
import OpenAI from 'openai'
import type { ReaderProvider } from './index'
import { claimReadJsonSchema, READ_PROMPT } from './schema'

export function openaiReader(apiKey: string, model: string): ReaderProvider {
  const client = new OpenAI({ apiKey })
  return {
    name: 'openai', model,
    async read(pages, refs) {
      const content: object[] = [{ type: 'input_text', text: READ_PROMPT }]
      pages.forEach((p, i) => {
        const data = `data:${p.mime};base64,${Buffer.from(p.bytes).toString('base64')}`
        content.push({ type: 'input_text', text: `Page ${refs[i]}:` })
        content.push(p.mime === 'application/pdf'
          ? { type: 'input_file', filename: `${refs[i]}.pdf`, file_data: data }
          : { type: 'input_image', image_url: data, detail: 'high' })
      })
      const res = await client.responses.create({
        model,
        input: [{ role: 'user', content }] as never,
        text: { format: { type: 'json_schema', name: 'claim_read', schema: claimReadJsonSchema(), strict: false } },
      })
      let json: unknown = null
      try { json = JSON.parse(res.output_text) } catch { /* validated by the caller */ }
      return { json, inTokens: res.usage?.input_tokens ?? 0, outTokens: res.usage?.output_tokens ?? 0 }
    },
  }
}

export function fallbackReader(): ReaderProvider | null {
  const { FALLBACK_PROVIDER, FALLBACK_MODEL, OPENAI_API_KEY } = process.env
  return FALLBACK_PROVIDER === 'openai' && OPENAI_API_KEY && FALLBACK_MODEL ? openaiReader(OPENAI_API_KEY, FALLBACK_MODEL) : null
}
