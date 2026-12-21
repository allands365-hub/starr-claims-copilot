'use client'
import { useEffect, useRef, useState } from 'react'
import type { Source } from '@/lib/types'
import { boxToRect } from '@/lib/workbench/boxes'

// Shows one page as an image and lays the highlighter over the exact place a value was read from.
// Without a box (sideways scans, born-digital PDFs) the quoted text is shown above the page instead.
export function PageViewer({ source, pageLabel }: { source: Source; pageLabel?: { fileName: string; page: number } }) {
  const img = useRef<HTMLImageElement>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [failed, setFailed] = useState(false)
  const src = `/api/files/${source.fileId}?page=${source.page}`

  useEffect(() => { setSize(null); setFailed(false) }, [src])
  useEffect(() => {
    const el = img.current
    if (!el) return
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [src])

  const rect = source.box && size ? boxToRect(source.box, size) : null
  return (
    <figure className="overflow-hidden rounded-lg border border-rule bg-surface">
      {source.quote && (
        <figcaption className="border-b border-rule bg-marker/25 px-4 py-2 text-sm">
          <span className="text-muted">Read from the page:</span> “{source.quote}”
        </figcaption>
      )}
      <div className="relative">
        {failed ? (
          <iframe src={src} title="Original document" className="h-[80vh] w-full" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- authenticated, per-page image from our API
          <img ref={img} src={src} alt={pageLabel ? `${pageLabel.fileName}, page ${pageLabel.page}` : 'Claim document page'}
            onLoad={e => setSize({ width: e.currentTarget.clientWidth, height: e.currentTarget.clientHeight })}
            onError={() => setFailed(true)} className="block h-auto w-full" />
        )}
        {rect && <div key={`${src}-${source.box!.join(',')}`} className="marker-box" style={rect} aria-hidden />}
      </div>
      {pageLabel && <p className="border-t border-rule px-4 py-1.5 text-xs text-muted">{pageLabel.fileName}, page {pageLabel.page}</p>}
    </figure>
  )
}
