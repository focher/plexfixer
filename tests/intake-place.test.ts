/**
 * Where an arrival belongs, and when it belongs nowhere.
 *
 * The second half matters more than the first. A file whose name cannot be
 * worked out must not reach the library under the name it arrived with —
 * `the.movie.2019.1080p.x264-GROUP` in a folder of the same is exactly the
 * mess the intake exists to prevent, and a file held in a folder with a reason
 * attached costs one look where a wrongly named one costs a search.
 */

import { describe, expect, it } from 'vitest'
import { placementFor, seasonFolder, seriesFolder } from '@shared/intake/place.js'
import { complianceOf } from '@shared/intake/compliance.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { audio, flags, mainAudio, mkv, mp4, subtitle, video } from './fixtures.js'

const join = (...parts: string[]): string => parts.filter(Boolean).join('/')
const isAbsolute = (value: string): boolean => value.startsWith('/')

const roots = { movies: '/library/Movies', series: '/library/TV Shows' }
const templates = {
  movie: '{title} ({year})',
  episode: '{show} - S{season}E{episode} - {title}'
}

const base = { roots, templates, join, isAbsolute, sourceStem: 'the.movie.2019.1080p.x264-GROUP' }

describe('a film', () => {
  it('goes in a folder of its own, named the same as the film', () => {
    const where = placementFor({
      ...base,
      isEpisode: false,
      tags: { title: 'Dune', date: '2021-09-15' }
    })
    expect(where).toEqual({
      kind: 'ok',
      directory: '/library/Movies/Dune (2021)',
      stem: 'Dune (2021)',
      isEpisode: false
    })
  })

  it('has its colons turned into something a filesystem will take', () => {
    const where = placementFor({
      ...base,
      isEpisode: false,
      tags: { title: 'Mission: Impossible', date: '1996' }
    })
    expect(where.kind === 'ok' && where.stem).toBe('Mission - Impossible (1996)')
  })

  /* The whole rule this module exists for. */
  it('is refused rather than filed under the name it arrived with', () => {
    const where = placementFor({ ...base, isEpisode: false, tags: { title: 'Dune' } })
    expect(where.kind).toBe('problem')
    expect(where.kind === 'problem' && where.why).toContain('{year}')
    expect(where.kind === 'problem' && where.why).toContain('held')
  })

  it('is refused when no film folder is set', () => {
    const where = placementFor({
      ...base,
      roots: { movies: '', series: '/library/TV Shows' },
      isEpisode: false,
      tags: { title: 'Dune', date: '2021' }
    })
    expect(where.kind === 'problem' && where.why).toContain('No film folder is set')
  })

  it('is refused when the folder set is not an absolute path', () => {
    const where = placementFor({
      ...base,
      roots: { movies: 'Movies', series: '' },
      isEpisode: false,
      tags: { title: 'Dune', date: '2021' }
    })
    expect(where.kind).toBe('problem')
  })
})

describe('an episode', () => {
  it('goes under the series and the season, the way Plex reads them', () => {
    const where = placementFor({
      ...base,
      isEpisode: true,
      seriesYear: '2018',
      tags: { show: 'Barry', season_number: '1', episode_id: '8', title: 'Know Your Truth' }
    })
    expect(where).toEqual({
      kind: 'ok',
      directory: '/library/TV Shows/Barry (2018)/Season 01',
      stem: 'Barry - S1E8 - Know Your Truth',
      isEpisode: true
    })
  })

  it('drops the year from the folder when nothing says one', () => {
    const where = placementFor({
      ...base,
      isEpisode: true,
      tags: { show: 'Barry', season_number: '2', episode_id: '1', title: 'The Power of No' }
    })
    expect(where.kind === 'ok' && where.directory).toBe('/library/TV Shows/Barry/Season 02')
  })

  it('is refused when the pattern cannot be filled in', () => {
    const where = placementFor({
      ...base,
      isEpisode: true,
      tags: { season_number: '1', episode_id: '8', title: 'Know Your Truth' }
    })
    expect(where.kind === 'problem' && where.why).toContain('{show}')
    expect(where.kind === 'problem' && where.why).toContain('held')
  })

  /*
   * A pattern that names no series still needs a series folder to go in, so
   * the folder is checked separately from the file's own name.
   */
  it('is refused when nothing said which series it is, even if the name works', () => {
    const where = placementFor({
      ...base,
      templates: { ...templates, episode: 'S{season}E{episode} - {title}' },
      isEpisode: true,
      tags: { season_number: '1', episode_id: '8', title: 'Know Your Truth' }
    })
    expect(where.kind === 'problem' && where.why).toContain('which series')
  })

  it('is refused when the name works but nothing said which season', () => {
    const where = placementFor({
      ...base,
      templates: { ...templates, episode: '{show} - {title}' },
      isEpisode: true,
      tags: { show: 'Barry', title: 'Know Your Truth' }
    })
    expect(where.kind === 'problem' && where.why).toContain('which season')
  })

  it('is refused when nothing said which season it is', () => {
    const where = placementFor({
      ...base,
      isEpisode: true,
      tags: { show: 'Barry', episode_id: '8', title: 'Know Your Truth' }
    })
    // The pattern fails first, which is the same refusal for the same reason.
    expect(where.kind).toBe('problem')
  })
})

describe('the season folder', () => {
  it('pads to two digits, which is what sorts correctly', () => {
    expect(seasonFolder(1)).toBe('Season 01')
    expect(seasonFolder(12)).toBe('Season 12')
  })

  /* Plex looks for `Specials`, and will not find them under `Season 00`. */
  it('calls season zero Specials', () => {
    expect(seasonFolder(0)).toBe('Specials')
  })

  it('scrubs a series name a filesystem would refuse', () => {
    expect(seriesFolder('S.W.A.T.: Firefight', '2011')).toBe('S.W.A.T. - Firefight (2011)')
  })
})

describe('whether a converted arrival may be placed', () => {
  const clean = mp4([video({ language: 'eng' }), mainAudio({ index: 1, codec: 'aac', language: 'eng' })], {
    faststart: true
  })

  it('places a file the rules have nothing left to say about', () => {
    const verdict = complianceOf(analyzeFile(clean, DEFAULT_SETTINGS))
    expect(verdict).toEqual({ ok: true, reasons: [] })
  })

  /*
   * The check that catches the quiet failures: the job reported success and
   * the rules still want something done.
   */
  it('holds a file the rules still want work on', () => {
    const stillMkv = mkv([video({ language: 'eng' }), mainAudio({ index: 1, codec: 'aac', language: 'eng' })])
    const verdict = complianceOf(analyzeFile(stillMkv, DEFAULT_SETTINGS))
    expect(verdict.ok).toBe(false)
    expect(verdict.reasons.join(' ')).toContain('still want')
  })

  it('holds a file with something no repair fixes, and says what', () => {
    const noAudio = mp4([video({ language: 'eng' })], { faststart: true })
    const verdict = complianceOf(analyzeFile(noAudio, { ...DEFAULT_SETTINGS, compatibilityAudio: 'off' }))
    expect(verdict.ok).toBe(false)
    expect(verdict.reasons.length).toBeGreaterThan(0)
  })

  /* An advisory note is the rules saying "worth knowing", not "wrong". */
  it('does not hold a file over a note that calls for nothing', () => {
    const withNotes = mp4(
      [
        video({ language: 'eng' }),
        mainAudio({ index: 1, codec: 'aac', language: 'eng' }),
        subtitle({ index: 2, codec: 'mov_text', language: 'eng', disposition: flags({ default: true }) })
      ],
      { faststart: true }
    )
    const result = analyzeFile(withNotes, DEFAULT_SETTINGS)
    // Only meaningful while this file really does carry notes and no plan.
    expect(result.plan.strategy).toBe('none')
    expect(result.findings.length).toBeGreaterThan(0)
    expect(complianceOf(result).ok).toBe(true)
  })

  it('holds a file that could not be read back at all', () => {
    const result = analyzeFile(mp4([video(), audio({ index: 1 })]), DEFAULT_SETTINGS)
    const verdict = complianceOf({ ...result, verdict: 'error' })
    expect(verdict.ok).toBe(false)
    expect(verdict.reasons[0]).toContain('could not be read back')
  })
})
