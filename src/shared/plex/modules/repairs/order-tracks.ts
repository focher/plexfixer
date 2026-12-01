/**
 * Writing the right track first, for the clients that read nothing else.
 */

import type { RepairModule } from '../framework.js'
import { UNDEFINED_LANGUAGE, isUndefinedLanguage, languageName, normalizeLanguage } from '../../../languages.js'
import { effectiveLanguage } from '../checks/track-language.js'
import type { AudioStream, FirstTracks, SubtitleStream } from '../../../types.js'

export const orderTracks: RepairModule = {
  id: 'repair.order-tracks',
  writes: 'remux',
  title: 'Put the right track first',
  summary: 'Writes the track that should play as the first one in the file',
  whatItDoes:
    'Rewrites the file with the audio track that should play written first, and the subtitle track that ' +
    'should come up written first among the subtitles. Nothing is dropped and nothing is re-encoded — the ' +
    'same tracks come out in a different order, with their flags set as well. The flag is for the clients ' +
    'that read it and the order is for the ones that do not.',
  howItWorks:
    'The track named by the order check is moved to the front of its own kind and everything else keeps the ' +
    'order it had, so a file with five audio tracks comes back with the same five. Because stream order is ' +
    'part of how the file is laid out rather than something written in its header, this is a full rewrite: ' +
    'the quick header edit that fixes a language tag in place cannot move a track.',
  ifDisabled:
    'The order check still reports a file whose first track is the wrong one, and the flags are still ' +
    'corrected, but nothing is moved — so clients that ignore the flags keep playing the first track.',
  answers: ['audio-order-first-wrong', 'subtitle-order-first-wrong'],

  run({ audio, subtitles, state, trackChanges }) {
    const first: FirstTracks = {}
    if (state.firstAudioIndex != null) first.audioStreamIndex = state.firstAudioIndex
    if (state.firstSubtitleIndex != null) first.subtitleStreamIndex = state.firstSubtitleIndex
    if (first.audioStreamIndex == null && first.subtitleStreamIndex == null) return {}

    /**
     * "put the Japanese audio track first", or "put the main audio track
     * first" for a track with no language worth naming. The language is the
     * one the track will carry once the repair is written, not the one it has
     * now: a track being retagged is described as what it is about to be.
     */
    const phrase = (
      index: number,
      kind: 'audio' | 'subtitle',
      streams: readonly (AudioStream | SubtitleStream)[]
    ): string => {
      const stream = streams.find((one) => one.index === index)
      const language = stream ? normalizeLanguage(effectiveLanguage(stream, trackChanges)) : UNDEFINED_LANGUAGE
      const name = isUndefinedLanguage(language) ? 'main' : languageName(language)
      return `put the ${name} ${kind} track first`
    }

    const remuxParts: string[] = []
    if (first.audioStreamIndex != null) remuxParts.push(phrase(first.audioStreamIndex, 'audio', audio))
    if (first.subtitleStreamIndex != null) {
      remuxParts.push(phrase(first.subtitleStreamIndex, 'subtitle', subtitles))
    }

    return { strategy: 'remux', remuxParts, plan: { firstTracks: first } }
  }
}
