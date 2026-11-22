import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, withDefaults } from '@shared/defaults.js'
import type { AppSettings } from '@shared/types.js'
import { paramsFor } from '@shared/plex/modules/module-params.js'
import { audioCompatibleTrack } from '@shared/plex/modules/checks/audio-compatible-track.js'

/** The compatible-audio choice a run would use: a parameter of its check, in the catalog. */
const compatibilityAudio = (settings: AppSettings): unknown =>
  paramsFor(audioCompatibleTrack, 'checks', settings).compatibilityAudio

describe('withDefaults', () => {
  it('fills everything in from nothing', () => {
    expect(withDefaults(undefined)).toEqual(DEFAULT_SETTINGS)
  })

  it('drops keys that are not settings', () => {
    const merged = withDefaults({ nonsense: 1 } as never)
    expect('nonsense' in merged).toBe(false)
  })

  /*
   * `ensureAacStereo` was a boolean until 0.3.7, when it grew a third answer.
   * Somebody who had turned it off had a reason, and an upgrade that silently
   * turned it back on would start adding tracks to their files.
   */
  describe('the compatible-audio setting, which used to be a boolean', () => {
    it('carries a saved false across as off, not as the new default', () => {
      expect(compatibilityAudio(withDefaults({ ensureAacStereo: false } as never))).toBe('off')
    })

    it('carries a saved true across as add', () => {
      expect(compatibilityAudio(withDefaults({ ensureAacStereo: true } as never))).toBe('add')
    })

    it('prefers the new setting when a file carries both', () => {
      const merged = withDefaults({ ensureAacStereo: false, compatibilityAudio: 'replace' } as never)
      expect(compatibilityAudio(merged)).toBe('replace')
    })

    it('leaves the default alone for a file that has neither', () => {
      expect(compatibilityAudio(withDefaults({}))).toBe('add')
    })
  })
})
