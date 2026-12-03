/**
 * The metadata a person sets by hand.
 *
 * Everything else in this app decides for itself what a file needs. This is
 * the one place it is told. A viewer knows things the file does not say and
 * the rules cannot work out — that the second audio track is the one they
 * want, that the title is wrong, that a track labelled "English" is really the
 * director talking — and an app that can see all of that and not let them fix
 * it is a worse app than one that does nothing.
 *
 * An edit is not stored. It is made, previewed as a plan like every other
 * repair, and carried out. There is no pending state to go stale against a
 * file that changed underneath it.
 */

import type { MediaFile, MediaStream, MetadataEdit, TrackEdit } from '../types.js'
import { isCoverArt } from './tracks.js'

export type { MetadataEdit, TrackEdit }

/**
 * The file-level tags worth offering.
 *
 * A closed list rather than a free-form key box, for two reasons. Containers
 * disagree about what they will store and what players read, so a key that
 * works is worth more than a key that is possible. And the keys reach ffmpeg
 * as arguments: a list means nothing arrives there that was not put on it.
 */
export const EDITABLE_TAGS: readonly {
  key: string
  label: string
  hint: string
  /** Only means anything for an episode, so it is folded away for a film. */
  forEpisodes?: boolean
}[] = [
  { key: 'title', label: 'Title', hint: 'The name a player shows, which is not the file name' },
  { key: 'date', label: 'Year', hint: 'Release year, or a full date' },
  { key: 'description', label: 'Summary', hint: 'A sentence or two about the film' },
  { key: 'genre', label: 'Genre', hint: 'Comma separated' },
  { key: 'comment', label: 'Comment', hint: 'Anything else worth keeping with the file' },
  { key: 'show', label: 'Series', hint: 'The name of the series', forEpisodes: true },
  { key: 'season_number', label: 'Season', hint: 'The season number', forEpisodes: true },
  { key: 'episode_id', label: 'Episode', hint: 'The episode number', forEpisodes: true }
]

/**
 * Written and read back, but never shown as a field of its own.
 *
 * An MP4 keeps two different things about an episode. `tves` is the episode
 * *number*, and ffmpeg calls it `episode_sort`. `tven` is the episode *ID* — a
 * free-form string — and ffmpeg calls it `episode_id`.
 *
 * This app used to read the number out of `episode_id`, on the reasoning that
 * it was the field it also wrote. That holds for a file this app tagged and
 * fails for every file anything else tagged: iTunes, Subler and MetaX all
 * write a production code into `tven`, and for a television episode that code
 * is very often season and episode run together. So a perfectly well named
 * `English Teacher S2E2 - Trash.m4v` reads back as episode **202**, and a
 * naming pattern then renames it to `S2E202`.
 *
 * So the number is read from `episode_sort` first and written to both. There
 * is one field on screen, it is the episode number, and it lands in the atom
 * that holds episode numbers.
 */
const ALSO_WRITTEN: readonly string[] = ['episode_sort']

const TAG_KEYS = new Set([...EDITABLE_TAGS.map((tag) => tag.key), ...ALSO_WRITTEN])

/** The tags that hold a number, and are read back as one. */
const NUMBERED = new Set(['season_number', 'episode_id', 'episode_sort'])

/**
 * The episode number this file states, from the tag that actually holds one.
 *
 * `episode_sort` is the number. `episode_id` is consulted only when there is
 * no `episode_sort` — for a container that has no such distinction, and for
 * every file this app itself tagged before it knew the difference — and even
 * then it is only believed when it is a plain number.
 */
export function episodeNumberOf(tags: Record<string, string>): string {
  const read = (key: string): string => bareNumber((tags[key] ?? '').trim())
  const sorted = read('episode_sort')
  if (sorted !== '') return sorted
  const id = read('episode_id')
  return /^\d+$/.test(id) ? id : ''
}

/**
 * A season or episode number with its leading zeros taken off.
 *
 * `01` and `1` are the same season, but they are not the same string, and the
 * difference leaks everywhere: one file is named `S01E03` and the next `S1E3`
 * because one number was typed and the other came from a lookup; re-applying
 * an edit that changed nothing rewrites the file because `01` is not `1`.
 * There is one way to write a number here, and this is it.
 *
 * Only the zeros in front go. `0` itself stays — season 0 is where specials
 * live — and anything that is not a plain number is left exactly as it was
 * rather than mangled into one.
 */
export function bareNumber(value: string): string {
  return value.trim().replace(/^0+(?=\d)/, '')
}

/** Only the keys on the list, and only the ones that say something. */
export function cleanTags(tags: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(tags ?? {})) {
    if (!TAG_KEYS.has(key)) continue
    const trimmed = NUMBERED.has(key) ? bareNumber(value) : value.trim()
    if (trimmed === '') continue
    out[key] = trimmed
  }

  return out
}

/**
 * The tags an edit would actually change, against what the file already says.
 *
 * One copy of this, because there were two and they had drifted: the edit-only
 * path compared first and the whole-repair path did not, so a lookup writing
 * the title a file already carried rewrote the file from end to end.
 *
 * The episode number is written to both atoms — `episode_sort`, which is the
 * number, and `episode_id`, which is where this app has always put it — but
 * only when the number is being written anyway. Mirroring it unconditionally
 * would make every file that has one atom and not the other look like it
 * needed rewriting, which for a six-gigabyte film is a poor trade for an atom
 * nobody asked about.
 */
export function tagsToWrite(file: MediaFile, edits: MetadataEdit): Record<string, string> {
  const current = tagsOf(file)
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(cleanTags(edits.tags))) {
    if ((current[key] ?? '') !== value) out[key] = value
  }

  const mirrorWanted =
    out.episode_sort === undefined &&
    out.episode_id !== undefined &&
    /^\d+$/.test(out.episode_id) &&
    // Not when the file already says it: the number is being corrected in the
    // ID, and the atom that holds the number is already right.
    (current.episode_sort ?? '') !== out.episode_id
  if (mirrorWanted) out.episode_sort = out.episode_id
  return out
}

/**
 * What a file already says, for the fields that can be changed.
 *
 * Numbers are normalised on the way in as well as on the way out. A file
 * written by something else may carry `season_number=01`, and reading it back
 * as `01` would show a padded number in the editor, name the file with one,
 * and make re-applying an unchanged edit look like a change worth rewriting
 * six gigabytes for.
 */
export function tagsOf(file: MediaFile): Record<string, string> {
  const out: Record<string, string> = {}
  // `ALSO_WRITTEN` is read back as well as written: a tag this app writes and
  // then cannot see is a tag every later edit thinks it still has to write,
  // which is a whole file rewritten to change nothing.
  for (const key of [...EDITABLE_TAGS.map((tag) => tag.key), ...ALSO_WRITTEN]) {
    // ffprobe reports tag names in whatever case the container used.
    const found = Object.entries(file.tags).find(([name]) => name.toLowerCase() === key)
    if (found) out[key] = NUMBERED.has(key) ? bareNumber(found[1]) : found[1]
  }
  return out
}

/** Whether an edit asks for anything at all. */
export function isEmptyEdit(edit: MetadataEdit | undefined): boolean {
  if (!edit) return true
  if (Object.keys(cleanTags(edit.tags)).length > 0) return false
  return Object.values(edit.tracks ?? {}).every(
    (track) =>
      track.title === undefined &&
      track.language === undefined &&
      track.default === undefined &&
      track.forced === undefined &&
      !track.remove
  )
}

/**
 * Whether an edit actually differs from what the file already says.
 *
 * Typing a title and then typing it back is not a repair, and an app that
 * rewrites six gigabytes to set a field to the value it already holds has
 * misunderstood what it was asked.
 */
export function changesAnything(edit: MetadataEdit | undefined, file: MediaFile): boolean {
  if (!edit) return false

  const current = tagsOf(file)
  for (const [key, value] of Object.entries(cleanTags(edit.tags))) {
    if ((current[key] ?? '') !== value) return true
  }

  const byIndex = new Map<number, MediaStream>(file.streams.map((stream) => [stream.index, stream]))
  for (const [index, track] of Object.entries(edit.tracks ?? {})) {
    const stream = byIndex.get(Number(index))
    if (!stream) continue
    if (track.title !== undefined && (stream.title ?? '') !== track.title) return true
    if (track.language !== undefined && stream.language !== track.language) return true
    if (track.default !== undefined && stream.disposition.default !== track.default) return true
    if (track.forced !== undefined && stream.disposition.forced !== track.forced) return true
    // A track that is in the file and is being taken out of it is a change by
    // any reading; nothing it could already say makes it not one.
    if (track.remove) return true
  }

  return false
}

/**
 * Why this track cannot be taken out, when it cannot.
 *
 * A file with no video is not a film and a film with no audio is not watchable,
 * so the last of either stays. Everything else may go: subtitles entirely,
 * extra video tracks, and the embedded poster — which is a video stream by
 * the container's reckoning but nobody's idea of the picture.
 *
 * Tracks already struck out in the same edit are counted as gone, so removing
 * three of four audio tracks leaves the fourth refusing rather than letting
 * them all be removed one at a time.
 */
export function whyKeepTrack(
  file: MediaFile,
  edit: MetadataEdit | undefined,
  index: number
): string | undefined {
  const stream = file.streams.find((one) => one.index === index)
  if (!stream) return undefined
  if (stream.kind === 'subtitle') return undefined
  if (stream.kind === 'video' && isCoverArt(stream)) return undefined

  const going = (one: MediaStream): boolean => one.index !== index && edit?.tracks?.[one.index]?.remove === true
  const left = file.streams.filter(
    (one) => one.kind === stream.kind && !going(one) && !(one.kind === 'video' && isCoverArt(one))
  )

  if (left.length > 1) return undefined
  return stream.kind === 'video'
    ? 'This is the only video track; a file without one is not a film.'
    : 'This is the only audio track left; a film without sound is not worth writing.'
}

/* ------------------------------------------------------------------ *
 * What to show in the editor before anybody types
 * ------------------------------------------------------------------ */

export interface EpisodeFields {
  /** True when this should be edited as an episode rather than a film. */
  isEpisode: boolean
  /** The series name to search for. */
  show: string
  season: string
  episode: string
  year: string
}

/**
 * The season and episode to start the editor with.
 *
 * **What the file states beats what its name suggests.** A tag is evidence —
 * something wrote it deliberately — while a name is an inference drawn from a
 * pattern, and the two disagree often: a file tagged `episode_id=6` may be
 * named by a scheme the pattern reads differently, or not name its episode at
 * all.
 *
 * It matters because the editor's fields are not only shown, they are written
 * back: picking a series looks up *the season and episode in these boxes* and
 * writes the result into the file. Seeding them from the name alone meant a
 * lookup could overwrite a correct tag with a guess, which is the opposite of
 * what an edit is for.
 */
export function episodeFieldsFor(
  tags: Record<string, string>,
  guessed: { show: string; season: number; episode: number; year?: string } | undefined,
  fallbackTitle: string,
  fallbackYear: string | undefined
): EpisodeFields {
  const stated = (key: string): string => (tags[key] ?? '').trim()
  const season = stated('season_number') || (guessed ? String(guessed.season) : '')
  const episode = episodeNumberOf(tags) || (guessed ? String(guessed.episode) : '')
  const show = stated('show')

  return {
    isEpisode: Boolean(show || season || episode || guessed),
    show: show || guessed?.show || fallbackTitle,
    season,
    episode,
    year: /^(\d{4})/.exec(stated('date'))?.[1] ?? guessed?.year ?? fallbackYear ?? ''
  }
}
