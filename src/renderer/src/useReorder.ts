import { useId, useState } from 'react'

/** Where a row stands while a drag is under way. */
export type RowDragState = 'dragging' | 'drop-before' | 'drop-after'

/** Everything a row needs to be moved: buttons, a drag handle, and how to look mid-drag. */
export interface RowMove {
  /** Absent on the first row. */
  onUp?: () => void
  /** Absent on the last row. */
  onDown?: () => void
  /** Spread on the drag handle. */
  handle: Pick<
    React.HTMLAttributes<HTMLElement>,
    'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'
  >
  /** Spread on the row, so a drag can tell which row the pointer is over. */
  row: { 'data-reorder-list': string; 'data-reorder-index': number }
  state?: RowDragState
}

/**
 * Moving rows of one list, by button or by dragging a handle.
 *
 * The drag follows the pointer rather than using HTML drag and drop: the
 * window takes native file drops (a folder dropped on the app opens it), and
 * on Windows that leaves HTML drag events never reaching the page. Pointer
 * events reach it everywhere, and capturing the pointer on the handle keeps
 * the drag going when it leaves the handle.
 */
export function useReorder(count: number, onMove: (from: number, to: number) => void): (index: number) => RowMove {
  const list = useId()
  const [drag, setDrag] = useState<{ from: number; over: number }>()

  const indexAt = (x: number, y: number): number | undefined => {
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-reorder-index]')
    return row?.dataset.reorderList === list ? Number(row.dataset.reorderIndex) : undefined
  }

  const stateOf = (index: number): RowDragState | undefined =>
    drag === undefined
      ? undefined
      : drag.from === index
        ? 'dragging'
        : drag.over !== index
          ? undefined
          : drag.from < index
            ? 'drop-after'
            : 'drop-before'

  return (index) => ({
    onUp: index > 0 ? () => onMove(index, index - 1) : undefined,
    onDown: index < count - 1 ? () => onMove(index, index + 1) : undefined,
    handle: {
      onPointerDown: (event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        setDrag({ from: index, over: index })
      },
      onPointerMove: (event) => {
        const over = drag === undefined ? undefined : indexAt(event.clientX, event.clientY)
        if (drag !== undefined && over !== undefined && over !== drag.over) setDrag({ ...drag, over })
      },
      onPointerUp: () => {
        if (drag !== undefined && drag.over !== drag.from) onMove(drag.from, drag.over)
        setDrag(undefined)
      },
      onPointerCancel: () => setDrag(undefined)
    },
    row: { 'data-reorder-list': list, 'data-reorder-index': index },
    state: stateOf(index)
  })
}
