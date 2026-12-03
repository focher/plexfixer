/**
 * One arrival, and where it has got to.
 *
 * An intake item is not a job. A job is one run of ffmpeg; an item is a file's
 * whole passage from appearing in a watch folder to sitting in the library
 * under a name somebody can read — several steps, one of which is a job. It
 * outlives that job, and has to, because the interesting failures happen
 * either side of it: a file nothing can identify never reaches a job, and a
 * file that converts perfectly can still be held afterwards.
 *
 * Kept in the window's memory rather than written down. The passage is minutes
 * long and only means anything while the app is open; what *is* remembered is
 * the much smaller fact of which source files have already been dealt with, so
 * that an arrival left in place — which is what happens to every one of them —
 * is not taken again on the next round.
 */

import type { Finding, MediaFile } from '../types.js'
import type { MetadataMatch } from '../metadata/providers/types.js'

export type IntakeStage =
  /** Seen, and not yet known to be finished arriving. */
  | 'waiting'
  /** Working out what film or episode it is. */
  | 'identifying'
  /** A repair job is converting and tagging it in the staging folder. */
  | 'converting'
  /** Reading the converted file back and asking the rules about it. */
  | 'checking'
  /** Moving it into the library. */
  | 'placing'
  /** In the library, under its proper name. */
  | 'done'
  /** Converted, but the rules say no. It is in the hold folder. */
  | 'held'
  /** Something went wrong that is not the file's fault. */
  | 'failed'

export const ACTIVE_STAGES: readonly IntakeStage[] = [
  'waiting',
  'identifying',
  'converting',
  'checking',
  'placing'
]

export function isSettled(stage: IntakeStage): boolean {
  return stage === 'done' || stage === 'held' || stage === 'failed'
}

export interface IntakeNote {
  at: number
  level: 'info' | 'warn' | 'error'
  text: string
}

export interface IntakeItem {
  /** Stable for as long as the app is open; the source path is the identity. */
  id: string
  sourcePath: string
  fileName: string
  /** The folder it was found under. */
  watchRoot: string
  stage: IntakeStage
  /** When it entered this stage, for "waiting 3m". */
  since: number
  /** One line about where it is, shown beside the stage. */
  note: string
  /** What it was decided to be, once something said. */
  match?: MetadataMatch
  /** What the file will be named, once that is worked out. */
  destination?: string
  /** The repair job doing the conversion, while there is one. */
  jobId?: string
  /** Where the converted file is now — staging, hold, or the library. */
  writtenTo?: string
  /** Why it is held, when it is. */
  heldFor?: string[]
  /** What the rules said about the converted file, for the detail pane. */
  findings?: Finding[]
  /** The converted file as it was read back, for the detail pane. */
  converted?: MediaFile
  log: IntakeNote[]
}

/** A short, sortable line for the list. */
export function describeStage(item: IntakeItem): string {
  switch (item.stage) {
    case 'waiting':
      return 'Waiting'
    case 'identifying':
      return 'Identifying'
    case 'converting':
      return 'Converting'
    case 'checking':
      return 'Checking'
    case 'placing':
      return 'Placing'
    case 'done':
      return 'Placed'
    case 'held':
      return 'Held'
    case 'failed':
      return 'Failed'
  }
}

export function noted(item: IntakeItem, level: IntakeNote['level'], text: string): IntakeItem {
  // Capped: a file that cannot be identified is looked at every round, and an
  // unbounded log of that is a memory leak with a timer attached.
  const log = [...item.log, { at: Date.now(), level, text }].slice(-60)
  return { ...item, log }
}

export function moveTo(item: IntakeItem, stage: IntakeStage, note: string): IntakeItem {
  // The timestamp only restarts on a real change of stage, so "waiting 4m"
  // means four minutes of waiting rather than four seconds since the last
  // round said the same thing again.
  const since = item.stage === stage ? item.since : Date.now()
  const moved = { ...item, stage, since, note }
  return item.stage === stage && item.note === note ? moved : noted(moved, 'info', note)
}
