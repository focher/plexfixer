/**
 * Editing a Matroska header in place.
 *
 * Most of a disc-ripped library is MKV, and until now every one of those
 * repairs copied the whole film: setting a language tag on a 60 GB rip read
 * and wrote 60 GB to change three letters. MP4 has been able to do it where
 * the file lies for a long time; this is the same idea in EBML.
 *
 * The risk is the obvious one — these tests write bytes into a file somebody
 * cannot replace — so the reader is held to refusing anything it does not
 * understand perfectly. A file it declines to read is a file that gets the
 * slow, safe rewrite, which is a cost. A file it reads *wrongly* is a damaged
 * film, which is not.
 *
 * The fixtures are built here, byte by byte, rather than committed as a
 * binary: a test you can read is worth more than a test you can only run, and
 * what is being tested is exactly how those bytes are laid out.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { matroskaPatchesFor, readElementHeader, readMatroskaTracks } from '@shared/plex/mkv-patch.js'
import { applyPatches, type BytePatch } from '@shared/plex/mp4-patch.js'
import { localHost } from './node-host.js'
import { mainAudio, mkv, subtitle, video } from './fixtures.js'
import type { TrackPlanChange } from '@shared/types.js'

/* ------------------------------------------------------------------ *
 * Building a Matroska file out of bytes
 * ------------------------------------------------------------------ */

/** An EBML length: the leading 1 says how many bytes it occupies. */
function length(value: number): number[] {
  if (value < 0x7f) return [0x80 | value]
  if (value < 0x3fff) return [0x40 | (value >> 8), value & 0xff]
  throw new Error('the fixtures do not need a longer length than this')
}

function element(id: number[], payload: number[]): number[] {
  return [...id, ...length(payload.length), ...payload]
}

const ascii = (text: string): number[] => [...text].map((letter) => letter.charCodeAt(0))

const EBML = [0x1a, 0x45, 0xdf, 0xa3]
const SEGMENT = [0x18, 0x53, 0x80, 0x67]
const INFO = [0x15, 0x49, 0xa9, 0x66]
const TRACKS = [0x16, 0x54, 0xae, 0x6b]
const CLUSTER = [0x1f, 0x43, 0xb6, 0x75]
const TRACK_ENTRY = [0xae]
const TRACK_NUMBER = [0xd7]
const TRACK_TYPE = [0x83]
const LANGUAGE = [0x22, 0xb5, 0x9c]
const LANGUAGE_BCP47 = [0x22, 0xb5, 0x9d]
const FLAG_DEFAULT = [0x88]
const CODEC_ID = [0x86]

interface TrackFixture {
  number: number
  type: 1 | 2 | 17
  codec: string
  language?: string
  bcp47?: string
  flagDefault?: boolean
}

function trackEntry(track: TrackFixture): number[] {
  return element(TRACK_ENTRY, [
    ...element(TRACK_NUMBER, [track.number]),
    ...element(TRACK_TYPE, [track.type]),
    ...element(CODEC_ID, ascii(track.codec)),
    // Both are left out when absent, exactly as EBML leaves out a value that
    // equals its default — which is the case this must refuse to write.
    ...(track.language ? element(LANGUAGE, ascii(track.language)) : []),
    ...(track.bcp47 ? element(LANGUAGE_BCP47, ascii(track.bcp47)) : []),
    ...(track.flagDefault === undefined ? [] : element(FLAG_DEFAULT, [track.flagDefault ? 1 : 0]))
  ])
}

/** A whole little film: header, segment, tracks, and a cluster of "media". */
function matroska(tracks: TrackFixture[]): Uint8Array {
  const body = [
    ...element(INFO, ascii('not really an info element')),
    ...element(TRACKS, tracks.flatMap(trackEntry)),
    ...element(CLUSTER, new Array(64).fill(0x2a))
  ]
  return Uint8Array.from([...element(EBML, ascii('matroska')), ...element(SEGMENT, body)])
}

const FILM: TrackFixture[] = [
  { number: 1, type: 1, codec: 'V_MPEGH/ISO/HEVC', language: 'und', flagDefault: true },
  { number: 2, type: 2, codec: 'A_TRUEHD', language: 'eng', flagDefault: true },
  { number: 3, type: 17, codec: 'S_TEXT/UTF8', language: 'eng', flagDefault: false }
]

let dir: string
const host = localHost()

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-mkv-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function write(tracks: TrackFixture[], name = 'film.mkv'): Promise<string> {
  const path = join(dir, name)
  await writeFile(path, matroska(tracks))
  return path
}

/* ------------------------------------------------------------------ *
 * Reading the header
 * ------------------------------------------------------------------ */

describe('reading one element', () => {
  it('reads a one-byte id and a one-byte length', () => {
    const header = readElementHeader(Uint8Array.from([0x88, 0x81, 0x01]), 0)
    expect(header).toEqual({ id: 0x88, headerLength: 2, size: 1 })
  })

  it('reads a four-byte id and a two-byte length', () => {
    const header = readElementHeader(Uint8Array.from([0x16, 0x54, 0xae, 0x6b, 0x41, 0x2c]), 0)
    expect(header).toEqual({ id: 0x1654ae6b, headerLength: 6, size: 300 })
  })

  it('reports an unknown length as unknown rather than as a huge number', () => {
    // All value bits set: a live stream, which nothing here can walk past.
    expect(readElementHeader(Uint8Array.from([0x18, 0x53, 0x80, 0x67, 0xff]), 0)?.size).toBeUndefined()
  })

  it('refuses a first byte that is not the start of an id', () => {
    expect(readElementHeader(Uint8Array.from([0x00, 0x81, 0x01]), 0)).toBeUndefined()
  })

  it('refuses an element that runs off the end of what was read', () => {
    expect(readElementHeader(Uint8Array.from([0x16, 0x54]), 0)).toBeUndefined()
  })
})

describe('reading a file’s tracks', () => {
  it('finds every track, in the order the file holds them', async () => {
    const tracks = await readMatroskaTracks(await write(FILM), host)
    expect(tracks?.map((track) => track.index)).toEqual([0, 1, 2])
    expect(tracks?.map((track) => track.trackType)).toEqual([1, 2, 17])
    expect(tracks?.map((track) => track.language)).toEqual(['und', 'eng', 'eng'])
    expect(tracks?.map((track) => track.defaultFlag)).toEqual([true, true, false])
  })

  it('points at the language itself, not at the element around it', async () => {
    const path = await write(FILM)
    const tracks = await readMatroskaTracks(path, host)
    const bytes = await readFile(path)
    const video = tracks![0]
    expect(bytes.subarray(video.languageOffset!, video.languageOffset! + 3).toString()).toBe('und')
  })

  it('says when a track does not store a language at all', async () => {
    const tracks = await readMatroskaTracks(
      await write([{ number: 1, type: 1, codec: 'V_MPEG4/ISO/AVC', flagDefault: true }]),
      host
    )
    expect(tracks?.[0].language).toBeUndefined()
    expect(tracks?.[0].languageOffset).toBeUndefined()
  })

  it('says when a track carries a BCP-47 tag, which wins over the other one', async () => {
    const tracks = await readMatroskaTracks(
      await write([{ number: 1, type: 1, codec: 'V_MPEG4/ISO/AVC', language: 'por', bcp47: 'pt-BR' }]),
      host
    )
    expect(tracks?.[0].hasBcp47).toBe(true)
  })

  it('refuses a file that is not Matroska at all', async () => {
    const path = join(dir, 'not-a-film.mkv')
    await writeFile(path, Uint8Array.from(ascii('this is just some text, honestly')))
    expect(await readMatroskaTracks(path, host)).toBeUndefined()
  })

  it('refuses a file whose header is cut short', async () => {
    const path = join(dir, 'truncated.mkv')
    await writeFile(path, matroska(FILM).subarray(0, 24))
    expect(await readMatroskaTracks(path, host)).toBeUndefined()
  })

  it('refuses a tracks element that sits after the media', async () => {
    /*
     * Matroska requires Tracks before the first cluster, and ffmpeg reads the
     * first one it finds. A second one after the media is not what is being
     * played, so patching it would report a change nothing had made — and
     * walking the whole film to find it would read the file this exists to
     * avoid reading.
     */
    const path = join(dir, 'late-tracks.mkv')
    const body = [
      ...element(INFO, ascii('info')),
      ...element(CLUSTER, new Array(32).fill(0x2a)),
      ...element(TRACKS, FILM.flatMap(trackEntry))
    ]
    await writeFile(path, Uint8Array.from([...element(EBML, ascii('matroska')), ...element(SEGMENT, body)]))
    expect(await readMatroskaTracks(path, host)).toBeUndefined()
  })

  it('refuses a file with no tracks element before the media', async () => {
    const path = join(dir, 'tracksless.mkv')
    const body = [...element(INFO, ascii('info')), ...element(CLUSTER, new Array(32).fill(0x2a))]
    await writeFile(path, Uint8Array.from([...element(EBML, ascii('matroska')), ...element(SEGMENT, body)]))
    expect(await readMatroskaTracks(path, host)).toBeUndefined()
  })
})

/* ------------------------------------------------------------------ *
 * Writing to it
 * ------------------------------------------------------------------ */

describe('writing a language where it lies', () => {
  it('changes the three letters and nothing else in the file', async () => {
    const path = await write(FILM)
    const before = await readFile(path)
    const tracks = await readMatroskaTracks(path, host)
    const video = tracks![0]

    const patch: BytePatch = {
      offset: video.languageOffset!,
      expected: Uint8Array.from(ascii('und')),
      replacement: Uint8Array.from(ascii('jpn')),
      description: 'stream 0: language und -> jpn'
    }
    await applyPatches(path, [patch], host)

    const after = await readFile(path)
    expect(after.length).toBe(before.length)
    const changed = [...after].flatMap((byte, at) => (byte === before[at] ? [] : [at]))
    expect(changed).toEqual([video.languageOffset!, video.languageOffset! + 1, video.languageOffset! + 2])

    // And the file still reads as the file it was, now saying Japanese.
    const again = await readMatroskaTracks(path, host)
    expect(again?.map((track) => track.language)).toEqual(['jpn', 'eng', 'eng'])
  })

  it('refuses to write when the file no longer holds what was expected', async () => {
    const path = await write(FILM)
    const video = (await readMatroskaTracks(path, host))![0]
    await expect(
      applyPatches(
        path,
        [
          {
            offset: video.languageOffset!,
            expected: Uint8Array.from(ascii('fre')),
            replacement: Uint8Array.from(ascii('jpn')),
            description: 'a patch built against a file that changed underneath it'
          }
        ],
        host
      )
    ).rejects.toThrow('does not hold the expected bytes')

    // Nothing was written: it is still the file it was.
    expect((await readMatroskaTracks(path, host))?.[0].language).toBe('und')
  })

  it('clears a default flag with one byte', async () => {
    const path = await write(FILM)
    const audio = (await readMatroskaTracks(path, host))![1]
    await applyPatches(
      path,
      [
        {
          offset: audio.defaultFlagOffset!,
          expected: Uint8Array.from([1]),
          replacement: Uint8Array.from([0]),
          description: 'stream 1: default true -> false'
        }
      ],
      host
    )
    expect((await readMatroskaTracks(path, host))?.map((track) => track.defaultFlag)).toEqual([true, false, false])
  })
})

/* ------------------------------------------------------------------ *
 * What a change means, before anything is written
 * ------------------------------------------------------------------ */

describe('turning a change into bytes', () => {
  /** The same three tracks as the fixture above, as the scan saw them. */
  const scanned = () =>
    mkv([
      video({ index: 0, language: 'und' }),
      mainAudio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, language: 'eng' })
    ])

  const change = (patch: Partial<TrackPlanChange>): TrackPlanChange => ({
    streamIndex: 0,
    kind: 'video',
    reason: 'Set by hand',
    ...patch
  })

  async function tracksOf(fixture: TrackFixture[] = FILM) {
    return (await readMatroskaTracks(await write(fixture), host))!
  }

  it('writes the bibliographic code, which is what Matroska stores', async () => {
    // "fra" is the terminological code and what MP4 wants; Matroska wants the
    // other one, and the plan holds it already.
    const plan = matroskaPatchesFor(await tracksOf(), [change({ setLanguage: 'fre' })], scanned())
    expect('patches' in plan && plan.patches[0].replacement).toEqual(
      Uint8Array.from(ascii('fre'))
    )
  })

  it('asks for nothing when the file already says it', async () => {
    const plan = matroskaPatchesFor(await tracksOf(), [change({ setLanguage: 'und' })], scanned())
    expect('patches' in plan && plan.patches).toEqual([])
  })

  it('refuses a track that carries a BCP-47 tag', async () => {
    const tracks = await tracksOf([
      { number: 1, type: 1, codec: 'V_MPEGH/ISO/HEVC', language: 'por', bcp47: 'pt-BR' }
    ])
    const plan = matroskaPatchesFor(tracks, [change({ setLanguage: 'jpn' })], scanned())
    // It wins over the one we can write, so writing ours would change nothing
    // a player reads — and would look as though it had.
    expect('refusal' in plan && plan.refusal).toContain('BCP-47')
  })

  it('refuses a track with no language element to write over', async () => {
    const tracks = await tracksOf([{ number: 1, type: 1, codec: 'V_MPEGH/ISO/HEVC', flagDefault: true }])
    const plan = matroskaPatchesFor(tracks, [change({ setLanguage: 'jpn' })], scanned())
    expect('refusal' in plan && plan.refusal).toContain('make the header longer')
  })

  it('refuses a track with no default flag to turn off', async () => {
    const tracks = await tracksOf([{ number: 1, type: 1, codec: 'V_MPEGH/ISO/HEVC', language: 'und' }])
    // No element means default, so turning it off needs an element added.
    const plan = matroskaPatchesFor(tracks, [change({ setDefault: false })], scanned())
    expect('refusal' in plan && plan.refusal).toContain('make the header longer')
  })

  it('refuses when the file is not the file that was scanned', async () => {
    // The audio track is where the scan saw video: something has replaced the
    // file, and the offsets mean nothing.
    const tracks = await tracksOf([
      { number: 1, type: 2, codec: 'A_TRUEHD', language: 'eng', flagDefault: true },
      { number: 2, type: 1, codec: 'V_MPEGH/ISO/HEVC', language: 'und', flagDefault: true }
    ])
    const plan = matroskaPatchesFor(tracks, [change({ setLanguage: 'jpn' })], scanned())
    expect('refusal' in plan && plan.refusal).toContain('no longer lines up')
  })
})
