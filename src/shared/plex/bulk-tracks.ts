/**
 * One change, made to many files at once.
 *
 * The metadata screen takes an instruction about one file. This takes the
 * same kind of instruction about a hundred of them — and the difference is
 * not the loop, it is what may safely be said in the plural.
 *
 * "Set the audio track to Japanese" means nothing across a selection: a film
 * has three audio tracks and the one you meant is a different number in every
 * file. "Set the video track's language" does mean something, and it means the
 * same thing everywhere: a film has one picture, it is in one language, and a
 * library ripped by one tool is usually wrong about all of them in the same
 * way. So that is what this offers, and anything added to it later has to
 * clear the same bar — the instruction must be unambiguous without looking at
 * the file first.
 *
 * Nothing here writes. Each file is turned into the same `MetadataEdit` the
 * one-file screen produces, and goes down the same path: previewed as a plan,
 * costed, queued. A file that already says what was asked is left out of the
 * run entirely rather than queued and skipped, because a queue of four hundred
 * "nothing to change" jobs is not a report, it is a wall.
 */

import type { MediaFile, MediaStream, MetadataEdit, TrackEdit } from '../types.js'
import { normalizeLanguage } from '../languages.js'
import { videoStreams } from './tracks.js'

/** Every bulk change this version can make. */
export type BulkEditId = 'video-language'

export interface BulkEditKind {
  id: BulkEditId
  label: string
  /** What it does, in one line, under the control. */
  hint: string
  /**
   * The control it needs.
   *
   * One shape so far. It is a field rather than a `switch` in the dialog so
   * that a second change picking a language costs an entry in this list and
   * nothing else.
   */
  input: 'language'
}

export const BULK_EDITS: readonly BulkEditKind[] = [
  {
    id: 'video-language',
    label: 'Video track language',
    hint:
      'Every video track in the file — the picture, not the embedded poster. ' +
      'A film has one picture and it is in one language, which is why this can be said about many files at once.',
    input: 'language'
  }
]

/** A change somebody has switched on, with the value they chose for it. */
export interface BulkEdit {
  id: BulkEditId
  /** A language code, for every change this version offers. */
  value: string
}

/** One track this run would change, for the list the dialog shows. */
export interface BulkTrackChange {
  streamIndex: number
  kind: MediaStream['kind']
  /** What the file says now, as a code; the dialog names it. */
  from: string
  to: string
}

export interface BulkRow {
  path: string
  fileName: string
  /** Empty when the file already says everything that was asked. */
  changes: BulkTrackChange[]
  /** What to queue, when there is anything to queue. */
  edit?: MetadataEdit
}

/**
 * What one file would be asked to change.
 *
 * A track already carrying the wanted language is not listed, for the same
 * reason the one-file screen does not list it: writing a field to the value it
 * already holds is not a repair, and a plan that claims it is would have the
 * app rewrite a library to change nothing.
 */
export function changesFor(edits: readonly BulkEdit[], file: MediaFile): BulkTrackChange[] {
  const changes: BulkTrackChange[] = []

  for (const edit of edits) {
    const wanted = normalizeLanguage(edit.value)
    switch (edit.id) {
      case 'video-language': {
        // `videoStreams` leaves out cover art, which the container calls a
        // video stream and nobody else does. Tagging a poster with the film's
        // language is noise at best.
        for (const stream of videoStreams(file)) {
          if (normalizeLanguage(stream.language) === wanted) continue
          changes.push({ streamIndex: stream.index, kind: stream.kind, from: stream.language, to: wanted })
        }
        break
      }
    }
  }

  return changes
}

/** The same, as the edit the repair path takes. */
export function editFrom(changes: readonly BulkTrackChange[]): MetadataEdit | undefined {
  if (changes.length === 0) return undefined
  const tracks: Record<number, TrackEdit> = {}
  for (const change of changes) {
    tracks[change.streamIndex] = { ...tracks[change.streamIndex], language: change.to }
  }
  return { tracks }
}

/**
 * Every file in the selection, with what this run would do to it.
 *
 * Files that need nothing are kept in the list rather than filtered out: the
 * useful thing to see before writing to a hundred files is how many of them
 * are about to change, and that number means nothing without the other one.
 */
export function bulkRows(
  edits: readonly BulkEdit[],
  files: readonly MediaFile[]
): BulkRow[] {
  return files.map((file) => {
    const changes = changesFor(edits, file)
    return { path: file.path, fileName: file.fileName, changes, edit: editFrom(changes) }
  })
}

/** The rows that would actually be written, which is what Apply queues. */
export function rowsToWrite(rows: readonly BulkRow[]): (BulkRow & { edit: MetadataEdit })[] {
  return rows.filter((row): row is BulkRow & { edit: MetadataEdit } => row.edit !== undefined)
}

/**
 * Whether this run has been told enough to do anything.
 *
 * A change switched on with no value chosen is not an instruction, and
 * `und` is: "this track's language is not known" is a thing somebody may
 * deliberately want a file to say.
 */
export function isReady(edits: readonly BulkEdit[]): boolean {
  return edits.length > 0 && edits.every((edit) => edit.value.trim() !== '')
}
