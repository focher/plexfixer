/**
 * Looking a film up.
 *
 * The request itself is made in Rust and is not tested here; everything that
 * decides *what* is asked for and what the answer means is, because that is
 * where being wrong produces a file confidently labelled as the wrong film.
 */

import { describe, expect, it } from 'vitest'
import {
  authHeader,
  detailsUrl,
  episodeTags,
  episodeUrl,
  guessEpisode,
  guessTitle,
  parseEpisode,
  parseDetails,
  parseSearch,
  readCredential,
  searchUrl,
  tagsFromMatch,
  type TmdbCredential
} from '@shared/tmdb.js'

const KEY = readCredential('abcdef0123456789abcdef0123456789')!
const TOKEN = readCredential('eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ4In0.c2lnbmF0dXJl')!

describe('the address asked for', () => {
  it('searches for a film by name', () => {
    const url = new URL(searchUrl(KEY, 'movie', 'Casino Royale'))
    expect(url.origin + url.pathname).toBe('https://api.themoviedb.org/3/search/movie')
    expect(url.searchParams.get('query')).toBe('Casino Royale')
    expect(url.searchParams.get('api_key')).toBe(KEY.value)
    expect(url.searchParams.get('year')).toBeNull()
  })

  it('narrows by year when there is one', () => {
    expect(new URL(searchUrl(KEY, 'movie', 'Casino Royale', '2006')).searchParams.get('year')).toBe('2006')
    expect(new URL(searchUrl(KEY, 'tv', 'Sherlock', '2010')).searchParams.get('first_air_date_year')).toBe('2010')
  })

  it('leaves out a year that is not one, rather than finding nothing', () => {
    // A year the search cannot use narrows the results to none, which reads
    // as "there is no such film" instead of "that was not a year".
    expect(new URL(searchUrl(KEY, 'movie', 'Heat', 'nineteen ninety five')).searchParams.get('year')).toBeNull()
    expect(new URL(searchUrl(KEY, 'movie', 'Heat', '95')).searchParams.get('year')).toBeNull()
  })

  it('escapes what it is given', () => {
    const url = new URL(searchUrl(KEY, 'movie', 'Fast & Furious'))
    expect(url.searchParams.get('query')).toBe('Fast & Furious')
    expect(url.toString()).toContain('Fast+%26+Furious')
  })

  it('asks for one title in full', () => {
    const url = new URL(detailsUrl(KEY, 'movie', 36557))
    expect(url.origin + url.pathname).toBe('https://api.themoviedb.org/3/movie/36557')
  })

  it('only ever addresses the one host', () => {
    for (const built of [searchUrl(KEY, 'movie', '../../evil'), detailsUrl(KEY, 'tv', 1)]) {
      expect(built.startsWith('https://api.themoviedb.org/3/')).toBe(true)
    }
  })
})

describe('which credential was pasted in', () => {
  it('reads a 32-character API key', () => {
    expect(readCredential('abcdef0123456789abcdef0123456789')).toEqual({
      kind: 'key',
      value: 'abcdef0123456789abcdef0123456789'
    })
  })

  it('reads a read access token by its shape', () => {
    expect(readCredential('  eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ4In0.c2ln  ')).toEqual({
      kind: 'token',
      value: 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ4In0.c2ln'
    })
  })

  it('has nothing to say about an empty box', () => {
    expect(readCredential('')).toBeUndefined()
    expect(readCredential('   ')).toBeUndefined()
  })

  it('guesses key for anything else, which fails with a message rather than in silence', () => {
    expect(readCredential('something-else')?.kind).toBe('key')
  })

  it('sends a token in a header and a key in the query, never the other way round', () => {
    expect(authHeader(TOKEN)).toBe(`Bearer ${TOKEN.value}`)
    expect(authHeader(KEY)).toBeUndefined()

    // A token must not end up in a URL: anything that logs one would keep it.
    const withToken = searchUrl(TOKEN, 'movie', 'Heat')
    expect(withToken).not.toContain(TOKEN.value)
    expect(new URL(withToken).searchParams.get('api_key')).toBeNull()
    expect(new URL(withToken).searchParams.get('query')).toBe('Heat')

    expect(searchUrl(KEY, 'movie', 'Heat')).toContain(KEY.value)
  })

  it('builds a details address for a token with no query string at all', () => {
    expect(detailsUrl(TOKEN, 'movie', 36557)).toBe('https://api.themoviedb.org/3/movie/36557')
  })
})

describe('reading what comes back', () => {
  const body = JSON.stringify({
    results: [
      { id: 36557, title: 'Casino Royale', release_date: '2006-11-14', overview: 'Bond earns his licence.' },
      { id: 1, title: 'Casino Royale', release_date: '1967-04-13', overview: 'The other one.' },
      { id: 2, overview: 'No name, so no use to anybody.' },
      { title: 'No id either' },
      'not even an object'
    ]
  })

  it('keeps the order the database sent', () => {
    const matches = parseSearch(body, 'movie')
    expect(matches.map((match) => match.year)).toEqual(['2006', '1967'])
  })

  it('drops anything that could not be picked', () => {
    expect(parseSearch(body, 'movie')).toHaveLength(2)
  })

  it('reads a series by the name a series has', () => {
    const tv = JSON.stringify({ results: [{ id: 19885, name: 'Sherlock', first_air_date: '2010-07-25' }] })
    expect(parseSearch(tv, 'tv')[0]).toMatchObject({ title: 'Sherlock', year: '2010' })
  })

  it('does not fall over on an answer it did not expect', () => {
    expect(parseSearch('{}', 'movie')).toEqual([])
    expect(parseSearch('{"results":"nope"}', 'movie')).toEqual([])
    expect(parseSearch('null', 'movie')).toEqual([])
  })

  it('takes the genres from a title in full', () => {
    const details = JSON.stringify({
      id: 36557,
      title: 'Casino Royale',
      release_date: '2006-11-14',
      overview: 'Bond earns his licence.',
      genres: [{ id: 28, name: 'Action' }, { id: 12, name: 'Adventure' }, { id: 99 }]
    })
    expect(parseDetails(details, 'movie')?.genres).toEqual(['Action', 'Adventure'])
  })

  it('says nothing rather than something wrong when the answer is unusable', () => {
    expect(parseDetails('{"overview":"orphan"}', 'movie')).toBeUndefined()
  })
})

describe('what a match would write', () => {
  it('writes the title, the date, the summary and the genres', () => {
    expect(
      tagsFromMatch({
        id: 1,
        kind: 'movie',
        title: 'Casino Royale',
        date: '2006-11-14',
        year: '2006',
        overview: 'Bond earns his licence.',
        genres: ['Action', 'Adventure']
      })
    ).toEqual({
      title: 'Casino Royale',
      date: '2006-11-14',
      description: 'Bond earns his licence.',
      genre: 'Action, Adventure'
    })
  })

  it('falls back to the year when that is all there is', () => {
    expect(tagsFromMatch({ id: 1, kind: 'movie', title: 'X', year: '1999', overview: '' })).toEqual({
      title: 'X',
      date: '1999'
    })
  })

  it('leaves out what the database did not say', () => {
    expect(tagsFromMatch({ id: 1, kind: 'movie', title: 'X', overview: '' })).toEqual({ title: 'X' })
  })
})

describe('guessing what to search for', () => {
  it('takes the title and the year off a release name', () => {
    expect(guessTitle('Casino.Royale.2006.1080p.BluRay.x264.mkv')).toEqual({
      title: 'Casino Royale',
      year: '2006'
    })
  })

  it('handles the bracketed form Plex asks for', () => {
    expect(guessTitle('Casino Royale (2006).m4v')).toEqual({ title: 'Casino Royale', year: '2006' })
  })

  it('stops at the encoding noise even without a year', () => {
    expect(guessTitle('Heat.1080p.WEB-DL.DDP5.1.mkv')).toEqual({ title: 'Heat', year: undefined })
  })

  it('leaves a plain name alone', () => {
    expect(guessTitle('Heat.mkv')).toEqual({ title: 'Heat', year: undefined })
    expect(guessTitle('The Good, the Bad and the Ugly.mkv').title).toBe('The Good, the Bad and the Ugly')
  })

  it('does not mistake a number in a title for the year', () => {
    // Two numbers that look like years, and only one of them is one.
    expect(guessTitle('Blade Runner 2049 (2017).mkv')).toEqual({ title: 'Blade Runner 2049', year: '2017' })
    expect(guessTitle('2012 (2009).mkv')).toEqual({ title: '2012', year: '2009' })
    expect(guessTitle('1917 (2019).mkv')).toEqual({ title: '1917', year: '2019' })
  })

  it('takes the last year when there are no brackets to go by', () => {
    expect(guessTitle('Blade.Runner.2049.2017.1080p.BluRay.mkv')).toEqual({
      title: 'Blade Runner 2049',
      year: '2017'
    })
  })

  it('cannot tell a title that is a year from a release year, and says so by guessing', () => {
    // `1917.mkv` is either the film or a mislabelled release. Nothing short of
    // asking can tell, and the search box is editable for exactly this.
    expect(guessTitle('1917.mkv')).toEqual({ title: '', year: '1917' })
  })

  it('takes a bracketed release date, not just a bracketed year', () => {
    expect(guessTitle('Casino Royale (2006-11-14).mkv')).toEqual({ title: 'Casino Royale', year: '2006' })
    expect(guessTitle('Casino Royale [2006.11.14].mkv')).toEqual({ title: 'Casino Royale', year: '2006' })
    expect(guessTitle('Casino Royale (2006-11).m4v')).toEqual({ title: 'Casino Royale', year: '2006' })
  })

  it('does not leave the bracket behind when the year is cut out of one', () => {
    // The bug this is here for: a date written day-first is not a bracketed
    // year, so the year is found bare — inside a bracket that then has
    // nothing to close it.
    expect(guessTitle('Casino Royale (14-11-2006).mkv')).toEqual({ title: 'Casino Royale', year: '2006' })
    expect(guessTitle('Casino Royale [14 November 2006].mkv')).toEqual({
      title: 'Casino Royale',
      year: '2006'
    })
    expect(guessTitle('Casino.Royale.(2006.11.14).1080p.mkv').title).toBe('Casino Royale')
  })

  it('prefers a bracketed date over a later bare year', () => {
    // The bracketed one is the release; the bare one is whoever remastered
    // it. Reading the date as a date is the only way to tell them apart.
    expect(guessTitle('Casino Royale (2006-11-14) 2019 Remaster.mkv')).toEqual({
      title: 'Casino Royale',
      year: '2006'
    })
  })

  it('leaves a bracket that closes where it is', () => {
    expect(guessTitle('Fanny and Alexander (TV Cut).mkv')).toEqual({
      title: 'Fanny and Alexander (TV Cut)',
      year: undefined
    })
    expect(guessTitle('Fanny and Alexander (TV Cut) (1982).mkv')).toEqual({
      title: 'Fanny and Alexander (TV Cut)',
      year: '1982'
    })
  })
})

/* ------------------------------------------------------------------ *
 * Episodes
 * ------------------------------------------------------------------ */

describe('guessEpisode', () => {
  it('reads the convention Plex asks for', () => {
    expect(guessEpisode('Breaking Bad - S05E14 - Ozymandias.mkv')).toEqual({
      show: 'Breaking Bad',
      season: 5,
      episode: 14,
      year: undefined
    })
  })

  it('reads it out of a scene name', () => {
    expect(guessEpisode('Breaking.Bad.S05E14.1080p.BluRay.x264-GROUP.mkv')).toMatchObject({
      show: 'Breaking Bad',
      season: 5,
      episode: 14
    })
  })

  it('reads the other two ways people write it', () => {
    expect(guessEpisode('Breaking Bad 5x14.mkv')).toMatchObject({ show: 'Breaking Bad', season: 5, episode: 14 })
    expect(guessEpisode('Breaking Bad Season 5 Episode 14.mkv')).toMatchObject({
      show: 'Breaking Bad',
      season: 5,
      episode: 14
    })
  })

  it('keeps a year that tells two series of a name apart', () => {
    expect(guessEpisode('Doctor Who (2005) - S01E01 - Rose.mkv')).toEqual({
      show: 'Doctor Who',
      season: 1,
      episode: 1,
      year: '2005'
    })
  })

  it('takes a season zero, which is how a special is numbered', () => {
    expect(guessEpisode('The Show - S00E01 - Pilot.mkv')).toMatchObject({ season: 0, episode: 1 })
  })

  it('says nothing about a film', () => {
    // Guessing the other way round turns a film with a number in its title
    // into episode 2 of something.
    expect(guessEpisode('Casino Royale (2006).mkv')).toBeUndefined()
    expect(guessEpisode('Blade Runner 2049 (2017).mkv')).toBeUndefined()
    expect(guessEpisode('Se7en.1995.1080p.mkv')).toBeUndefined()
    expect(guessEpisode('THX 1138.mkv')).toBeUndefined()
  })

  it('does not find a season inside a word', () => {
    expect(guessEpisode('Matrix.mkv')).toBeUndefined()
    expect(guessEpisode('Sense8.mkv')).toBeUndefined()
  })

  it('does not take more digits than the number has', () => {
    expect(guessEpisode('Show S01E02 extra.mkv')).toMatchObject({ season: 1, episode: 2 })
    expect(guessEpisode('Show.S2010E01.mkv')).toBeUndefined()
  })
})

describe('episodeUrl and parseEpisode', () => {
  const key = readCredential('abcdef0123456789abcdef0123456789') as TmdbCredential

  it('asks for one episode by number', () => {
    expect(episodeUrl(key, 1396, 5, 14)).toBe(
      'https://api.themoviedb.org/3/tv/1396/season/5/episode/14?api_key=abcdef0123456789abcdef0123456789'
    )
  })

  it('reads the episode’s own name and air date', () => {
    const body = JSON.stringify({ name: 'Ozymandias', air_date: '2013-09-15', overview: 'Everything comes apart.' })
    expect(parseEpisode(body)).toEqual({
      title: 'Ozymandias',
      date: '2013-09-15',
      overview: 'Everything comes apart.'
    })
  })

  it('refuses an episode with no name', () => {
    expect(parseEpisode(JSON.stringify({ air_date: '2013-09-15' }))).toBeUndefined()
    expect(parseEpisode(JSON.stringify({ success: false }))).toBeUndefined()
  })
})

describe('episodeTags', () => {
  const episode = {
    series: { id: 1396, kind: 'tv' as const, title: 'Breaking Bad', year: '2008', overview: '' },
    season: 5,
    number: 14,
    title: 'Ozymandias',
    date: '2013-09-15',
    overview: 'Everything comes apart.',
    genres: ['Drama', 'Crime']
  }

  it('writes the episode’s name as the title, not the series’', () => {
    // Twenty-four files all called "Breaking Bad" tell a player nothing.
    expect(episodeTags(episode)).toEqual({
      title: 'Ozymandias',
      show: 'Breaking Bad',
      season_number: '5',
      episode_id: '14',
      episode_sort: '14',
      date: '2013-09-15',
      description: 'Everything comes apart.',
      genre: 'Drama, Crime'
    })
  })

  it('leaves out what it does not have', () => {
    expect(episodeTags({ ...episode, date: undefined, overview: '', genres: undefined })).toEqual({
      title: 'Ozymandias',
      show: 'Breaking Bad',
      season_number: '5',
      // Both atoms: `episode_sort` is the number a player reads, `episode_id`
      // is the free-form ID this app has always also written.
      episode_id: '14',
      episode_sort: '14'
    })
  })
})
