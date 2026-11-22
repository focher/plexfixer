/**
 * The decisive audio question: is there one track every client can play?
 */

import { defineCheck } from '../framework.js'
import { audioCodecTier } from '../../rules.js'

export const audioCompatibleTrack = defineCheck({
  id: 'check.audio-compatible-track',
  title: 'A track every client can play',
  summary: 'Whether any one audio track is playable everywhere',
  whatItDoes:
    'Asks the question that actually decides whether a file plays without the server working: is there at ' +
    'least one audio track that every client can decode? Individual tracks being exotic does not matter if ' +
    'one ordinary track sits beside them. Having none is what forces a transcode.',
  howItWorks:
    'Looks for a single track that is both in a format everything decodes and at 5.1 channels or fewer. If ' +
    'none exists, the file is flagged, and what happens next is this check\'s "Compatible audio" choice: ' +
    'add one AAC track alongside the originals, re-encode the offending tracks in place of themselves, or ' +
    'neither — in which case the finding stays on the report as something nothing will fix.',
  ifDisabled:
    'A file whose every audio track needs converting will not be flagged, and no companion track will be ' +
    'proposed for it.',
  raises: ['audio-no-compatible-track'],

  params: {
    compatibilityAudio: {
      type: 'string',
      label: 'Compatible audio',
      help:
        'What to do with a file where not one audio track plays everywhere. Only the offending tracks are ' +
        'ever encoded — the video is copied either way. A disc rip\'s lossless track is usually the reason ' +
        'the file is as large as it is, and replacing is how you lose it.',
      options: [
        { value: 'add', label: 'Add an AAC track beside the originals, keeping them' },
        { value: 'replace', label: 'Replace the tracks with AAC — the originals are not kept' },
        { value: 'off', label: 'Neither — report it and leave the file alone' }
      ]
    },
    maxChannels: {
      type: 'number',
      label: 'Most channels a client plays',
      help: 'Above this, many clients transcode the audio rather than play it.',
      min: 1,
      max: 16
    }
  },

  run({ audio, params }) {
    if (audio.length === 0) return {}

    const hasUniversal = audio.some((s) => {
      const tier = audioCodecTier(s.codec, s.profile)
      return tier === 'universal' && s.channels <= params.maxChannels
    })
    if (hasUniversal) return {}

    return {
      signals: {
        needsCompatibilityAudio: params.compatibilityAudio === 'add',
        needsAudioReplacement: params.compatibilityAudio === 'replace'
      },
      findings: [
        {
          code: 'audio-no-compatible-track',
          severity: 'blocker',
          remedy: 'transcode',
          title: 'No universally compatible audio track',
          detail:
            'Not one audio track is AAC at 5.1 or below, so every client without a matching decoder transcodes ' +
            'audio. Adding an AAC track alongside the originals is cheap and fixes it for all of them.',
          streamIndexes: audio.map((s) => s.index)
        }
      ]
    }
  }
})
