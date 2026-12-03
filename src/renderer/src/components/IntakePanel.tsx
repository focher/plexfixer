/**
 * What has arrived, and how far it has got.
 *
 * The queue beside this shows work somebody asked for. This shows work nobody
 * asked for, which is a different thing to show and a harder one: when a file
 * is converted and filed away at four in the morning, the only way anybody can
 * trust it is if the list afterwards says exactly what happened to each one.
 *
 * So every row carries its stage, its reason, and where the file ended up —
 * and a held file carries the findings that held it, because "held" with no
 * reason is indistinguishable from broken.
 */

import React, { useState } from 'react'
import type { IntakeItem } from '@shared/intake/types.js'
import { describeStage, isSettled } from '@shared/intake/types.js'
import { formatAge } from '../format.js'

/** The badge tones the rest of the app already uses, plus a neutral wait. */
const TONE: Record<IntakeItem['stage'], string> = {
  waiting: 'wait',
  identifying: 'info',
  converting: 'info',
  checking: 'info',
  placing: 'info',
  done: 'ok',
  held: 'warn',
  failed: 'fail'
}

export default function IntakePanel({
  items,
  enabled,
  watching,
  onPoll,
  onRelease,
  onRetry,
  onDiscard,
  onClearSettled,
  onReveal,
  onOpenSettings
}: {
  items: readonly IntakeItem[]
  /** Whether watch folders are switched on at all. */
  enabled: boolean
  /** The folders being watched, for the line at the top. */
  watching: readonly string[]
  onPoll: () => void
  onRelease: (id: string) => void
  onRetry: (id: string) => void
  onDiscard: (id: string) => void
  onClearSettled: () => void
  onReveal: (path: string) => void
  onOpenSettings: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState<string>()
  const settled = items.filter((item) => isSettled(item.stage)).length

  if (!enabled) {
    return (
      <div className="empty">
        <h3>Watch folders are off</h3>
        <p>
          Switch them on under Settings → Watch folders and name a folder your download client writes into.
          What lands there is converted to an m4v, tagged, named and filed into your library — and held, with
          the reason, if it does not pass the rules.
        </p>
        <p className="muted">Nothing in a watched folder is moved, renamed or deleted. It is only read.</p>
        <button className="primary" onClick={onOpenSettings}>
          Open Watch folders
        </button>
      </div>
    )
  }

  return (
    <>
      <div className="toolbar">
        <span className="muted nowrap">
          {watching.length === 0
            ? 'No folders are being watched'
            : `Watching ${watching.length} folder${watching.length === 1 ? '' : 's'}`}
          {items.length > 0 ? ` · ${items.length} file${items.length === 1 ? '' : 's'}` : ''}
        </span>
        <span className="spacer" />
        <button onClick={onPoll} title="Read the folders and the download queues now">
          Check now
        </button>
        <button onClick={onClearSettled} disabled={settled === 0} title="Remove the finished rows from this list">
          Clear finished
        </button>
        <button onClick={onOpenSettings}>Settings…</button>
      </div>

      {items.length === 0 ? (
        <div className="empty">
          <h3>Nothing has arrived</h3>
          <p>
            {watching.length === 0
              ? 'No folder is being watched yet. Add one under Settings → Watch folders.'
              : 'The folders are being read on a timer. Anything new will appear here as it arrives.'}
          </p>
        </div>
      ) : (
        <div className="intake-list">
          {items.map((item) => {
            const showing = open === item.id
            return (
              <div className={`intake-row${showing ? ' is-open' : ''}`} key={item.id}>
                <button
                  className="intake-head"
                  onClick={() => setOpen((current) => (current === item.id ? undefined : item.id))}
                  aria-expanded={showing}
                >
                  <span className={`badge ${TONE[item.stage]}`}>{describeStage(item)}</span>
                  <span className="intake-name" title={item.sourcePath}>
                    {item.fileName}
                  </span>
                  <span className="intake-note">{item.note}</span>
                  <span className="muted nowrap">{formatAge(item.since)}</span>
                </button>

                {showing ? (
                  <div className="intake-detail">
                    {item.heldFor && item.heldFor.length > 0 ? (
                      <>
                        <h5 className="block-subheading">Why it is held</h5>
                        <ul className="intake-reasons">
                          {item.heldFor.map((reason) => (
                            <li key={reason}>{reason}</li>
                          ))}
                        </ul>
                      </>
                    ) : null}

                    <dl className="intake-facts">
                      <dt>Came from</dt>
                      <dd className="mono">{item.sourcePath}</dd>
                      {item.match ? (
                        <>
                          <dt>Identified as</dt>
                          <dd>
                            {item.match.title}
                            {item.match.season != null && item.match.episode != null
                              ? ` — S${item.match.season}E${item.match.episode}`
                              : item.match.year
                                ? ` (${item.match.year})`
                                : ''}
                            {item.match.episodeTitle ? ` — ${item.match.episodeTitle}` : ''}
                            <span className="muted"> · from {item.match.provider}</span>
                          </dd>
                        </>
                      ) : null}
                      {item.writtenTo && item.writtenTo !== item.sourcePath ? (
                        <>
                          <dt>{item.stage === 'done' ? 'Placed at' : 'Written to'}</dt>
                          <dd className="mono">{item.writtenTo}</dd>
                        </>
                      ) : null}
                    </dl>

                    {item.findings && item.findings.length > 0 ? (
                      <>
                        <h5 className="block-subheading">What the rules said about the converted file</h5>
                        <ul className="intake-reasons">
                          {item.findings.map((finding) => (
                            <li key={`${finding.code}-${finding.title}`}>
                              <strong>{finding.title}</strong> — {finding.detail}
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : null}

                    <h5 className="block-subheading">What happened</h5>
                    <ul className="intake-log">
                      {item.log.map((note, index) => (
                        <li key={`${note.at}-${index}`} className={note.level}>
                          {note.text}
                        </li>
                      ))}
                    </ul>

                    <div className="intake-actions">
                      {item.stage === 'held' && item.writtenTo && item.writtenTo !== item.sourcePath ? (
                        <button
                          onClick={() => onRelease(item.id)}
                          title="Put it into the library anyway, exactly as it is"
                        >
                          Place it anyway
                        </button>
                      ) : null}
                      {isSettled(item.stage) ? (
                        <button onClick={() => onRetry(item.id)} title="Take the file from the top again">
                          Try again
                        </button>
                      ) : null}
                      {item.writtenTo ? (
                        <button onClick={() => onReveal(item.writtenTo!)}>Show the file</button>
                      ) : (
                        <button onClick={() => onReveal(item.sourcePath)}>Show what arrived</button>
                      )}
                      <span className="spacer" />
                      <button
                        onClick={() => onDiscard(item.id)}
                        title="Forget this one. What arrived is left exactly where it is."
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
