/**
 * Taking a track out of a file.
 *
 * The one edit on the metadata screen that is not a note written into a
 * header. A language tag is a fixed-width field and can be set where the file
 * lies; a track is every byte of itself, so removing one means writing the
 * file again without it. These tests are about that difference, and about the
 * two tracks a file cannot be left without.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { analyzeEditOnly, writeCost } from '@shared/plex/edit-only.js'
import { inPlaceVerdict } from '@shared/plex/inplace.js'
import { buildRepairCommand } from '@shared/plex/command.js'
import { changesAnything, isEmptyEdit, whyKeepTrack, type MetadataEdit } from '@shared/plex/metadata.js'
import { audio, coverArt, flags, mainAudio, mp4, subtitle, video } from './fixtures.js'

/** A film with room to lose something: two audio tracks, two subtitles, a poster. */
const film = mp4(
  [
    video({ index: 0, language: 'eng' }),
    mainAudio({ index: 1, codec: 'aac', language: 'eng' }),
    audio({ index: 2, codec: 'ac3', language: 'rus' }),
    subtitle({ index: 3, codec: 'mov_text', language: 'eng', disposition: flags({ default: true }) }),
    subtitle({ index: 4, codec: 'mov_text', language: 'rus' }),
    coverArt({ index: 5 })
  ],
  { faststart: true }
)

const remove = (...indexes: number[]): MetadataEdit => ({
  tracks: Object.fromEntries(indexes.map((index) => [index, { remove: true }]))
})

describe('which tracks may be taken out', () => {
  it('lets a subtitle go, and the poster with it', () => {
    expect(whyKeepTrack(film, undefined, 3)).toBeUndefined()
    expect(whyKeepTrack(film, undefined, 4)).toBeUndefined()
    // Cover art is a video stream by the container's reckoning, and nobody's
    // idea of the picture.
    expect(whyKeepTrack(film, undefined, 5)).toBeUndefined()
  })

  it('keeps the only video track', () => {
    expect(whyKeepTrack(film, undefined, 0)).toMatch(/only video track/)
  })

  it('lets one of two audio tracks go, and then holds the last one', () => {
    expect(whyKeepTrack(film, undefined, 1)).toBeUndefined()
    // With track 2 already struck out in the same edit, track 1 is the last
    // one left — which is the case that let a file lose all of its sound one
    // click at a time.
    expect(whyKeepTrack(film, remove(2), 1)).toMatch(/only audio track/)
  })

  it('says nothing about a track the file does not have', () => {
    expect(whyKeepTrack(film, undefined, 99)).toBeUndefined()
  })
})

describe('a removal as an edit', () => {
  it('is something, where an empty edit is nothing', () => {
    expect(isEmptyEdit(remove(4))).toBe(false)
    expect(isEmptyEdit({ tracks: { 4: {} } })).toBe(true)
  })

  it('always changes the file, since the track is in it', () => {
    expect(changesAnything(remove(4), film)).toBe(true)
  })
})

describe('saving a removal on its own', () => {
  const plan = analyzeEditOnly(film, DEFAULT_SETTINGS, remove(4)).plan

  it('drops the track and asks for nothing else', () => {
    expect(plan.trackChanges).toEqual([
      { streamIndex: 4, kind: 'subtitle', reason: 'Removed by hand', drop: true }
    ])
    expect(plan.strategy).toBe('remux')
  })

  it('does not pretend a track can be removed where the file lies', () => {
    const result = analyzeEditOnly(film, DEFAULT_SETTINGS, remove(4))
    expect(inPlaceVerdict(result).refusal).toBe('drops-a-track')
    expect(writeCost(result, DEFAULT_SETTINGS)).toMatch(/Copies the file once/)
    expect(plan.costNote).toMatch(/written again without the tracks you removed/)
  })

  it('says how many are going', () => {
    const many = analyzeEditOnly(film, DEFAULT_SETTINGS, remove(2, 4))
    expect(many.plan.actions[0].label).toMatch(/remove 2 tracks/)
  })

  /// A track that is not going to be there cannot also be renamed.
  it('writes nothing else about a track it is removing', () => {
    const both: MetadataEdit = { tracks: { 4: { remove: true, title: 'Russian' } } }
    const changes = analyzeEditOnly(film, DEFAULT_SETTINGS, both).plan.trackChanges
    expect(changes).toHaveLength(1)
    expect(changes[0].drop).toBe(true)
    expect(changes[0].setTitle).toBeUndefined()
  })
})

describe('a removal as part of a repair', () => {
  it('reaches the plan through the ordinary analysis', () => {
    const result = analyzeFile(film, DEFAULT_SETTINGS, remove(4))
    const dropped = result.plan.trackChanges.filter((change) => change.drop)
    expect(dropped.map((change) => change.streamIndex)).toContain(4)
    expect(result.plan.strategy).toBe('remux')
  })

  it('leaves the track out of what ffmpeg is told to write', () => {
    const result = analyzeFile(film, DEFAULT_SETTINGS, remove(4))
    const { args } = buildRepairCommand({ result, settings: DEFAULT_SETTINGS, outputPath: '/out/film.mp4' })
    const mapped = args.filter((_, at) => args[at - 1] === '-map')
    expect(mapped).not.toContain('0:4')
    expect(mapped).toContain('0:3')
  })
})
