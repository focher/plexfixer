/**
 * Dragging a list's columns, and remembering where they were put.
 *
 * One hook and one handle, shared by every list with a header. The widths
 * themselves live in CSS custom properties set on the list — see
 * `@shared/columns` — so a column nobody has touched keeps the width the
 * stylesheet gives it, including the narrower one a small window switches to.
 *
 * The handle sits at the right edge of a header cell and is a real button, so
 * a column can be widened from the keyboard as well as the mouse. Double-click
 * (or Escape, mid-drag) puts a column back to its default.
 */

import React, { useCallback, useMemo, useState } from 'react'
import {
  columnStyle,
  readColumnWidths,
  withColumnWidth,
  withoutColumnWidth,
  type ColumnWidths
} from '@shared/columns.js'

/** How far an arrow key moves an edge. */
const NUDGE_PX = 12

function load(key: string, columns: number): ColumnWidths {
  try {
    return readColumnWidths(localStorage.getItem(key), columns)
  } catch {
    return {}
  }
}

function save(key: string, widths: ColumnWidths): void {
  try {
    if (Object.keys(widths).length === 0) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(widths))
  } catch {
    // A list that cannot save its layout still has one.
  }
}

export interface Columns {
  /** Put this on the list itself; every row inherits it. */
  style: React.CSSProperties
  /** A drag handle for the right-hand edge of column `index`. */
  Grip: (props: { index: number; label: string }) => React.JSX.Element
}

export function useColumns(key: string, columns: number): Columns {
  const [widths, setWidths] = useState<ColumnWidths>(() => load(key, columns))

  const set = useCallback(
    (next: ColumnWidths) => {
      setWidths(next)
      save(key, next)
    },
    [key]
  )

  const Grip = useCallback(
    ({ index, label }: { index: number; label: string }): React.JSX.Element => {
      /** The header cell this edge belongs to, for the width it starts at. */
      const cellOf = (element: HTMLElement): HTMLElement | null => element.closest('.head')

      const begin = (event: React.PointerEvent<HTMLButtonElement>): void => {
        const cell = cellOf(event.currentTarget)
        if (!cell) return
        event.preventDefault()
        const startX = event.clientX
        const startWidth = cell.getBoundingClientRect().width
        const before = widths
        let latest = widths

        const move = (moved: PointerEvent): void => {
          latest = withColumnWidth(before, index, startWidth + (moved.clientX - startX))
          setWidths(latest)
        }
        const stop = (): void => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', stop)
          window.removeEventListener('keydown', abandon)
          document.body.classList.remove('resizing-columns')
          save(key, latest)
        }
        // A drag started by mistake is undone by the key that undoes
        // everything else, rather than by dragging it back by eye.
        const abandon = (pressed: KeyboardEvent): void => {
          if (pressed.key !== 'Escape') return
          latest = before
          setWidths(before)
          stop()
        }

        document.body.classList.add('resizing-columns')
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', stop)
        window.addEventListener('keydown', abandon)
      }

      const nudge = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
        const by = event.key === 'ArrowLeft' ? -NUDGE_PX : event.key === 'ArrowRight' ? NUDGE_PX : 0
        if (by === 0) return
        const cell = cellOf(event.currentTarget)
        if (!cell) return
        event.preventDefault()
        set(withColumnWidth(widths, index, cell.getBoundingClientRect().width + by))
      }

      return (
        <button
          type="button"
          className="col-grip"
          aria-label={`Resize the ${label} column`}
          title={`Drag to resize ${label}; double-click to reset it`}
          onPointerDown={begin}
          onKeyDown={nudge}
          onDoubleClick={() => set(withoutColumnWidth(widths, index))}
          // The row underneath opens a file when it is clicked.
          onClick={(event) => event.stopPropagation()}
        />
      )
    },
    [key, set, widths]
  )

  const style = useMemo(() => columnStyle(widths) as React.CSSProperties, [widths])

  return { style, Grip }
}
