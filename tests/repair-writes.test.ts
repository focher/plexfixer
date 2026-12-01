import { describe, expect, it } from 'vitest'
import { REPAIR_MODULES } from '@shared/plex/modules/registry.js'
import { WRITES_LABEL, scriptWritesInPractice } from '@shared/plex/writes.js'

const writesOf = (id: string): string | undefined => REPAIR_MODULES.find((module) => module.id === id)?.writes

describe('how each repair writes the file', () => {
  it('is said for every repair, in words Settings has', () => {
    for (const module of REPAIR_MODULES) {
      expect(WRITES_LABEL[module.writes], module.id).toBeDefined()
    }
  })

  it('names the repairs that re-encode, since those cost quality', () => {
    const reencode = REPAIR_MODULES.filter((module) => module.writes === 'reencode').map((module) => module.id)
    expect(reencode.sort()).toEqual([
      'repair.add-compatibility-audio',
      'repair.replace-incompatible-audio',
      'repair.transcode-video'
    ])
  })

  it('says the header edits are in place when the file allows it', () => {
    expect(writesOf('repair.fix-track-metadata')).toBe('in-place-or-remux')
    expect(writesOf('repair.manual-metadata')).toBe('in-place-or-remux')
    expect(writesOf('repair.move-index-to-front')).toBe('remux')
  })

  it('says a script that edits in place may still be handed a remux', () => {
    expect(scriptWritesInPractice('in-place')).toBe('in-place-or-remux')
    expect(scriptWritesInPractice('remux')).toBe('remux')
    expect(scriptWritesInPractice('reencode')).toBe('reencode')
  })
})
