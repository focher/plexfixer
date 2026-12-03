/**
 * Writing tags without rewriting the file.
 *
 * The mapping between Video File Fixer's tag names and mp4tags' flags is the whole of
 * this module, and a wrong pairing fails in the worst way available: the edit
 * succeeds, the tool reports nothing amiss, and the value lands in a field
 * nothing reads — so the next scan shows the old value and the edit looks like
 * it was ignored.
 *
 * Every pairing here was checked against the real binary, writing the tag and
 * reading it back with ffprobe. These tests hold that evidence in place.
 */

import { describe, expect, it } from 'vitest'
import {
  MP4_TAG_FLAGS,
  buildMp4TagsCommand,
  canWriteWithMp4Tags,
  isMp4Container,
  isTagEditOnly
} from '@shared/plex/mp4-tags.js'
import { EDITABLE_TAGS } from '@shared/plex/metadata.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { DEFAULT_SETTINGS } from '../src/shared/defaults.js'
import { audio, mainAudio, mp4, video } from './fixtures.js'

describe('the mapping to mp4tags', () => {
  it('covers every tag the editor can change', () => {
    // If a tag is added to the editor and not here, `canWriteWithMp4Tags`
    // refuses the whole edit and it silently falls back to a full remux —
    // a performance cliff nobody would think to look for.
    for (const { key } of EDITABLE_TAGS) {
      expect(MP4_TAG_FLAGS[key], `${key} has no mp4tags flag`).toBeDefined()
    }
  })

  it('writes the title as -song, which is the field players show', () => {
    // mp4tags has no -title. The name a player puts on a single item is the
    // song name, whatever kind of file it is.
    expect(MP4_TAG_FLAGS.title).toBe('-song')
  })

  /*
   * Two atoms, and the fast path has to be able to write both.
   *
   * `-episodeid` writes `tven`, the free-form episode ID, and `-episode`
   * writes `tves`, the number. This app writes the number to both, so a flag
   * missing here would send any edit naming an episode down the full-rewrite
   * path — six gigabytes copied to set one atom.
   */
  it('can write both episode atoms, which are different atoms', () => {
    expect(MP4_TAG_FLAGS.episode_id).toBe('-episodeid')
    expect(MP4_TAG_FLAGS.episode_sort).toBe('-episode')
  })

  it('can write everything an edit naming an episode produces', () => {
    expect(canWriteWithMp4Tags({ show: 'Barry', season_number: '1', episode_id: '8', episode_sort: '8' })).toBe(true)
  })
})

describe('the command', () => {
  it('puts the file last and pairs each flag with its value', () => {
    expect(buildMp4TagsCommand('/films/Heat.mp4', { title: 'Heat', genre: 'Crime' })).toEqual([
      '-song',
      'Heat',
      '-genre',
      'Crime',
      '/films/Heat.mp4'
    ])
  })

  it('is the same command for the same edit, whatever order the keys arrive in', () => {
    // Worth putting in a log and in a test, which it would not be if it
    // depended on object iteration order.
    const one = buildMp4TagsCommand('/x.mp4', { show: 'The Expanse', title: 'Paradigm Shift' })
    const other = buildMp4TagsCommand('/x.mp4', { title: 'Paradigm Shift', show: 'The Expanse' })
    expect(one).toEqual(other)
  })

  it('keeps an empty value, because clearing a tag is an edit too', () => {
    expect(buildMp4TagsCommand('/x.mp4', { comment: '' })).toEqual(['-comment', '', '/x.mp4'])
  })

  it('has nothing to run when there is nothing to write', () => {
    expect(buildMp4TagsCommand('/x.mp4', {})).toEqual([])
  })

  it('never reaches the shell, so a title with quotes is just a title', () => {
    // Arguments go to the process as a list. A film called `12 "Angry" Men;
    // rm -rf /` is a film, not a command.
    const args = buildMp4TagsCommand('/x.mp4', { title: '12 "Angry" Men; rm -rf /' })
    expect(args).toContain('12 "Angry" Men; rm -rf /')
  })
})

describe('when it can be used at all', () => {
  it('takes MP4 and its relatives, and not Matroska', () => {
    expect(isMp4Container('mp4')).toBe(true)
    expect(isMp4Container('.M4V')).toBe(true)
    expect(isMp4Container('m4a')).toBe(true)
    // mp4v2 would refuse this, but as a failed repair rather than a decision.
    expect(isMp4Container('mkv')).toBe(false)
  })

  it('refuses an edit holding a tag it cannot write', () => {
    expect(canWriteWithMp4Tags({ title: 'Heat' })).toBe(true)
    expect(canWriteWithMp4Tags({ title: 'Heat', sort_name: 'Heat' })).toBe(false)
    expect(canWriteWithMp4Tags({})).toBe(false)
  })
})

describe('when writing the tags is the whole repair', () => {
  const title = { tags: { title: 'Casino Royale' } }

  it('takes a file that needs nothing else', () => {
    const result = analyzeFile(
      mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })]),
      DEFAULT_SETTINGS,
      title
    )
    expect(result.plan.metadataTags?.title).toBe('Casino Royale')
    expect(isTagEditOnly(result)).toBe(true)
  })

  it('refuses a plan that also moves a track to the front', () => {
    /*
     * The quiet way to lose a repair. The tag edit writes a few bytes into the
     * header and leaves the file where it lies — it cannot move a track, and
     * it reports success, so the reorder would simply never happen and the
     * next scan would ask for it again.
     */
    const result = analyzeFile(
      mp4([
        video({ language: 'eng' }),
        audio({ index: 1, language: 'eng', title: 'Commentary' }),
        mainAudio({ index: 2, language: 'eng' })
      ]),
      DEFAULT_SETTINGS,
      title
    )
    expect(result.plan.firstTracks?.audioStreamIndex).toBe(2)
    expect(isTagEditOnly(result)).toBe(false)
  })

  it('has nothing to do when the plan writes no tags', () => {
    const result = analyzeFile(mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })]), DEFAULT_SETTINGS)
    expect(isTagEditOnly(result)).toBe(false)
  })
})
