/**
 * Changing one thing about a selection of files.
 *
 * The lookup dialog beside this asks a service a question per file and shows
 * you the answers. This asks nothing: you say what the files should say, and
 * it shows you which of them disagree.
 *
 * That list is the whole point of the screen. Setting a video language across
 * four hundred films is not a decision anybody can check by reading four
 * hundred rows, but "312 will change, 88 already say English" is checkable at
 * a glance, and the files that will change are named underneath it. Nothing
 * is queued until Apply.
 *
 * What is written is the edit and nothing else — the same "Save this alone"
 * the one-file screen offers. A language tag is a fixed-width field, so for
 * most files this is a few bytes written where the file lies rather than a
 * copy of the film, and across a library that is the difference between a
 * minute and a week.
 */

import React, { useMemo, useState } from 'react'
import type { MediaFile, MetadataEdit } from '@shared/types.js'
import {
  BULK_EDITS,
  bulkRows,
  isReady,
  rowsToWrite,
  type BulkEdit,
  type BulkEditId
} from '@shared/plex/bulk-tracks.js'
import { languageName, languageOptions } from '@shared/languages.js'

export default function BulkTracksDialog({
  files,
  onApply,
  onClose
}: {
  files: readonly MediaFile[]
  /** Queued as an edit on its own; the caller decides nothing about that. */
  onApply: (edits: { path: string; edit: MetadataEdit }[]) => void
  onClose: () => void
}): React.JSX.Element {
  /**
   * Which changes are switched on, and what each was set to.
   *
   * Keyed by id rather than held as a list so that switching one off and on
   * again does not lose the value that was chosen for it.
   */
  const [chosen, setChosen] = useState<Partial<Record<BulkEditId, string>>>({})
  const [showUnchanged, setShowUnchanged] = useState(false)

  const edits: BulkEdit[] = useMemo(
    () =>
      BULK_EDITS.flatMap((kind) => {
        const value = chosen[kind.id]
        return value === undefined ? [] : [{ id: kind.id, value }]
      }),
    [chosen]
  )

  const rows = useMemo(() => (isReady(edits) ? bulkRows(edits, files) : []), [edits, files])
  const writing = useMemo(() => rowsToWrite(rows), [rows])
  const unchanged = rows.length - writing.length

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="dialog bulk-tracks-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Edit tracks in the selected files"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h3>
          Edit tracks in {files.length} file{files.length === 1 ? '' : 's'}
        </h3>

        <section className="bulk-tracks-controls">
          {BULK_EDITS.map((kind) => {
            const on = chosen[kind.id] !== undefined
            return (
              <div className="bulk-tracks-control" key={kind.id}>
                <label className="bulk-tracks-switch">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(event) =>
                      setChosen((previous) => {
                        const next = { ...previous }
                        if (event.target.checked) next[kind.id] = previous[kind.id] ?? 'eng'
                        else delete next[kind.id]
                        return next
                      })
                    }
                  />
                  <span>{kind.label}</span>
                </label>
                {kind.input === 'language' ? (
                  <select
                    aria-label={`${kind.label} to set`}
                    disabled={!on}
                    value={chosen[kind.id] ?? 'eng'}
                    onChange={(event) =>
                      setChosen((previous) => ({ ...previous, [kind.id]: event.target.value }))
                    }
                  >
                    {languageOptions().map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                ) : null}
                <p className="block-note">{kind.hint}</p>
              </div>
            )
          })}
        </section>

        <section className="bulk-tracks-preview">
          <h4 className="block-heading">What this will do</h4>
          {edits.length === 0 ? (
            <p className="block-note">Nothing yet. Switch something on above.</p>
          ) : writing.length === 0 ? (
            <p className="block-note">
              Nothing to write — all {rows.length} file{rows.length === 1 ? '' : 's'} already say that.
            </p>
          ) : (
            <>
              <p className="block-note">
                <strong>
                  {writing.length} file{writing.length === 1 ? '' : 's'}
                </strong>{' '}
                will change.
                {unchanged > 0 ? (
                  <>
                    {' '}
                    {unchanged} already say
                    {unchanged === 1 ? 's' : ''} that and {unchanged === 1 ? 'is' : 'are'} left out of the
                    run — a queue full of “nothing to change” is not a report.
                  </>
                ) : null}
              </p>
              <ul className="bulk-tracks-list">
                {(showUnchanged ? rows : writing).map((row) => (
                  <li key={row.path} className={row.changes.length === 0 ? 'is-unchanged' : undefined}>
                    <span className="bulk-tracks-name" title={row.path}>
                      {row.fileName}
                    </span>
                    {row.changes.length === 0 ? (
                      <span className="muted">already set</span>
                    ) : (
                      <span className="bulk-tracks-change">
                        {row.changes
                          .map(
                            (change) =>
                              `track ${change.streamIndex}: ${languageName(change.from)} → ${languageName(change.to)}`
                          )
                          .join(', ')}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {unchanged > 0 ? (
                <button className="link-button" onClick={() => setShowUnchanged((value) => !value)}>
                  {showUnchanged ? 'Show only what will change' : `Show the ${unchanged} already set`}
                </button>
              ) : null}
              <p className="block-note">
                Written into each file where it lies, where the container allows it — a language tag is a
                fixed-width field, so for most files nothing is copied.
              </p>
            </>
          )}
        </section>

        <div className="about-actions">
          <span className="spacer" />
          <button onClick={onClose}>Cancel</button>
          <button
            className="primary"
            disabled={writing.length === 0}
            onClick={() => onApply(writing.map((row) => ({ path: row.path, edit: row.edit })))}
          >
            Apply to {writing.length} file{writing.length === 1 ? '' : 's'}
          </button>
        </div>
      </div>
    </div>
  )
}
