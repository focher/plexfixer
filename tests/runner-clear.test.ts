/**
 * Clearing the queue.
 *
 * "Clear queue" takes out what has not started and nothing else: a running
 * repair is part-way through writing a file, and a finished one is the record
 * of what happened. The job that must never come back is a cleared one — the
 * queue has to forget it before its slot frees up, or it starts anyway.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS } from '../src/shared/defaults.js'
import { analyzeFile } from '../src/shared/plex/analyze.js'
import { RepairRunner } from '@shared/plex/runner.js'
import type { AnalysisResult, Job } from '../src/shared/types.js'
import { mainAudio, mkv, video } from './fixtures.js'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-clear-'))
  // Somewhere this test can actually write: the runner creates the folder
  // the repaired file goes in before ffmpeg is pointed at it, so a made-up
  // `/library/...` destination now fails the job before ffmpeg is reached.
  result = analyzeFile(
    mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'spa' })], {
      path: join(dir, 'Movies', 'Example (2020)', 'Example (2020).mkv')
    }),
    DEFAULT_SETTINGS
  )
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** Stands in for ffmpeg, and takes long enough to still be running when cleared. */
async function slowFfmpeg(): Promise<string> {
  const path = join(dir, 'slow-ffmpeg.sh')
  await writeFile(path, '#!/bin/sh\nsleep 10\n')
  await chmod(path, 0o755)
  return path
}

/** A file that needs a remux, so a job actually reaches ffmpeg. Built per
 * test, because its path has to be under that test's own directory. */
let result: AnalysisResult

/** One at a time, so the second repair enqueued is reliably still waiting. */
async function runner(concurrency = 1): Promise<{ instance: RepairRunner; updates: Job[] }> {
  const updates: Job[] = []
  const instance = new RepairRunner(
    { ffmpegPath: await slowFfmpeg(), ffprobePath: await slowFfmpeg() },
    concurrency,
    (job) => updates.push(job),
    localHost()
  )
  return { instance, updates }
}

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('clearQueued', () => {
  it('removes what has not started and leaves the running repair alone', async () => {
    const { instance } = await runner()
    const running = instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    const waiting = instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    await settle(150)
    expect(instance.list().find((job) => job.id === running.id)?.state).toBe('running')
    expect(instance.list().find((job) => job.id === waiting.id)?.state).toBe('queued')

    expect(instance.clearQueued()).toBe(1)
    const ids = instance.list().map((job) => job.id)
    expect(ids).toContain(running.id)
    expect(ids).not.toContain(waiting.id)
  })

  it('never starts a job that was cleared, even once the slot frees up', async () => {
    const { instance, updates } = await runner()
    instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    const waiting = instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    await settle(150)

    instance.clearQueued()
    instance.cancel(instance.list()[0]?.id ?? '')
    await settle(600)

    expect(instance.list().map((job) => job.id)).not.toContain(waiting.id)
    expect(updates.some((job) => job.id === waiting.id && job.state === 'running')).toBe(false)
  })

  it('keeps finished jobs, which are the record of what happened', async () => {
    const { instance } = await runner()
    // Report-only jobs finish immediately without touching ffmpeg.
    const done = instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'report' })
    await settle(100)
    expect(instance.list().find((job) => job.id === done.id)?.state).toBe('skipped')

    expect(instance.clearQueued()).toBe(0)
    expect(instance.list().map((job) => job.id)).toContain(done.id)
  })
})

describe('cancelAll', () => {
  it('removes what never started and says which ids went', async () => {
    const { instance } = await runner()
    const running = instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    const waiting = instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    await settle(150)

    const dropped = instance.cancelAll()
    expect(dropped).toEqual([waiting.id])
    const ids = instance.list().map((job) => job.id)
    expect(ids).not.toContain(waiting.id)
    // The one that got part-way keeps its row: it is a record of work done.
    expect(ids).toContain(running.id)
  })

  it('does not let a dropped job reappear when its abort lands', async () => {
    const { instance } = await runner()
    instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    const waiting = instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    await settle(150)

    instance.cancelAll()
    await settle(400)
    expect(instance.list().map((job) => job.id)).not.toContain(waiting.id)
  })

  it('keeps finished jobs, which Clear finished is for', async () => {
    const { instance } = await runner()
    const done = instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'report' })
    await settle(100)

    expect(instance.cancelAll()).toEqual([])
    expect(instance.list().map((job) => job.id)).toContain(done.id)
  })
})

describe('a batch still being added', () => {
  it('stops part-way, so the queue does not fill back up behind the click', async () => {
    const { instance } = await runner()
    const batch = instance.beginBatch()

    // The shape of the caller's loop: check, queue the next file, repeat.
    const added: string[] = []
    for (let index = 0; index < 5; index++) {
      if (batch.cancelled) break
      added.push(instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' }).id)
      if (index === 1) instance.cancelAll()
    }
    batch.finish()

    expect(added).toHaveLength(2)
    expect(batch.cancelled).toBe(true)
  })

  it('is stopped by Clear queue too, which otherwise just makes room', async () => {
    const { instance } = await runner()
    const batch = instance.beginBatch()
    instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    await settle(150)

    instance.clearQueued()
    expect(batch.cancelled).toBe(true)
    batch.finish()
    instance.cancelAll()
  })

  it('is forgotten once it finishes, so a later cancel does not touch it', async () => {
    const { instance } = await runner()
    const batch = instance.beginBatch()
    batch.finish()

    instance.cancelAll()
    expect(batch.cancelled).toBe(false)
  })

  it('does not stop a batch opened after the cancel', async () => {
    const { instance } = await runner()
    instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    await settle(150)
    instance.cancelAll()

    const batch = instance.beginBatch()
    expect(batch.cancelled).toBe(false)
    batch.finish()
  })
})

describe('clearFinished', () => {
  it('is the other half: finished go, running and queued stay', async () => {
    const { instance } = await runner()
    const done = instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'report' })
    const running = instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    const waiting = instance.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    await settle(150)

    instance.clearFinished()
    const ids = instance.list().map((job) => job.id)
    expect(ids).not.toContain(done.id)
    expect(ids).toEqual(expect.arrayContaining([running.id, waiting.id]))

    instance.cancelAll()
  })
})
