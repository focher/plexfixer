/**
 * Which write last touched each setting.
 *
 * Settings are saved as they are typed: every character in a text field is its
 * own round trip to the store, and the store answers each one with the whole
 * of what it now holds. Two things follow, and both of them used to be bugs.
 *
 * The first is the caret. The field on screen is controlled by the settings
 * the app is holding, so those have to change in the same tick as the
 * keystroke; a value that arrives a round trip later is a value React puts
 * back onto the element, and a text box whose value is assigned puts the caret
 * at the end. The screen is therefore updated from the patch, immediately,
 * before the write is sent.
 *
 * The second is this file. Those answers are separate round trips and need not
 * come back in the order they were sent, and each one carries a copy of every
 * setting — including the field still being typed into, as it was several
 * characters ago. Taking an answer whole would put that older text back. So
 * each write is numbered, the number is recorded against every key it
 * touches, and an answer is allowed to set a key only if no later write has
 * claimed it.
 */

import type { AppSettings } from './types.js'

export type WriteLedger = {
  /** The number given to the last write started. */
  issued: number
  /** For each setting, the write that last touched it. */
  touchedBy: Map<keyof AppSettings, number>
}

export function newLedger(): WriteLedger {
  return { issued: 0, touchedBy: new Map() }
}

/** Number a write about to be sent, and record what it claims. */
export function noteWrite(ledger: WriteLedger, patch: Partial<AppSettings>): number {
  const write = ++ledger.issued
  for (const key of Object.keys(patch) as (keyof AppSettings)[]) ledger.touchedBy.set(key, write)
  return write
}

/** Whether a write is the most recent one started. */
export function isLatest(ledger: WriteLedger, write: number): boolean {
  return ledger.issued === write
}

/**
 * The settings to show once `write` has been answered with `stored`.
 *
 * Everything the store returned, except the settings a later keystroke has
 * already changed: those writes are still on their way, and their fields keep
 * what is on screen.
 */
export function reconcile(
  ledger: WriteLedger,
  shown: AppSettings,
  stored: AppSettings,
  write: number
): AppSettings {
  const merged = { ...stored }
  for (const [key, touchedBy] of ledger.touchedBy) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (touchedBy > write) (merged as any)[key] = shown[key]
  }
  return merged
}
