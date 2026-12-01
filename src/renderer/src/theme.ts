import { useEffect, useState, useSyncExternalStore } from 'react'
import { effectiveTheme, nextChoice, readThemeChoice, type Theme, type ThemeChoice } from '@shared/theme.js'
import { readText, writeText } from './prefs.js'
import { isTauri } from './bridge/tauri.js'

const KEY = 'theme'
const DARK_QUERY = '(prefers-color-scheme: dark)'

const systemQuery = (): MediaQueryList | undefined =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : undefined

const systemIsDark = (): boolean => systemQuery()?.matches ?? false

const watchSystem = (onChange: () => void): (() => void) => {
  const query = systemQuery()
  query?.addEventListener('change', onChange)
  return () => query?.removeEventListener('change', onChange)
}

/** The choice remembered from last time, or "follow the system". */
export const storedThemeChoice = (): ThemeChoice => readThemeChoice(readText(KEY))

/**
 * Put a theme on screen: the stylesheet keys off `data-theme` on the root
 * element, and the native window is told too, so its title-bar controls and
 * the native dialogs (approving a script, say) match. Following the system,
 * the window is given no theme of its own and follows it as well.
 */
export function applyTheme(theme: Theme, choice: ThemeChoice): void {
  document.documentElement.dataset.theme = theme
  if (!isTauri()) return
  void import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) => getCurrentWindow().setTheme(choice === 'system' ? null : theme))
    .catch(() => undefined)
}

/** The theme from what was stored and what the system says now, for before the first render. */
export function applyStoredTheme(): void {
  const choice = storedThemeChoice()
  applyTheme(effectiveTheme(choice, systemIsDark()), choice)
}

/**
 * The theme on screen, and the switch. The system's appearance is followed
 * live while the choice is to follow it; the choice is remembered.
 */
export function useTheme(): { theme: Theme; choice: ThemeChoice; toggle: () => void } {
  const systemDark = useSyncExternalStore(watchSystem, systemIsDark, () => false)
  const [choice, setChoice] = useState<ThemeChoice>(storedThemeChoice)
  const theme = effectiveTheme(choice, systemDark)

  useEffect(() => {
    applyTheme(theme, choice)
    writeText(KEY, choice)
  }, [theme, choice])

  return { theme, choice, toggle: () => setChoice(nextChoice(theme, systemDark)) }
}
