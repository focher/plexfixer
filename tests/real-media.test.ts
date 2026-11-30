/**
 * The header readers, against real files instead of fixtures.
 *
 * Everything else in the suite builds its own bytes, which is the only way to
 * test a parser's refusals — but it also means every file it has ever seen
 * was written by this repository. The two header readers write into other
 * people's films, so what matters is whether they agree with ffprobe about
 * files written by somebody else: mkvmerge, MakeMKV, Handbrake, whatever
 * produced the library.
 *
 * So this test is pointed at real files and skipped when there are none:
 *
 *   REAL_MEDIA="/Volumes/MEDIA/seedbox/a.mkv,/Volumes/MEDIA/Movies/b.m4v" npx vitest run tests/real-media.test.ts
 *
 * It never writes to the files it is given. Where it needs to test a write,
 * it copies the header into a scratch directory and patches the copy — so it
 * is safe to point at a library that matters, including a read-only share.
 */

import { describe, expect, it } from 'vitest'
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DEFAULT_SETTINGS } from '../src/shared/defaults.js'
import { probeFile } from '@shared/plex/probe.js'
import { analyzeEditOnly, writeCost } from '@shared/plex/edit-only.js'
import { inPlaceVerdict } from '@shared/plex/inplace.js'
import { matroskaPatchesFor, readMatroskaTracks } from '@shared/plex/mkv-patch.js'
import { applyPatches, readMp4Tracks } from '@shared/plex/mp4-patch.js'
import { normalizeLanguage } from '@shared/languages.js'
import type { AppSettings, MediaFile } from '@shared/types.js'
import { localHost } from './node-host.js'

const files = (process.env.REAL_MEDIA ?? '')
  .split(',')
  .map((path) => path.trim())
  .filter(Boolean)

const ffprobePath = process.env.FFPROBE ?? 'ffprobe'
const host = localHost()

/** Matroska's own word for what a track is, against ours. */
const KIND_OF_TYPE: Record<number, string> = { 1: 'video', 2: 'audio', 17: 'subtitle' }

/** The first `bytes` of a file, written where it is safe to write. */
async function headerCopy(path: string, bytes: number, into: string): Promise<string> {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    const copy = join(into, basename(path))
    await writeFile(copy, buffer.subarray(0, bytesRead))
    return copy
  } finally {
    await handle.close()
  }
}

/** Say the film is in Japanese, which is the edit this whole path is for. */
function sayJapanese(file: MediaFile): { settings: AppSettings; index: number } {
  const video = file.streams.find((stream) => stream.kind === 'video')
  return { settings: { ...DEFAULT_SETTINGS, outputPlacement: 'in-place' }, index: video?.index ?? 0 }
}

describe.skipIf(files.length === 0)('real files', () => {
  for (const path of files) {
    it(`reads ${basename(path)} the way ffprobe does`, async () => {
      const file = await probeFile(path, { ffprobePath, host })
      const report: string[] = [`${basename(path)} — ${file.container}, ${file.streams.length} streams`]

      if (file.container === 'matroska') {
        const tracks = await readMatroskaTracks(path, host)
        report.push(`  header: ${tracks ? `${tracks.length} tracks read` : 'REFUSED — this file would be copied'}`)

        if (tracks) {
          for (const track of tracks) {
            const stream = file.streams[track.index]
            report.push(
              `  #${track.index} ${KIND_OF_TYPE[track.trackType] ?? track.trackType}` +
                ` language=${track.language ?? '(absent)'}${track.hasBcp47 ? ' +bcp47' : ''}` +
                ` default=${track.defaultFlag ?? '(absent, which means true)'}` +
                ` | probe: ${stream?.kind} ${stream?.language} default=${stream?.disposition.default}`
            )
            // The two have to agree about every track they both describe, or
            // the offsets this writes to belong to some other track.
            expect(KIND_OF_TYPE[track.trackType], `#${track.index} kind`).toBe(stream?.kind)
            if (track.language != null && !track.hasBcp47) {
              expect(normalizeLanguage(track.language), `#${track.index} language`).toBe(
                normalizeLanguage(stream?.language)
              )
            }
            // An absent flag is EBML leaving out its default, which is true.
            expect(track.defaultFlag ?? true, `#${track.index} default`).toBe(stream?.disposition.default)
          }
        }

        const { settings, index } = sayJapanese(file)
        const edit = analyzeEditOnly(file, settings, { tracks: { [index]: { language: 'jpn' } } })
        report.push(`  saving "this film is Japanese" alone: ${writeCost(edit, settings)}`)

        const verdict = inPlaceVerdict(edit)
        if (tracks && verdict.changes) {
          const plan = matroskaPatchesFor(tracks, verdict.changes, file)
          report.push(`  patches: ${'patches' in plan ? plan.patches.map((p) => p.description).join('; ') : plan.refusal}`)

          if ('patches' in plan && plan.patches.length > 0) {
            // The one write in this test, and it is to a copy of the header.
            const dir = await mkdtemp(join(tmpdir(), 'videofilefixer-real-'))
            try {
              const furthest = Math.max(...plan.patches.map((patch) => patch.offset + patch.expected.length))
              const copy = await headerCopy(path, furthest + 4096, dir)
              const before = await readFile(copy)
              await applyPatches(copy, plan.patches, host)
              const after = await readFile(copy)

              const changed = [...after].flatMap((byte, at) => (byte === before[at] ? [] : [at]))
              expect(changed.length, 'a language is three bytes and nothing else moves').toBe(3)
              expect((await readMatroskaTracks(copy, host))?.[index].language).toBe('jpn')
              report.push(`  wrote ${changed.length} bytes at ${changed[0]} of a copy, and read it back as jpn`)
            } finally {
              await rm(dir, { recursive: true, force: true })
            }
          }
        }
      } else {
        const tracks = await readMp4Tracks(path, host)
        report.push(`  header: ${tracks ? `${tracks.length} tracks read` : 'REFUSED — this file would be copied'}`)
        if (tracks) {
          for (const track of tracks) {
            const stream = file.streams[track.index]
            report.push(
              `  #${track.index} ${track.handler} language=${track.language} enabled=${track.enabled}` +
                ` | probe: ${stream?.kind} ${stream?.language} default=${stream?.disposition.default}`
            )
            expect(normalizeLanguage(track.language), `#${track.index} language`).toBe(
              normalizeLanguage(stream?.language)
            )
            expect(track.enabled, `#${track.index} default`).toBe(stream?.disposition.default)
          }
        }

        const { settings, index } = sayJapanese(file)
        const edit = analyzeEditOnly(file, settings, { tracks: { [index]: { language: 'jpn' } } })
        report.push(`  saving "this film is Japanese" alone: ${writeCost(edit, settings)}`)
      }

      console.log(report.join('\n'))
    }, 180_000)
  }
})
