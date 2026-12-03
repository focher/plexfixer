/**
 * The whole passage, on real files.
 *
 * A download appears in a watch folder, Radarr says it is finished, and the
 * file comes out the other end as a tagged m4v in a folder named the way Plex
 * asks for — with the original still sitting untouched where the download
 * client left it. Everything in between is real: real ffmpeg, a real probe, a
 * real repair runner, real renames.
 *
 * The three things worth proving, and the three things this asserts hardest:
 * the source is never touched, nothing reaches the library that the rules
 * refuse, and nothing is done twice.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { probeFile } from '@shared/plex/probe.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { IntakeRun } from '@shared/intake/run.js'
import { INTAKE_HOLD_FOLDER } from '@shared/intake/watch.js'
import type { IntakeItem } from '@shared/intake/types.js'
import { isSettled } from '@shared/intake/types.js'
import type { AppSettings, Job } from '@shared/types.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'

const execFileAsync = promisify(execFile)

function which(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = which('ffmpeg')
const FFPROBE = which('ffprobe')
const enabled = Boolean(FFMPEG && FFPROBE)

let dir: string
let watch: string
let movies: string
let series: string

beforeEach(async () => {
  if (!enabled) return
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-intake-'))
  watch = join(dir, 'downloads')
  movies = join(dir, 'library', 'Movies')
  series = join(dir, 'library', 'TV Shows')
  await mkdir(watch, { recursive: true })
  await mkdir(movies, { recursive: true })
  await mkdir(series, { recursive: true })
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** An arrival: a small MKV with a couple of tracks and no useful tags. */
async function arrive(folder: string, name: string, extra: string[] = []): Promise<string> {
  await mkdir(folder, { recursive: true })
  const path = join(folder, name)
  await execFileAsync(
    FFMPEG!,
    [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
      ...extra,
      '-y', path
    ],
    { timeout: 120_000 }
  )
  return path
}

function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    intakeEnabled: true,
    intakeWatchFolders: [watch],
    intakeMoviesRoot: movies,
    intakeSeriesRoot: series,
    intakeQuietSeconds: 0,
    intakeTakeUnclaimed: true,
    radarrUrl: 'http://radarr.test',
    radarrApiKey: 'key',
    ...patch
  }
}

/** A Radarr queue answering with one finished download of `outputPath`. */
function radarrSaysReady(outputPath: string, movie: Record<string, unknown>) {
  return async (request: HttpRequest): Promise<HttpReply> => {
    if (!request.url.includes('/api/v3/queue')) return { status: 404, text: '{}' }
    return {
      status: 200,
      text: JSON.stringify({
        records: [
          { title: 'the arrival', outputPath, status: 'completed', trackedDownloadState: 'importPending', movie }
        ]
      })
    }
  }
}

interface Harness {
  run: IntakeRun
  items: () => IntakeItem[]
  handled: { path: string; sizeBytes: number }[]
  settle: () => Promise<IntakeItem[]>
}

function harness(appSettings: AppSettings, fetch: (request: HttpRequest) => Promise<HttpReply>): Harness {
  const host = localHost()
  const handled: { path: string; sizeBytes: number }[] = []
  let latest: IntakeItem[] = []

  let run!: IntakeRun
  const runner = new RepairRunner(
    { ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! },
    1,
    (job: Job) => run?.noteJob(job),
    host
  )

  run = new IntakeRun({
    settings: appSettings,
    host,
    ffprobePath: FFPROBE!,
    fetch,
    convert: (result, convertSettings, mode) => runner.enqueue({ result, settings: convertSettings, mode }),
    onItems: (items) => {
      latest = [...items]
    },
    onHandled: (path, sizeBytes) => handled.push({ path, sizeBytes })
  })

  const settle = async (): Promise<IntakeItem[]> => {
    for (let attempt = 0; attempt < 120; attempt++) {
      await run.round()
      const items = run.items()
      if (items.length > 0 && items.every((item) => isSettled(item.stage))) return items
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error(`nothing settled: ${run.items().map((item) => `${item.stage} ${item.note}`).join(' | ')}`)
  }

  return { run, items: () => latest, handled, settle }
}

describe.runIf(enabled)('an arrival, end to end', () => {
  it('converts it, tags it, names it and files it away', async () => {
    const folder = join(watch, 'Dune.2021.1080p.BluRay.x264-GROUP')
    const source = await arrive(folder, 'dune.2021.mkv')
    const before = await stat(source)

    const kit = harness(
      settings(),
      radarrSaysReady(folder, { id: 7, title: 'Dune', year: 2021, tmdbId: 438631, releaseDate: '2021-09-15' })
    )
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('done')

    // Where Plex asks for it: a folder of its own, named the same as the film.
    const placed = join(movies, 'Dune (2021)', 'Dune (2021).m4v')
    expect(item.writtenTo).toBe(placed)
    expect(existsSync(placed)).toBe(true)

    // Converted into an m4v and tagged from what Radarr said it was.
    const probed = await probeFile(placed, { ffprobePath: FFPROBE!, host: localHost() })
    expect(probed.container).toBe('mp4')
    expect(probed.tags.title ?? probed.tags.TITLE).toBe('Dune')

    /* The one rule the whole feature rests on. */
    const after = await stat(source)
    expect(existsSync(source)).toBe(true)
    expect(after.size).toBe(before.size)
    expect(after.mtimeMs).toBe(before.mtimeMs)

    // Nothing is left behind in the staging folder.
    const leftovers = await readdir(join(movies, '.videofilefixer-intake')).catch(() => [])
    expect(leftovers).toEqual([])
  }, 180_000)

  it('files an episode under its series and season', async () => {
    const folder = join(watch, 'Barry.S01E08.1080p.WEB')
    await arrive(folder, 'barry.s01e08.mkv')

    const fetch = async (request: HttpRequest): Promise<HttpReply> => {
      if (!request.url.includes('/api/v3/queue')) return { status: 404, text: '{}' }
      // Sonarr's queue, with the series and the episode included.
      return {
        status: 200,
        text: JSON.stringify({
          records: [
            {
              title: 'Barry S01E08',
              outputPath: folder,
              status: 'completed',
              trackedDownloadState: 'importPending',
              series: { id: 3, title: 'Barry', year: 2018 },
              episode: { seasonNumber: 1, episodeNumber: 8, title: 'Know Your Truth', airDate: '2018-04-29' }
            }
          ]
        })
      }
    }

    const kit = harness(
      settings({ radarrUrl: '', radarrApiKey: '', sonarrUrl: 'http://sonarr.test', sonarrApiKey: 'key' }),
      fetch
    )
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('done')
    expect(item.writtenTo).toBe(
      join(series, 'Barry (2018)', 'Season 01', 'Barry - S1E8 - Know Your Truth.m4v')
    )
    expect(existsSync(item.writtenTo!)).toBe(true)
  }, 180_000)

  /*
   * The answer to "what if it comes out wrong". Nothing reaches the library
   * that the rules would flag the moment it was scanned.
   */
  it('holds a file the rules refuse, in the hold folder, with the reasons', async () => {
    const folder = join(watch, 'Loud.2020.1080p')
    await arrive(folder, 'loud.2020.mkv', ['-c:a', 'flac'])

    const kit = harness(
      // FLAC cannot live in MP4, so the container cannot change and the rules
      // keep saying so however the conversion goes.
      settings({ compatibilityAudio: 'off' }),
      radarrSaysReady(folder, { id: 9, title: 'Loud', year: 2020, releaseDate: '2020-01-01' })
    )
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('held')
    expect(item.heldFor?.length).toBeGreaterThan(0)
    // Nothing of it is in the library proper.
    expect(existsSync(join(movies, 'Loud (2020)'))).toBe(false)
  }, 180_000)

  it('does not take the same download twice', async () => {
    const folder = join(watch, 'Dune.2021.1080p.BluRay.x264-GROUP')
    await arrive(folder, 'dune.2021.mkv')

    const kit = harness(
      settings(),
      radarrSaysReady(folder, { id: 7, title: 'Dune', year: 2021, releaseDate: '2021-09-15' })
    )
    await kit.settle()
    expect(kit.handled).toHaveLength(1)

    // The source is still there, as it always is. A second pass must see it
    // and leave it alone rather than writing "Dune (2021) (2)".
    kit.run.clearSettled()
    await kit.run.round()
    expect(kit.run.items()).toEqual([])
    const placedFolder = await readdir(join(movies, 'Dune (2021)'))
    expect(placedFolder).toEqual(['Dune (2021).m4v'])
  }, 180_000)

  it('waits while the download is still running, and takes nothing', async () => {
    const folder = join(watch, 'Dune.2021.1080p.BluRay.x264-GROUP')
    await arrive(folder, 'dune.2021.mkv')

    const stillGoing = async (request: HttpRequest): Promise<HttpReply> => {
      if (!request.url.includes('/api/v3/queue')) return { status: 404, text: '{}' }
      return {
        status: 200,
        text: JSON.stringify({
          records: [{ title: 'Dune', outputPath: folder, status: 'downloading', trackedDownloadState: 'downloading' }]
        })
      }
    }

    const kit = harness(settings(), stillGoing)
    await kit.run.round()
    await kit.run.round()

    const [item] = kit.run.items()
    expect(item.stage).toBe('waiting')
    expect(item.note).toContain('still downloading')
    expect(existsSync(join(movies, 'Dune (2021)'))).toBe(false)
  }, 180_000)

  it('holds a file nothing can identify, and leaves it where it is', async () => {
    const source = await arrive(watch, 'who.knows.what.this.is.mkv')

    // Nothing configured to ask, and nothing claiming it: it settles on the
    // quiet period and then there is nobody to say what it is.
    const kit = harness(
      settings({ radarrUrl: '', radarrApiKey: '', metadataProviders: [] }),
      async () => ({ status: 404, text: '{}' })
    )
    const [item] = await kit.settle()

    expect(item.stage).toBe('held')
    expect(item.heldFor?.join(' ')).toContain('Nothing could say what this file is')
    expect(existsSync(source)).toBe(true)
    // Held before anything was converted, so there is nothing in hold either.
    expect(existsSync(join(movies, INTAKE_HOLD_FOLDER))).toBe(false)
  }, 180_000)

  /*
   * An arrival that is already right needs no conversion, only a name and a
   * home — and it cannot be renamed into place, because the source is not
   * ours to move. This is the one copy the feature makes on purpose.
   */
  it('copies an already-correct file into place rather than moving it', async () => {
    const folder = join(watch, 'Ready.2019.1080p')
    // Already an m4v, already carrying the tags the lookup would write, and
    // already something the rules have nothing to say about. All that is left
    // to do with it is give it a name and a home.
    const source = await arrive(folder, 'ready.2019.m4v', [
      '-movflags', '+faststart',
      '-metadata', 'title=Ready',
      '-metadata', 'date=2019-06-01'
    ])
    const before = await stat(source)

    const kit = harness(
      settings(),
      radarrSaysReady(folder, { id: 11, title: 'Ready', year: 2019, releaseDate: '2019-06-01' })
    )
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('done')
    expect(item.log.some((note) => note.text.includes('nothing to convert'))).toBe(true)
    expect(item.writtenTo).toBe(join(movies, 'Ready (2019)', 'Ready (2019).m4v'))
    expect(existsSync(item.writtenTo!)).toBe(true)

    // Copied, not moved: the download client still has its file.
    expect(existsSync(source)).toBe(true)
    expect((await stat(source)).size).toBe(before.size)
  }, 180_000)

  it('ignores a sample left beside the film', async () => {
    const folder = join(watch, 'Dune.2021.1080p.BluRay.x264-GROUP')
    await arrive(folder, 'dune.2021.mkv')
    await arrive(join(folder, 'Sample'), 'sample.mkv')

    const kit = harness(
      settings(),
      radarrSaysReady(folder, { id: 7, title: 'Dune', year: 2021, releaseDate: '2021-09-15' })
    )
    const items = await kit.settle()
    expect(items).toHaveLength(1)
    expect(items[0].fileName).toBe('dune.2021.mkv')
  }, 180_000)
})
