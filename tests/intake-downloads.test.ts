/**
 * Reading Radarr's and Sonarr's download queues.
 *
 * The question asked of them is narrow — has this download finished? — and
 * everything here is about not getting it wrong in the dangerous direction.
 * Calling a download finished when it is not means converting a file that is
 * still being written, so a record that cannot be read confidently is read as
 * "still going".
 */

import { describe, expect, it } from 'vitest'
import {
  claimFor,
  covers,
  queueRequest,
  readQueue,
  type DownloadClaim
} from '@shared/intake/downloads.js'
import { isProblem, type HttpReply } from '@shared/metadata/providers/types.js'

const credential = { url: 'http://nas:7878', apiKey: 'secret' }

function reply(body: unknown, status = 200): HttpReply {
  return { status, text: JSON.stringify(body) }
}

describe('asking for the queue', () => {
  it('asks Radarr for the film beside each download', () => {
    const request = queueRequest('radarr', credential)
    if (isProblem(request)) throw new Error(request.problem)
    expect(request.url).toContain('/api/v3/queue?')
    expect(request.url).toContain('includeMovie=true')
    expect(request.headers?.['X-Api-Key']).toBe('secret')
  })

  it('asks Sonarr for the series and the episode', () => {
    const request = queueRequest('sonarr', { url: 'http://nas:8989', apiKey: 'k' })
    if (isProblem(request)) throw new Error(request.problem)
    expect(request.url).toContain('includeSeries=true')
    expect(request.url).toContain('includeEpisode=true')
  })

  /*
   * The default page is ten. A queue of forty read ten at a time leaves thirty
   * downloads looking unclaimed, which is thirty files taken on a guess.
   */
  it('asks for a page big enough to hold a real queue', () => {
    const request = queueRequest('radarr', credential)
    if (isProblem(request)) throw new Error(request.problem)
    expect(request.url).toContain('pageSize=200')
  })

  it('refuses without an address or a key', () => {
    expect(isProblem(queueRequest('radarr', { apiKey: 'k' }))).toBe(true)
    expect(isProblem(queueRequest('radarr', { url: 'http://nas:7878' }))).toBe(true)
  })
})

describe('reading the queue', () => {
  it('reads a finished download as ready, with the film attached', () => {
    const answer = readQueue(
      reply({
        records: [
          {
            title: 'Dune 2021 1080p BluRay',
            outputPath: '/downloads/Dune.2021.1080p.BluRay',
            status: 'completed',
            trackedDownloadState: 'importPending',
            movie: { id: 7, title: 'Dune', year: 2021, tmdbId: 438631, releaseDate: '2021-09-15' }
          }
        ]
      }),
      'radarr'
    )
    if (isProblem(answer)) throw new Error(answer.problem)
    expect(answer).toHaveLength(1)
    expect(answer[0].state).toBe('ready')
    expect(answer[0].match?.title).toBe('Dune')
    expect(answer[0].match?.tmdbId).toBe(438631)
    // The service placed this download, so what it says about it is a fact.
    expect(answer[0].match?.pathMatch).toBe(true)
  })

  it('reads anything not completed as still downloading', () => {
    for (const status of ['queued', 'paused', 'downloading', 'warning', 'delay', 'unknown', 'fallback']) {
      const answer = readQueue(
        reply({ records: [{ outputPath: '/d/x', status, trackedDownloadState: 'downloading' }] }),
        'radarr'
      )
      if (isProblem(answer)) throw new Error(answer.problem)
      expect(answer[0].state, status).toBe('downloading')
    }
  })

  it('reads a failed or ignored download as failed', () => {
    const failed = readQueue(
      reply({ records: [{ outputPath: '/d/x', status: 'failed', errorMessage: 'no seeds' }] }),
      'radarr'
    )
    if (isProblem(failed)) throw new Error(failed.problem)
    expect(failed[0].state).toBe('failed')
    expect(failed[0].problem).toBe('no seeds')

    const ignored = readQueue(
      reply({ records: [{ outputPath: '/d/x', status: 'completed', trackedDownloadState: 'ignored' }] }),
      'radarr'
    )
    if (isProblem(ignored)) throw new Error(ignored.problem)
    expect(ignored[0].state).toBe('failed')
  })

  it('takes the episode’s own air date, not the series’', () => {
    const answer = readQueue(
      reply({
        records: [
          {
            outputPath: '/downloads/Barry.S01E08',
            status: 'completed',
            series: { id: 3, title: 'Barry', year: 2018, tvdbId: 1, overview: 'about a hitman' },
            episode: { seasonNumber: 1, episodeNumber: 8, title: 'Know Your Truth', airDate: '2018-04-29' }
          }
        ]
      }),
      'sonarr'
    )
    if (isProblem(answer)) throw new Error(answer.problem)
    expect(answer[0].match?.date).toBe('2018-04-29')
    expect(answer[0].match?.season).toBe(1)
    expect(answer[0].match?.episode).toBe(8)
    expect(answer[0].match?.episodeTitle).toBe('Know Your Truth')
    expect(answer[0].match?.year).toBe('2018')
  })

  it('keeps a download the service has not matched to anything', () => {
    // Still a download in progress, and still must not be touched.
    const answer = readQueue(reply({ records: [{ outputPath: '/d/mystery', status: 'downloading' }] }), 'radarr')
    if (isProblem(answer)) throw new Error(answer.problem)
    expect(answer).toHaveLength(1)
    expect(answer[0].match).toBeUndefined()
  })

  it('skips a record with no output path, which names no file', () => {
    const answer = readQueue(reply({ records: [{ status: 'completed', title: 'nowhere' }] }), 'radarr')
    if (isProblem(answer)) throw new Error(answer.problem)
    expect(answer).toEqual([])
  })

  it('reads a bare array, which an older or proxied install may answer with', () => {
    const answer = readQueue(reply([{ outputPath: '/d/x', status: 'completed' }]), 'radarr')
    if (isProblem(answer)) throw new Error(answer.problem)
    expect(answer).toHaveLength(1)
  })

  it('says so when the key is refused', () => {
    const answer = readQueue(reply({}, 401), 'sonarr')
    expect(isProblem(answer) && answer.problem).toContain('Sonarr rejected the API key')
  })
})

describe('matching a download to a file on this machine', () => {
  /*
   * The download client writes `/downloads/x` inside a container and the same
   * folder is `/Volumes/MEDIA/seedbox/x` here. Comparing whole paths matches
   * nothing; comparing the part both ends chose matches everything.
   */
  it('matches through a different mount point', () => {
    expect(covers('/downloads/Dune.2021.BluRay', '/Volumes/MEDIA/seedbox/Dune.2021.BluRay/dune.mkv')).toBe(true)
  })

  it('matches a download that is a single file', () => {
    expect(covers('/downloads/dune.mkv', '/Volumes/MEDIA/seedbox/dune.mkv')).toBe(true)
  })

  it('matches on Windows separators', () => {
    expect(covers('C:\\downloads\\Dune.2021', '/Volumes/MEDIA/seedbox/Dune.2021/dune.mkv')).toBe(true)
  })

  it('does not match a different download', () => {
    expect(covers('/downloads/Heat.1995', '/Volumes/MEDIA/seedbox/Dune.2021/dune.mkv')).toBe(false)
  })

  it('does not match on a partial name', () => {
    expect(covers('/downloads/Dune', '/Volumes/MEDIA/seedbox/Dune.2021/dune.mkv')).toBe(false)
  })

  /*
   * Of "this is finished" and "this is still being written", only one is safe
   * to be wrong about, so an in-progress claim beats a finished one.
   */
  it('prefers a download still running when two claims cover one file', () => {
    const claims: DownloadClaim[] = [
      { service: 'radarr', title: 'old', outputPath: '/downloads/Pack', state: 'ready' },
      { service: 'sonarr', title: 'new', outputPath: '/downloads/Pack', state: 'downloading' }
    ]
    expect(claimFor(claims, '/media/Pack/one.mkv')?.state).toBe('downloading')
  })

  it('is undefined when nothing has heard of the file', () => {
    expect(claimFor([], '/media/Pack/one.mkv')).toBeUndefined()
  })
})
