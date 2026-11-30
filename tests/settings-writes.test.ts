import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { isLatest, newLedger, noteWrite, reconcile } from '@shared/settings-writes.js'
import type { AppSettings } from '@shared/types.js'

const settings = (overrides: Partial<AppSettings> = {}): AppSettings => ({ ...DEFAULT_SETTINGS, ...overrides })

describe('settings written as they are typed', () => {
  it('takes what the store returned when nothing else has been typed since', () => {
    const ledger = newLedger()
    const write = noteWrite(ledger, { subtitleTranslationEndpoint: 'http://nas:11434' })
    const shown = settings({ subtitleTranslationEndpoint: 'http://nas:11434' })
    const stored = settings({ subtitleTranslationEndpoint: 'http://nas:11434', concurrency: 3 })

    // The store is the truth for everything, including a setting this screen
    // never touched — another window, or a repair, may have changed it.
    expect(reconcile(ledger, shown, stored, write).concurrency).toBe(3)
  })

  it('keeps the characters typed after a write that is still in flight', () => {
    const ledger = newLedger()
    // Three keystrokes, each its own write, each answered a round trip later.
    const first = noteWrite(ledger, { subtitleTranslationEndpoint: 'h' })
    noteWrite(ledger, { subtitleTranslationEndpoint: 'ht' })
    noteWrite(ledger, { subtitleTranslationEndpoint: 'htt' })

    const shown = settings({ subtitleTranslationEndpoint: 'htt' })
    const answerToTheFirst = settings({ subtitleTranslationEndpoint: 'h' })

    // Taking that answer whole would put two characters back and move the
    // caret to the end of what was left.
    expect(reconcile(ledger, shown, answerToTheFirst, first).subtitleTranslationEndpoint).toBe('htt')
  })

  it('lets an answer that is the last word have it', () => {
    const ledger = newLedger()
    noteWrite(ledger, { subtitleTranslationEndpoint: 'h' })
    const last = noteWrite(ledger, { subtitleTranslationEndpoint: 'ht' })

    const shown = settings({ subtitleTranslationEndpoint: 'ht' })
    const stored = settings({ subtitleTranslationEndpoint: 'ht' })
    expect(reconcile(ledger, shown, stored, last).subtitleTranslationEndpoint).toBe('ht')
  })

  it('holds only the field still being typed, not the rest of the answer', () => {
    const ledger = newLedger()
    const slow = noteWrite(ledger, { remoteHost: 'plex@nas' })
    noteWrite(ledger, { remoteHost: 'plex@nas.local' })

    const shown = settings({ remoteHost: 'plex@nas.local', scratchDirectory: '/scratch' })
    const stored = settings({ remoteHost: 'plex@nas', scratchDirectory: '/fast', concurrency: 2 })

    const merged = reconcile(ledger, shown, stored, slow)
    expect(merged.remoteHost).toBe('plex@nas.local')
    // Nothing has been typed into these since, so the store wins.
    expect(merged.scratchDirectory).toBe('/fast')
    expect(merged.concurrency).toBe(2)
  })

  it('knows whether a write is the last one started, so a failure can roll back', () => {
    const ledger = newLedger()
    const first = noteWrite(ledger, { remoteHost: 'a' })
    expect(isLatest(ledger, first)).toBe(true)

    // A failed write must not put the store's copy back on screen while a
    // later keystroke is still on its way: that one will answer for itself.
    const second = noteWrite(ledger, { remoteHost: 'ab' })
    expect(isLatest(ledger, first)).toBe(false)
    expect(isLatest(ledger, second)).toBe(true)
  })
})
