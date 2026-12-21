// One page of a claim document, as an image for the viewer (?page=N). Falls back to the original file.
import { connection } from 'next/server'
import { db } from '@/lib/db'
import { getObject } from '@/lib/storage'
import { pageImage } from '@/lib/workbench/pageImage'
import { currentOfficer } from '@/lib/session'

export async function GET(req: Request, { params }: { params: Promise<{ fileId: string }> }) {
  await connection()
  if (!(await currentOfficer())) return Response.json({ error: 'Sign in first' }, { status: 401 })
  const { fileId } = await params
  if (!/^[0-9a-f-]{36}$/i.test(fileId)) return Response.json({ error: 'Not found' }, { status: 404 })
  const [f] = await db()`select storage_path, mime, name from files where file_id = ${fileId}`
  if (!f?.storage_path) return Response.json({ error: 'Not found' }, { status: 404 })
  const bytes = await getObject(f.storage_path)
  const page = Math.max(1, Number(new URL(req.url).searchParams.get('page') ?? 1))
  const img = await pageImage(bytes, f.mime, page)
  const headers = { 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' }
  if (img) return new Response(Buffer.from(img.bytes), { headers: { ...headers, 'Content-Type': img.mime } })
  return new Response(Buffer.from(bytes), { headers: { ...headers, 'Content-Type': f.mime, 'Content-Disposition': `inline; filename="${String(f.name).replace(/"/g, '')}"` } })
}
