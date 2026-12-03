/**
 * Saving the one thing you typed.
 *
 * Setting a video track's language used to mean running the whole repair for
 * that file with the edit folded into it: a rewrap, a track reorder and a
 * subtitle conversion dragged along behind three letters, and 60 GB copied to
 * write them. It was also the wrong way round. A language tag is often the
 * fact the rest of the rules are decided *from* — which audio track should
 * play, and therefore which should be first — so the rules were being asked
 * their opinion before they had been told the thing that changes it.
 *
 * So the edit can go in on its own, and the file is read again afterwards.
 * These tests are mostly about what such a plan must *not* contain.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { analyzeEditOnly, writeCost } from '@shared/plex/edit-only.js'
import { inPlaceVerdict } from '@shared/plex/inplace.js'
import { buildRepairCommand } from '@shared/plex/command.js'
import type { AppSettings, MediaFile, MetadataEdit } from '@shared/types.js'
import { audio, mainAudio, mkv, mp4, subtitle, video } from './fixtures.js'

/** A Japanese film labelled as English, with the English dub first. */
const MISLABELLED = (): MediaFile =>
  mp4([
    video({ language: 'eng' }),
    mainAudio({ index: 1, language: 'eng' }),
    audio({ index: 2, language: 'jpn', codec: 'ac3', channels: 6 }),
    subtitle({ index: 3, language: 'eng', codec: 'mov_text' })
  ])

const SAY_JAPANESE: MetadataEdit = { tracks: { 0: { language: 'jpn' } } }

describe('a plan built from the edit alone', () => {
  it('holds the edit and nothing else', () => {
    const file = MISLABELLED()
    const whole = analyzeFile(file, DEFAULT_SETTINGS, SAY_JAPANESE)
    const alone = analyzeEditOnly(file, DEFAULT_SETTINGS, SAY_JAPANESE)

    // The ordinary repair takes the new language at its word and acts on it:
    // the Japanese track should play, and should be first.
    expect(whole.plan.firstTracks?.audioStreamIndex).toBe(2)
    expect(whole.plan.trackChanges.length).toBeGreaterThan(1)

    // The edit on its own does one thing.
    expect(alone.plan.trackChanges).toEqual([
      { streamIndex: 0, kind: 'video', setLanguage: 'jpn', reason: 'Set by hand' }
    ])
    expect(alone.plan.firstTracks).toBeUndefined()
    expect(alone.plan.videoTranscode).toBeUndefined()
    expect(alone.plan.addCompatibilityAudio).toBeUndefined()
    expect(alone.plan.resyncSubtitles).toEqual([])
  })

  it('reports nothing, because it looked for nothing', () => {
    const alone = analyzeEditOnly(MISLABELLED(), DEFAULT_SETTINGS, SAY_JAPANESE)
    expect(alone.findings).toEqual([])
    expect(alone.plan.unresolved).toEqual([])
  })

  it('leaves the container where it is, whatever the target container says', () => {
    const file = mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })])
    const alone = analyzeEditOnly(file, DEFAULT_SETTINGS, SAY_JAPANESE)
    // The setting says MP4 and the ordinary repair would rewrap. This is a
    // note written into a file, not a decision about what the file should be.
    expect(DEFAULT_SETTINGS.targetContainer).toBe('mp4')
    expect(alone.plan.targetContainer).toBe('mkv')
  })

  it('leaves the MP4 index where it is', () => {
    const file = mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { faststart: false })
    // Moving it to the front rewrites every byte, which is not what "save
    // this one change" means.
    expect(analyzeEditOnly(file, DEFAULT_SETTINGS, SAY_JAPANESE).plan.faststart).toBe(false)
  })

  it('asks for nothing when what you typed is what the file already says', () => {
    const file = MISLABELLED()
    const alone = analyzeEditOnly(file, DEFAULT_SETTINGS, { tracks: { 0: { language: 'eng' } } })
    expect(alone.plan.strategy).toBe('none')
    expect(alone.plan.actions).toEqual([])
  })

  it('writes only the file tags that differ', () => {
    const file = mp4([video({ language: 'eng' }), mainAudio({ index: 1 })], { tags: { title: 'Dune' } })
    const alone = analyzeEditOnly(file, DEFAULT_SETTINGS, { tags: { title: 'Dune', date: '2021' } })
    expect(alone.plan.metadataTags).toEqual({ date: '2021' })
  })

  it('still produces a working command when the file has to be copied', () => {
    const file = mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })])
    const alone = analyzeEditOnly(file, DEFAULT_SETTINGS, { tracks: { 0: { title: 'Main feature' } } })
    const { args } = buildRepairCommand({ result: alone, settings: DEFAULT_SETTINGS, outputPath: '/out/x.mkv' })
    expect(args).toContain('matroska')
    expect(args.join(' ')).toContain('-metadata:s:v:0 title=Main feature')
    // Every stream copied, in the order it was in.
    expect(args.filter((_arg, at) => args[at - 1] === '-map')).toEqual(['0:0', '0:1'])
  })
})

describe('what it will cost, said before it is run', () => {
  const inPlace: AppSettings = { ...DEFAULT_SETTINGS, outputPlacement: 'in-place' }

  it('writes a language straight into an MP4', () => {
    const alone = analyzeEditOnly(MISLABELLED(), inPlace, SAY_JAPANESE)
    expect(inPlaceVerdict(alone).changes?.length).toBe(1)
    expect(writeCost(alone, inPlace)).toBe('Written straight into the file — nothing is copied.')
  })

  it('writes a language straight into a Matroska file too', () => {
    const file = mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })])
    const alone = analyzeEditOnly(file, inPlace, SAY_JAPANESE)
    // The whole point of the Matroska header patch: most of a disc-ripped
    // library is MKV, and until it existed every one of these copied the film.
    expect(writeCost(alone, inPlace)).toBe('Written straight into the file — nothing is copied.')
  })

  it('says a track name costs a copy, and why', () => {
    const alone = analyzeEditOnly(MISLABELLED(), inPlace, { tracks: { 1: { title: 'English dub' } } })
    expect(writeCost(alone, inPlace)).toContain('Copies the file once')
    expect(writeCost(alone, inPlace)).toContain('not a fixed-width field')
  })

  it('says why writing somewhere else is always a copy', () => {
    const elsewhere: AppSettings = { ...DEFAULT_SETTINGS, outputPlacement: 'sibling' }
    expect(writeCost(analyzeEditOnly(MISLABELLED(), elsewhere, SAY_JAPANESE), elsewhere)).toContain(
      'not over the original'
    )
  })

  it('says why a file on another machine is always a copy', () => {
    const remote: AppSettings = { ...inPlace, remoteEnabled: true }
    expect(writeCost(analyzeEditOnly(MISLABELLED(), remote, SAY_JAPANESE), remote)).toContain(
      'on another machine'
    )
  })

  it('bills a re-encode as a re-encode, wherever the file is', () => {
    // The whole repair of a 10-bit H.264 file, which no stream copy fixes.
    const file = mp4([
      video({ language: 'eng', profile: 'high 10', bitDepth: 10, pixFmt: 'yuv420p10le' }),
      mainAudio({ index: 1, language: 'eng' })
    ])
    const whole = analyzeFile(file, inPlace, SAY_JAPANESE)
    expect(whole.plan.strategy).toBe('transcode-video')
    expect(writeCost(whole, inPlace)).toBe(whole.plan.costNote)
  })

  it('says a whole repair that is only a header edit is one', () => {
    // Both panes of the metadata screen ask this, so a repair that happens to
    // be nothing but flags must not be billed as a copy in one and not the
    // other.
    const file = mp4([
      video({ language: 'jpn' }),
      mainAudio({ index: 1, language: 'jpn' }),
      audio({ index: 2, language: 'jpn' })
    ])
    const whole = analyzeFile(file, inPlace, { tracks: { 1: { language: 'jpn' } } })
    expect(whole.plan.strategy).toBe('remux')
    expect(writeCost(whole, inPlace)).toBe('Written straight into the file — nothing is copied.')
  })

  it('has nothing to say when there is nothing to write', () => {
    const alone = analyzeEditOnly(MISLABELLED(), inPlace, { tracks: { 0: { language: 'eng' } } })
    expect(writeCost(alone, inPlace)).toBe('Nothing to write.')
  })
})

/**
 * What was asked for, as against what there turned out to be to do.
 *
 * A plan built from an instruction can come out empty because the file
 * already says what was asked — which is a different event from a file having
 * nothing wrong with it, and the only one of the two that explains "I set it
 * and nothing happened". The row the edit was typed against is as old as the
 * last scan; the job re-reads the file.
 */
describe('what the edit asked for', () => {
  const inPlace: AppSettings = { ...DEFAULT_SETTINGS, outputPlacement: 'in-place' }

  it('records a language even when the file already says it', () => {
    const file = mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })])
    const alone = analyzeEditOnly(file, inPlace, { tracks: { 0: { language: 'eng' } } })
    expect(alone.plan.strategy).toBe('none')
    expect(alone.plan.askedFor).toEqual(['track 0 (video) to be English'])
  })

  it('records it in the language\'s own name, not its code', () => {
    const file = mp4([video({ language: 'eng' }), mainAudio({ index: 1 })])
    const alone = analyzeEditOnly(file, inPlace, { tracks: { 0: { language: 'fra' } } })
    expect(alone.plan.askedFor).toEqual(['track 0 (video) to be French'])
  })

  it('records every kind of thing an edit can ask for', () => {
    const file = mp4([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, language: 'eng' })
    ])
    const alone = analyzeEditOnly(file, inPlace, {
      tags: { title: 'Dune' },
      tracks: {
        1: { default: true, title: 'Commentary' },
        2: { forced: false }
      }
    })
    expect(alone.plan.askedFor).toEqual([
      'track 1 (audio) to be named “Commentary”',
      'track 1 (audio) to play by default',
      'track 2 (subtitle) not to be forced',
      'Title to be “Dune”'
    ])
  })

  it('says a track is to be taken out, and nothing else about it', () => {
    const file = mp4([video({ language: 'eng' }), mainAudio({ index: 1 }), subtitle({ index: 2 })])
    const alone = analyzeEditOnly(file, inPlace, { tracks: { 2: { remove: true, language: 'spa' } } })
    expect(alone.plan.askedFor).toEqual(['track 2 (subtitle) to be taken out of the file'])
  })

  it('ignores a track the file does not have', () => {
    const file = mp4([video({ language: 'eng' }), mainAudio({ index: 1 })])
    const alone = analyzeEditOnly(file, inPlace, { tracks: { 9: { language: 'spa' } } })
    expect(alone.plan.askedFor).toEqual([])
  })

  /* It is filled in whether or not there is work, so nothing has to guess. */
  it('records it just the same when there is something to write', () => {
    const file = mp4([video({ language: 'eng' }), mainAudio({ index: 1 })])
    const alone = analyzeEditOnly(file, inPlace, { tracks: { 0: { language: 'jpn' } } })
    expect(alone.plan.strategy).toBe('remux')
    expect(alone.plan.askedFor).toEqual(['track 0 (video) to be Japanese'])
  })
})
