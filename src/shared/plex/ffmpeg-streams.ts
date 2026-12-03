/**
 * Saying which track ffmpeg was talking about.
 *
 * When ffmpeg refuses a packet it names the stream in its own terms:
 *
 *     [aost#0:2/copy @ 000001e3...] Error submitting a packet to the muxer
 *
 * `aost#0:2` is the third **audio** stream of the first output file — not the
 * third stream, and nothing at all to do with the numbering on the file's own
 * track list. Working out which track that is means replaying the `-map`
 * order the command was built from, which is exactly the thing the person
 * reading the message does not have.
 *
 * So the app does it for them. It built the mapping, so it knows that
 * `aost#0:2` is input stream 2 — the Russian E-AC-3 track — and can say so.
 * The alternative is what this replaced: a report naming a stream index that
 * appears nowhere else in the app, in a message whose only other content is
 * "Invalid data found".
 *
 * The numbering is ffmpeg's per-type output ordinal, the same one `-c:a:2`
 * and `-disposition:v:1` use. Verified against two real failures: a 26-stream
 * file where `aost#0:2` was the third mapped audio track, and the same track
 * muxed on its own, where it became `aost#0:0`.
 */

import type { MediaFile, MediaStream } from '../types.js'
import { languageName } from '../languages.js'

/** One output stream, as the command builder laid it out. */
export interface OutputStream {
  /** The ffmpeg stream-specifier letter: v, a, s or t. */
  specifier: 'v' | 'a' | 's' | 't'
  /** Its index among the output streams of that type. */
  ordinal: number
  /** The input stream it was mapped from. */
  source: MediaStream
}

const PREFIX: Record<string, OutputStream['specifier']> = {
  vost: 'v',
  aost: 'a',
  sost: 's',
  dost: 't'
}

/** `[aost#0:2/copy @ 0x...]` and `[vost#0:0 @ 0x...]`. */
const REFERENCE = /\[(vost|aost|sost|dost)#\d+:(\d+)([^\]]*)\]/g

const KIND_LABEL: Record<MediaStream['kind'], string> = {
  video: 'video',
  audio: 'audio',
  subtitle: 'subtitle',
  data: 'data',
  attachment: 'attachment'
}

/**
 * A track in the words the rest of the app uses for it.
 *
 * The index is the one on the file's own track list, which is what every
 * other screen shows and what the metadata screen's rows are numbered by —
 * so "audio track #2" here means the row numbered 2 there.
 */
export function describeTrack(stream: MediaStream): string {
  const parts: string[] = [`${KIND_LABEL[stream.kind]} track #${stream.index}`]
  const detail: string[] = [stream.codec]
  if (stream.language) detail.push(languageName(stream.language))
  if (stream.kind === 'audio' && stream.channelLayout) detail.push(stream.channelLayout)
  if (stream.title) detail.push(`“${stream.title}”`)
  parts.push(`(${detail.join(', ')})`)
  return parts.join(' ')
}

/**
 * Rewrite every stream reference in an ffmpeg message to name the track.
 *
 * Anything it cannot place is left exactly as ffmpeg wrote it: a message with
 * one reference translated and one not is still better than a message with
 * none, and inventing a track for a reference that does not line up would be
 * worse than saying nothing.
 */
export function nameStreamsIn(message: string, outputs: readonly OutputStream[]): string {
  return message.replace(REFERENCE, (whole, prefix: string, index: string, rest: string) => {
    const specifier = PREFIX[prefix]
    if (!specifier) return whole
    const found = outputs.find((one) => one.specifier === specifier && one.ordinal === Number(index))
    if (!found) return whole
    return `[${describeTrack(found.source)}${rest}]`
  })
}

/**
 * The one track an ffmpeg failure blames, when it blames exactly one.
 *
 * Several references to the same track is still one track — ffmpeg repeats
 * itself — and that is the case worth acting on, because it is the case where
 * there is something specific to say about what to do next.
 */
export function blamedTrack(message: string, outputs: readonly OutputStream[]): MediaStream | undefined {
  const blamed = new Set<MediaStream>()
  for (const match of message.matchAll(REFERENCE)) {
    const specifier = PREFIX[match[1]]
    if (!specifier) continue
    const found = outputs.find((one) => one.specifier === specifier && one.ordinal === Number(match[2]))
    if (found) blamed.add(found.source)
  }
  return blamed.size === 1 ? [...blamed][0] : undefined
}

/**
 * What to do about a track the muxer will not take, in the user's terms.
 *
 * Only offered for the one failure this can actually advise on: the muxer
 * refusing a packet. That is a property of the track's own data — the same
 * track muxed on its own fails the same way — so the two ways out are to
 * leave it out of the file or to re-encode it, and both are things the app
 * already does.
 */
export function adviseOnMuxerRefusal(
  message: string,
  outputs: readonly OutputStream[],
  file: MediaFile
): string | undefined {
  if (!/Error submitting a packet to the muxer|Error muxing a packet/i.test(message)) return undefined
  const track = blamedTrack(message, outputs)
  if (!track) return undefined

  const others = file.streams.filter((one) => one.kind === track.kind && one.index !== track.index)
  const canLoseIt = track.kind === 'subtitle' || others.length > 0

  return (
    `${describeTrack(track)} is the one the muxer refused. Its data is what ffmpeg will not take — the ` +
    'same track copied on its own fails the same way — so nothing about the rest of the file is wrong.\n\n' +
    (canLoseIt
      ? 'Open this file on the metadata screen and remove that track, and the repair goes through without ' +
        'it. Re-encoding it instead means setting the file to Force transcode.'
      : 'It is the only track of its kind, so it cannot simply be left out. Setting the file to Force ' +
        'transcode re-encodes it, which rebuilds the data the muxer is refusing.')
  )
}
