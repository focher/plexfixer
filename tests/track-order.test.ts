/**
 * Which track is written first.
 *
 * The complaint this answers: an audio track is flagged as the default, and
 * the client plays a different one anyway. Plenty of Plex clients never read
 * the flag — they play whichever audio track comes first in the file — so a
 * file with its flags set perfectly still opens on the commentary, or in
 * Hungarian, on half the devices in a house.
 *
 * So the flag is written *and* the track is moved to the front. The flag is
 * for the clients that read it; the order is for the ones that do not.
 *
 * The other half of what is tested here is restraint. Moving a track means
 * rewriting the whole file, which for a library of 60 GB films is hours of
 * disk for a header's worth of difference — so a file that already plays
 * correctly whichever track a client picks must come back untouched.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { buildRepairCommand } from '@shared/plex/command.js'
import { inPlaceVerdict } from '@shared/plex/inplace.js'
import { isIndexMoveOnly } from '@shared/plex/faststart.js'
import { flagsOf } from '@shared/plex/facets.js'
import { DEFAULT_CATALOG } from '@shared/plex/catalog/resolve.js'
import type { AnalysisResult, AppSettings, FindingCode } from '@shared/types.js'
import { audio, flags, mainAudio, mkv, mp4, subtitle, video } from './fixtures.js'

/** Staying in Matroska keeps a container change out of every assertion. */
const KEEP_MKV: AppSettings = { ...DEFAULT_SETTINGS, targetContainer: 'mkv' }

const has = (result: AnalysisResult, code: FindingCode): boolean =>
  result.findings.some((finding) => finding.code === code)

/** The `-map` arguments in order, which is the output's track order. */
function mapOrder(result: AnalysisResult, settings: AppSettings = KEEP_MKV): string[] {
  const { args } = buildRepairCommand({ result, settings, outputPath: '/out/x.mkv' })
  return args.filter((_arg, at) => args[at - 1] === '-map')
}

describe('the audio track that plays is the one written first', () => {
  it('moves the track in the film’s language to the front', () => {
    const result = analyzeFile(
      mkv([
        video({ language: 'jpn' }),
        mainAudio({ index: 1, language: 'eng' }),
        audio({ index: 2, language: 'jpn', codec: 'ac3', channels: 6 })
      ]),
      KEEP_MKV
    )

    expect(has(result, 'audio-order-first-wrong')).toBe(true)
    expect(result.plan.firstTracks?.audioStreamIndex).toBe(2)
    // The Japanese track leads; the English one keeps its place behind it.
    expect(mapOrder(result)).toEqual(['0:0', '0:2', '0:1'])
  })

  it('says so in the plan, as part of the one remux line', () => {
    const result = analyzeFile(
      mkv([
        video({ language: 'jpn' }),
        mainAudio({ index: 1, language: 'eng' }),
        audio({ index: 2, language: 'jpn' })
      ]),
      KEEP_MKV
    )
    const remux = result.plan.actions.find((action) => action.label.startsWith('Remux:'))
    expect(remux?.label).toContain('put the Japanese audio track first')
  })

  it('moves a commentary track out of the way even when the language matches', () => {
    const result = analyzeFile(
      mkv([
        video({ language: 'eng' }),
        audio({ index: 1, language: 'eng', title: 'Director’s Commentary' }),
        mainAudio({ index: 2, language: 'eng', codec: 'ac3', channels: 6 })
      ]),
      KEEP_MKV
    )

    expect(has(result, 'audio-order-first-wrong')).toBe(true)
    expect(result.plan.firstTracks?.audioStreamIndex).toBe(2)
    expect(mapOrder(result)).toEqual(['0:0', '0:2', '0:1'])
  })

  it('leaves two tracks of the same language alone, whichever is the better one', () => {
    /*
     * Both English, neither a commentary: a client that plays the first track
     * it finds gets the film in English either way. The default flag still
     * moves to the better track — that costs nothing — but the file is not
     * rewritten for the sake of an order that was never wrong.
     */
    const result = analyzeFile(
      mkv([
        video({ language: 'eng' }),
        audio({ index: 1, language: 'eng', codec: 'dts', profile: 'DTS-HD MA', channels: 8 }),
        audio({ index: 2, language: 'eng', codec: 'aac' })
      ]),
      KEEP_MKV
    )

    expect(result.plan.firstTracks).toBeUndefined()
    expect(has(result, 'audio-order-first-wrong')).toBe(false)
    expect(mapOrder(result)).toEqual(['0:0', '0:1', '0:2'])
  })

  it('does nothing when the right track is already first', () => {
    const result = analyzeFile(
      mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' }), audio({ index: 2, language: 'fre' })]),
      KEEP_MKV
    )
    expect(result.plan.firstTracks).toBeUndefined()
  })

  it('does nothing to a file with one audio track', () => {
    const result = analyzeFile(mkv([video({ language: 'jpn' }), mainAudio({ index: 1, language: 'eng' })]), KEEP_MKV)
    expect(result.plan.firstTracks).toBeUndefined()
  })
})

describe('what language the film is in', () => {
  it('takes the video track’s own tag over anything the audio says', () => {
    const result = analyzeFile(
      mkv([
        video({ language: 'fre' }),
        mainAudio({ index: 1, language: 'eng' }),
        audio({ index: 2, language: 'eng' }),
        audio({ index: 3, language: 'fre' })
      ]),
      KEEP_MKV
    )
    // Two English tracks to one French, and French still wins: the video says so.
    expect(result.plan.firstTracks?.audioStreamIndex).toBe(3)
  })

  it('gives an untagged video track a language, and orders the audio by it', () => {
    const result = analyzeFile(
      mkv([
        video({ language: 'und' }),
        mainAudio({ index: 1, language: 'fre' }),
        audio({ index: 2, language: 'jpn' }),
        audio({ index: 3, language: 'jpn' })
      ]),
      KEEP_MKV
    )

    // Nothing in the file says what it is, so the audio does: Japanese, by
    // weight of numbers — and the video track is tagged with it, so the file
    // states what it is rather than leaving the next reader to work it out.
    expect(result.primaryLanguage).toBe('jpn')
    const videoTag = result.plan.trackChanges.find((change) => change.streamIndex === 0)
    expect(videoTag?.setLanguage).toBe('jpn')
    expect(result.plan.firstTracks?.audioStreamIndex).toBe(2)
  })

  it('asks for a language by hand when there is nothing to work one out from', () => {
    const nothingAssumed: AppSettings = { ...KEEP_MKV, assumeUndefinedIs: 'und' }
    const result = analyzeFile(
      mkv([video({ language: 'und' }), mainAudio({ index: 1, language: 'und' }), audio({ index: 2, language: 'und' })]),
      nothingAssumed
    )

    const finding = result.findings.find((one) => one.code === 'video-language-missing')
    expect(finding?.remedy).toBe('manual')
    // It names the screen that can answer it, rather than reporting a dead end.
    expect(finding?.detail).toContain('Edit metadata')
    expect(result.plan.firstTracks).toBeUndefined()
  })

  it('follows the language you set on the video track by hand', () => {
    const file = mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      audio({ index: 2, language: 'jpn' })
    ])
    const result = analyzeFile(file, KEEP_MKV, { tracks: { 0: { language: 'jpn' } } })

    // The file says English and a person says Japanese; the person wins, and
    // the Japanese audio goes to the front.
    expect(result.plan.firstTracks?.audioStreamIndex).toBe(2)
  })
})

describe('the subtitle track that comes up is the one written first', () => {
  it('moves a track in the preferred language ahead of a foreign one', () => {
    const result = analyzeFile(
      mkv([
        video({ language: 'eng' }),
        mainAudio({ index: 1, language: 'eng' }),
        subtitle({ index: 2, language: 'fre' }),
        subtitle({ index: 3, language: 'eng' })
      ]),
      KEEP_MKV
    )

    expect(has(result, 'subtitle-order-first-wrong')).toBe(true)
    expect(result.plan.firstTracks?.subtitleStreamIndex).toBe(3)
    expect(mapOrder(result)).toEqual(['0:0', '0:1', '0:3', '0:2'])
  })

  it('moves an image track off the front when a text one says the same thing', () => {
    /*
     * The expensive one. A client that turns on the first subtitle track it
     * finds and gets a picture of the words makes Plex burn them into the
     * video — a full re-encode, for every viewer, of a file that would
     * otherwise have direct played.
     */
    const result = analyzeFile(
      mkv([
        video({ language: 'eng' }),
        mainAudio({ index: 1, language: 'eng' }),
        subtitle({ index: 2, language: 'eng', codec: 'hdmv_pgs_subtitle', isImageBased: true }),
        subtitle({ index: 3, language: 'eng' })
      ]),
      KEEP_MKV
    )

    expect(result.plan.firstTracks?.subtitleStreamIndex).toBe(3)
    expect(mapOrder(result)).toEqual(['0:0', '0:1', '0:3', '0:2'])
  })

  it('leaves two readable tracks of the same language in the order they are', () => {
    const result = analyzeFile(
      mkv([
        video({ language: 'eng' }),
        mainAudio({ index: 1, language: 'eng' }),
        subtitle({ index: 2, language: 'eng', title: 'SDH', disposition: flags({ hearingImpaired: true }) }),
        subtitle({ index: 3, language: 'eng' })
      ]),
      KEEP_MKV
    )
    expect(result.plan.firstTracks?.subtitleStreamIndex).toBeUndefined()
  })

  it('puts the track that comes up on its own first, when one does', () => {
    const result = analyzeFile(
      mkv([
        video({ language: 'jpn' }),
        mainAudio({ index: 1, language: 'jpn' }),
        subtitle({ index: 2, language: 'jpn' }),
        subtitle({ index: 3, language: 'eng' })
      ]),
      KEEP_MKV
    )

    // Japanese audio and English subtitles asked for: the English track is the
    // one that comes up on its own, so it is also the one written first.
    const flagged = result.plan.trackChanges.find((change) => change.setDefault === true && change.kind === 'subtitle')
    expect(flagged?.streamIndex).toBe(3)
    expect(result.plan.firstTracks?.subtitleStreamIndex).toBe(3)
  })
})

describe('what moving a track costs', () => {
  const commentaryFirst = (overrides: Parameters<typeof mp4>[1] = {}) =>
    mp4(
      [
        video({ language: 'eng' }),
        audio({ index: 1, language: 'eng', title: 'Commentary' }),
        mainAudio({ index: 2, language: 'eng' })
      ],
      overrides
    )

  it('refuses the in-place header edit, and says why in English', () => {
    const result = analyzeFile(commentaryFirst(), DEFAULT_SETTINGS)
    expect(result.plan.firstTracks?.audioStreamIndex).toBe(2)

    const verdict = inPlaceVerdict(result)
    expect(verdict.changes).toBeUndefined()
    expect(verdict.refusal).toBe('reorders-tracks')
  })

  it('rules out the quick index move as well', () => {
    const result = analyzeFile(commentaryFirst({ faststart: false }), DEFAULT_SETTINGS)
    // qt-faststart shifts the index and patches offsets; it cannot move a track.
    expect(isIndexMoveOnly(result)).toBe(false)
  })

  it('shows up as its own filter, so a library can be looked at before it is run', () => {
    const result = analyzeFile(commentaryFirst(), DEFAULT_SETTINGS)
    expect(flagsOf(result)).toContain('audio-order-first-wrong')
    expect(DEFAULT_CATALOG.flags['audio-order-first-wrong']?.chip).toBe(true)
  })
})

describe('switching the repair off', () => {
  const file = () =>
    mkv([
      video({ language: 'jpn' }),
      mainAudio({ index: 1, language: 'eng' }),
      audio({ index: 2, language: 'jpn' })
    ])

  it('still reports the order, and moves nothing', () => {
    const settings: AppSettings = { ...KEEP_MKV, disabledModules: ['repair.order-tracks'] }
    const result = analyzeFile(file(), settings)

    expect(has(result, 'audio-order-first-wrong')).toBe(true)
    expect(result.plan.firstTracks).toBeUndefined()
    expect(mapOrder(result, settings)).toEqual(['0:0', '0:1', '0:2'])
  })

  it('says nothing at all with the check switched off', () => {
    const settings: AppSettings = { ...KEEP_MKV, disabledModules: ['check.track-order'] }
    const result = analyzeFile(file(), settings)

    expect(has(result, 'audio-order-first-wrong')).toBe(false)
    expect(result.plan.firstTracks).toBeUndefined()
  })
})
