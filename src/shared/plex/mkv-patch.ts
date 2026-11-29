/**
 * Editing Matroska track metadata in place.
 *
 * The same idea as `mp4-patch.ts`, for the container most of a disc-ripped
 * library is in. A language tag and a default flag are a few bytes sitting in
 * the file's header; rewriting the file to change them copies tens of
 * gigabytes to write three letters.
 *
 * Matroska is EBML: every element is an id, a length, and a payload, nested.
 * The parts that matter here live inside `Tracks`, which the format requires
 * to appear before the first cluster of media — so everything this needs is
 * near the front of the file and is read without touching the rest.
 *
 * What can be written where it lies:
 *
 *   - `Language`, when the element is already there and already three letters.
 *     Replacing `und` with `jpn` is three bytes for three bytes and nothing
 *     moves.
 *   - `FlagDefault`, when the element is already there: one byte, 0 or 1.
 *
 * What cannot, and falls back to the ordinary rewrite:
 *
 *   - adding an element that is not there. EBML leaves out a value that
 *     equals its default, so a file can simply not say what language a track
 *     is — and writing one in means making the header longer, which moves
 *     every byte after it.
 *   - a track carrying `LanguageBCP47` ("pt-BR"), which takes precedence over
 *     `Language` and is not a fixed width.
 *   - anything that is not one of those two fields.
 *
 * Nothing here writes. It reads the header and says what is where; the caller
 * builds the patches and `applyPatches` checks every site against what it is
 * supposed to contain before a byte is written.
 */

import type { RepairHost } from '../host.js'
import type { MediaFile, TrackPlanChange } from '../types.js'
import type { BytePatch } from './mp4-patch.js'
import { languageForContainer } from '../languages.js'

const EBML_HEADER = 0x1a45dfa3
const SEGMENT = 0x18538067
const TRACKS = 0x1654ae6b
const CLUSTER = 0x1f43b675
const TRACK_ENTRY = 0xae
const TRACK_TYPE = 0x83
const LANGUAGE = 0x22b59c
const LANGUAGE_BCP47 = 0x22b59d
const FLAG_DEFAULT = 0x88

/** TrackType values, which are the file's own word for what a track is. */
export const MATROSKA_TRACK_TYPE: Record<'video' | 'audio' | 'subtitle', number> = {
  video: 1,
  audio: 2,
  subtitle: 17
}

/** Past this, something is wrong and we are not reading a header any more. */
const MAX_TOP_LEVEL_ELEMENTS = 64
const MAX_TRACKS_BYTES = 4_000_000

export interface MatroskaTrack {
  /** Position in `Tracks`, which is also ffprobe's stream index for a Matroska file. */
  index: number
  /** 1 video, 2 audio, 17 subtitle. */
  trackType: number
  /** The code as stored, when the element is there at all. */
  language?: string
  /** Absolute offset of the language string, and how many bytes it occupies. */
  languageOffset?: number
  languageLength?: number
  /** True when the track also carries a BCP-47 tag, which wins over the above. */
  hasBcp47: boolean
  /** The flag as stored, when the element is there. */
  defaultFlag?: boolean
  /** Absolute offset of the flag's single byte. */
  defaultFlagOffset?: number
}

interface ElementHeader {
  id: number
  /** Bytes taken by the id and the length together. */
  headerLength: number
  /** Payload length, or undefined for EBML's "unknown size" form. */
  size?: number
}

/**
 * One element's id and length, read from `at`.
 *
 * Both are variable-width and say their own width in their first byte: the
 * number of leading zero bits before the first 1 says how many bytes follow.
 * The id keeps its marker bit, because that is part of how ids are written
 * down; the length has it removed, because it is not part of the number.
 */
export function readElementHeader(bytes: Uint8Array, at: number): ElementHeader | undefined {
  if (at < 0 || at >= bytes.length) return undefined

  const first = bytes[at]
  const idLength = first >= 0x80 ? 1 : first >= 0x40 ? 2 : first >= 0x20 ? 3 : first >= 0x10 ? 4 : 0
  if (idLength === 0 || at + idLength > bytes.length) return undefined

  let id = 0
  for (let i = 0; i < idLength; i++) id = id * 256 + bytes[at + i]

  const lengthAt = at + idLength
  if (lengthAt >= bytes.length) return undefined
  const marker = bytes[lengthAt]
  let lengthBytes = 0
  for (let i = 0; i < 8; i++) {
    if (marker & (0x80 >> i)) {
      lengthBytes = i + 1
      break
    }
  }
  if (lengthBytes === 0 || lengthAt + lengthBytes > bytes.length) return undefined

  // The marker bit is not part of the number; what is left of the first byte is.
  const top = 0xff >> lengthBytes
  let size = marker & top
  // All value bits set means "unknown size", which only live streams use and
  // which nothing here can walk past.
  let unknown = size === top
  for (let i = 1; i < lengthBytes; i++) {
    const byte = bytes[lengthAt + i]
    size = size * 256 + byte
    if (byte !== 0xff) unknown = false
  }
  if (!unknown && !Number.isSafeInteger(size)) return undefined

  return { id, headerLength: idLength + lengthBytes, size: unknown ? undefined : size }
}

/** An EBML unsigned integer, which is as many bytes as it needs and no more. */
function readUint(bytes: Uint8Array, at: number, length: number): number {
  let value = 0
  for (let i = 0; i < length; i++) value = value * 256 + bytes[at + i]
  return value
}

function readAscii(bytes: Uint8Array, at: number, length: number): string {
  let out = ''
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[at + i])
  return out
}

/** One `TrackEntry`, read for the two fields that can be written in place. */
function readTrackEntry(
  body: Uint8Array,
  start: number,
  stop: number,
  base: number,
  index: number
): MatroskaTrack | undefined {
  const track: MatroskaTrack = { index, trackType: 0, hasBcp47: false }

  let at = start
  while (at < stop) {
    const child = readElementHeader(body, at)
    if (!child || child.size == null) return undefined
    const valueAt = at + child.headerLength
    const next = valueAt + child.size
    if (next > stop) return undefined

    switch (child.id) {
      case TRACK_TYPE:
        track.trackType = readUint(body, valueAt, child.size)
        break
      case LANGUAGE:
        track.language = readAscii(body, valueAt, child.size)
        track.languageOffset = base + valueAt
        track.languageLength = child.size
        break
      case LANGUAGE_BCP47:
        track.hasBcp47 = true
        break
      case FLAG_DEFAULT:
        if (child.size === 1) {
          track.defaultFlag = body[valueAt] !== 0
          track.defaultFlagOffset = base + valueAt
        } else {
          // A zero-length integer is a real encoding of 0, and there is no
          // byte to write over — so the flag is readable and not writable.
          track.defaultFlag = readUint(body, valueAt, child.size) !== 0
        }
        break
      default:
        break
    }

    at = next
  }

  return track
}

/** Every `TrackEntry` in a `Tracks` element, in the order the file holds them. */
function readTracksElement(body: Uint8Array, base: number): MatroskaTrack[] | undefined {
  const tracks: MatroskaTrack[] = []
  let at = 0
  while (at < body.length) {
    const element = readElementHeader(body, at)
    if (!element || element.size == null) return undefined
    const start = at + element.headerLength
    const stop = start + element.size
    if (stop > body.length) return undefined

    if (element.id === TRACK_ENTRY) {
      const track = readTrackEntry(body, start, stop, base, tracks.length)
      if (!track) return undefined
      tracks.push(track)
    }

    at = stop
  }
  return tracks.length > 0 ? tracks : undefined
}

/**
 * The tracks of a Matroska file, with where each field lies.
 *
 * `undefined` for anything that does not read exactly as expected — a file
 * written in a way this does not understand is one to rewrite with ffmpeg,
 * not one to edit with a guess.
 *
 * The walk is deliberately shallow: the top level of the segment is stepped
 * through a header at a time, which is a handful of twelve-byte reads, and
 * only `Tracks` is read in full.
 */
export async function readMatroskaTracks(path: string, host: RepairHost): Promise<MatroskaTrack[] | undefined> {
  try {
    const head = await host.readRange(path, 0, 64)
    const ebml = readElementHeader(head, 0)
    if (!ebml || ebml.id !== EBML_HEADER || ebml.size == null) return undefined

    const segmentAt = ebml.headerLength + ebml.size
    const segmentHead = await host.readRange(path, segmentAt, 16)
    const segment = readElementHeader(segmentHead, 0)
    if (!segment || segment.id !== SEGMENT) return undefined

    let cursor = segmentAt + segment.headerLength
    // A segment of unknown size is legal and says nothing about where it ends;
    // the cluster check below is what stops the walk in that case.
    const end = segment.size == null ? Number.MAX_SAFE_INTEGER : cursor + segment.size

    for (let step = 0; step < MAX_TOP_LEVEL_ELEMENTS && cursor < end; step++) {
      const bytes = await host.readRange(path, cursor, 16)
      const child = readElementHeader(bytes, 0)
      if (!child || child.size == null) return undefined

      if (child.id === TRACKS) {
        if (child.size > MAX_TRACKS_BYTES) return undefined
        const body = await host.readRange(path, cursor + child.headerLength, child.size)
        if (body.length !== child.size) return undefined
        return readTracksElement(body, cursor + child.headerLength)
      }

      // Matroska requires Tracks before the media; past the first cluster
      // there is nothing left to find and plenty of bytes to waste looking.
      if (child.id === CLUSTER) return undefined

      cursor += child.headerLength + child.size
    }

    return undefined
  } catch {
    return undefined
  }
}

/** The bytes to rewrite, or the reason in plain English for not rewriting any. */
export type MatroskaPatchPlan = { patches: BytePatch[] } | { refusal: string }

/**
 * What these changes would mean, written into this file's header.
 *
 * Every refusal here is a file that gets copied instead — slower, and always
 * correct. The alternative to refusing is guessing where a field is, which
 * costs somebody their film, so the guards are deliberately strict: the
 * track the file holds has to be the track that was scanned, down to its
 * kind, before a byte is written over it.
 */
export function matroskaPatchesFor(
  tracks: readonly MatroskaTrack[],
  changes: readonly TrackPlanChange[],
  file: MediaFile
): MatroskaPatchPlan {
  const patches: BytePatch[] = []

  for (const change of changes) {
    const track = tracks[change.streamIndex]
    const stream = file.streams.find((one) => one.index === change.streamIndex)
    const expectedType =
      stream?.kind === 'video' || stream?.kind === 'audio' || stream?.kind === 'subtitle'
        ? MATROSKA_TRACK_TYPE[stream.kind]
        : undefined
    // The nth TrackEntry is ffprobe's nth stream, and the file's own word for
    // what the track is has to agree with what was scanned.
    if (!track || track.index !== change.streamIndex || expectedType !== track.trackType) {
      return { refusal: 'the file on disk no longer lines up with what was scanned' }
    }

    if (change.setLanguage != null) {
      if (track.hasBcp47) {
        return {
          refusal: 'the track carries a BCP-47 language tag, which takes precedence and is not a fixed-width field'
        }
      }
      // Matroska stores the bibliographic code ("fre", not "fra"), which is
      // the form the plan already holds.
      const written = languageForContainer(change.setLanguage, 'mkv')
      if (track.languageOffset == null || track.language == null) {
        return {
          refusal: 'the track does not store a language at all, and writing one in would make the header longer'
        }
      }
      if (track.languageLength !== 3 || written.length !== 3) {
        return { refusal: `a language tag ("${track.language}" or "${written}") is not three letters` }
      }
      if (written !== track.language) {
        patches.push({
          offset: track.languageOffset,
          expected: Uint8Array.from(track.language, (letter) => letter.charCodeAt(0)),
          replacement: Uint8Array.from(written, (letter) => letter.charCodeAt(0)),
          description: `stream ${change.streamIndex}: language ${track.language} -> ${written}`
        })
      }
    }

    // A track with no FlagDefault element is a default one: that is the value
    // EBML leaves out. So "no element" is only a problem when the flag has to
    // change, which is what this asks.
    if (change.setDefault != null && change.setDefault !== (track.defaultFlag ?? true)) {
      if (track.defaultFlagOffset == null) {
        return { refusal: 'the track does not store a default flag, and writing one in would make the header longer' }
      }
      patches.push({
        offset: track.defaultFlagOffset,
        expected: Uint8Array.from([track.defaultFlag ? 1 : 0]),
        replacement: Uint8Array.from([change.setDefault ? 1 : 0]),
        description: `stream ${change.streamIndex}: default ${track.defaultFlag} -> ${change.setDefault}`
      })
    }
  }

  return { patches }
}
