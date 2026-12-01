/**
 * How many finished repairs are copied back at once, and the measurement that
 * decides the number.
 *
 * The setting is a guess until the link has been watched at both widths. What
 * is tested here is that the watching is honest — bytes credited to the
 * number of copies that were actually running while they moved — and that the
 * advice keeps quiet unless it has something to say.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import {
  CopyRates,
  ENOUGH_BYTES,
  ENOUGH_MS,
  adviseCopyBack,
  copyBackWidth,
  type CopyRate
} from '@shared/plex/copy-back.js'
import type { AppSettings } from '@shared/types.js'

const MB = 1024 * 1024
const settings = (overrides: Partial<AppSettings> = {}): AppSettings => ({ ...DEFAULT_SETTINGS, ...overrides })

/** A measurement comfortably past both thresholds, at a given speed. */
const rate = (atOnce: number, mbPerSecond: number, ms = 60_000): CopyRate => ({
  atOnce,
  bytes: mbPerSecond * MB * (ms / 1000),
  ms,
  mbPerSecond
})

describe('how many copies back are allowed', () => {
  it('is one until the setting is turned on', () => {
    expect(copyBackWidth(settings({ copyBackAtOnce: 4 }))).toBe(1)
    expect(copyBackWidth(settings({ copyBackParallel: true, copyBackAtOnce: 4, concurrency: 4 }))).toBe(4)
  })

  it('never exceeds how many files are worked on at once', () => {
    // A copy belongs to a repair, so a wider setting than that is a number
    // that could never be reached — and reading it back as reachable would
    // have the advice compare against a width that never happens.
    expect(copyBackWidth(settings({ copyBackParallel: true, copyBackAtOnce: 8, concurrency: 2 }))).toBe(2)
  })

  it('refuses a number that is not one', () => {
    expect(copyBackWidth(settings({ copyBackParallel: true, copyBackAtOnce: 0, concurrency: 4 }))).toBe(1)
    expect(copyBackWidth(settings({ copyBackParallel: true, copyBackAtOnce: -3, concurrency: 4 }))).toBe(1)
    expect(copyBackWidth(settings({ copyBackParallel: true, copyBackAtOnce: Number.NaN, concurrency: 4 }))).toBe(1)
  })
})

describe('what the link carried', () => {
  it('credits a copy that ran alone to one at a time', () => {
    const rates = new CopyRates()
    rates.began('a', 0)
    rates.progress('a', 500 * MB, 5_000)
    rates.finished('a', 10_000, 1000 * MB)

    expect(rates.rates()).toEqual([{ atOnce: 1, bytes: 1000 * MB, ms: 10_000, mbPerSecond: 100 }])
  })

  it('trues up a copy that finished without ever being sampled', () => {
    // Progress is sampled about once a second; a small file can move every
    // byte between two samples, and those bytes crossed the link too.
    const rates = new CopyRates()
    rates.began('a', 0)
    rates.finished('a', 4_000, 200 * MB)
    expect(rates.rates()[0]?.bytes).toBe(200 * MB)
  })

  it('credits each stretch to the number that were running during it', () => {
    const rates = new CopyRates()
    // One copy alone for 10s, moving 500 MB.
    rates.began('a', 0)
    rates.progress('a', 500 * MB, 10_000)
    // A second joins: together they move 2000 MB over the next 10s.
    rates.began('b', 10_000)
    rates.progress('a', 1500 * MB, 20_000)
    rates.progress('b', 1000 * MB, 20_000)
    rates.finished('b', 20_000)
    // Alone again for 10s, another 500 MB.
    rates.progress('a', 2000 * MB, 30_000)
    rates.finished('a', 30_000)

    const byWidth = new Map(rates.rates().map((entry) => [entry.atOnce, entry]))
    expect(byWidth.get(2)).toEqual({ atOnce: 2, bytes: 2000 * MB, ms: 10_000, mbPerSecond: 200 })
    expect(byWidth.get(1)).toEqual({ atOnce: 1, bytes: 1000 * MB, ms: 20_000, mbPerSecond: 50 })
  })

  it('counts the stretch still in progress, so advice can come while it is running', () => {
    const rates = new CopyRates()
    rates.began('a', 0)
    rates.progress('a', 900 * MB, 9_000)

    // Nothing has finished. Waiting for it would mean advising only once
    // there is nothing left to advise about.
    expect(rates.rates()).toEqual([])
    expect(rates.rates(9_000)).toEqual([{ atOnce: 1, bytes: 900 * MB, ms: 9_000, mbPerSecond: 100 }])
  })

  it('ignores a progress report that goes backwards or belongs to nothing', () => {
    const rates = new CopyRates()
    rates.began('a', 0)
    rates.progress('a', 100 * MB, 1_000)
    rates.progress('a', 50 * MB, 2_000)
    rates.progress('ghost', 900 * MB, 2_000)
    rates.finished('a', 10_000)
    expect(rates.rates()[0]?.bytes).toBe(100 * MB)
  })

  it('keeps the waits, which are the case for widening', () => {
    const rates = new CopyRates()
    rates.waited(30_000)
    rates.waited(45_000)
    rates.waited(-1)
    expect(rates.howManyWaited).toBe(2)
    expect(rates.totalWaitMs).toBe(75_000)
  })
})

describe('what to advise about the width', () => {
  const ceiling = 4

  it('says nothing without enough measurement', () => {
    expect(
      adviseCopyBack({ rates: [], width: 1, ceiling, totalWaitMs: 0, howManyWaited: 0 })
    ).toBeUndefined()

    // Long enough but barely any bytes: a stalled link, not a slow one.
    const stalled: CopyRate = { atOnce: 1, bytes: 10 * MB, ms: 60_000, mbPerSecond: 0.17 }
    expect(
      adviseCopyBack({ rates: [stalled], width: 1, ceiling, totalWaitMs: 600_000, howManyWaited: 5 })
    ).toBeUndefined()

    // Plenty of bytes in a moment: a cache, not a sustained copy.
    const burst: CopyRate = { atOnce: 1, bytes: 400 * MB, ms: 1_000, mbPerSecond: 400 }
    expect(
      adviseCopyBack({ rates: [burst], width: 1, ceiling, totalWaitMs: 600_000, howManyWaited: 5 })
    ).toBeUndefined()
  })

  it('offers the faster width once both have been measured', () => {
    const advice = adviseCopyBack({
      rates: [rate(2, 171), rate(1, 95)],
      width: 1,
      ceiling,
      totalWaitMs: 0,
      howManyWaited: 0
    })
    expect(advice?.kind).toBe('measured')
    expect(advice?.atOnce).toBe(2)
    expect(advice?.parallel).toBe(true)
    expect(advice?.detail).toContain('171 MB/s')
    expect(advice?.detail).toContain('95 MB/s')
  })

  it('offers to go back to one when the extra stream took rather than added', () => {
    const advice = adviseCopyBack({
      rates: [rate(2, 70), rate(1, 110)],
      width: 2,
      ceiling,
      totalWaitMs: 0,
      howManyWaited: 0
    })
    expect(advice?.atOnce).toBe(1)
    expect(advice?.parallel).toBe(false)
  })

  it('keeps quiet when the setting already matches the evidence', () => {
    expect(
      adviseCopyBack({ rates: [rate(2, 171), rate(1, 95)], width: 2, ceiling, totalWaitMs: 0, howManyWaited: 0 })
    ).toBeUndefined()
  })

  it('keeps quiet when the difference is not worth a change', () => {
    // 5% is noise, and a suggestion that moves a number for noise teaches
    // people to ignore the next one.
    expect(
      adviseCopyBack({ rates: [rate(2, 105), rate(1, 100)], width: 1, ceiling, totalWaitMs: 0, howManyWaited: 0 })
    ).toBeUndefined()
  })

  it('offers to try one more when copies are queueing and nothing wider has run', () => {
    const advice = adviseCopyBack({
      rates: [rate(1, 95)],
      width: 1,
      ceiling,
      totalWaitMs: 240_000,
      howManyWaited: 3
    })
    expect(advice?.kind).toBe('untried')
    expect(advice?.atOnce).toBe(2)
    expect(advice?.headline).toContain('3 repairs')
  })

  it('does not offer to try one more without waits to justify it', () => {
    expect(
      adviseCopyBack({ rates: [rate(1, 95)], width: 1, ceiling, totalWaitMs: 5_000, howManyWaited: 1 })
    ).toBeUndefined()
  })

  it('does not offer a width that files at once could never reach', () => {
    expect(
      adviseCopyBack({ rates: [rate(1, 95)], width: 1, ceiling: 1, totalWaitMs: 600_000, howManyWaited: 9 })
    ).toBeUndefined()
    // Nor compare against one measured before Files at once came down.
    expect(
      adviseCopyBack({ rates: [rate(4, 300), rate(1, 95)], width: 1, ceiling: 2, totalWaitMs: 0, howManyWaited: 0 })
    ).toBeUndefined()
  })

  it('holds the thresholds it documents', () => {
    expect(ENOUGH_MS).toBe(12_000)
    expect(ENOUGH_BYTES).toBe(192 * MB)
  })
})
