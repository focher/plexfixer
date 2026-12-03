/**
 * Asking Radarr and Sonarr what is still coming down.
 *
 * A folder that a download client writes into is the one place where "is this
 * file finished?" has no good answer from the file alone. A torrent is written
 * sparsely and may sit at its full size for an hour before the last pieces
 * arrive; a Usenet download is assembled, then repaired, then unpacked, and
 * the thing you are looking at halfway through is a complete-looking file that
 * is about to be replaced. Watching the size stop changing guesses at this.
 * Radarr and Sonarr do not have to guess: they told the client to fetch it and
 * they know what state it is in.
 *
 * So the queue is the signal, and it is one call per service per round:
 * `GET /api/v3/queue` comes back paged, with `outputPath` — where the download
 * client actually put it — `status`, and `trackedDownloadState`. Written
 * against each project's own OpenAPI document (`src/Radarr.Api.V3/
 * openapi.json`, `src/Sonarr.Api.V3/openapi.json`): the enum values below are
 * copied from `QueueStatus` and `TrackedDownloadState` there, not remembered.
 *
 * What this is deliberately *not* is an import. Radarr and Sonarr do their own
 * importing, and this neither competes with that nor replaces it — it reads
 * the queue and nothing else. Every request here is a GET.
 */

import type { HttpReply, HttpRequest, MetadataMatch, ProviderProblem, ServiceCredential } from '../metadata/providers/types.js'
import { asArray, asNumber, asRecord, asText, baseUrl, isProblem, readJson } from '../metadata/providers/types.js'

/** The two services that run a download queue. */
export type DownloadService = 'radarr' | 'sonarr'

export const SERVICE_NAME: Record<DownloadService, string> = { radarr: 'Radarr', sonarr: 'Sonarr' }

/**
 * Where one queued download has got to, as far as the file is concerned.
 *
 * Three states rather than ten, because only three of them change what is
 * done with the file: it is still arriving, it has arrived, or it is not
 * going to.
 */
export type DownloadState = 'downloading' | 'ready' | 'failed'

export interface DownloadClaim {
  service: DownloadService
  /** What the service calls it, for the list. */
  title: string
  /** Where the download client wrote it, in the service's own path space. */
  outputPath: string
  state: DownloadState
  /** Why it failed, when it did. */
  problem?: string
  /**
   * What the service says this is.
   *
   * Present whenever the queue was asked to include it, which is the whole
   * reason to prefer this signal: the film or episode is already identified,
   * with no name to guess at and no second call to make.
   */
  match?: MetadataMatch
}

/*
 * `QueueStatus`, from both OpenAPI documents:
 *   unknown, queued, paused, downloading, completed, failed, warning, delay,
 *   downloadClientUnavailable, fallback
 *
 * `TrackedDownloadState`:
 *   downloading, importBlocked, importPending, importing, imported,
 *   failedPending, failed, ignored
 *
 * `completed` means the *download* finished, which is the question being
 * asked. What happens next — whether the service imports it, blocks on it, or
 * leaves it alone — is the service's business and not a reason to wait.
 */
const FINISHED_DOWNLOADING = new Set(['completed'])
const GAVE_UP = new Set(['failed'])
const GAVE_UP_STATE = new Set(['failed', 'ignored'])

function stateOf(status: string | undefined, tracked: string | undefined): DownloadState {
  const lower = (status ?? '').trim()
  if (GAVE_UP.has(lower) || GAVE_UP_STATE.has((tracked ?? '').trim())) return 'failed'
  return FINISHED_DOWNLOADING.has(lower) ? 'ready' : 'downloading'
}

/**
 * The queue, in one call.
 *
 * `pageSize` is set high on purpose: the default page is ten, and a queue of
 * forty with ten read is a watch folder where three quarters of the files look
 * unclaimed and get taken on the size-stability fallback — which is the exact
 * guess this exists to avoid. `includeUnknown*Items` keeps downloads the
 * service has not matched to anything, which are still downloads in progress
 * and still must not be touched halfway through.
 */
export function queueRequest(
  service: DownloadService,
  credential: ServiceCredential
): HttpRequest | ProviderProblem {
  const base = baseUrl(credential.url)
  const name = SERVICE_NAME[service]
  if (!base) {
    return { problem: `No ${name} address.`, hint: 'Set one under Services in Settings.', needsLogin: true }
  }
  if (!credential.apiKey) {
    return { problem: `No ${name} API key.`, hint: `Settings → General → Security in ${name}.`, needsLogin: true }
  }

  const query =
    service === 'radarr'
      ? 'pageSize=200&includeMovie=true&includeUnknownMovieItems=true'
      : 'pageSize=200&includeSeries=true&includeEpisode=true&includeUnknownSeriesItems=true'

  return {
    url: `${base}/api/v3/queue?${query}`,
    headers: { 'X-Api-Key': credential.apiKey, Accept: 'application/json' }
  }
}

function movieMatch(record: Record<string, unknown>): MetadataMatch | undefined {
  const movie = asRecord(record.movie)
  const title = movie && asText(movie.title)
  if (!movie || !title) return undefined
  const year = asNumber(movie.year)
  return {
    provider: 'radarr',
    id: String(asNumber(movie.id) ?? ''),
    kind: 'movie',
    title,
    year: year ? String(year) : undefined,
    date: asText(movie.releaseDate) ?? asText(movie.physicalRelease) ?? asText(movie.inCinemas),
    overview: asText(movie.overview),
    genres: asArray(movie.genres).map(asText).filter((genre): genre is string => Boolean(genre)),
    imdbId: asText(movie.imdbId),
    tmdbId: asNumber(movie.tmdbId),
    // The queue said what this download is. That is the service speaking about
    // a file it placed, which is the same standing a path match has — and the
    // reason nothing downstream has to guess at a title.
    pathMatch: true
  }
}

function episodeMatch(record: Record<string, unknown>): MetadataMatch | undefined {
  const series = asRecord(record.series)
  const seriesTitle = series && asText(series.title)
  if (!series || !seriesTitle) return undefined

  const episode = asRecord(record.episode)
  const season = asNumber(episode?.seasonNumber) ?? asNumber(record.seasonNumber)
  const number = asNumber(episode?.episodeNumber)
  const year = asNumber(series.year)

  return {
    provider: 'sonarr',
    id: String(asNumber(series.id) ?? ''),
    kind: 'tv',
    title: seriesTitle,
    year: year ? String(year) : undefined,
    // The episode's own air date, not the series'. A file tagged with the
    // series' first-aired date is a file whose year is wrong by six seasons.
    date: asText(episode?.airDate) ?? asText(episode?.airDateUtc),
    overview: asText(episode?.overview) ?? asText(series.overview),
    genres: asArray(series.genres).map(asText).filter((genre): genre is string => Boolean(genre)),
    imdbId: asText(series.imdbId),
    tvdbId: asNumber(series.tvdbId),
    episodeTitle: asText(episode?.title),
    season: season ?? undefined,
    episode: number ?? undefined,
    pathMatch: true
  }
}

export function readQueue(reply: HttpReply, service: DownloadService): DownloadClaim[] | ProviderProblem {
  const name = SERVICE_NAME[service]
  if (reply.status === 401) {
    return { problem: `${name} rejected the API key.`, hint: 'Check it under Services in Settings.', needsLogin: true }
  }
  if (reply.status >= 400) return { problem: `${name} answered ${reply.status}.` }

  const body = readJson(reply, name)
  if (isProblem(body)) return body

  // Paged: `QueueResourcePagingResource` wraps the rows in `records`. An older
  // or proxied install answering with a bare array is read as one too, rather
  // than reported as empty.
  const root = asRecord(body)
  const rows = root ? asArray(root.records) : asArray(body)

  const claims: DownloadClaim[] = []
  for (const row of rows) {
    const record = asRecord(row)
    if (!record) continue
    const outputPath = asText(record.outputPath)
    if (!outputPath) continue

    claims.push({
      service,
      title: asText(record.title) ?? outputPath,
      outputPath,
      state: stateOf(asText(record.status), asText(record.trackedDownloadState)),
      problem: asText(record.errorMessage),
      match: service === 'radarr' ? movieMatch(record) : episodeMatch(record)
    })
  }

  return claims
}

/* ------------------------------------------------------------------ *
 * Matching a claim to a file
 * ------------------------------------------------------------------ */

function tidy(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/**
 * Whether this queued download is the thing we are looking at.
 *
 * `outputPath` is a path in the download client's world, which is routinely a
 * different one: the client writes `/downloads/Dune.2021/` inside a container
 * and the same folder is `/Volumes/MEDIA/seedbox/Dune.2021/` here. So the
 * whole path is never compared — only the part both ends agree on, which is
 * the last segment the client chose and everything under it.
 *
 * A download may be a single file or a folder of them, and both forms turn up
 * in the same queue, so both are matched: the file itself, or anything beneath
 * a folder of that name.
 */
export function covers(outputPath: string, filePath: string): boolean {
  const name = tidy(outputPath).split('/').pop()
  if (!name) return false
  const parts = tidy(filePath).split('/')
  // The file itself, or a folder anywhere above it. `includes` rather than a
  // prefix test for the same reason the library providers use it: the roots
  // differ, the tail does not.
  return parts.includes(name)
}

/**
 * The claim covering a file, when more than one could.
 *
 * A download still running wins over one that has finished. Two claims can
 * cover the same path when a client reuses a folder name across a season pack
 * and a single episode, and of the two readings — "this is finished" and "this
 * is still being written" — only one is safe to be wrong about.
 */
export function claimFor(claims: readonly DownloadClaim[], filePath: string): DownloadClaim | undefined {
  const covering = claims.filter((claim) => covers(claim.outputPath, filePath))
  if (covering.length === 0) return undefined
  return (
    covering.find((claim) => claim.state === 'downloading') ??
    covering.find((claim) => claim.state === 'ready') ??
    covering[0]
  )
}
