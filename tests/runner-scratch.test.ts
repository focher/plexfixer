/**
 * A whole repair written through a scratch folder, with the real ffmpeg.
 *
 * The unit tests cover the pieces; this is the one that would catch them
 * being wired together wrongly — ffmpeg pointed at the wrong file, the copy
 * back skipped, the original moved aside before the copy was known good.
 */

import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { probeFile } from '@shared/plex/probe.js'
import { BACKUP_DIRECTORY } from '@shared/plex/output.js'
import { TEMPORARY_QUIET_MS } from '@shared/temporary.js'
import { RepairRunner } from '@shared/plex/runner.js'
import type { AppSettings, Job } from '@shared/types.js'
import type { RepairHost } from '@shared/host.js'
import { localHost } from './node-host.js'

const execFileAsync = promisify(execFile)

function find(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = find('ffmpeg')
const FFPROBE = find('ffprobe')
const enabled = Boolean(FFMPEG && FFPROBE)

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexfixer-runner-scratch-'))
})
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/**
 * A film with a repair waiting in it.
 *
 * No `+faststart`, so the index is at the end of the file: fixing it is a
 * whole remux rather than a header patch, which is what makes this exercise
 * the path a scratch folder exists for.
 */
async function film(path: string): Promise<string> {
  await mkdir(join(path, '..'), { recursive: true })
  await execFileAsync(FFMPEG!, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-map', '0:v', '-map', '1:a',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-metadata:s:v:0', 'language=jpn', '-metadata:s:a:0', 'language=jpn',
    '-y', path
  ])
  return path
}

/**
 * The real local host, lying about one thing: which volume each path is on.
 *
 * A scratch folder is only used when it is on a different volume from the
 * destination, and inside one temp directory it never is. Nothing else about
 * the host is faked — the copy, the rename and the backup are all real.
 */
function hostWithSeparateVolumes(scratch: string): RepairHost {
  const local = localHost()
  return {
    ...local,
    volume: async (path: string) => ({ kind: 'local' as const, device: path.startsWith(scratch) ? 101 : 202 })
  } as unknown as RepairHost
}

async function repairWith(
  source: string,
  settings: AppSettings,
  host: RepairHost
): Promise<{ job: Job; runner: RepairRunner }> {
  const probed = await probeFile(source, { ffprobePath: FFPROBE!, host: localHost() })
  const result = analyzeFile(probed, settings)
  let finished: Job | undefined
  const runner = new RepairRunner({ ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! }, 1, (job) => {
    if (job.state === 'done' || job.state === 'failed' || job.state === 'skipped') finished = job
  }, host)
  runner.enqueue({ result, settings, mode: 'safe-remux' })
  for (let waited = 0; !finished && waited < 90_000; waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (!finished) throw new Error('the repair did not finish')
  return { job: finished, runner }
}

const logText = (job: Job): string => job.log.map((entry) => `${entry.text}\n${entry.detail ?? ''}`).join('\n')

describe.runIf(enabled)('repairing through a scratch folder', () => {
  it('writes there, copies back, and only then replaces the original', { timeout: 90_000 }, async () => {
    const library = join(dir, 'library-a')
    const scratch = join(dir, 'scratch-a')
    await mkdir(scratch, { recursive: true })
    const source = await film(join(library, 'Film.mp4'))
    const before = (await stat(source)).size

    const { job, runner } = await repairWith(
      source,
      { ...DEFAULT_SETTINGS, preferredAudioLanguage: 'eng', scratchDirectory: scratch },
      hostWithSeparateVolumes(scratch)
    )

    expect(job.state).toBe('done')
    expect(logText(job)).toContain('Writing into the scratch folder first')
    expect(logText(job)).toContain('Copying the finished file out of the scratch folder')

    // The point of the whole feature: ffmpeg's output file is in the scratch
    // folder, not on the volume the library is on.
    const wrote = job.log.find((entry) => entry.text === 'Writing to a temporary file first')
    expect(wrote?.detail?.startsWith(scratch)).toBe(true)
    expect(job.command?.join(' ')).toContain(scratch)

    // Measured as its own phase, so the cost of the trade is visible rather
    // than hidden inside "moving into place".
    const staged = job.metrics?.phases.find((phase) => phase.phase === 'stage')
    expect(staged).toBeTruthy()
    expect(staged?.bytes).toBeGreaterThan(0)

    // The repaired file is readable and where it belongs.
    expect(job.outputPath).toBe(source)
    const after = await probeFile(source, { ffprobePath: FFPROBE!, host: localHost() })
    expect(after.streams.some((stream) => stream.kind === 'video')).toBe(true)

    // The original was kept, intact, and the scratch folder is empty again.
    const backup = join(library, BACKUP_DIRECTORY, 'Film.mp4')
    expect((await stat(backup)).size).toBe(before)
    expect(await readdir(scratch)).toEqual([])

    // And nothing is claimed once the job is finished, so a later sweep is
    // free to clear whatever it finds.
    expect([...runner.activeTemporaryPaths()]).toEqual([])
  })

  it('writes straight to the destination when the scratch folder shares its volume', { timeout: 90_000 }, async () => {
    const library = join(dir, 'library-b')
    const scratch = join(dir, 'scratch-b')
    await mkdir(scratch, { recursive: true })
    const source = await film(join(library, 'Film.mp4'))

    // The real host: one temp directory, so one volume.
    const { job } = await repairWith(
      source,
      { ...DEFAULT_SETTINGS, preferredAudioLanguage: 'eng', scratchDirectory: scratch },
      localHost()
    )

    expect(job.state).toBe('done')
    expect(logText(job)).toContain('The scratch folder was not used for this repair')
    expect(logText(job)).toContain('same volume as the destination')
    expect(job.metrics?.phases.some((phase) => phase.phase === 'stage')).toBe(false)
    expect(await readdir(scratch)).toEqual([])
  })

  /*
   * The guard that stops two jobs sharing one scratch folder from sweeping
   * each other's work away.
   *
   * The ten-minute quiet period covers a file being written; it does not
   * cover one that has been written and is now being copied back, which on a
   * slow share takes longer than that with the file untouched the whole time.
   * So a running job says which file is its own.
   */
  it('names its scratch file as in use, so another job will not sweep it', { timeout: 90_000 }, async () => {
    const library = join(dir, 'library-d')
    const scratch = join(dir, 'scratch-d')
    await mkdir(scratch, { recursive: true })
    const source = await film(join(library, 'Film.mp4'))

    const probed = await probeFile(source, { ffprobePath: FFPROBE!, host: localHost() })
    const settings = { ...DEFAULT_SETTINGS, preferredAudioLanguage: 'eng', scratchDirectory: scratch }
    const result = analyzeFile(probed, settings)

    // An ffmpeg that takes its time, so the job can be looked at while it runs.
    const slow = join(dir, 'slow-ffmpeg.sh')
    await writeFile(
      slow,
      ['#!/bin/sh', 'for arg in "$@"; do last="$arg"; done', ': > "$last"', 'sleep 5', 'exit 1', ''].join('\n')
    )
    await chmod(slow, 0o755)

    const runner = new RepairRunner(
      { ffmpegPath: slow, ffprobePath: FFPROBE! },
      1,
      () => undefined,
      hostWithSeparateVolumes(scratch)
    )
    const job = runner.enqueue({ result, settings, mode: 'safe-remux' })

    let active = new Set<string>()
    for (let waited = 0; waited < 5_000; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      active = runner.activeTemporaryPaths()
      if ([...active].some((path) => path.startsWith(scratch))) break
    }

    expect([...active].some((path) => path.startsWith(scratch))).toBe(true)

    runner.cancel(job.id)
    await new Promise((resolve) => setTimeout(resolve, 200))
  })

  it('sweeps a leftover from a repair that never finished, and spares a fresh one', { timeout: 90_000 }, async () => {
    const library = join(dir, 'library-c')
    const scratch = join(dir, 'scratch-c')
    await mkdir(scratch, { recursive: true })
    const source = await film(join(library, 'Film.mp4'))

    // A full-size file from a repair that crashed. Nothing else would ever
    // look in here, so this is the only thing that clears it.
    const abandoned = join(scratch, '.plexfixer-aaaaaaaaaaaa-0abcdef-Other.mkv')
    await writeFile(abandoned, 'a film nobody will finish')
    const old = new Date(Date.now() - TEMPORARY_QUIET_MS - 60_000)
    await utimes(abandoned, old, old)

    // Something written a moment ago may be another session's repair in
    // progress, and must be left alone.
    const inProgress = join(scratch, '.plexfixer-bbbbbbbbbbbb-0fedcba-Busy.mkv')
    await writeFile(inProgress, 'still being written')

    // And a file that is simply somebody else's, which this must never touch.
    const notOurs = join(scratch, 'holiday.mkv')
    await writeFile(notOurs, 'not a repair')

    const { job } = await repairWith(
      source,
      { ...DEFAULT_SETTINGS, preferredAudioLanguage: 'eng', scratchDirectory: scratch },
      hostWithSeparateVolumes(scratch)
    )

    expect(job.state).toBe('done')
    expect(logText(job)).toContain('Removed a leftover file from the scratch folder')
    expect((await readdir(scratch)).sort()).toEqual(
      ['.plexfixer-bbbbbbbbbbbb-0fedcba-Busy.mkv', 'holiday.mkv'].sort()
    )
  })
})
