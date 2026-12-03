/**
 * Deciding that a file in a watch folder is finished and worth taking.
 *
 * Two signals, in that order of trust.
 *
 * Radarr or Sonarr saying the download is complete is a *statement*: they told
 * the client to fetch it and they know what it is doing. Nothing beats it, and
 * where it exists nothing else is consulted.
 *
 * The size having stopped changing is an *inference*, and a weak one — a
 * torrent sits at full size while its last pieces arrive, and a Usenet
 * download is assembled, repaired and unpacked with a complete-looking file in
 * the middle of it. It is here because a watch folder also collects things
 * nobody told Radarr about, and refusing to touch those at all is worse than
 * waiting a minute and being nearly always right. The quiet period is settable
 * for exactly that reason.
 *
 * Everything in here is a decision about a file, made from a listing and a
 * stat. Nothing reads or writes one.
 */

import type { DownloadClaim } from './downloads.js'

/**
 * Suffixes download clients put on a file that is still being written.
 *
 * These are not media files yet whatever they are named underneath, and a
 * `.mkv.part` would otherwise look exactly like a settled `.part` nobody can
 * read. Each one is a real client's convention: qBittorrent, Chrome, aria2,
 * NZBGet, SABnzbd.
 */
export const PARTIAL_SUFFIXES: readonly string[] = [
  '.part',
  '.!qb',
  '.!ut',
  '.crdownload',
  '.incomplete',
  '.filepart',
  '.aria2',
  '.tmp',
  '.bts'
]

/** Folders this app writes into, which must never be read back as arrivals. */
export const INTAKE_WORKING_FOLDER = '.videofilefixer-intake'
export const INTAKE_HOLD_FOLDER = '.videofilefixer-hold'

export function looksPartial(fileName: string): boolean {
  const lower = fileName.toLowerCase()
  return PARTIAL_SUFFIXES.some((suffix) => lower.endsWith(suffix))
}

/** A sample folder a client leaves beside the film, which is not the film. */
const NOT_THE_FILM = /(^|[^a-z])sample([^a-z]|$)|(^|[^a-z])trailer([^a-z]|$)|(^|[^a-z])proof([^a-z]|$)/i

export function isMedia(fileName: string, extensions: readonly string[]): boolean {
  if (looksPartial(fileName)) return false
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0) return false
  const extension = fileName.slice(dot + 1).toLowerCase()
  return extensions.some((one) => one.replace(/^\./, '').toLowerCase() === extension)
}

/**
 * Whether a path lies inside one of this app's own folders.
 *
 * The staging folder and the hold folder are routinely inside, or beside, a
 * watched tree. Without this, a file written into staging is found by the next
 * round as a new arrival, converted into staging again, and the loop never
 * ends — with the hold folder it is worse, because a held file would be taken
 * back out of hold on a timer and nothing would ever stay held.
 */
export function isOurs(path: string): boolean {
  const parts = path.replace(/\\/g, '/').toLowerCase().split('/')
  return parts.includes(INTAKE_WORKING_FOLDER) || parts.includes(INTAKE_HOLD_FOLDER)
}

/** What a file looked like last time, and since when it has looked that way. */
export interface Sighting {
  sizeBytes: number
  modifiedMs?: number
  /** When it was first seen holding exactly these numbers. */
  since: number
}

/**
 * Fold what a file looks like now into what it looked like before.
 *
 * The clock restarts whenever anything moves. A file that grows for an hour
 * and then stops has been quiet for however long it has been quiet, not for an
 * hour — and a file rewritten in place to the same length is caught by the
 * modified time, which is the half that changes when the size does not.
 */
export function sight(
  previous: Sighting | undefined,
  now: { sizeBytes: number; modifiedMs?: number },
  at: number
): Sighting {
  if (previous && previous.sizeBytes === now.sizeBytes && previous.modifiedMs === now.modifiedMs) {
    return previous
  }
  return { sizeBytes: now.sizeBytes, modifiedMs: now.modifiedMs, since: at }
}

export function hasSettled(sighting: Sighting, at: number, quietMs: number): boolean {
  return at - sighting.since >= quietMs
}

/** What to do about one file this round. */
export type Readiness =
  /** Take it now. `claim` is present when a service vouched for it. */
  | { kind: 'take'; why: string; claim?: DownloadClaim }
  /** Not yet; look again next round. */
  | { kind: 'wait'; why: string }
  /** Never: it is not ours, not media, or something this app wrote. */
  | { kind: 'ignore'; why: string }
  /** The download itself failed, so there is nothing coming. */
  | { kind: 'give-up'; why: string }

export interface ReadinessOptions {
  extensions: readonly string[]
  /** How long a file nobody vouched for must hold still. */
  quietMs: number
  /**
   * Whether anything is set up to vouch for a file at all.
   *
   * With no service configured, every file falls to the quiet period and
   * saying "nothing has heard of this" about each one would be noise. With one
   * configured, the same sentence is the useful half of the answer.
   */
  anyServiceAsked: boolean
  /** Take a file no service has heard of, once it has settled. */
  takeUnclaimed: boolean
}

export function readiness(
  file: { path: string; fileName: string },
  claim: DownloadClaim | undefined,
  sighting: Sighting,
  at: number,
  options: ReadinessOptions
): Readiness {
  if (isOurs(file.path)) return { kind: 'ignore', why: 'This is one of Video File Fixer’s own working folders.' }
  if (looksPartial(file.fileName)) {
    return { kind: 'wait', why: 'Still being written — the name says it is not finished.' }
  }
  if (!isMedia(file.fileName, options.extensions)) {
    return { kind: 'ignore', why: 'Not one of the media extensions set under FFmpeg.' }
  }
  if (NOT_THE_FILM.test(file.fileName)) {
    return { kind: 'ignore', why: 'Named as a sample, trailer or proof rather than the film itself.' }
  }
  // Zero bytes is a file the client has created and not yet written into. It
  // would otherwise settle, like anything else that is not changing.
  if (sighting.sizeBytes <= 0) return { kind: 'wait', why: 'Nothing has been written into it yet.' }

  /*
   * A service that knows this download is the whole answer. Its own judgement
   * replaces the quiet period rather than being added to it: waiting a further
   * minute after Radarr has said the download is complete is waiting for
   * nothing, and that minute is per file.
   */
  if (claim) {
    const name = claim.service === 'radarr' ? 'Radarr' : 'Sonarr'
    switch (claim.state) {
      case 'downloading':
        return { kind: 'wait', why: `${name} is still downloading “${claim.title}”.` }
      case 'failed':
        return {
          kind: 'give-up',
          why: claim.problem ? `${name} reported this download as failed: ${claim.problem}` : `${name} reported this download as failed.`
        }
      case 'ready':
        return { kind: 'take', why: `${name} reports “${claim.title}” as downloaded.`, claim }
    }
  }

  if (!options.takeUnclaimed) {
    return {
      kind: 'wait',
      why: options.anyServiceAsked
        ? 'Neither Radarr nor Sonarr has this download, and unclaimed files are set to be left alone.'
        : 'Unclaimed files are set to be left alone, and nothing is set up to claim one.'
    }
  }

  if (!hasSettled(sighting, at, options.quietMs)) {
    const left = Math.max(0, Math.ceil((options.quietMs - (at - sighting.since)) / 1000))
    return {
      kind: 'wait',
      why: options.anyServiceAsked
        ? `Nothing has claimed this download, so it is being timed instead — ${left}s of quiet left.`
        : `Waiting for it to stop changing — ${left}s of quiet left.`
    }
  }

  return {
    kind: 'take',
    why: options.anyServiceAsked
      ? 'Nothing claimed this download, but it has stopped changing.'
      : 'It has stopped changing.'
  }
}
