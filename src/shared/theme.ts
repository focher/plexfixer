/**
 * Light or dark, and who decides.
 *
 * By default the system does: the app follows the Mac's appearance, live. The
 * switch in the title bar overrides it — and switching back to whatever the
 * system is using goes back to following it, rather than pinning a choice
 * that happens to match today. So there are only ever two things on the
 * button, and no third "automatic" state to explain.
 */

export type Theme = 'light' | 'dark'
export type ThemeChoice = 'system' | Theme

const CHOICES: readonly ThemeChoice[] = ['system', 'light', 'dark']

/** A stored choice, or the default when it is missing or from somewhere else. */
export const readThemeChoice = (stored: string | null | undefined): ThemeChoice =>
  CHOICES.find((choice) => choice === stored) ?? 'system'

/** What is on screen: the choice, or the system's when the choice is to follow it. */
export const effectiveTheme = (choice: ThemeChoice, systemDark: boolean): Theme =>
  choice === 'system' ? (systemDark ? 'dark' : 'light') : choice

/** The choice after one press of the switch: the other theme, or back to the system when that is the system's. */
export function nextChoice(current: Theme, systemDark: boolean): ThemeChoice {
  const other: Theme = current === 'dark' ? 'light' : 'dark'
  return other === (systemDark ? 'dark' : 'light') ? 'system' : other
}
