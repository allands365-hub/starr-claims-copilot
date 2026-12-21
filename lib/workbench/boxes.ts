import type { Box } from '@/lib/types'

// Gemini boxes are [ymin, xmin, ymax, xmax] on a 0–1000 grid; the viewer needs pixels on the rendered page.
export function boxToRect(box: Box, viewport: { width: number; height: number }) {
  const c = (v: number) => Math.min(1000, Math.max(0, v))
  const [y0, x0, y1, x1] = [c(box[0]), c(box[1]), c(box[2]), c(box[3])]
  return {
    left: (x0 / 1000) * viewport.width,
    top: (y0 / 1000) * viewport.height,
    width: ((x1 - x0) / 1000) * viewport.width,
    height: ((y1 - y0) / 1000) * viewport.height,
  }
}
