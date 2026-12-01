/**
 * A script as the form edits it, and the `plugin.json` that comes of it.
 *
 * Nobody writes a manifest by hand: the form holds a draft, and the manifest
 * is made from it on save. What the draft becomes is checked by the same
 * `parseManifest` that reads it back when the script is listed, so a draft
 * the form will save is one the app will load.
 */

import type { ParamValue } from '../catalog/types.js'
import type { ParamSpec } from '../modules/params.js'
import { parseManifest, SCRIPT_PROTOCOL, type ScriptFlag, type ScriptKind, type ScriptManifest } from './manifest.js'
import { DEFAULT_SCRIPT_WRITES, type ScriptWrites } from '../writes.js'

/** One setting a script takes: its name in the input, its spec, and its default. */
export interface DraftParam {
  key: string
  spec: ParamSpec
  value: ParamValue
}

export interface ScriptDraft {
  kind: ScriptKind
  id: string
  /** Whether the id still follows the name; it stops once the user edits it, or the script is saved. */
  idFromName: boolean
  name: string
  version: string
  summary: string
  whatItDoes: string
  howItWorks: string
  ifDisabled: string
  /** What runs the script: `python3`, `bash`, `node`, or any program on the PATH. */
  program: string
  /** The script's own file, in its folder; empty when the program is all there is, or the script is linked. */
  entry: string
  /** A script file on disk, called where it is rather than kept in the folder: its full path. */
  linked?: string
  /** Anything after the file on the command line. */
  args: readonly string[]
  timeoutSeconds?: number
  /** For a repair script: whether it edits the file in place, or writes a new one. */
  writes: ScriptWrites
  params: readonly DraftParam[]
  raises: readonly ScriptFlag[]
  suggestedFlags: readonly string[]
}

/** The programs the form offers; anything else is typed in. */
export const PROGRAMS: readonly { value: string; label: string; extension: string }[] = [
  { value: 'python3', label: 'Python 3', extension: '.py' },
  { value: 'bash', label: 'Bash', extension: '.sh' },
  { value: 'node', label: 'Node.js', extension: '.js' }
]

const FOLDER = '{pluginDir}/'
/** Where a linked script's file goes in its command line. */
const LINKED = '{linked}'

/** A file's name as a script's: `scrub_adverts.py` becomes "Scrub adverts". */
export function titleOf(fileName: string): string {
  const words = fileName.replace(/\.[^.]*$/, '').replace(/[-_.]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** A name as an id: "Subtitle adverts" becomes `subtitle-adverts`. */
export const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '')

/** A new script's draft, before the user has typed anything. */
export const emptyDraft = (kind: ScriptKind): ScriptDraft => ({
  kind,
  id: '',
  idFromName: true,
  name: '',
  version: '1.0.0',
  summary: '',
  whatItDoes: '',
  howItWorks: '',
  ifDisabled: '',
  program: 'python3',
  entry: kind === 'checks' ? 'check.py' : 'repair.py',
  args: [],
  writes: DEFAULT_SCRIPT_WRITES,
  params: [],
  raises: kind === 'checks' ? [{ code: 'found', label: '', hint: '', category: 'custom', severity: 'warning' }] : [],
  suggestedFlags: []
})

/** The draft a saved script is edited from. */
export function draftOf(manifest: ScriptManifest, kind: ScriptKind): ScriptDraft {
  const [program = '', second, ...rest] = manifest.command
  const inFolder = second?.startsWith(FOLDER) === true
  const linked = second === LINKED && manifest.linked !== undefined
  return {
    kind,
    id: manifest.id,
    idFromName: false,
    name: manifest.name,
    version: manifest.version,
    summary: manifest.summary,
    whatItDoes: manifest.whatItDoes,
    howItWorks: manifest.howItWorks,
    ifDisabled: manifest.ifDisabled,
    program,
    entry: inFolder ? second.slice(FOLDER.length) : '',
    ...(linked ? { linked: manifest.linked } : {}),
    args: inFolder || linked ? rest : manifest.command.slice(1),
    ...(manifest.timeoutSeconds !== undefined ? { timeoutSeconds: manifest.timeoutSeconds } : {}),
    writes: manifest.writes,
    params: Object.entries(manifest.params).map(([key, spec]) => ({
      key,
      spec,
      value: manifest.defaults[key] as ParamValue
    })),
    raises: manifest.raises,
    suggestedFlags: manifest.suggestedFlags
  }
}

/** The command line the draft runs. */
export const commandOf = (draft: ScriptDraft): string[] => [
  draft.program.trim(),
  ...(draft.linked ? [LINKED] : draft.entry.trim() ? [`${FOLDER}${draft.entry.trim()}`] : []),
  ...draft.args
]

/** Runs a script file named by its suffix; the first that matches is used. */
const BY_SUFFIX: readonly { suffixes: readonly string[]; program: string }[] = [
  { suffixes: ['.py'], program: 'python3' },
  // A `.command` is what macOS opens in Terminal with a double-click: a shell script.
  { suffixes: ['.sh', '.bash', '.command'], program: 'bash' },
  { suffixes: ['.zsh'], program: 'zsh' },
  { suffixes: ['.js', '.mjs', '.cjs'], program: 'node' },
  { suffixes: ['.rb'], program: 'ruby' },
  { suffixes: ['.pl'], program: 'perl' }
]

/**
 * What runs a script file: its `#!` line when it has one, which is the
 * author's own word on it, and otherwise its suffix. `undefined` when
 * neither says, and the user has to.
 *
 * `#!/usr/bin/env python3` is `python3`, found on the PATH as the author
 * meant; `#!/bin/zsh` is `/bin/zsh` itself. Flags on the line are left out:
 * the command line is the program, then the file, then its own arguments.
 */
export function interpreterFor(
  fileName: string,
  shebang?: string
): { program: string; from: 'shebang' | 'suffix' } | undefined {
  const words = (shebang ?? '').replace(/^#!/, '').trim().split(/\s+/).filter((word) => word.length > 0)
  const [first, ...rest] = words
  const named = first?.endsWith('/env') ? rest.find((word) => !word.startsWith('-')) : first
  if (named) return { program: named, from: 'shebang' }
  const lower = fileName.toLowerCase()
  const match = BY_SUFFIX.find((entry) => entry.suffixes.some((suffix) => lower.endsWith(suffix)))
  return match ? { program: match.program, from: 'suffix' } : undefined
}

const KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

/** What the form's own rules say is wrong, beyond what `parseManifest` checks. */
function draftProblems(draft: ScriptDraft): string[] {
  const keys = draft.params.map((param) => param.key)
  const codes = draft.raises.map((flag) => flag.code)
  return [
    ...(draft.name.trim() ? [] : ['Give the script a name.']),
    ...(draft.id ? [] : ['The id is empty: give the script a name with some letters or digits in it.']),
    ...(draft.program.trim() ? [] : ['Say what runs the script.']),
    ...keys.filter((key) => !KEY.test(key)).map((key) => `Setting "${key || '(no name)'}": a name is letters, digits and _, starting with a letter.`),
    ...keys.filter((key, index) => keys.indexOf(key) !== index).map((key) => `Setting "${key}" is listed twice.`),
    ...draft.params.filter((param) => !param.spec.label.trim()).map((param) => `Setting "${param.key}" needs a label.`),
    ...(draft.kind === 'checks' && draft.raises.length === 0 ? ['A check script needs at least one flag it can raise.'] : []),
    ...draft.raises.filter((flag) => !flag.label.trim()).map((flag) => `Flag "${flag.code}" needs a name.`),
    ...codes.filter((code, index) => codes.indexOf(code) !== index).map((code) => `Flag "${code}" is listed twice.`),
    ...(draft.timeoutSeconds !== undefined && !(draft.timeoutSeconds > 0) ? ['The time limit must be more than 0 seconds.'] : [])
  ]
}

/** The manifest object, in the order a person reading it would expect. */
function manifestObject(draft: ScriptDraft): Record<string, unknown> {
  const optional = (key: string, value: string): Record<string, string> => (value.trim() ? { [key]: value.trim() } : {})
  return {
    protocol: SCRIPT_PROTOCOL,
    id: draft.id,
    name: draft.name.trim(),
    version: draft.version.trim() || '1.0.0',
    ...optional('summary', draft.summary),
    ...optional('whatItDoes', draft.whatItDoes),
    ...optional('howItWorks', draft.howItWorks),
    ...optional('ifDisabled', draft.ifDisabled),
    command: commandOf(draft),
    ...(draft.linked ? { linked: draft.linked } : {}),
    ...(draft.timeoutSeconds !== undefined ? { timeoutSeconds: draft.timeoutSeconds } : {}),
    ...(draft.kind === 'repairs' ? { writes: draft.writes } : {}),
    ...(draft.kind === 'checks' ? { raises: draft.raises } : {}),
    params: Object.fromEntries(draft.params.map((param) => [param.key, { ...param.spec, default: param.value }])),
    ...(draft.kind === 'repairs' && draft.suggestedFlags.length > 0 ? { suggestedFlags: draft.suggestedFlags } : {})
  }
}

/**
 * The `plugin.json` a draft saves as, or what stops it being saved.
 *
 * The text is what goes on disk; the manifest is what the app will read back
 * from it, and its being there is the proof that it will.
 */
export function manifestOf(draft: ScriptDraft): { source: string; manifest?: ScriptManifest; problems: string[] } {
  const source = `${JSON.stringify(manifestObject(draft), null, 2)}\n`
  const own = draftProblems(draft)
  if (own.length > 0) return { source, problems: own }
  const read = parseManifest(source, draft.id, draft.kind)
  return { source, ...(read.manifest ? { manifest: read.manifest } : {}), problems: read.problems }
}

/** A setting's default, fitted to a type it has just been changed to. */
export function defaultFor(spec: ParamSpec): ParamValue {
  switch (spec.type) {
    case 'number':
      return spec.options?.[0]?.value ?? spec.min ?? 0
    case 'boolean':
      return false
    case 'string':
      return spec.options?.[0]?.value ?? ''
    case 'list':
      return []
  }
}

/** A new script's first file: enough to show how the protocol goes. */
export function starterSource(kind: ScriptKind, program: string, writes: ScriptWrites = DEFAULT_SCRIPT_WRITES): string {
  if (program !== 'python3') return ''
  if (kind === 'repairs' && writes === 'in-place') {
    return [
      'import json, subprocess, sys',
      '',
      '# Video File Fixer sends one JSON document: the file to edit, and your settings.',
      'job = json.load(sys.stdin)',
      '',
      '# This script edits in place: change job["input"] where it lies, and write nothing else.',
      '# It is an instant copy of the file, never the original, so a mistake costs nothing.',
      '# A tool such as mkvpropedit or mp4tags is the usual way, e.g.:',
      '# subprocess.run(["mkvpropedit", job["input"], "--edit", "info", "--set", "title=New title"], check=True)',
      '',
      'print(json.dumps({"type": "result", "message": "Nothing changed"}))',
      ''
    ].join('\n')
  }
  return kind === 'checks'
    ? [
        'import json, sys',
        '',
        '# Video File Fixer sends one JSON document: the file, its streams, and your settings.',
        'job = json.load(sys.stdin)',
        '',
        'findings = []',
        '# Look at job["file"] and add a finding for each problem, e.g.:',
        '# findings.append({"code": "found", "detail": "What is wrong with this file"})',
        '',
        'print(json.dumps({"type": "result", "findings": findings}))',
        ''
      ].join('\n')
    : [
        'import json, shutil, sys',
        '',
        '# Video File Fixer sends one JSON document: the input file, where to write the output, and your settings.',
        'job = json.load(sys.stdin)',
        '',
        '# Write the repaired file to job["output"]. This starter just copies it.',
        'shutil.copyfile(job["input"], job["output"])',
        '',
        'print(json.dumps({"type": "result", "message": "Copied"}))',
        ''
      ].join('\n')
}
