/**
 * Changing one thing about many files at once.
 *
 * The instruction is the same for every file; what differs is which files
 * disagree with it. Everything here is about that line: a file that already
 * says what was asked must not be queued, a poster must not be tagged as if
 * it were the picture, and the two spellings of French must not be mistaken
 * for a difference worth rewriting a library over.
 */

import { describe, expect, it } from 'vitest'
import {
  BULK_EDITS,
  bulkRows,
  changesFor,
  editFrom,
  isReady,
  rowsToWrite,
  type BulkEdit
} from '@shared/plex/bulk-tracks.js'
import { coverArt, mainAudio, mkv, mp4, subtitle, video } from './fixtures.js'

const toEnglish: BulkEdit[] = [{ id: 'video-language', value: 'eng' }]

describe('what a bulk change asks of one file', () => {
  it('names the video track when the file disagrees', () => {
    const file = mkv([video({ language: 'jpn' }), mainAudio({ index: 1, language: 'jpn' })])
    expect(changesFor(toEnglish, file)).toEqual([
      { streamIndex: 0, kind: 'video', from: 'jpn', to: 'eng' }
    ])
  })

  it('asks nothing of a file that already says it', () => {
    const file = mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'jpn' })])
    expect(changesFor(toEnglish, file)).toEqual([])
    expect(editFrom(changesFor(toEnglish, file))).toBeUndefined()
  })

  it('leaves the audio and the subtitles alone', () => {
    const file = mkv([
      video({ language: 'und' }),
      mainAudio({ index: 1, language: 'jpn' }),
      subtitle({ index: 2, language: 'spa' })
    ])
    expect(changesFor(toEnglish, file).map((change) => change.streamIndex)).toEqual([0])
  })

  it('leaves the embedded poster alone, which the container calls video', () => {
    const file = mp4([
      video({ language: 'und' }),
      mainAudio({ index: 1, language: 'eng' }),
      coverArt({ index: 2, language: 'und' })
    ])
    const changes = changesFor(toEnglish, file)
    expect(changes.map((change) => change.streamIndex)).toEqual([0])
  })

  it('writes every video track when a file has more than one picture', () => {
    const file = mkv([
      video({ index: 0, language: 'und' }),
      video({ index: 1, language: 'und' }),
      mainAudio({ index: 2, language: 'eng' })
    ])
    expect(changesFor(toEnglish, file).map((change) => change.streamIndex)).toEqual([0, 1])
  })

  /*
   * "fra" and "fre" are the same language written two ways — MP4 stores one
   * and Matroska the other. Reading them as different is how a library of
   * French films comes to be rewritten to change nothing.
   */
  it('does not mistake the two spellings of a language for a change', () => {
    const file = mp4([video({ language: 'fre' }), mainAudio({ index: 1, language: 'fre' })])
    expect(changesFor([{ id: 'video-language', value: 'fra' }], file)).toEqual([])
  })

  /*
   * Read from both ends. A probe normalises what it reads, so a track here
   * says "fre" — but a row restored from an older database, or a file read by
   * anything that did not, can hold the terminology code, and a selection
   * rewritten because of a spelling is a library rewritten for nothing.
   */
  it('does not mistake them when it is the file that holds the other spelling', () => {
    const file = mp4([video({ language: 'fra' }), mainAudio({ index: 1, language: 'fra' })])
    expect(changesFor([{ id: 'video-language', value: 'fre' }], file)).toEqual([])
    expect(changesFor([{ id: 'video-language', value: 'fra' }], file)).toEqual([])
  })

  it('stores the normalised code, so what is written is canonical', () => {
    const file = mkv([video({ language: 'eng' }), mainAudio({ index: 1 })])
    const changes = changesFor([{ id: 'video-language', value: 'fra' }], file)
    expect(changes).toEqual([{ streamIndex: 0, kind: 'video', from: 'eng', to: 'fre' }])
    expect(editFrom(changes)).toEqual({ tracks: { 0: { language: 'fre' } } })
  })

  /* Saying "this track's language is not known" is a thing somebody may mean. */
  it('will set a track back to undefined', () => {
    const file = mkv([video({ language: 'eng' }), mainAudio({ index: 1 })])
    expect(changesFor([{ id: 'video-language', value: 'und' }], file)).toEqual([
      { streamIndex: 0, kind: 'video', from: 'eng', to: 'und' }
    ])
  })
})

describe('the selection, and what is written of it', () => {
  const needsIt = mkv([video({ language: 'jpn' }), mainAudio({ index: 1 })], { path: '/m/a.mkv', fileName: 'a.mkv' })
  const hasIt = mkv([video({ language: 'eng' }), mainAudio({ index: 1 })], { path: '/m/b.mkv', fileName: 'b.mkv' })

  it('keeps every file in the list, so both numbers can be seen', () => {
    const rows = bulkRows(toEnglish, [needsIt, hasIt])
    expect(rows).toHaveLength(2)
    expect(rows[1].changes).toEqual([])
  })

  /*
   * A file that needs nothing is not queued. Four hundred jobs that all say
   * "nothing to change" is not a report of what happened, it is a wall in
   * front of the twelve that did.
   */
  it('queues only the files that disagree', () => {
    const writing = rowsToWrite(bulkRows(toEnglish, [needsIt, hasIt]))
    expect(writing.map((row) => row.path)).toEqual(['/m/a.mkv'])
    expect(writing[0].edit).toEqual({ tracks: { 0: { language: 'eng' } } })
  })

  it('queues nothing when the whole selection already says it', () => {
    expect(rowsToWrite(bulkRows(toEnglish, [hasIt]))).toEqual([])
  })
})

describe('whether there is an instruction at all', () => {
  it('is not ready with nothing switched on', () => {
    expect(isReady([])).toBe(false)
  })

  it('is not ready with a change switched on and no value', () => {
    expect(isReady([{ id: 'video-language', value: '  ' }])).toBe(false)
  })

  it('is ready once a value is chosen', () => {
    expect(isReady(toEnglish)).toBe(true)
  })
})

describe('the list of changes on offer', () => {
  /* Every entry needs a control the dialog knows how to draw. */
  it('offers only inputs the dialog can render', () => {
    for (const kind of BULK_EDITS) expect(kind.input).toBe('language')
  })

  it('gives every change a distinct id', () => {
    expect(new Set(BULK_EDITS.map((kind) => kind.id)).size).toBe(BULK_EDITS.length)
  })
})
