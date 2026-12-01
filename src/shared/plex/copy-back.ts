/**
 * How many finished repairs are copied back at once, and what the link says
 * about that number.
 *
 * With a scratch folder set, the last step of a repair is one sequential copy
 * of a whole film onto the destination. Those copies used to be strictly one
 * at a time, for a good reason: two writes to one spinning disk make it seek
 * between two streams, and two transfers over one share split the upstream in
 * half, so both land later than they would have done in turn.
 *
 * It is not true everywhere, though. A single stream rarely fills a fast
 * link: SMB over 10 GbE, or anything with a round trip worth speaking of,
 * leaves the pipe half empty while one copy waits for acknowledgements, and a
 * second copy fills it. Which of the two a library is cannot be reasoned out
 * from here — it depends on the disk, the share, the network and the files —
 * so this module does not guess. It measures what the copies actually
 * achieved at each width, and says so.
 *
 * The measurement is deliberately of the *link*, not of a file: what matters
 * is the total throughput reached while N copies were running, because that
 * is the only number that says whether the second copy added anything or
 * merely took half of the first one's.
 */

import type { AppSettings } from '../types.js'

/** The widest the setting is allowed to go, whatever the file count says. */
export const MOST_COPIES_AT_ONCE = 16

/**
 * How many copies back may run at once, given the settings.
 *
 * The ceiling is how many files are being worked on: a copy belongs to a
 * repair, so there can never be more copies in flight than repairs, and a
 * number above that is a number that would never be reached.
 */
export function copyBackWidth(settings: AppSettings): number {
  if (!settings.copyBackParallel) return 1
  const ceiling = Math.max(1, Math.min(MOST_COPIES_AT_ONCE, Math.round(settings.concurrency)))
  const asked = Math.round(settings.copyBackAtOnce)
  if (!Number.isFinite(asked)) return 1
  return Math.max(1, Math.min(ceiling, asked))
}

/** What the link managed while exactly this many copies were running. */
export interface CopyRate {
  atOnce: number
  bytes: number
  ms: number
  /** Total across all the copies running, not per copy. */
  mbPerSecond: number
}

const MB = 1024 * 1024

/**
 * Enough of a measurement to act on.
 *
 * Both have to be met. A long stretch that moved little is a stalled link,
 * and a lot of bytes in a moment is a cache; neither says what a sustained
 * copy would do.
 */
export const ENOUGH_MS = 12_000
export const ENOUGH_BYTES = 192 * MB

/** A difference worth changing a setting for, as a ratio. */
export const WORTH_IT = 1.12

/**
 * Records what the copies back achieved, by how many ran at once.
 *
 * The accounting is a timeline rather than a per-file average. Whenever a
 * copy starts or finishes, the stretch that just ended is closed off and
 * credited — all the bytes every copy reported during it — to the number that
 * were running throughout it. Throughput at a width is then the plain sum of
 * those stretches, which is exactly the question being asked: with N running,
 * how fast did the whole link go?
 *
 * Progress is sampled about once a second per copy, so bytes are credited a
 * moment after they moved. Over the stretches long enough to be acted on
 * (`ENOUGH_MS`) that lag is noise; over a very short one it is not, which is
 * the other reason short stretches are not acted on.
 */
export class CopyRates {
  /** What each running copy has reported so far. */
  private readonly reported = new Map<string, number>()
  /** Bytes copied by everything, ever. */
  private moved = 0
  private running = 0
  private segmentFrom = 0
  private segmentMoved = 0
  private readonly totals = new Map<number, { bytes: number; ms: number }>()
  /** Time copies have spent waiting their turn, and how many waits that was. */
  private waitedMs = 0
  private waits = 0

  /** Close the stretch that has just ended and credit it to `running`. */
  private close(at: number): void {
    const ms = at - this.segmentFrom
    if (this.running > 0 && ms > 0) {
      const sofar = this.totals.get(this.running) ?? { bytes: 0, ms: 0 }
      this.totals.set(this.running, { bytes: sofar.bytes + (this.moved - this.segmentMoved), ms: sofar.ms + ms })
    }
    this.segmentFrom = at
    this.segmentMoved = this.moved
  }

  began(id: string, at: number): void {
    this.close(at)
    this.reported.set(id, 0)
    this.running += 1
  }

  /** `copied` is cumulative for this copy, as the progress callback reports it. */
  progress(id: string, copied: number, at: number): void {
    if (!this.reported.has(id)) return
    const before = this.reported.get(id) ?? 0
    if (copied <= before) return
    this.moved += copied - before
    this.reported.set(id, copied)
    // Not a segment boundary: the width has not changed, so this only moves
    // the running total that the next boundary will credit.
    void at
  }

  /**
   * A copy is done. `bytes` is the size it ended up being, which trues up a
   * copy that finished between two progress samples — a small file can move
   * every byte without ever being sampled.
   */
  finished(id: string, at: number, bytes?: number): void {
    if (!this.reported.has(id)) return
    if (bytes != null && Number.isFinite(bytes)) {
      const short = bytes - (this.reported.get(id) ?? 0)
      if (short > 0) this.moved += short
    }
    this.close(at)
    this.reported.delete(id)
    this.running = Math.max(0, this.running - 1)
  }

  /** A copy waited this long for its turn before it could start. */
  waited(ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) return
    this.waitedMs += ms
    this.waits += 1
  }

  get howManyWaited(): number {
    return this.waits
  }

  get totalWaitMs(): number {
    return this.waitedMs
  }

  get runningNow(): number {
    return this.running
  }

  /**
   * What has been measured, widest first.
   *
   * `now` closes off the stretch in progress so a copy that is still running
   * counts towards its width — the whole point is to advise while the queue
   * is working, and waiting for the last copy to end would mean advising
   * only once there is nothing left to advise about.
   */
  rates(now?: number): CopyRate[] {
    const counted = new Map(this.totals)
    if (now != null && this.running > 0 && now > this.segmentFrom) {
      const sofar = counted.get(this.running) ?? { bytes: 0, ms: 0 }
      counted.set(this.running, {
        bytes: sofar.bytes + (this.moved - this.segmentMoved),
        ms: sofar.ms + (now - this.segmentFrom)
      })
    }
    return [...counted.entries()]
      .map(([atOnce, { bytes, ms }]) => ({
        atOnce,
        bytes,
        ms,
        mbPerSecond: ms > 0 ? bytes / MB / (ms / 1000) : 0
      }))
      .sort((a, b) => b.atOnce - a.atOnce)
  }
}

export interface CopyBackAdvice {
  /** `measured` compares two widths that have both run; `untried` has one. */
  kind: 'measured' | 'untried'
  /** What `copyBackAtOnce` should become. */
  atOnce: number
  /** What `copyBackParallel` should become; false when the answer is one. */
  parallel: boolean
  headline: string
  detail: string
}

function rounded(rate: number): number {
  return rate >= 10 ? Math.round(rate) : Math.round(rate * 10) / 10
}

function minutes(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 90) return `${seconds} seconds`
  return `${Math.round(seconds / 60)} minutes`
}

/**
 * What to say about the width, if anything.
 *
 * Two cases, and nothing in between. Either two widths have both been
 * measured well enough to be compared, in which case the faster one wins and
 * the difference is quoted; or only the current one has, copies are queueing
 * behind it and there is room to try one more — in which case the offer is to
 * find out, said as an experiment rather than as a recommendation.
 *
 * Returns nothing when there is no evidence, when the evidence agrees with
 * the setting, or when the difference is too small to be worth a change: a
 * suggestion that moves a number for 3% is noise that teaches people to
 * ignore the next one.
 */
export function adviseCopyBack(input: {
  rates: CopyRate[]
  /** The width in force now. */
  width: number
  /** How many files are being worked on at once, which caps the width. */
  ceiling: number
  totalWaitMs: number
  howManyWaited: number
}): CopyBackAdvice | undefined {
  const ceiling = Math.max(1, Math.min(MOST_COPIES_AT_ONCE, Math.round(input.ceiling)))
  const solid = input.rates.filter(
    (rate) => rate.ms >= ENOUGH_MS && rate.bytes >= ENOUGH_BYTES && rate.mbPerSecond > 0 && rate.atOnce <= ceiling
  )

  if (solid.length >= 2) {
    const best = solid.reduce((a, b) => (b.mbPerSecond > a.mbPerSecond ? b : a))
    const now = solid.find((rate) => rate.atOnce === input.width)
    if (!now || best.atOnce === now.atOnce) return undefined
    if (best.mbPerSecond < now.mbPerSecond * WORTH_IT) return undefined
    const faster = Math.round((best.mbPerSecond / now.mbPerSecond - 1) * 100)
    return {
      kind: 'measured',
      atOnce: best.atOnce,
      parallel: best.atOnce > 1,
      headline:
        best.atOnce > now.atOnce
          ? `Copying ${best.atOnce} at a time is carrying ${faster}% more`
          : `Copying ${best.atOnce === 1 ? 'one' : best.atOnce} at a time was ${faster}% faster`,
      detail:
        `With ${best.atOnce} ${best.atOnce === 1 ? 'copy' : 'copies'} running, this destination took ` +
        `${rounded(best.mbPerSecond)} MB/s in total; with ${now.atOnce}, ${rounded(now.mbPerSecond)} MB/s. ` +
        (best.atOnce > now.atOnce
          ? 'The link has room for another stream, so the copies are not what is holding the queue up.'
          : 'The extra streams were taking from each other rather than adding, which is what a disk or a ' +
            'share at its limit looks like.')
    }
  }

  const only = solid[0]
  if (!only || only.atOnce !== input.width) return undefined
  if (input.width >= ceiling) return undefined
  if (input.totalWaitMs < 60_000 || input.howManyWaited < 2) return undefined

  const next = input.width + 1
  return {
    kind: 'untried',
    atOnce: next,
    parallel: true,
    headline: `${input.howManyWaited} repairs have waited ${minutes(input.totalWaitMs)} to copy back`,
    detail:
      `One copy at a time is taking ${rounded(only.mbPerSecond)} MB/s from this destination, and the repairs ` +
      `behind it are finished and waiting. Nothing has been measured with ${next} at once. Try it and the ` +
      'queue will measure both and say which was faster — the repairs themselves are no less safe either way, ' +
      'since each one still moves its own original aside and copies onto that name.'
  }
}
