import { describe, expect, it } from 'vitest'
import { TEMPORARY_QUIET_MS, isStaleTemporary, isTemporaryName } from '@shared/temporary.js'

const NOW = 1_800_000_000_000
const OLD = NOW - TEMPORARY_QUIET_MS - 1
const path = '/Movies/Cairo Time (2010)/.videofilefixer-6734-Cairo Time (2010).m4v'

describe('repair temporary files', () => {
  it('recognises the name a repair gives, and nothing a person would', () => {
    expect(isTemporaryName(path)).toBe(true)
    // The tag a webview build writes: twelve hex characters, not a process
    // id. This went unrecognised for several releases, which meant a crashed
    // repair left a full-size file that nothing swept and the next scan read
    // as a library film.
    expect(isTemporaryName('/Movies/.videofilefixer-4f2a91c3b0de-Cairo Time (2010).m4v')).toBe(true)
    // And one from the scratch folder, which carries a job tag as well.
    expect(isTemporaryName('/scratch/.videofilefixer-4f2a91c3b0de-1x9k2m0-Cairo Time (2010).m4v')).toBe(true)
    expect(isTemporaryName('/Movies/.videofilefixer-backups/Cairo Time (2010).m4v')).toBe(false)
    expect(isTemporaryName('/Movies/videofilefixer-6734-Movie.m4v')).toBe(false)
    expect(isTemporaryName('/Movies/.videofilefixer-notes.m4v')).toBe(false)
  })

  it('still knows a leftover written under the old product name', () => {
    // Nothing writes `.plexfixer-` any more. A library repaired before the
    // rename can still hold one, and a name this does not match is a name the
    // scan hands back as a film to repair — a full-size half-finished copy
    // offered as if it were the film itself.
    expect(isTemporaryName('/Movies/.plexfixer-4f2a91c3b0de-Cairo Time (2010).m4v')).toBe(true)
    expect(isTemporaryName('/Movies/.plexfixer-6734-Cairo Time (2010).m4v')).toBe(true)
    expect(isTemporaryName('/scratch/.plexfixer-4f2a91c3b0de-1x9k2m0-Cairo Time (2010).m4v')).toBe(true)
    // Still not a film someone named themselves.
    expect(isTemporaryName('/Movies/.plexfixer-notes.m4v')).toBe(false)
  })

  it('removes one left behind long enough ago', () => {
    expect(isStaleTemporary(path, OLD, NOW, new Set())).toBe(true)
  })

  it('leaves one that a running repair owns', () => {
    expect(isStaleTemporary(path, OLD, NOW, new Set([path]))).toBe(false)
  })

  it('leaves one that changed recently, which something may still be writing', () => {
    expect(isStaleTemporary(path, NOW - 60_000, NOW, new Set())).toBe(false)
  })

  it('leaves one whose age cannot be read', () => {
    expect(isStaleTemporary(path, undefined, NOW, new Set())).toBe(false)
  })
})
