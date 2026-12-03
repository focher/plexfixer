/**
 * Writing what you typed, and nothing else.
 *
 * Every other analysis in this app answers "what is wrong with this file?".
 * This one answers "what did you just ask for?" — and deliberately refuses to
 * have an opinion about anything else.
 *
 * It exists because the two questions were tangled together. Setting a video
 * track's language on the metadata screen produced the full repair plan for
 * that file with the edit folded into it, so a one-word change dragged a
 * container rewrap, a track reorder and a subtitle conversion along with it:
 * a 60 GB copy to write three letters. Worse, it was the wrong order of
 * events. A language tag is often the thing that *decides* what else the file
 * needs — which audio track should play, and therefore which should be first
 * — so the rules were being asked their opinion before they had been told the
 * one fact that changes it.
 *
 * So the edit goes in on its own, and then the file is read again. The second
 * scan is the one that knows what it is looking at.
 *
 * A plan built here is usually not a rewrite at all: language tags and default
 * flags are fixed-width fields, so the runner writes them straight into the
 * header where the file lies. `editOnlyCost` says which of those it will be,
 * in the same words the job log will use afterwards.
 */

import type { AnalysisResult, AppSettings, MediaFile, RepairPlan, TrackPlanChange } from '../types.js'
import { languageName, normalizeLanguage } from '../languages.js'
import { EDITABLE_TAGS, cleanTags, tagsOf, type MetadataEdit } from './metadata.js'
import { resolvePrimaryLanguage } from './tracks.js'
import { REFUSAL_REASON, inPlaceVerdict } from './inplace.js'
import { isMp4Container, isTagEditOnly } from './mp4-tags.js'

/**
 * The changes an edit asks for, with everything that matches the file dropped.
 *
 * Typing a value and then typing it back is not a repair, and a plan that
 * lists one would have the app rewrite a file to set a field to what it
 * already holds.
 */
function changesFor(file: MediaFile, edits: MetadataEdit): TrackPlanChange[] {
  const changes: TrackPlanChange[] = []

  for (const [key, edit] of Object.entries(edits.tracks ?? {})) {
    const index = Number(key)
    const stream = file.streams.find((one) => one.index === index)
    if (!stream) continue

    const change: TrackPlanChange = { streamIndex: index, kind: stream.kind, reason: 'Set by hand' }
    let asks = false

    // Removal first and on its own: a track that is not going to be in the
    // file cannot also be given a name, and a plan saying both would be read
    // by the command builder as a contradiction it has to resolve.
    if (edit.remove) {
      change.drop = true
      change.reason = 'Removed by hand'
      changes.push(change)
      continue
    }

    if (edit.language !== undefined && normalizeLanguage(edit.language) !== normalizeLanguage(stream.language)) {
      change.setLanguage = normalizeLanguage(edit.language)
      asks = true
    }
    if (edit.title !== undefined && edit.title !== (stream.title ?? '')) {
      change.setTitle = edit.title
      asks = true
    }
    if (edit.default !== undefined && edit.default !== stream.disposition.default) {
      change.setDefault = edit.default
      asks = true
    }
    if (edit.forced !== undefined && edit.forced !== stream.disposition.forced) {
      change.setForced = edit.forced
      asks = true
    }

    if (asks) changes.push(change)
  }

  return changes
}

/**
 * Everything the edit names, whether or not the file disagrees with it.
 *
 * `changesFor` answers "what is there to write"; this answers "what were you
 * asked for", which is the question worth having when the first one comes
 * back empty. The two are deliberately separate: an edit that changes nothing
 * is not an edit that said nothing, and telling the two apart is the whole
 * difference between "already Plex-ready" and "it already says English".
 */
function asked(file: MediaFile, edits: MetadataEdit): string[] {
  const lines: string[] = []

  for (const [key, edit] of Object.entries(edits.tracks ?? {})) {
    const index = Number(key)
    const stream = file.streams.find((one) => one.index === index)
    if (!stream) continue
    const track = `track ${index} (${stream.kind})`

    if (edit.remove) {
      lines.push(`${track} to be taken out of the file`)
      continue
    }
    if (edit.language !== undefined) lines.push(`${track} to be ${languageName(edit.language)}`)
    if (edit.title !== undefined) {
      lines.push(edit.title === '' ? `${track} to have no name` : `${track} to be named “${edit.title}”`)
    }
    if (edit.default !== undefined) {
      lines.push(`${track} ${edit.default ? 'to play by default' : 'not to play by default'}`)
    }
    if (edit.forced !== undefined) {
      lines.push(`${track} ${edit.forced ? 'to be forced' : 'not to be forced'}`)
    }
  }

  for (const [key, value] of Object.entries(cleanTags(edits.tags))) {
    const label = EDITABLE_TAGS.find((tag) => tag.key === key)?.label ?? key
    lines.push(`${label} to be “${value}”`)
  }

  return lines
}

/** The file-level tags that would actually change something. */
function tagsToWrite(file: MediaFile, edits: MetadataEdit): Record<string, string> {
  const current = tagsOf(file)
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(cleanTags(edits.tags))) {
    if ((current[key] ?? '') !== value) out[key] = value
  }
  return out
}

/**
 * A plan holding the hand edit and nothing else.
 *
 * The container never changes here, whatever the target container is set to:
 * this is a note written into the file, not a decision about where the file
 * should be. The index is left where it is for the same reason — moving it is
 * a rewrite of every byte, and nobody asked for one.
 */
export function analyzeEditOnly(file: MediaFile, settings: AppSettings, edits: MetadataEdit): AnalysisResult {
  const trackChanges = changesFor(file, edits)
  const metadataTags = tagsToWrite(file, edits)
  const wroteTags = Object.keys(metadataTags).length > 0
  const asks = trackChanges.length > 0 || wroteTags

  // A container this app cannot write has to become one it can; everything
  // else stays exactly what it was.
  const targetContainer =
    file.container === 'mp4' ? 'mp4' : file.container === 'matroska' ? 'mkv' : settings.targetContainer

  const parts: string[] = []
  const removed = trackChanges.filter((change) => change.drop).length
  const languages = trackChanges.filter((change) => change.setLanguage).length
  const named = trackChanges.filter((change) => change.setTitle !== undefined).length
  const flags = trackChanges.filter((change) => change.setDefault != null || change.setForced != null).length
  if (removed > 0) parts.push(`remove ${removed} track${removed === 1 ? '' : 's'}`)
  if (languages > 0) parts.push(`${languages} language tag${languages === 1 ? '' : 's'}`)
  if (named > 0) parts.push(`${named} track name${named === 1 ? '' : 's'}`)
  if (flags > 0) parts.push(`${flags} default/forced flag${flags === 1 ? '' : 's'}`)
  const tagCount = Object.keys(metadataTags).length
  if (tagCount > 0) parts.push(`${tagCount} file tag${tagCount === 1 ? '' : 's'}`)

  const plan: RepairPlan = {
    strategy: asks ? 'remux' : 'none',
    targetContainer,
    actions: asks
      ? [
          {
            label: `Write what you set (${parts.join(' and ')})`,
            detail:
              'Only this. Nothing else the file might need is touched, and nothing else about it is judged — ' +
              'scan it again afterwards and the rules will say what, if anything, is left to do.'
          }
        ]
      : [],
    trackChanges,
    resyncSubtitles: [],
    // Keep the index where it is: moving it to the front rewrites every byte
    // of the file, which is not what "save this one change" means.
    faststart: targetContainer === 'mp4' && (file.container !== 'mp4' || file.faststart === true),
    metadataTags: wroteTags ? metadataTags : undefined,
    unresolved: [],
    requiresTranscode: false,
    // Recorded even when there is work to do: nothing reads it then, and a
    // field that is only sometimes filled in is a field nobody trusts.
    askedFor: asked(file, edits),
    costNote: !asks
      ? 'Nothing to do'
      : removed > 0
        ? 'Stream copy — the file is written again without the tracks you removed'
        : 'Metadata only — written into the file where it lies, where the container allows'
  }

  const primary = resolvePrimaryLanguage(file, settings, edits)
  return {
    file,
    verdict: 'ok',
    // Nothing is reported, because nothing was looked for. This analysis is an
    // instruction, not an opinion.
    findings: [],
    plan,
    primaryLanguage: primary.language,
    primaryLanguageSource: primary.source
  }
}

/**
 * What writing this plan will actually cost, in a sentence.
 *
 * The plan's own `costNote` says what kind of work it is — a stream copy, an
 * encode — and that is the whole answer for anything that has to run ffmpeg.
 * It is not the answer for a stream copy, because most of those never happen:
 * a change to a language tag or a default flag is written into the header
 * where the file lies, and the difference between that and copying sixty
 * gigabytes is the difference between an instant and ten minutes.
 *
 * So for a plan that is nothing but a stream copy, the same question the
 * runner asks is asked here, early, and answered in the runner's own words —
 * a file that turns out to need a copy says here exactly what it will say in
 * the job log afterwards.
 */
export function writeCost(result: AnalysisResult, settings: AppSettings): string {
  const copies = (why: string): string => `Copies the file once — ${why}.`

  if (result.plan.strategy === 'none') return 'Nothing to write.'
  // An encode is an encode wherever the file is; the plan already says so.
  if (result.plan.strategy !== 'remux') return result.plan.costNote

  if (settings.remoteEnabled) {
    return copies('the file is on another machine, where only a full rewrite is run')
  }
  if (settings.outputPlacement !== 'in-place') {
    return copies('the repaired file is being written somewhere else, not over the original')
  }

  const verdict = inPlaceVerdict(result)
  if (verdict.changes) return 'Written straight into the file — nothing is copied.'
  if (isTagEditOnly(result) && isMp4Container(result.file.extension)) {
    return 'Written into the file’s header — nothing is copied.'
  }

  return copies(verdict.refusal ? REFUSAL_REASON[verdict.refusal] : 'this change cannot be made where the file lies')
}
