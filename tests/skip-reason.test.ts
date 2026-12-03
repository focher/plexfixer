/**
 * What the queue says when it puts a file down untouched.
 *
 * "Already Plex-ready — nothing to change" was said to every file with no
 * plan, including the ones whose scan had just called them blocked. A Dolby
 * Vision profile 7 file came back from Force transcode claiming it was fine,
 * directly underneath the blocker saying it was not, which is the kind of
 * contradiction that makes somebody stop trusting the rest of the report.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/shared/defaults.js'
import { analyzeFile } from '../src/shared/plex/analyze.js'
import { analyzeEditOnly } from '@shared/plex/edit-only.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { buildJobReport } from '@shared/report.js'
import { localHost } from './node-host.js'
import type { AnalysisResult, Job } from '../src/shared/types.js'
import { flags, mainAudio, mp4, subtitle, video } from './fixtures.js'

function skippedJob(result: AnalysisResult): Job {
  const updates: Job[] = []
  const runner = new RepairRunner(
    { ffmpegPath: '/nonexistent/ffmpeg', ffprobePath: '/nonexistent/ffprobe' },
    1,
    (job) => updates.push(job),
    localHost()
  )
  const job = runner.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'force-transcode' })
  expect(job.state).toBe('skipped')
  return job
}

function skipMessage(result: AnalysisResult): string {
  const updates: Job[] = []
  const runner = new RepairRunner(
    { ffmpegPath: '/nonexistent/ffmpeg', ffprobePath: '/nonexistent/ffprobe' },
    1,
    (job) => updates.push(job),
    localHost()
  )
  const job = runner.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'force-transcode' })
  expect(job.state).toBe('skipped')
  return job.message ?? ''
}

const clean = analyzeFile(
  mp4([video({ language: 'eng' }), mainAudio({ index: 1, codec: 'aac', language: 'eng' })], { faststart: true }),
  DEFAULT_SETTINGS
)

/** The user's file: one blocker nothing fixes, and no plan because of it. */
const dolbyVision7 = analyzeFile(
  mp4(
    [
      video({
        codec: 'hevc',
        codecTag: 'hvc1',
        language: 'eng',
        width: 3840,
        height: 2160,
        bitDepth: 10,
        profile: 'Main 10',
        pixFmt: 'yuv420p10le',
        dolbyVisionProfile: 7,
        isHdr: true
      }),
      mainAudio({ index: 1, codec: 'aac', language: 'eng', channels: 6, channelLayout: '5.1' }),
      subtitle({ index: 2, codec: 'mov_text', language: 'eng', disposition: flags({ default: true }) })
    ],
    { faststart: true }
  ),
  DEFAULT_SETTINGS
)

describe('skipping a file with no plan', () => {
  it('still says "already Plex-ready" when that is true', () => {
    expect(clean.findings).toEqual([])
    expect(skipMessage(clean)).toBe('Already Plex-ready — nothing to change')
  })

  it('names the blocker instead of claiming the file is fine', () => {
    expect(dolbyVision7.plan.strategy).toBe('none')
    const message = skipMessage(dolbyVision7)
    expect(message).not.toMatch(/Plex-ready/)
    expect(message).toMatch(/No repair fixes this/)
    expect(message).toMatch(/Dolby Vision profile 7/)
  })
})

describe('the plan it was skipped with', () => {
  it('lists no action for a change a later repair withdrew', () => {
    // The subtitle default is unwanted, so a check asks for it to be cleared;
    // MP4 cannot express "no subtitle" so the repair withdraws itself. The
    // plan was still printing "Fix 1 default/forced flag" afterwards, promising
    // a repair on a file that was then skipped as having nothing to do.
    expect(dolbyVision7.plan.trackChanges).toEqual([])
    expect(dolbyVision7.plan.actions).toEqual([])
    expect(dolbyVision7.findings.some((finding) => finding.code === 'default-subtitle-unwanted')).toBe(true)
  })
})

/**
 * The report has to describe the file the job actually read.
 *
 * A row is as old as the last scan. A file repaired in an earlier run still
 * has a row listing the faults it no longer has, and the report was built from
 * that row — so a skipped job printed a blocker and a two-step plan directly
 * above "Skipped: nothing to change". The queue was right and unreadable.
 */
describe('the analysis a report is written from', () => {
  /** One note, and nothing any repair can do about it: the shape of the real file. */
  const oneUnfixableNote = analyzeFile(
    mp4(
      [
        video({ language: 'eng' }),
        mainAudio({ index: 1, codec: 'aac', language: 'eng' }),
        subtitle({ index: 2, codec: 'mov_text', language: 'eng', disposition: flags({ default: true }) })
      ],
      { faststart: true }
    ),
    DEFAULT_SETTINGS
  )

  /** The same file as the library last saw it: before it was repaired. */
  const asTheRowRemembersIt = analyzeFile(
    mp4(
      [
        video({ language: undefined }),
        mainAudio({ index: 1, codec: 'aac', language: 'eng' }),
        subtitle({ index: 2, codec: 'mov_text', language: 'eng', disposition: flags({ default: true }) })
      ],
      { faststart: false }
    ),
    DEFAULT_SETTINGS
  )

  it('is kept on the job, not fetched from the row', () => {
    const job = skippedJob(oneUnfixableNote)
    expect(job.analysis).toBe(oneUnfixableNote)
  })

  it('does not print a plan the job never had', () => {
    // The row still says the index is at the back and a track is untagged.
    expect(asTheRowRemembersIt.findings.some((f) => f.code === 'mp4-not-faststart')).toBe(true)
    expect(asTheRowRemembersIt.plan.actions.length).toBeGreaterThan(0)

    const job = skippedJob(oneUnfixableNote)
    const report = buildJobReport({ job, result: asTheRowRemembersIt })

    expect(report).toMatch(/state      skipped/)
    expect(report).not.toMatch(/moov atom/)
    expect(report).toMatch(/\(no actions\)/)
  })

  it('counts one note as one note', () => {
    const job = skippedJob(oneUnfixableNote)
    expect(oneUnfixableNote.findings).toHaveLength(1)
    const detail = job.log.at(-1)?.detail ?? ''
    expect(detail).toMatch(/1 note was recorded/)
    expect(detail).not.toMatch(/note were/)
  })
})

/**
 * An instruction that turned out to be already true.
 *
 * "Already Plex-ready — nothing to change" was said to a hand edit as well,
 * which is the worst possible answer to it: somebody sets a video track to
 * English, the queue says the file is fine, and the only sane reading is that
 * the app lost the edit. What had happened is that the row the edit was typed
 * against was as old as the last scan and the file already said English.
 */
describe('a hand edit with nothing left to write', () => {
  const alreadyEnglish = mp4(
    [video({ language: 'eng' }), mainAudio({ index: 1, codec: 'aac', language: 'eng' })],
    { faststart: true }
  )

  it('says the file already says it, not that the file is fine', () => {
    const result = analyzeEditOnly(alreadyEnglish, DEFAULT_SETTINGS, { tracks: { 0: { language: 'eng' } } })
    const job = skippedJob(result)
    expect(job.message).toBe('Nothing to write — the file already says what you asked for')
    expect(job.message).not.toContain('Plex-ready')
  })

  it('names what was asked for, so the reason is checkable', () => {
    const result = analyzeEditOnly(alreadyEnglish, DEFAULT_SETTINGS, { tracks: { 0: { language: 'eng' } } })
    const detail = skippedJob(result).log.at(-1)?.detail ?? ''
    expect(detail).toContain('track 0 (video) to be English')
    expect(detail).toContain('read again on its way into the queue')
  })

  it('counts more than one, so the message is not a lie about the plural', () => {
    const result = analyzeEditOnly(alreadyEnglish, DEFAULT_SETTINGS, {
      tracks: { 0: { language: 'eng' }, 1: { language: 'eng' } }
    })
    expect(skippedJob(result).message).toBe('Nothing to write — the file already says all of it')
  })

  /*
   * The ordinary case must not be dragged into this one. A file with no edit
   * behind it has no `askedFor`, and still gets the answer it always got.
   */
  it('leaves a file nobody asked anything of alone', () => {
    expect(skipMessage(clean)).toBe('Already Plex-ready — nothing to change')
  })
})
