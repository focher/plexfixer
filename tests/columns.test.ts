/**
 * Column widths somebody dragged into shape.
 *
 * The widths live in CSS custom properties, so the stylesheet keeps every
 * default — including the narrower set a small window switches to — and only
 * the columns actually dragged are overridden. These tests are about the two
 * ways that goes wrong: a column dragged to nothing, and a saved layout read
 * back into a list it no longer fits.
 */

import { describe, expect, it } from 'vitest'
import {
  MAX_COLUMN_PX,
  MIN_COLUMN_PX,
  columnStyle,
  readColumnWidths,
  withColumnWidth,
  withoutColumnWidth
} from '@shared/columns.js'

describe('columnStyle', () => {
  it('names one property per column that was set, and none for the rest', () => {
    expect(columnStyle({ 3: 240 })).toEqual({ '--col-3': '240px' })
    expect(columnStyle({})).toEqual({})
  })

  it('rounds, because a fractional pixel is not a width', () => {
    expect(columnStyle({ 0: 97.4 })).toEqual({ '--col-0': '97px' })
  })
})

describe('setting a width', () => {
  it('keeps a column grabbable however far the pointer went', () => {
    expect(withColumnWidth({}, 2, -500)[2]).toBe(MIN_COLUMN_PX)
    expect(withColumnWidth({}, 2, 99_999)[2]).toBe(MAX_COLUMN_PX)
  })

  it('leaves the other columns to the stylesheet', () => {
    expect(withColumnWidth({ 1: 100 }, 2, 200)).toEqual({ 1: 100, 2: 200 })
  })

  it('ignores a width that is not a number at all', () => {
    const before = { 1: 100 }
    expect(withColumnWidth(before, 2, Number.NaN)).toBe(before)
  })
})

describe('resetting a width', () => {
  it('hands the column back to the stylesheet', () => {
    expect(withoutColumnWidth({ 1: 100, 2: 200 }, 2)).toEqual({ 1: 100 })
  })

  it('does nothing to a column that was never set', () => {
    const before = { 1: 100 }
    expect(withoutColumnWidth(before, 5)).toBe(before)
  })
})

describe('reading a saved layout', () => {
  it('takes back what it wrote', () => {
    expect(readColumnWidths(JSON.stringify({ 3: 240 }), 7)).toEqual({ 3: 240 })
  })

  /// A column can be added or taken away between versions; a layout saved for
  /// the old list must not leave the new one undrawable.
  it('drops a column the list no longer has', () => {
    expect(readColumnWidths(JSON.stringify({ 3: 240, 9: 100 }), 7)).toEqual({ 3: 240 })
  })

  it('drops a width that is not usable', () => {
    const saved = JSON.stringify({ 0: 2, 1: 99_999, 2: 'wide', 3: null, 4: 150 })
    expect(readColumnWidths(saved, 7)).toEqual({ 4: 150 })
  })

  it('survives anything that is not a saved layout', () => {
    expect(readColumnWidths(undefined, 7)).toEqual({})
    expect(readColumnWidths('', 7)).toEqual({})
    expect(readColumnWidths('{oh dear', 7)).toEqual({})
    expect(readColumnWidths('[240]', 7)).toEqual({})
    expect(readColumnWidths('null', 7)).toEqual({})
  })
})
