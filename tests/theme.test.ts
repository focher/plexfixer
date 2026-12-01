import { describe, expect, it } from 'vitest'
import { effectiveTheme, nextChoice, readThemeChoice } from '@shared/theme.js'

describe('the theme', () => {
  it('follows the system unless something else was chosen', () => {
    expect(readThemeChoice(undefined)).toBe('system')
    expect(readThemeChoice(null)).toBe('system')
    expect(readThemeChoice('sepia')).toBe('system')
    expect(readThemeChoice('dark')).toBe('dark')
    expect(readThemeChoice('light')).toBe('light')
  })

  it('is the system’s while following it, and the choice otherwise', () => {
    expect(effectiveTheme('system', true)).toBe('dark')
    expect(effectiveTheme('system', false)).toBe('light')
    expect(effectiveTheme('light', true)).toBe('light')
    expect(effectiveTheme('dark', false)).toBe('dark')
  })

  it('pins the other theme when switched away from the system, and follows it again when switched back', () => {
    // A dark Mac, following it: one press is light, pinned.
    expect(nextChoice('dark', true)).toBe('light')
    // A press from there is dark again — which is the system's, so it follows the system.
    expect(nextChoice('light', true)).toBe('system')
    // The same on a light Mac.
    expect(nextChoice('light', false)).toBe('dark')
    expect(nextChoice('dark', false)).toBe('system')
  })
})
