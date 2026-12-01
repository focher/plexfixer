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
import { RepairRunner, type CopyBackReport } from '@shared/plex/runner.js'
import { copyBackWidth } from '@shared/plex/copy-back.js'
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
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-runner-scratch-'))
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

/**
 * Several repairs at once, with the copy back instrumented.
 *
 * Records how many copies ever ran at the same time, and how many other jobs
 * were muxing while one was copying — the two halves of "one write at a time,
 * as many reads as Settings asks for".
 */
/** The stages where a job is reading and checking a file, rather than writing one. */
const READING: (Job['stage'] | undefined)[] = ['planning', 'copying', 'finalising', 'verifying']

async function repairAll(
  sources: string[],
  settings: AppSettings,
  scratch: string
): Promise<{
  jobs: Job[]
  copiesAtOnce: number
  runningDuringACopy: number
  readingDuringACopy: number
  filesInScratch: number
  report: CopyBackReport | undefined
}> {
  const base = hostWithSeparateVolumes(scratch)
  let copying = 0
  let copiesAtOnce = 0
  let runningDuringACopy = 0
  let readingDuringACopy = 0
  let filesInScratch = 0
  let runner: RepairRunner | undefined

  const sample = async (): Promise<void> => {
    const running = (runner?.list() ?? []).filter((job) => job.state === 'running')
    runningDuringACopy = Math.max(runningDuringACopy, running.length)
    readingDuringACopy = Math.max(readingDuringACopy, running.filter((job) => READING.includes(job.stage)).length)
    filesInScratch = Math.max(filesInScratch, (await readdir(scratch)).length)
  }

  const host = {
    ...base,
    copyFile: async (from: string, to: string) => {
      copying++
      copiesAtOnce = Math.max(copiesAtOnce, copying)
      try {
        // Long enough that another repair gets through a whole read while
        // this one runs, which is the situation being tested.
        await sample()
        for (let waited = 0; waited < 400; waited += 25) {
          await new Promise((resolve) => setTimeout(resolve, 25))
          await sample()
        }
        await localHost().copyFile(from, to)
      } finally {
        copying--
      }
    }
  } as unknown as RepairHost

  const done = new Map<string, Job>()
  runner = new RepairRunner({ ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! }, settings.concurrency, (job) => {
    if (job.state === 'done' || job.state === 'failed' || job.state === 'skipped') done.set(job.id, job)
  }, host)

  // What the window does when a runner is made or the settings change: the
  // width is a setting, and nothing here would apply it otherwise.
  runner.setCopyBackWidth(copyBackWidth(settings))

  const release = runner.beginBatch()
  for (const source of sources) {
    const probed = await probeFile(source, { ffprobePath: FFPROBE!, host: localHost() })
    runner.enqueue({ result: analyzeFile(probed, settings), settings, mode: 'safe-remux' })
  }
  release.finish()

  for (let waited = 0; done.size < sources.length && waited < 120_000; waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return {
    jobs: [...done.values()],
    copiesAtOnce,
    runningDuringACopy,
    readingDuringACopy,
    filesInScratch,
    report: runner.copyBackReport()
  }
}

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
    expect(logText(job)).toContain('Moving the original aside, then copying the repair into its place')
    // The copy's destination is the film's own name, not a temporary beside it.
    expect(logText(job)).toContain(`into       ${source}`)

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
    const abandoned = join(scratch, '.videofilefixer-aaaaaaaaaaaa-0abcdef-Other.mkv')
    await writeFile(abandoned, 'a film nobody will finish')
    const old = new Date(Date.now() - TEMPORARY_QUIET_MS - 60_000)
    await utimes(abandoned, old, old)

    // Something written a moment ago may be another session's repair in
    // progress, and must be left alone.
    const inProgress = join(scratch, '.videofilefixer-bbbbbbbbbbbb-0fedcba-Busy.mkv')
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
      ['.videofilefixer-bbbbbbbbbbbb-0fedcba-Busy.mkv', 'holiday.mkv'].sort()
    )
  })
})

describe.runIf(enabled)('several repairs sharing one destination', () => {
  /*
   * The arrangement this is all for: the reads run as wide as Settings says,
   * and the writes go one at a time. Two copies at once make a disk seek
   * between two streams and a share split its upstream in half, and both
   * land later than they would have done in turn.
   */
  it('copies one file at a time while the rest go on being read', { timeout: 120_000 }, async () => {
    const library = join(dir, 'library-e')
    const scratch = join(dir, 'scratch-e')
    await mkdir(scratch, { recursive: true })
    // More files than the backlog may ever hold, so that a backlog which did
    // grow would be visible rather than merely possible.
    const sources = []
    for (const name of ['One', 'Two', 'Three', 'Four', 'Five', 'Six']) {
      sources.push(await film(join(library, `${name}.mp4`)))
    }

    const { jobs, copiesAtOnce, runningDuringACopy, readingDuringACopy, filesInScratch } = await repairAll(
      sources,
      { ...DEFAULT_SETTINGS, preferredAudioLanguage: 'eng', scratchDirectory: scratch, concurrency: 2 },
      scratch
    )

    expect(jobs).toHaveLength(6)
    expect(jobs.every((job) => job.state === 'done')).toBe(true)

    // One write at a time, whatever the queue is set to.
    expect(copiesAtOnce).toBe(1)

    // And a copy does not cost the queue a slot: the job doing it gave its
    // place up, so a third was started although the setting says two.
    expect(runningDuringACopy).toBeGreaterThan(2)

    // That third job really was reading a file while this one was written,
    // which is the whole arrangement: reads wide, writes one at a time.
    expect(readingDuringACopy).toBeGreaterThanOrEqual(1)

    /*
     * And the bound that keeps the scratch disk from filling. A job only
     * gives its slot up when it goes straight through the gate, and only one
     * can hold that, so at most one extra job exists beyond the queue's
     * limit — three films' worth of scratch at a setting of two, however
     * many files are queued, rather than a backlog that grows for as long as
     * reading outruns writing.
     */
    expect(filesInScratch).toBeLessThanOrEqual(3)
    expect(filesInScratch).toBeGreaterThan(0)

    const text = jobs.map(logText).join('\n')
    expect(text).toContain('Started reading the next file while this one is copied back')
    expect(text).toContain('Waiting for the copy ahead of this one to finish')

    // Every film was repaired, and nothing was left in the scratch folder.
    for (const source of sources) {
      const after = await probeFile(source, { ffprobePath: FFPROBE!, host: localHost() })
      expect(after.streams.some((stream) => stream.kind === 'video')).toBe(true)
    }
    expect(await readdir(scratch)).toEqual([])
  })

  /*
   * The other kind of link: one a single stream cannot fill. Whether a
   * library is that kind is measured rather than assumed, and this is the
   * part the measurement cannot check for itself — that turning the setting
   * on really does let two copies run together, and that what they carried is
   * credited to the width that carried it.
   */
  it('copies two at a time when the setting says so, and measures it', { timeout: 120_000 }, async () => {
    const library = join(dir, 'library-f')
    const scratch = join(dir, 'scratch-f')
    await mkdir(scratch, { recursive: true })
    const sources = []
    for (const name of ['One', 'Two', 'Three', 'Four']) sources.push(await film(join(library, `${name}.mp4`)))

    const { jobs, copiesAtOnce, report } = await repairAll(
      sources,
      {
        ...DEFAULT_SETTINGS,
        preferredAudioLanguage: 'eng',
        scratchDirectory: scratch,
        concurrency: 2,
        copyBackParallel: true,
        copyBackAtOnce: 2
      },
      scratch
    )

    expect(jobs).toHaveLength(4)
    expect(jobs.every((job) => job.state === 'done')).toBe(true)
    expect(copiesAtOnce).toBe(2)
    expect(report?.width).toBe(2)
    expect(report?.rates.some((rate) => rate.atOnce === 2)).toBe(true)

    // Two at once is a throughput question and never a safety one: every film
    // still arrived, and nothing was left in the scratch folder.
    expect(await readdir(scratch)).toEqual([])
    for (const source of sources) {
      const after = await probeFile(source, { ffprobePath: FFPROBE!, host: localHost() })
      expect(after.streams.some((stream) => stream.kind === 'video')).toBe(true)
    }
  })

  /*
   * A job cancelled while it waits must let go of the queue cleanly. Were the
   * gate handed to a job that has gone, nothing would ever write again — the
   * whole queue would sit at "copying back" for ever.
   */
  it('lets a job waiting its turn be cancelled without wedging the next one', { timeout: 120_000 }, async () => {
    const library = join(dir, 'library-g')
    const scratch = join(dir, 'scratch-g')
    await mkdir(scratch, { recursive: true })
    const sources = []
    for (const name of ['One.mp4', 'Two.mp4', 'Three.mp4']) sources.push(await film(join(library, name)))

    const base = hostWithSeparateVolumes(scratch)
    const host = {
      ...base,
      copyFile: async (from: string, to: string) => {
        await new Promise((resolve) => setTimeout(resolve, 1500))
        await localHost().copyFile(from, to)
      }
    } as unknown as RepairHost

    const settings = {
      ...DEFAULT_SETTINGS,
      preferredAudioLanguage: 'eng',
      scratchDirectory: scratch,
      concurrency: 3
    }
    const seen = new Map<string, Job>()
    const runner = new RepairRunner({ ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! }, 3, (job) => {
      seen.set(job.id, job)
    }, host)

    const release = runner.beginBatch()
    for (const source of sources) {
      const probed = await probeFile(source, { ffprobePath: FFPROBE!, host: localHost() })
      runner.enqueue({ result: analyzeFile(probed, settings), settings, mode: 'safe-remux' })
    }
    release.finish()

    // Cancel one of the jobs that is queued behind the copy in progress.
    let waiting: Job | undefined
    for (let waited = 0; !waiting && waited < 30_000; waited += 25) {
      await new Promise((resolve) => setTimeout(resolve, 25))
      waiting = [...seen.values()].find(
        (job) =>
          job.state === 'running' &&
          job.log.some((entry) => entry.text === 'Waiting for the copy ahead of this one to finish')
      )
    }
    expect(waiting).toBeTruthy()
    expect(runner.cancel(waiting!.id)).toBe(true)

    const settled = (): Job[] =>
      [...seen.values()].filter((job) => ['done', 'failed', 'cancelled', 'skipped'].includes(job.state))
    for (let waited = 0; settled().length < 3 && waited < 60_000; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }

    const finished = settled()
    expect(finished).toHaveLength(3)
    expect(finished.find((job) => job.id === waiting!.id)?.state).toBe('cancelled')
    // The gate went to the next in line rather than to the job that has gone.
    expect(finished.filter((job) => job.state === 'done')).toHaveLength(2)
    expect(await readdir(scratch)).toEqual([])
  })

  it('records the wait as its own phase, so it is not read as a slow copy', { timeout: 120_000 }, async () => {
    const library = join(dir, 'library-f')
    const scratch = join(dir, 'scratch-f')
    await mkdir(scratch, { recursive: true })
    const sources = []
    for (const name of ['One.mp4', 'Two.mp4']) sources.push(await film(join(library, name)))

    const { jobs } = await repairAll(
      sources,
      { ...DEFAULT_SETTINGS, preferredAudioLanguage: 'eng', scratchDirectory: scratch, concurrency: 2 },
      scratch
    )

    const waited = jobs.find((job) => job.metrics?.phases.some((phase) => phase.phase === 'copy-wait'))
    expect(waited).toBeTruthy()
    const phase = waited?.metrics?.phases.find((entry) => entry.phase === 'copy-wait')
    expect(phase?.ms).toBeGreaterThan(0)
    // The copy itself is measured separately, so neither is blamed for the
    // other: a job that waited ten minutes did not copy for ten minutes.
    expect(waited?.metrics?.phases.some((entry) => entry.phase === 'stage')).toBe(true)
  })
})
