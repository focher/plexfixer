/** Display helpers shared across the UI. */

export function formatDuration(seconds: number | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return '—'
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  return `${minutes}:${String(secs).padStart(2, '0')}`
}

export function formatBitrate(bitsPerSecond: number | undefined): string {
  if (bitsPerSecond == null || !Number.isFinite(bitsPerSecond) || bitsPerSecond <= 0) return '—'
  if (bitsPerSecond >= 1_000_000) return `${(bitsPerSecond / 1_000_000).toFixed(1)} Mbps`
  return `${Math.round(bitsPerSecond / 1000)} kbps`
}

/** Shorten a long path for display, keeping the filename intact. */
export function shortenPath(path: string, maxSegments = 3): string {
  const separator = path.includes('\\') ? '\\' : '/'
  const segments = path.split(separator).filter(Boolean)
  if (segments.length <= maxSegments) return path
  return `…${separator}${segments.slice(-maxSegments).join(separator)}`
}

export function parentDirectory(path: string): string {
  const separator = path.includes('\\') ? '\\' : '/'
  const index = path.lastIndexOf(separator)
  return index > 0 ? path.slice(0, index) : path
}

export { formatAgo } from '@shared/time.js'
export { formatAudioCodec, formatBytes, formatVideoCodec } from '@shared/display.js'

/**
 * How long ago something happened, in the shortest honest form.
 *
 * Seconds up to a minute, then minutes, then hours — nobody watching a file
 * being converted wants "0h 3m 12s", and nobody coming back the next morning
 * wants "41,312s".
 */
export function formatAge(since: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - since) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}
