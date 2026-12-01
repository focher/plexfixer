import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseManifest, type ScriptKind } from '@shared/plex/scripts/manifest.js'
import { draftOf, emptyDraft, interpreterFor, manifestOf, slugOf, titleOf, type ScriptDraft } from '@shared/plex/scripts/draft.js'

const example = (kind: ScriptKind, id: string) => {
  const read = parseManifest(readFileSync(resolve(__dirname, `../examples/${kind}/${id}/plugin.json`), 'utf8'), id, kind)
  if (!read.manifest) throw new Error(read.problems.join('; '))
  return read.manifest
}

const named = (kind: ScriptKind, name: string, extra: Partial<ScriptDraft> = {}): ScriptDraft => ({
  ...emptyDraft(kind),
  name,
  id: slugOf(name),
  raises: kind === 'checks' ? [{ code: 'found', label: 'Found it', hint: '', category: 'custom', severity: 'warning' }] : [],
  ...extra
})

describe('a script drafted in the form', () => {
  it.each([
    ['checks', 'subtitle-ads'],
    ['repairs', 'subtitle-scrub']
  ] as const)('saves the %s example as the manifest it was loaded from', (kind, id) => {
    const manifest = example(kind, id)
    const saved = manifestOf(draftOf(manifest, kind))
    expect(saved.problems).toEqual([])
    expect(saved.manifest).toEqual(manifest)
  })

  it('names the id after the script', () => {
    expect(slugOf('Subtitle Adverts — v2!')).toBe('subtitle-adverts-v2')
    expect(slugOf('---')).toBe('')
  })

  it('runs the entry file from the script folder', () => {
    const saved = manifestOf(named('repairs', 'Scrub', { entry: 'scrub.py', args: ['--fast'] }))
    expect(saved.manifest?.command).toEqual(['python3', '{pluginDir}/scrub.py', '--fast'])
    expect(draftOf(saved.manifest!, 'repairs')).toMatchObject({ program: 'python3', entry: 'scrub.py', args: ['--fast'] })
  })

  it('says what is missing rather than saving', () => {
    expect(manifestOf(emptyDraft('repairs')).problems).toContain('Give the script a name.')
    expect(manifestOf(named('checks', 'Check', { raises: [] })).problems).toContain(
      'A check script needs at least one flag it can raise.'
    )
  })

  it('refuses a flag or a setting listed twice', () => {
    const flag = { code: 'x', label: 'X', hint: '', category: 'custom', severity: 'info' } as const
    expect(manifestOf(named('checks', 'Check', { raises: [flag, flag] })).problems).toContain('Flag "x" is listed twice.')
    const param = { key: 'level', spec: { type: 'number', label: 'Level' }, value: 1 } as const
    expect(manifestOf(named('repairs', 'Fix', { params: [param, param] })).problems).toContain(
      'Setting "level" is listed twice.'
    )
  })

  it('refuses a default its own setting would not accept', () => {
    const param = { key: 'level', spec: { type: 'number', label: 'Level', min: 1, max: 5 }, value: 9 } as const
    expect(manifestOf(named('repairs', 'Fix', { params: [param] })).problems).toEqual([
      'params.level: needs a "default" that fits its type'
    ])
  })
})

describe('how a repair script writes the file', () => {
  it('is a remux until it says otherwise, and the example says so', () => {
    expect(emptyDraft('repairs').writes).toBe('remux')
    expect(example('repairs', 'subtitle-scrub').writes).toBe('remux')
    const bare = parseManifest(JSON.stringify({ protocol: 1, id: 'x', name: 'X', command: ['run'] }), 'x')
    expect(bare.manifest?.writes).toBe('remux')
  })

  it('survives being saved from the form and opened again', () => {
    const built = manifestOf(named('repairs', 'Retitle', { writes: 'in-place' }))
    expect(built.problems).toEqual([])
    expect(JSON.parse(built.source).writes).toBe('in-place')
    expect(draftOf(built.manifest!, 'repairs').writes).toBe('in-place')
  })

  it('refuses a value it does not know, and is no part of a check script', () => {
    const odd = parseManifest(JSON.stringify({ protocol: 1, id: 'x', name: 'X', command: ['run'], writes: 'lossless' }), 'x')
    expect(odd.problems).toEqual(['"writes" must be one of "in-place", "remux", "reencode"'])
    const check = manifestOf(named('checks', 'Look'))
    expect(JSON.parse(check.source).writes).toBeUndefined()
  })
})

describe('a script file called where it is', () => {
  it('is run by what its #! line says, before its suffix', () => {
    expect(interpreterFor('scrub.py', '#!/usr/bin/env python3')).toEqual({ program: 'python3', from: 'shebang' })
    expect(interpreterFor('run.command', '#!/bin/zsh')).toEqual({ program: '/bin/zsh', from: 'shebang' })
    expect(interpreterFor('tool', '#!/usr/bin/env -S node --no-warnings')).toEqual({ program: 'node', from: 'shebang' })
  })

  it('is run by its suffix when it has no #! line', () => {
    expect(interpreterFor('scrub.py')?.program).toBe('python3')
    expect(interpreterFor('fix.sh')?.program).toBe('bash')
    expect(interpreterFor('Fix It.COMMAND')?.program).toBe('bash')
    expect(interpreterFor('tag.js')?.program).toBe('node')
    expect(interpreterFor('notes.txt')).toBeUndefined()
  })

  it('names the file in its manifest, and opens again as the same file', () => {
    const draft = named('repairs', 'Tagger', { program: 'python3', entry: '', linked: '/Users/me/scripts/tag.py', args: ['--fast'] })
    const built = manifestOf(draft)
    expect(built.problems).toEqual([])
    const saved = JSON.parse(built.source)
    expect(saved.command).toEqual(['python3', '{linked}', '--fast'])
    expect(saved.linked).toBe('/Users/me/scripts/tag.py')
    const reopened = draftOf(built.manifest!, 'repairs')
    expect(reopened.linked).toBe('/Users/me/scripts/tag.py')
    expect(reopened.entry).toBe('')
    expect(reopened.args).toEqual(['--fast'])
  })

  it('refuses a file that is not named in full, or a command that calls a file it does not name', () => {
    const base = { protocol: 1, id: 'x', name: 'X' }
    expect(parseManifest(JSON.stringify({ ...base, command: ['bash', '{linked}'], linked: 'fix.sh' }), 'x').problems).toEqual([
      '"linked" must be the full path of the script file'
    ])
    expect(parseManifest(JSON.stringify({ ...base, command: ['bash', '{linked}'] }), 'x').problems).toEqual([
      '"command" says {linked}, but no "linked" file is named'
    ])
  })

  it('takes its name from the file when it has none yet', () => {
    expect(titleOf('scrub_subtitle-adverts.py')).toBe('Scrub subtitle adverts')
  })
})
