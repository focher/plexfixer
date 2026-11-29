/**
 * Which track is written first, which is the only thing every client agrees on.
 *
 * A default flag is a statement in the file's header, and a client is free to
 * ignore it. Plenty do: they play whichever audio track comes first and never
 * look at the flags at all. So a file can be flagged perfectly and still open
 * in Hungarian, or on the director's commentary, on half the devices in a
 * house — and the flags look right to anyone who goes looking for the cause.
 *
 * The order is the second statement of the same thing, for the clients that
 * cannot hear the first. This check works out whether the track that should
 * play is the one written first, and whether the subtitle that should come up
 * is the first of its kind.
 *
 * It is deliberately reluctant. Moving a track to the front means rewriting
 * the whole file, and a file whose first two audio tracks are both the film in
 * English plays correctly whichever one a client picks. So a reorder is only
 * asked for where the first track would genuinely play as the wrong thing: a
 * different language, a commentary, or image subtitles that would be burned
 * into the picture.
 */

import type { CheckModule, ScanSignals } from '../framework.js'
import { UNDEFINED_LANGUAGE, isUndefinedLanguage, languageName, normalizeLanguage } from '../../../languages.js'
import { isImageSubtitle } from '../../rules.js'
import { isCommentaryTrack, looksForced, looksSdh } from '../../tracks.js'
import { effectiveLanguage } from './track-language.js'
import type { AudioStream, Finding, SubtitleStream } from '../../../types.js'

/** The first of these that names a real language, or undefined if none does. */
function firstKnown(...tags: (string | undefined)[]): string | undefined {
  for (const tag of tags) {
    if (tag == null || isUndefinedLanguage(tag)) continue
    const normalized = normalizeLanguage(tag)
    if (normalized !== UNDEFINED_LANGUAGE) return normalized
  }
  return undefined
}

export const trackOrder: CheckModule = {
  id: 'check.track-order',
  title: 'Which track comes first',
  summary: 'Whether the track that should play is the one written first',
  whatItDoes:
    'Checks that the audio track which should play is the first one in the file, and that the subtitle track ' +
    'which should come up is the first of its kind. Many Plex clients ignore the default flag entirely and ' +
    'simply play whichever track comes first, which is why a file with all its flags set correctly can still ' +
    'start in the wrong language, or on the commentary, on half the devices in a house.',
  howItWorks:
    'Works out what language the film is in — the video track’s own tag, the one it is about to be given, or ' +
    'the one you set by hand — and then asks whether the track that should play is already at the front. It ' +
    'only asks for a move where the first track would really play as the wrong thing: a different language, a ' +
    'commentary or descriptive-audio track, or image subtitles where a text track in the right language ' +
    'exists. Two tracks in the same language, neither of them a commentary, are left in the order they are: ' +
    'moving a track means rewriting the whole file, and that one buys nothing.',
  ifDisabled:
    'Track order is left exactly as it is. The default flags are still corrected, so clients that read them ' +
    'play the right track — and the ones that do not keep playing whatever happens to be first.',
  raises: ['video-language-missing', 'audio-order-first-wrong', 'subtitle-order-first-wrong'],

  run({ video, audio, subtitles, settings, edits, primary, state }) {
    const findings: Finding[] = []
    const signals: ScanSignals = {}
    const kept = <T extends { index: number }>(streams: readonly T[]): T[] =>
      streams.filter((stream) => !state.dropStreams.includes(stream.index))

    /* --- what language is this film in? ------------------------------- */

    const videoTrack = video[0]
    // By hand first: somebody who has typed a language into the metadata
    // screen has settled the question, whatever the file says.
    const videoLanguage = firstKnown(
      videoTrack ? edits?.tracks?.[videoTrack.index]?.language : undefined,
      videoTrack ? effectiveLanguage(videoTrack, state.trackChanges) : undefined,
      primary.language
    )
    if (videoLanguage) signals.videoLanguage = videoLanguage

    if (videoTrack && !videoLanguage) {
      findings.push({
        code: 'video-language-missing',
        severity: 'warning',
        remedy: 'manual',
        title: 'The file does not say what language it is in',
        detail:
          'The video track carries no language tag, and there is nothing else in the file to work one out ' +
          'from — no audio track is tagged either. Set the video track’s language on the metadata screen ' +
          '(Edit metadata…) and the audio and subtitle tracks can be ordered to match it.',
        streamIndexes: [videoTrack.index]
      })
    }

    /* --- the audio track that should be first ------------------------- */

    const audioTracks = kept(audio)
    const firstAudio = audioTracks[0]
    // Whatever the default-audio check chose; failing that — it can be switched
    // off — the file's own flag, but only when exactly one track carries it.
    const flagged = audioTracks.filter((stream) => stream.disposition.default)
    const shouldPlayIndex = state.defaultAudioIndex ?? (flagged.length === 1 ? flagged[0].index : undefined)
    const shouldPlay = audioTracks.find((stream) => stream.index === shouldPlayIndex)

    if (firstAudio && shouldPlay && shouldPlay.index !== firstAudio.index) {
      const languageOf = (stream: AudioStream): string =>
        normalizeLanguage(effectiveLanguage(stream, state.trackChanges))
      const firstLanguage = languageOf(firstAudio)
      const playedLanguage = languageOf(shouldPlay)
      const wrongLanguage = firstLanguage !== playedLanguage
      const aside = isCommentaryTrack(firstAudio) || firstAudio.disposition.visualImpaired

      if (wrongLanguage || aside) {
        signals.firstAudioIndex = shouldPlay.index
        findings.push({
          code: 'audio-order-first-wrong',
          severity: 'warning',
          remedy: 'lossless',
          title: wrongLanguage
            ? `The first audio track is ${languageName(firstLanguage)}, not ${languageName(playedLanguage)}`
            : `The first audio track is a ${firstAudio.disposition.visualImpaired ? 'descriptive-audio' : 'commentary'} track`,
          detail:
            `Track #${firstAudio.index} comes first, but track #${shouldPlay.index} is the one that should ` +
            'play. Clients that read the default flag will get it right; the many that ignore it play the ' +
            'first track they find. Writing the right track first makes the file behave the same way ' +
            'everywhere.',
          streamIndexes: [firstAudio.index, shouldPlay.index]
        })
      }
    }

    /* --- the subtitle track that should be first ---------------------- */

    const subtitleTracks = kept(subtitles)
    const firstSubtitle = subtitleTracks[0]
    if (firstSubtitle) {
      const languageOf = (stream: SubtitleStream): string =>
        normalizeLanguage(effectiveLanguage(stream, state.trackChanges))
      const preferred = normalizeLanguage(settings.preferredSubtitleLanguage)

      // The one chosen to come up on its own, if any was. Otherwise the best
      // readable track in the language the viewer asked for: an ordinary track
      // ahead of a hearing-impaired one, and a forced track last of the three,
      // since it holds only the signs.
      const readable = subtitleTracks.filter((s) => !isImageSubtitle(s.codec) && languageOf(s) === preferred)
      const wanted =
        subtitleTracks.find((s) => s.index === state.defaultSubtitleIndex) ??
        readable.find((s) => !looksForced(s) && !looksSdh(s)) ??
        readable.find((s) => !looksForced(s)) ??
        readable[0]

      if (wanted && wanted.index !== firstSubtitle.index) {
        const wrongLanguage = languageOf(firstSubtitle) !== languageOf(wanted)
        // An image track first is worse than a merely foreign one: a client
        // that turns it on makes Plex burn it into the picture, which is a
        // full video transcode for every viewer.
        const burnsIn = isImageSubtitle(firstSubtitle.codec) && !isImageSubtitle(wanted.codec)

        if (wrongLanguage || burnsIn) {
          signals.firstSubtitleIndex = wanted.index
          findings.push({
            code: 'subtitle-order-first-wrong',
            severity: 'info',
            remedy: 'lossless',
            title: burnsIn
              ? 'The first subtitle track is an image track'
              : `The first subtitle track is ${languageName(languageOf(firstSubtitle))}, not ${languageName(languageOf(wanted))}`,
            detail: burnsIn
              ? `Subtitle track #${firstSubtitle.index} is a picture of the words rather than the words, so a ` +
                'client that turns on the first track it finds makes Plex burn it into the video — a full ' +
                `re-encode for every viewer. Track #${wanted.index} is text and says the same thing.`
              : `A client that turns on the first subtitle track it finds gets track #${firstSubtitle.index}, ` +
                `which is not in the language you asked for. Track #${wanted.index} is.`,
            streamIndexes: [firstSubtitle.index, wanted.index]
          })
        }
      }
    }

    return { findings, signals }
  }
}
