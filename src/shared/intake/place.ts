/**
 * Where an arrival belongs, worked out from what it turned out to be.
 *
 * Two roots are set in Settings — one for films, one for series — and the rest
 * is the layout Plex asks for underneath them:
 *
 *   Movies/Dune (2021)/Dune (2021).m4v
 *   TV Shows/Barry (2018)/Season 01/Barry - S1E8 - Know Your Truth.m4v
 *
 * The folder a film sits in is named the same as the film, which is not
 * decoration: Plex matches on the folder as well as the file, and a film alone
 * in a folder of its own is the arrangement that survives a subtitle, a
 * poster and a second edition being added beside it later.
 *
 * **Nothing is placed under a name this could not work out.** A film whose
 * title is unknown does not go into the library as
 * `the.movie.2019.1080p.x264-GROUP.m4v`; it is refused here and held, with the
 * reason. That is the whole difference between an intake folder and a dumping
 * ground, and the rule the rest of this feature is built around: a library is
 * only as good as its names, and a wrong name quietly costs more than a file
 * sitting in hold until somebody looks at it.
 */

import { nameFor, sanitizeFilename, type NamingProblem } from '../plex/naming.js'
import { explainProblem } from '../plex/naming.js'
import { bareNumber } from '../plex/metadata.js'

/** The two folders everything is placed under. */
export interface IntakeRoots {
  movies: string
  series: string
}

/** The patterns the files themselves are named by. */
export interface IntakeTemplates {
  movie: string
  episode: string
}

export type Placement =
  | {
      kind: 'ok'
      /** The folder to write into; it may not exist yet. */
      directory: string
      /** The file's name without an extension. */
      stem: string
      isEpisode: boolean
    }
  /** Why this file cannot be placed, in the words the hold list will show. */
  | { kind: 'problem'; why: string }

export interface PlacementRequest {
  /** What the file will say about itself once it is written. */
  tags: Record<string, string>
  /** The name it arrived under, for `{name}` and for the message. */
  sourceStem: string
  roots: IntakeRoots
  templates: IntakeTemplates
  /** Whether this is an episode; decided by the caller, which has the match. */
  isEpisode: boolean
  /** The series' own year, which is not in the tags — those carry the air date. */
  seriesYear?: string
  /** Path arithmetic for the machine the library is on. */
  join: (...parts: string[]) => string
  isAbsolute: (value: string) => boolean
}

/**
 * The season folder, in the form Plex reads.
 *
 * Zero-padded to two digits because that is what sorts correctly in every file
 * browser ever written, and `Specials` for season zero, which is where Plex
 * looks for them and what it will not find under `Season 00`.
 */
export function seasonFolder(season: number): string {
  if (season === 0) return 'Specials'
  return `Season ${String(season).padStart(2, '0')}`
}

/** `Barry (2018)`, or just `Barry` when nothing says when it started. */
export function seriesFolder(show: string, year: string | undefined): string {
  const name = sanitizeFilename(show)
  if (name === '') return ''
  const digits = /^(\d{4})/.exec((year ?? '').trim())?.[1]
  return digits ? sanitizeFilename(`${show} (${digits})`) : name
}

function refuse(problem: NamingProblem, sourceStem: string): Placement {
  return {
    kind: 'problem',
    why:
      `${explainProblem(problem)} ` +
      `Nothing is placed under a name that could not be worked out, so “${sourceStem}” is being held instead.`
  }
}

export function placementFor(request: PlacementRequest): Placement {
  const { tags, sourceStem, roots, templates, isEpisode, join, isAbsolute } = request

  const root = isEpisode ? roots.series.trim() : roots.movies.trim()
  if (root === '' || !isAbsolute(root)) {
    return {
      kind: 'problem',
      why: isEpisode
        ? 'No series folder is set. Set one under Watch folders in Settings.'
        : 'No film folder is set. Set one under Watch folders in Settings.'
    }
  }

  const named = nameFor(isEpisode ? templates.episode : templates.movie, tags, sourceStem)
  if (named.problem) return refuse(named.problem, sourceStem)

  if (!isEpisode) {
    // The film's folder is named the same as the film, which is what Plex
    // asks for and what leaves room for everything that arrives beside it.
    return { kind: 'ok', directory: join(root, named.stem), stem: named.stem, isEpisode: false }
  }

  const show = (tags.show ?? '').trim()
  if (show === '') {
    return { kind: 'problem', why: 'This is an episode, but nothing said which series it is from.' }
  }
  const folder = seriesFolder(show, request.seriesYear)
  if (folder === '') {
    return { kind: 'problem', why: `“${show}” is not a name a folder can be given.` }
  }

  const season = bareNumber(tags.season_number ?? '')
  if (!/^\d+$/.test(season)) {
    return { kind: 'problem', why: 'This is an episode, but nothing said which season it is in.' }
  }

  return {
    kind: 'ok',
    directory: join(root, folder, seasonFolder(Number(season))),
    stem: named.stem,
    isEpisode: true
  }
}
