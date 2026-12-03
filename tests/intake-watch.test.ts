/**
 * Deciding that a file in a watch folder has finished arriving.
 *
 * The expensive mistake is one-directional: taking a file too early converts
 * half a download and files the result away as if it were a film. Taking one
 * too late costs a minute. Every rule here leans that way.
 */

import { describe, expect, it } from 'vitest'
import {
  INTAKE_HOLD_FOLDER,
  INTAKE_WORKING_FOLDER,
  hasSettled,
  isMedia,
  isOurs,
  looksPartial,
  readiness,
  sight,
  type ReadinessOptions
} from '@shared/intake/watch.js'
import type { DownloadClaim } from '@shared/intake/downloads.js'

const EXTENSIONS = ['mkv', 'mp4', 'm4v', 'avi']

const options: ReadinessOptions = {
  extensions: EXTENSIONS,
  quietMs: 60_000,
  anyServiceAsked: true,
  takeUnclaimed: true
}

const file = { path: '/downloads/Dune.2021/dune.mkv', fileName: 'dune.mkv' }
const settled = { sizeBytes: 1_000, modifiedMs: 1, since: 0 }

describe('what is even a candidate', () => {
  it('knows the suffixes a client leaves on an unfinished file', () => {
    for (const name of ['dune.mkv.part', 'dune.mkv.!qB', 'film.crdownload', 'x.aria2', 'y.filepart']) {
      expect(looksPartial(name), name).toBe(true)
    }
    expect(looksPartial('dune.mkv')).toBe(false)
  })

  it('does not treat a part file as media, whatever is under the suffix', () => {
    expect(isMedia('dune.mkv.part', EXTENSIONS)).toBe(false)
    expect(isMedia('dune.mkv', EXTENSIONS)).toBe(true)
    expect(isMedia('dune.nfo', EXTENSIONS)).toBe(false)
    expect(isMedia('noextension', EXTENSIONS)).toBe(false)
  })

  it('accepts an extension written with or without its dot', () => {
    expect(isMedia('dune.MKV', ['.mkv'])).toBe(true)
  })

  /*
   * Without this the staging folder is found as a new arrival, converted into
   * staging again, and the loop never ends — and a held file is taken back out
   * of hold on a timer, so nothing would ever stay held.
   */
  it('never reads back this app’s own folders', () => {
    expect(isOurs(`/library/Movies/${INTAKE_WORKING_FOLDER}/Dune (2021).m4v`)).toBe(true)
    expect(isOurs(`/library/Movies/${INTAKE_HOLD_FOLDER}/Heat (1995).m4v`)).toBe(true)
    expect(isOurs('/library/Movies/Dune (2021)/Dune (2021).m4v')).toBe(false)
  })
})

describe('holding still', () => {
  it('restarts the clock whenever the size moves', () => {
    const first = sight(undefined, { sizeBytes: 100, modifiedMs: 5 }, 1_000)
    const grown = sight(first, { sizeBytes: 200, modifiedMs: 5 }, 2_000)
    expect(grown.since).toBe(2_000)
  })

  /* A file rewritten in place to the same length only moves its timestamp. */
  it('restarts the clock when only the timestamp moves', () => {
    const first = sight(undefined, { sizeBytes: 100, modifiedMs: 5 }, 1_000)
    const touched = sight(first, { sizeBytes: 100, modifiedMs: 9 }, 2_000)
    expect(touched.since).toBe(2_000)
  })

  it('keeps the clock running while nothing moves', () => {
    const first = sight(undefined, { sizeBytes: 100, modifiedMs: 5 }, 1_000)
    const same = sight(first, { sizeBytes: 100, modifiedMs: 5 }, 9_000)
    expect(same.since).toBe(1_000)
    expect(hasSettled(same, 9_000, 5_000)).toBe(true)
    expect(hasSettled(same, 3_000, 5_000)).toBe(false)
  })
})

describe('what to do about one file', () => {
  it('ignores something this app wrote', () => {
    const verdict = readiness(
      { path: `/library/Movies/${INTAKE_WORKING_FOLDER}/x.m4v`, fileName: 'x.m4v' },
      undefined,
      settled,
      100_000,
      options
    )
    expect(verdict.kind).toBe('ignore')
  })

  it('ignores a sample left beside the film', () => {
    const verdict = readiness(
      { path: '/downloads/Dune.2021/sample.mkv', fileName: 'sample.mkv' },
      undefined,
      settled,
      100_000,
      options
    )
    expect(verdict.kind).toBe('ignore')
    expect(verdict.why).toContain('sample')
  })

  it('waits on a file with nothing written into it yet', () => {
    const verdict = readiness(file, undefined, { sizeBytes: 0, since: 0 }, 100_000, options)
    expect(verdict.kind).toBe('wait')
  })

  /* A statement beats a guess, and is not made to wait behind one. */
  it('takes a file the moment a service says the download is done', () => {
    const claim: DownloadClaim = {
      service: 'radarr',
      title: 'Dune 2021',
      outputPath: '/downloads/Dune.2021',
      state: 'ready'
    }
    // Seen one millisecond ago: far inside the quiet period.
    const verdict = readiness(file, claim, { sizeBytes: 10, since: 99_999 }, 100_000, options)
    expect(verdict.kind).toBe('take')
    expect(verdict.kind === 'take' && verdict.claim).toBe(claim)
    expect(verdict.why).toContain('Radarr')
  })

  it('waits however long it takes while a service says it is still coming', () => {
    const claim: DownloadClaim = {
      service: 'sonarr',
      title: 'Barry S01E08',
      outputPath: '/downloads/Dune.2021',
      state: 'downloading'
    }
    // Settled for a day by the file's own reckoning, and still not taken.
    const verdict = readiness(file, claim, { sizeBytes: 10, since: 0 }, 86_400_000, options)
    expect(verdict.kind).toBe('wait')
    expect(verdict.why).toContain('still downloading')
  })

  it('gives up on a download the service called failed', () => {
    const verdict = readiness(
      file,
      { service: 'radarr', title: 'x', outputPath: '/downloads/Dune.2021', state: 'failed', problem: 'no seeds' },
      settled,
      100_000,
      options
    )
    expect(verdict.kind).toBe('give-up')
    expect(verdict.why).toContain('no seeds')
  })

  it('times an unclaimed file instead, and says how long is left', () => {
    const verdict = readiness(file, undefined, { sizeBytes: 10, since: 70_000 }, 100_000, options)
    expect(verdict.kind).toBe('wait')
    expect(verdict.why).toContain('30s')
  })

  it('takes an unclaimed file once it has gone quiet', () => {
    const verdict = readiness(file, undefined, { sizeBytes: 10, since: 0 }, 100_000, options)
    expect(verdict.kind).toBe('take')
    expect(verdict.kind === 'take' && verdict.claim).toBeUndefined()
  })

  it('leaves unclaimed files alone when told to', () => {
    const verdict = readiness(file, undefined, { sizeBytes: 10, since: 0 }, 100_000, {
      ...options,
      takeUnclaimed: false
    })
    expect(verdict.kind).toBe('wait')
    expect(verdict.why).toContain('left alone')
  })

  it('does not blame Radarr when no service is set up at all', () => {
    const verdict = readiness(file, undefined, { sizeBytes: 10, since: 70_000 }, 100_000, {
      ...options,
      anyServiceAsked: false
    })
    expect(verdict.why).not.toContain('claimed')
    expect(verdict.why).toContain('stop changing')
  })
})
