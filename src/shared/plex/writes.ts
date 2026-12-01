/**
 * How a repair writes the file: the cost of running it, said in one word.
 *
 * Every repair here is lossless except the ones that re-encode, so "lossless"
 * alone does not tell two very different costs apart. Editing a few bytes of a
 * header takes a moment; a remux reads and writes every byte of the film, which
 * on a network share is the slowest thing the app does. So there are three:
 *
 * - **In place**: the file is edited where it lies. Nothing is copied.
 * - **Remux**: every stream is copied into a new file, untouched. Lossless,
 *   but the whole file is read and written.
 * - **Re-encode**: audio or video is converted. It loses some quality, and
 *   takes the longest.
 *
 * Some built-in repairs edit in place when the file allows it and remux when
 * it does not — a language tag that is already three letters can be swapped
 * for another; one that is missing cannot be added without moving everything
 * after it — so they say both.
 */

/** What a built-in repair, or a repair script, says about how it writes. */
export type RepairWrites = 'in-place' | 'in-place-or-remux' | 'remux' | 'reencode'

/** What a repair script can declare. It runs in place only when nothing else needs a remux. */
export type ScriptWrites = 'in-place' | 'remux' | 'reencode'

export const SCRIPT_WRITES: readonly ScriptWrites[] = ['in-place', 'remux', 'reencode']

/** What a script that says nothing is taken to do: what every script did before it could say. */
export const DEFAULT_SCRIPT_WRITES: ScriptWrites = 'remux'

export const isScriptWrites = (value: unknown): value is ScriptWrites =>
  typeof value === 'string' && (SCRIPT_WRITES as readonly string[]).includes(value)

export const WRITES_LABEL: Readonly<Record<RepairWrites, { label: string; hint: string }>> = {
  'in-place': {
    label: 'In place',
    hint: 'Edits the file where it lies. Nothing is copied, so it takes a moment however big the file is.'
  },
  'in-place-or-remux': {
    label: 'In place or remux',
    hint:
      'Edits the file where it lies when it can, copying nothing. When it cannot, or when another repair on the ' +
      'same file needs one anyway, it is a remux: lossless, but the whole file is read and written.'
  },
  remux: {
    label: 'Remux',
    hint: 'Copies every stream into a new file without re-encoding. Lossless, but the whole file is read and written.'
  },
  reencode: {
    label: 'Re-encode',
    hint: 'Converts audio or video. It loses some quality, and takes the longest.'
  }
}

/**
 * What a repair script's declaration comes to in practice. A script that edits
 * in place is handed the file itself only when nothing else in the plan needs
 * a remux; otherwise it edits what the remux wrote.
 */
export const scriptWritesInPractice = (writes: ScriptWrites): RepairWrites =>
  writes === 'in-place' ? 'in-place-or-remux' : writes
