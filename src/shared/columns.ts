/**
 * Column widths somebody dragged into shape.
 *
 * The lists are CSS grids, and their widths stay in CSS: each track is
 * `var(--col-N, <default>)`, so the stylesheet keeps the defaults — including
 * the ones a narrow window switches to — and a dragged column is one custom
 * property set on the list. Nothing here has to know what the defaults are,
 * which is why dragging one column does not freeze the rest.
 *
 * Kept as its own module, and pure, because the arithmetic is the part worth
 * testing: a column that can be dragged to nothing is a column that can be
 * lost, and one whose width is read back from a bad saved value is a list that
 * does not draw at all.
 */

/** Narrow enough to be deliberate, wide enough to still be grabbable. */
export const MIN_COLUMN_PX = 36

/** Wider than any screen this runs on, so a slip cannot push the rest away. */
export const MAX_COLUMN_PX = 1200

export type ColumnWidths = Record<number, number>

/** The custom properties a list is given, one per column somebody has set. */
export function columnStyle(widths: ColumnWidths): Record<string, string> {
  const style: Record<string, string> = {}
  for (const [index, px] of Object.entries(widths)) style[`--col-${index}`] = `${Math.round(px)}px`
  return style
}

/** The same widths with one column set, clamped to something usable. */
export function withColumnWidth(widths: ColumnWidths, index: number, px: number): ColumnWidths {
  if (!Number.isFinite(px) || index < 0) return widths
  return { ...widths, [index]: Math.min(MAX_COLUMN_PX, Math.max(MIN_COLUMN_PX, Math.round(px))) }
}

/** The same widths with one column handed back to the stylesheet. */
export function withoutColumnWidth(widths: ColumnWidths, index: number): ColumnWidths {
  if (!(index in widths)) return widths
  const next = { ...widths }
  delete next[index]
  return next
}

/**
 * Widths read back from storage, with anything unusable left out.
 *
 * A saved layout outlives the list it was saved for: a column can be added or
 * taken away between versions, and a stored file can be edited or truncated.
 * Every entry is checked on the way in, so the worst a bad one costs is that
 * column's default.
 */
export function readColumnWidths(raw: string | null | undefined, columns: number): ColumnWidths {
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}

  const widths: ColumnWidths = {}
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const index = Number(key)
    if (!Number.isInteger(index) || index < 0 || index >= columns) continue
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    if (value < MIN_COLUMN_PX || value > MAX_COLUMN_PX) continue
    widths[index] = Math.round(value)
  }
  return widths
}
