/**
 * Writing a repair through a scratch folder.
 *
 * The whole point of the feature is speed, and the whole risk of it is that
 * the finished file is now on the wrong volume when the original is about to
 * be moved aside. So these are mostly about the order of operations: nothing
 * touches the original until the copy back is complete and the right size.
 */

import { appendFile, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import {
  BACKUP_DIRECTORY,
  chooseScratch,
  promoteOutput,
  scratchPathFor,
  stageForPromotion,
  temporaryPathFor
} from '@shared/plex/output.js'
import { isTemporaryName } from '@shared/temporary.js'
import type { RepairHost } from '@shared/host.js'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexfixer-scratch-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const settings = (patch: Partial<typeof DEFAULT_SETTINGS> = {}) => ({ ...DEFAULT_SETTINGS, ...patch })

describe('scratchPathFor', () => {
  it('tells two files with the same name apart, because one folder holds them all', () => {
    const host = localHost()
    const first = scratchPathFor('/library/Dexter/S01E01.mkv', '/scratch', host)
    const second = scratchPathFor('/library/Fargo/S01E01.mkv', '/scratch', host)
    expect(first).not.toBe(second)
    expect(host.paths.dirname(first)).toBe('/scratch')
    expect(host.paths.dirname(second)).toBe('/scratch')
  })

  it('is the same name every time for the same job, so a scan can be told to spare it', () => {
    const host = localHost()
    expect(scratchPathFor('/library/Dexter/S01E01.mkv', '/scratch', host)).toBe(
      scratchPathFor('/library/Dexter/S01E01.mkv', '/scratch', host)
    )
  })

  it('carries the name a sweep recognises, so a crash does not leave it for ever', () => {
    const path = scratchPathFor('/library/Dexter/S01E01.mkv', '/scratch', localHost())
    expect(isTemporaryName(path)).toBe(true)
  })
})

/**
 * A host that answers about volumes however the test says, and nothing else.
 *
 * `volume` is asked about the folder a path is in, as every real host's is,
 * so the keys here are folders. `missing` names folders that do not exist, so
 * the walk up to a folder that does can be exercised.
 */
function hostWithVolumes(
  devices: Record<string, number | undefined>,
  options: { kind?: 'local' | 'remote'; missing?: string[] } = {}
): RepairHost {
  const local = localHost()
  const longestFirst = Object.entries(devices).sort(([a], [b]) => b.length - a.length)
  return {
    ...local,
    kind: options.kind ?? 'local',
    exists: async (path: string) => !(options.missing ?? []).includes(path),
    volume: async (path: string) => {
      const folder = path.slice(0, path.lastIndexOf('/')) || '/'
      // A real host reads the device id with stat, so a folder that is not
      // there yet has no device — which is the whole reason for the walk up.
      if ((options.missing ?? []).includes(folder)) return { kind: 'unknown' as const }
      const entry = longestFirst.find(
        ([prefix]) => prefix === '/' || folder === prefix || folder.startsWith(`${prefix}/`)
      )
      return { kind: 'unknown' as const, device: entry?.[1] }
    },
    mkdirp: async () => undefined
  } as unknown as RepairHost
}

describe('chooseScratch', () => {
  it('is off by default', async () => {
    expect(await chooseScratch('/library/Film.mkv', settings(), localHost())).toEqual({ refusal: 'off' })
  })

  it('uses the folder when it is on another volume from the destination', async () => {
    const host = hostWithVolumes({ '/scratch': 1, '/library': 2 })
    expect(await chooseScratch('/library/Film.mkv', settings({ scratchDirectory: '/scratch' }), host)).toEqual({
      directory: '/scratch'
    })
  })

  it('refuses a folder on the same volume as the destination, which would only add a copy', async () => {
    const host = hostWithVolumes({ '/': 1 })
    expect(await chooseScratch('/library/Film.mkv', settings({ scratchDirectory: '/scratch' }), host)).toEqual({
      refusal: 'same-volume'
    })
  })

  it('uses it when the volumes cannot be compared, rather than ignoring a setting on a whole platform', async () => {
    // Windows reports no device id. Refusing on "we could not tell" would make
    // the setting silently do nothing there.
    const host = hostWithVolumes({ '/': undefined })
    expect(await chooseScratch('/library/Film.mkv', settings({ scratchDirectory: '/scratch' }), host)).toEqual({
      directory: '/scratch'
    })
  })

  it('refuses in remote mode, where the work already runs beside the files', async () => {
    const host = hostWithVolumes({ '/scratch': 1, '/library': 2 }, { kind: 'remote' })
    expect(await chooseScratch('/library/Film.mkv', settings({ scratchDirectory: '/scratch' }), host)).toEqual({
      refusal: 'remote'
    })
  })

  it('refuses a relative path, which names nothing certain', async () => {
    const host = hostWithVolumes({ '/library': 2 })
    expect(await chooseScratch('/library/Film.mkv', settings({ scratchDirectory: 'scratch' }), host)).toEqual({
      refusal: 'not-absolute'
    })
  })

  /*
   * An output directory that mirrors the library has a folder per film, so
   * the first repair into one is asked which volume a folder that does not
   * exist yet is on. Answering "we could not tell" there would make the
   * scratch folder copy a file onto the volume it was already on.
   */
  it('looks at the nearest folder that exists when the destination has not been made yet', async () => {
    const host = hostWithVolumes(
      { '/library': 1, '/library/Output': 1, '/scratch': 1 },
      { missing: ['/library/Output/Film (2020)'] }
    )
    expect(
      await chooseScratch('/library/Output/Film (2020)/Film.mkv', settings({ scratchDirectory: '/scratch' }), host)
    ).toEqual({ refusal: 'same-volume' })
  })

  it('refuses a folder it cannot make, and the repair goes on without it', async () => {
    const host = {
      ...hostWithVolumes({ '/scratch': 1, '/library': 2 }),
      mkdirp: async () => {
        throw new Error('EACCES')
      }
    } as unknown as RepairHost
    expect(await chooseScratch('/library/Film.mkv', settings({ scratchDirectory: '/scratch' }), host)).toEqual({
      refusal: 'unusable'
    })
  })
})

describe('stageForPromotion', () => {
  it('does nothing at all when the file is already beside its destination', async () => {
    const host = localHost()
    const output = join(dir, 'Film.mkv')
    const beside = temporaryPathFor(output, host)
    await writeFile(beside, 'repaired')

    expect(await stageForPromotion(beside, output, host)).toBe(beside)
    expect(await readFile(beside, 'utf8')).toBe('repaired')
  })

  it('copies the file beside its destination and clears the scratch folder', async () => {
    const host = localHost()
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const output = join(library, 'Film.mkv')
    const written = scratchPathFor(output, scratch, host)
    await writeFile(written, 'repaired')

    const staged = await stageForPromotion(written, output, host)

    expect(staged).toBe(temporaryPathFor(output, host))
    expect(await readFile(staged, 'utf8')).toBe('repaired')
    // The scratch folder is a fast disk with limited room; leaving a film in
    // it after the copy is how it fills up.
    expect(await readdir(scratch)).toEqual([])
  })

  it('reports how much has been copied, so a long copy does not look like a hang', { timeout: 20_000 }, async () => {
    const host = localHost()
    const output = join(dir, 'Film.mkv')
    const written = join(dir, 'elsewhere', '.plexfixer-aaaaaaaaaaaa-Film.mkv')
    await host.mkdirp(join(dir, 'elsewhere'))
    await writeFile(written, 'x'.repeat(4000))

    // A copy that takes its time, as one across a share does. The watcher
    // polls the destination once a second, so a copy has to outlive a poll
    // for there to be anything to report.
    const slow = {
      ...host,
      copyFile: async (_from: string, to: string) => {
        for (let written = 0; written < 4000; written += 1000) {
          await appendFile(to, 'x'.repeat(1000))
          await new Promise((resolve) => setTimeout(resolve, 800))
        }
      }
    } as unknown as RepairHost

    const seen: number[] = []
    await stageForPromotion(written, output, slow, (copied) => seen.push(copied))

    expect(seen.length).toBeGreaterThan(0)
    // Never more than the file, and never going backwards.
    expect(seen.every((bytes) => bytes > 0 && bytes <= 4000)).toBe(true)
    expect([...seen].sort((a, b) => a - b)).toEqual(seen)
  })

  it('stops watching the moment the copy is done, rather than sleeping out the poll', async () => {
    const host = localHost()
    const output = join(dir, 'Film.mkv')
    const written = join(dir, 'elsewhere2', '.plexfixer-aaaaaaaaaaaa-Film.mkv')
    await host.mkdirp(join(dir, 'elsewhere2'))
    await writeFile(written, 'small')

    // A poll every second that was waited out would add a second to every
    // repair that uses a scratch folder, for nothing.
    const started = Date.now()
    await stageForPromotion(written, output, host, () => undefined)
    expect(Date.now() - started).toBeLessThan(500)
  })

  it('refuses a short copy and takes the half-written file with it', async () => {
    const host = localHost()
    const scratch = join(dir, 'scratch')
    await host.mkdirp(scratch)
    const output = join(dir, 'Film.mkv')
    const written = scratchPathFor(output, scratch, host)
    await writeFile(written, 'the whole film')

    const truncating = {
      ...host,
      // A disk that fills up part way through, which is the failure this
      // check exists for: `cp` can stop short and the copy still "finishes".
      copyFile: async (_from: string, to: string) => {
        await writeFile(to, 'the whole')
      }
    } as unknown as RepairHost

    await expect(stageForPromotion(written, output, truncating)).rejects.toThrow(/came up short/)
    expect(await readdir(dir)).not.toContain(temporaryPathFor(output, host).split('/').pop())
    // The repair itself is still there to be discarded by the caller.
    expect(await readFile(written, 'utf8')).toBe('the whole film')
  })

  it('leaves nothing behind when the copy itself fails', async () => {
    const host = localHost()
    const scratch = join(dir, 'scratch')
    await host.mkdirp(scratch)
    const output = join(dir, 'Film.mkv')
    const written = scratchPathFor(output, scratch, host)
    await writeFile(written, 'repaired')

    const failing = {
      ...host,
      copyFile: async (_from: string, to: string) => {
        await writeFile(to, 'half')
        throw new Error('ENOSPC')
      }
    } as unknown as RepairHost

    await expect(stageForPromotion(written, output, failing)).rejects.toThrow(/ENOSPC/)
    const left = await readdir(dir)
    expect(left.filter((name) => isTemporaryName(name))).toEqual([])
    expect(await readFile(written, 'utf8')).toBe('repaired')
  })
})

describe('the order of operations, end to end', () => {
  it('writes to the scratch folder, copies back, then moves the original aside', async () => {
    const host = localHost()
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')

    // 1. the repair is written into the scratch folder
    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the repair')
    // The original is untouched while that happens.
    expect(await readFile(source, 'utf8')).toBe('the original')

    // 2. it is copied back beside the destination
    const staged = await stageForPromotion(written, source, host)
    expect(await readFile(source, 'utf8')).toBe('the original')

    // 3. the original moves aside, and the repair takes its name
    const promoted = await promoteOutput(staged, source, source, settings(), host)

    expect(promoted.finalPath).toBe(source)
    expect(await readFile(source, 'utf8')).toBe('the repair')
    expect(promoted.backupPath).toBe(join(library, BACKUP_DIRECTORY, 'Film.mkv'))
    expect(await readFile(promoted.backupPath as string, 'utf8')).toBe('the original')
    expect(await readdir(scratch)).toEqual([])
  })

  it('deletes the original instead of keeping it when backups are off', async () => {
    const host = localHost()
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')

    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the repair')
    const staged = await stageForPromotion(written, source, host)
    const promoted = await promoteOutput(staged, source, source, settings({ keepBackups: false }), host)

    expect(promoted.backupPath).toBeUndefined()
    expect(await readFile(source, 'utf8')).toBe('the repair')
    expect(await readdir(library)).toEqual(['Film.mkv'])
  })

  it('leaves the original in place when the copy back never completes', async () => {
    const host = localHost()
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')

    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the repair')

    const failing = {
      ...host,
      copyFile: async () => {
        throw new Error('the share went away')
      }
    } as unknown as RepairHost

    await expect(stageForPromotion(written, source, failing)).rejects.toThrow(/the share went away/)

    // This is the whole safety argument: the copy is made before anything
    // happens to the original, so a copy that fails costs only the copy.
    expect(await readFile(source, 'utf8')).toBe('the original')
    expect(await readdir(library)).toEqual(['Film.mkv'])
    expect(await stat(written)).toBeTruthy()
  })
})
