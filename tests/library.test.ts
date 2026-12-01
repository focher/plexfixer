import { describe, expect, it } from 'vitest'
import { isWithin, matchesSearch, probesWorthKeeping, stalePaths } from '@shared/library.js'
import type { AnalysisResult } from '@shared/types.js'
import { mainAudio, mp4, video } from './fixtures.js'

describe('isWithin', () => {
  it('matches the root and paths beneath it, not siblings with the same prefix', () => {
    expect(isWithin('/Volumes/Media/Movies', '/Volumes/Media/Movies')).toBe(true)
    expect(isWithin('/Volumes/Media/Movies/Alien.m4v', '/Volumes/Media/Movies')).toBe(true)
    expect(isWithin('/Volumes/Media/Movies/Alien.m4v', '/Volumes/Media/Movies/')).toBe(true)
    expect(isWithin('/Volumes/Media/Movies 4K/Alien.m4v', '/Volumes/Media/Movies')).toBe(false)
  })

  it('handles Windows separators', () => {
    expect(isWithin('D:\\Media\\Alien.mkv', 'D:\\Media')).toBe(true)
    expect(isWithin('D:\\Media2\\Alien.mkv', 'D:\\Media')).toBe(false)
  })
})

describe('stalePaths', () => {
  const stored = ['/M/Movies/a.m4v', '/M/Movies/b.m4v', '/M/TV/c.mkv']

  it('drops files under a scanned folder that the walk no longer found', () => {
    expect(stalePaths(stored, ['/M/Movies'], ['/M/Movies/a.m4v'], false)).toEqual(['/M/Movies/b.m4v'])
  })

  it('leaves files outside the scanned folders alone', () => {
    expect(stalePaths(stored, ['/M/Movies'], ['/M/Movies/a.m4v', '/M/Movies/b.m4v'], false)).toEqual([])
  })

  it('treats a scanned file as its own root', () => {
    expect(stalePaths(stored, ['/M/TV/c.mkv'], [], false)).toEqual(['/M/TV/c.mkv'])
  })

  it('removes nothing after a cancelled scan', () => {
    expect(stalePaths(stored, ['/M/Movies'], [], true)).toEqual([])
  })
})

describe('matchesSearch', () => {
  const path = '/Volumes/Video10e/Movies/Alien (1979)/Alien (1979).m4v'

  it('needs every word somewhere in the path, ignoring case', () => {
    expect(matchesSearch(path, 'alien 1979')).toBe(true)
    expect(matchesSearch(path, 'ALIEN movies')).toBe(true)
    expect(matchesSearch(path, 'alien 1986')).toBe(false)
  })

  it('matches everything when the query is blank', () => {
    expect(matchesSearch(path, '   ')).toBe(true)
  })
})

describe('probesWorthKeeping', () => {
  /** A job as the queue hands it back, carrying the probe it was decided from. */
  const job = (path: string, analysis?: AnalysisResult): { sourcePath: string; analysis?: AnalysisResult } => ({
    sourcePath: path,
    analysis
  })

  const analysisOf = (path: string, faststart: boolean): AnalysisResult =>
    ({
      file: mp4([video(), mainAudio()], { path, faststart }),
      findings: [],
      plan: { strategy: 'none' }
    }) as unknown as AnalysisResult

  const known = (...paths: string[]) => (path: string): boolean => paths.includes(path)

  it('hands back what the queue probed, for the row it belongs to', () => {
    const fresh = analysisOf('/M/Barry.m4v', true)
    expect(probesWorthKeeping([job('/M/Barry.m4v', fresh)], known('/M/Barry.m4v'))).toEqual([
      { path: '/M/Barry.m4v', file: fresh.file }
    ])
  })

  /// The case this exists for: the file was repaired in an earlier run, the
  /// row still says it needs that repair, and the queue has just seen better.
  it('corrects a row that has moved on since the scan', () => {
    const now = analysisOf('/M/Barry.m4v', true)
    const [kept] = probesWorthKeeping([job('/M/Barry.m4v', now)], known('/M/Barry.m4v'))
    expect(kept.file.faststart).toBe(true)
  })

  it('leaves out a job that carried no analysis', () => {
    expect(probesWorthKeeping([job('/M/Barry.m4v')], known('/M/Barry.m4v'))).toEqual([])
  })

  /// A list cleared while a batch was being queued stays cleared.
  it('leaves out a row the library no longer holds', () => {
    const fresh = analysisOf('/M/Barry.m4v', true)
    expect(probesWorthKeeping([job('/M/Barry.m4v', fresh)], known())).toEqual([])
  })

  it('writes one row per path, keeping the last probe of it', () => {
    const first = analysisOf('/M/Barry.m4v', false)
    const second = analysisOf('/M/Barry.m4v', true)
    const kept = probesWorthKeeping(
      [job('/M/Barry.m4v', first), job('/M/Barry.m4v', second)],
      known('/M/Barry.m4v')
    )
    expect(kept).toHaveLength(1)
    expect(kept[0].file.faststart).toBe(true)
  })
})
