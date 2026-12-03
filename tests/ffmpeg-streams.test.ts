/**
 * Turning ffmpeg's idea of a stream back into a track somebody can find.
 *
 * Built from a real failure. A 26-stream file came back with
 *
 *     [aost#0:2/copy @ 000001e3...] Error submitting a packet to the muxer
 *
 * and working out which track that was meant replaying the `-map` order by
 * hand — `aost#0:2` is the third *audio* stream out, which was the ninth
 * `-map`, which was input stream 2. Nothing on any screen in the app numbers
 * anything that way, so the message named a track nobody could look up.
 *
 * The numbering is checked against two real runs of the same file: in the
 * full repair the offending track was `aost#0:2`, and copied on its own it
 * became `aost#0:0`.
 */

import { describe, expect, it } from 'vitest'
import {
  adviseOnMuxerRefusal,
  blamedTrack,
  describeTrack,
  nameStreamsIn,
  type OutputStream
} from '@shared/plex/ffmpeg-streams.js'
import { buildRepairCommand } from '@shared/plex/command.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { audio, coverArt, flags, mainAudio, mp4, subtitle, video } from './fixtures.js'

/** The failure, as ffmpeg wrote it. */
const REFUSAL =
  '[aost#0:2/copy @ 000001e31a512d00] Error submitting a packet to the muxer: ' +
  'Invalid data found when processing input\n' +
  '[out#0/mp4 @ 000001e320228240] Error muxing a packet'

const outputs: OutputStream[] = [
  { specifier: 'v', ordinal: 0, source: video({ index: 0, codec: 'hevc', language: 'eng' }) },
  { specifier: 'a', ordinal: 0, source: mainAudio({ index: 14, codec: 'aac', language: 'eng' }) },
  { specifier: 'a', ordinal: 1, source: audio({ index: 1, codec: 'aac', language: 'rus' }) },
  {
    specifier: 'a',
    ordinal: 2,
    source: audio({ index: 2, codec: 'eac3', language: 'rus', channels: 6, channelLayout: '5.1(side)' })
  },
  { specifier: 's', ordinal: 0, source: subtitle({ index: 22, codec: 'mov_text', language: 'eng' }) }
]

describe('naming the track ffmpeg refused', () => {
  it('turns the per-type ordinal into the track’s own number', () => {
    const named = nameStreamsIn(REFUSAL, outputs)
    expect(named).toContain('audio track #2')
    expect(named).toContain('eac3')
    expect(named).toContain('Russian')
    expect(named).toContain('5.1(side)')
    // And the reference it replaced is gone, so there is one numbering on
    // screen rather than two that disagree.
    expect(named).not.toContain('aost#0:2')
  })

  it('keeps everything else ffmpeg said', () => {
    const named = nameStreamsIn(REFUSAL, outputs)
    expect(named).toContain('Error submitting a packet to the muxer')
    expect(named).toContain('Invalid data found when processing input')
  })

  /*
   * `aost#0:2` is the third audio stream, not the third stream and not track
   * 2. Reading it as either is how the wrong track gets blamed.
   */
  it('counts within the type, not across all the streams', () => {
    expect(nameStreamsIn('[aost#0:0/copy @ 0x1]', outputs)).toContain('audio track #14')
    expect(nameStreamsIn('[vost#0:0/copy @ 0x1]', outputs)).toContain('video track #0')
    expect(nameStreamsIn('[sost#0:0/copy @ 0x1]', outputs)).toContain('subtitle track #22')
  })

  it('leaves a reference it cannot place exactly as ffmpeg wrote it', () => {
    // Inventing a track for a reference that does not line up would be worse
    // than saying nothing.
    expect(nameStreamsIn('[aost#0:9/copy @ 0x1] boom', outputs)).toBe('[aost#0:9/copy @ 0x1] boom')
  })

  it('names the one track blamed, however often it is mentioned', () => {
    const twice = `${REFUSAL}\n[aost#0:2/copy @ 000001e31a512d00] again`
    expect(blamedTrack(twice, outputs)?.index).toBe(2)
  })

  it('blames nothing when two different tracks are named', () => {
    expect(blamedTrack('[aost#0:1/copy @ 0x1] a\n[aost#0:2/copy @ 0x2] b', outputs)).toBeUndefined()
  })
})

describe('what to do about a track the muxer will not take', () => {
  const file = mp4([
    video({ index: 0, codec: 'hevc', language: 'eng' }),
    mainAudio({ index: 14, codec: 'aac', language: 'eng' }),
    audio({ index: 1, codec: 'aac', language: 'rus' }),
    audio({ index: 2, codec: 'eac3', language: 'rus', channels: 6, channelLayout: '5.1(side)' })
  ])

  it('says which track, and that the rest of the file is not at fault', () => {
    const advice = adviseOnMuxerRefusal(REFUSAL, outputs, file)
    expect(advice).toContain('audio track #2')
    expect(advice).toContain('nothing about the rest of the file is wrong')
  })

  it('offers removing it when there is another track of its kind', () => {
    expect(adviseOnMuxerRefusal(REFUSAL, outputs, file)).toContain('remove that track')
  })

  it('does not offer removing the only track of its kind', () => {
    const alone = mp4([video({ index: 0, language: 'eng' }), audio({ index: 2, codec: 'eac3', language: 'rus' })])
    const only: OutputStream[] = [
      { specifier: 'a', ordinal: 2, source: audio({ index: 2, codec: 'eac3', language: 'rus' }) }
    ]
    const advice = adviseOnMuxerRefusal(REFUSAL, only, alone)
    expect(advice).toContain('only track of its kind')
    expect(advice).toContain('Force transcode')
  })

  /* Every other failure gets the message it always got. */
  it('says nothing about a failure that is not the muxer refusing a packet', () => {
    expect(adviseOnMuxerRefusal('[out#0/mp4] No space left on device', outputs, file)).toBeUndefined()
  })

  it('says nothing when the refusal names no track it can place', () => {
    expect(adviseOnMuxerRefusal('Error muxing a packet', outputs, file)).toBeUndefined()
  })
})

describe('the mapping the command builder hands back', () => {
  /*
   * The whole translation rests on these ordinals being the ones ffmpeg uses,
   * so they are checked against the command the same build produced rather
   * than asserted on their own.
   */
  it('matches the ordinals in the command’s own options', () => {
    const file = mp4([
      video({ index: 0, codec: 'hevc', codecTag: 'hvc1', language: 'eng' }),
      audio({ index: 1, codec: 'aac', language: 'ita' }),
      mainAudio({ index: 2, codec: 'aac', language: 'eng' }),
      subtitle({ index: 3, codec: 'mov_text', language: 'eng', disposition: flags({ default: true }) }),
      coverArt({ index: 4 })
    ])
    const built = buildRepairCommand({
      result: analyzeFile(file, DEFAULT_SETTINGS),
      settings: DEFAULT_SETTINGS,
      outputPath: '/out/x.mp4'
    })

    // The cover art is a video stream by the container's reckoning, so it
    // takes a video ordinal — which is exactly why `-disposition:v:1` in the
    // command refers to it.
    const art = built.outputs.find((one) => one.source.index === 4)
    expect(art?.specifier).toBe('v')
    expect(built.args).toContain(`-disposition:v:${art?.ordinal}`)

    // Every output stream appears once, and the ordinals of each type run
    // from zero with no gaps — which is what makes a lookup by ordinal safe.
    for (const specifier of ['v', 'a', 's'] as const) {
      const ordinals = built.outputs.filter((one) => one.specifier === specifier).map((one) => one.ordinal)
      expect([...ordinals].sort((a, b) => a - b)).toEqual(ordinals.map((_, index) => index))
    }
  })
})

describe('how a track is described', () => {
  it('uses the index the rest of the app shows', () => {
    const described = describeTrack(
      audio({ index: 2, codec: 'eac3', language: 'rus', channels: 6, channelLayout: '5.1(side)' })
    )
    expect(described).toBe('audio track #2 (eac3, Russian, 5.1(side))')
  })

  it('includes a track name where there is one', () => {
    expect(describeTrack(audio({ index: 3, codec: 'ac3', language: 'eng', title: 'Commentary' }))).toContain(
      '“Commentary”'
    )
  })
})
