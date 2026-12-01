/**
 * Building the shareable diagnostic report for a repair.
 *
 * The point is that someone can paste the output somewhere and it answers the
 * obvious follow-up questions on its own: what the file was, what Video File Fixer
 * decided and why, the exact ffmpeg command, and what happened step by step.
 * Paths are included verbatim because a report without them is unactionable.
 */

import type {
  AboutInfo,
  AnalysisResult,
  AppSettings,
  EnvironmentInfo,
  Job,
  JobLogEntry,
  MediaFile,
  RepairMode
} from './types.js'
import { buildAboutText } from './about.js'
import { blockedReasons } from './plex/blocked.js'
import { copyBackWidth } from './plex/copy-back.js'
import { explainProblem, nameFor, templateFor } from './plex/naming.js'
import { tagsOf } from './plex/metadata.js'
import { diagnoseMetrics, formatBytes, formatMs, metricsLines, phase, summarizeMetrics } from './metrics.js'
import { traceReport, traceTotals } from './trace.js'

export interface ReportContext {
  job: Job
  /**
   * The analysis the job was decided from.
   *
   * The job carries its own; the library's row is the fallback for a job
   * queued before this was recorded. They can disagree — the row is as old as
   * the last scan — and the job's is the one that explains what it did.
   */
  result?: AnalysisResult
  environment?: EnvironmentInfo
  appVersion?: string
  platform?: string
}

function section(title: string): string {
  return `\n## ${title}\n`
}

function stamp(entry: JobLogEntry, start: number): string {
  const offset = ((entry.at - start) / 1000).toFixed(1).padStart(6)
  const level = entry.level === 'info' ? '    ' : entry.level === 'warn' ? 'WARN' : 'ERR '
  return `${offset}s ${level} ${entry.text}`
}

function describeFile(file: MediaFile): string {
  const lines = [
    `path       ${file.path}`,
    `container  ${file.formatName} (${file.container})`,
    `size       ${file.sizeBytes} bytes`,
    `duration   ${file.durationSeconds ?? 'unknown'}`,
    file.container === 'mp4' ? `faststart  ${file.faststart ?? 'unknown'}` : undefined,
    '',
    'Streams:'
  ].filter((line): line is string => line != null)

  for (const stream of file.streams) {
    const flags = Object.entries(stream.disposition)
      .filter(([, on]) => on)
      .map(([name]) => name)
    const extra: string[] = []
    if (stream.kind === 'video') {
      extra.push(`${stream.width}x${stream.height}`, stream.pixFmt ?? '', stream.profile ?? '')
      if (stream.codecTag) extra.push(`tag=${stream.codecTag}`)
      if (stream.level) extra.push(`level=${stream.level}`)
    } else if (stream.kind === 'audio') {
      extra.push(`${stream.channels}ch`, stream.channelLayout ?? '', stream.profile ?? '')
    } else if (stream.kind === 'subtitle') {
      extra.push(stream.isImageBased ? 'image-based' : 'text')
    }
    const tail = extra.filter(Boolean).join(' ')
    lines.push(
      `  ${String(stream.index).padEnd(3)} ${stream.kind.padEnd(10)} ${stream.codec.padEnd(14)} ` +
        `${(stream.language || 'und').padEnd(5)} ${tail}${flags.length > 0 ? ` [${flags.join(',')}]` : ''}`
    )
  }
  return lines.join('\n')
}

/** The environment block, shared by both reports. */
function describeEnvironment(environment: EnvironmentInfo): string[] {
  const out = [
    `ffmpeg     ${environment.ffmpegPath ?? 'not found'} (${environment.ffmpegSource ?? 'unknown'})`,
    `ffprobe    ${environment.ffprobePath ?? 'not found'} (${environment.ffprobeSource ?? 'unknown'})`
  ]
  if (environment.ffmpegVersion) out.push(`version    ${environment.ffmpegVersion}`)
  const caps = environment.capabilities
  if (caps) {
    // The four booleans are the verdict after a real test encode; `available`
    // is only what ffmpeg claims to have built in, which is often more.
    const usable = (['nvenc', 'qsv', 'amf', 'videotoolbox'] as const).filter((name) => caps[name])
    out.push(`hw encode  ${usable.length > 0 ? usable.join(', ') : 'none — software only'}`)
    if (caps.available.length > 0) out.push(`ffmpeg has ${caps.available.join(', ')}`)
  }
  return out
}

/** The file, its findings and its plan — the part both reports share. */
function describeAnalysis(result: AnalysisResult): string[] {
  const out: string[] = []

  out.push(section('Source file'))
  out.push(describeFile(result.file))

  out.push(section('Findings'))
  if (result.findings.length === 0) {
    out.push('(none)')
  } else {
    for (const finding of result.findings) {
      out.push(`[${finding.severity}] ${finding.title}  (${finding.code}, remedy: ${finding.remedy})`)
      out.push(`    ${finding.detail}`)
    }
  }

  out.push(section('Plan'))
  out.push(`target container  ${result.plan.targetContainer}`)
  out.push(`cost              ${result.plan.costNote}`)
  if (result.plan.actions.length === 0) out.push('(no actions)')
  for (const action of result.plan.actions) out.push(`• ${action.label} — ${action.detail}`)

  return out
}

/**
 * The settings that shaped the verdict.
 *
 * Only the ones that decide whether a file passes. A report saying a file is
 * clean is not much use without them: "HEVC is fine" and "MKV is the target"
 * are settings, not facts about the file.
 */
function describeSettings(settings: AppSettings): string[] {
  return [
    `target container  ${settings.targetContainer}`,
    `remux MKV to MP4  ${settings.remuxMkvToMp4}`,
    `HEVC compatible   ${settings.allowHevc}`,
    `max H.264 level   ${settings.maxH264Level}`,
    `max height        ${settings.maxHeight}`,
    `compat audio     ${settings.compatibilityAudio}`,
    `audio language    ${settings.preferredAudioLanguage} (untagged treated as ${settings.assumeUndefinedIs})`,
    `subtitle language ${settings.preferredSubtitleLanguage}`,
    `extensions        ${settings.mediaExtensions.join(', ')}`
  ]
}


/** Everything the file says about itself, which is what a naming pattern reads. */
function describeTags(result: AnalysisResult): string[] {
  const entries = Object.entries(result.file.tags)
  if (entries.length === 0) return ['(none)']
  const width = Math.max(...entries.map(([key]) => key.length))
  return entries
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, value]) => `${key.padEnd(width)}  ${value}`)
}

/**
 * What the naming pattern would call this file, and why it might not rename.
 *
 * A rename is the one change that happens to a file with nothing else wrong
 * with it, so it is also the one nobody expects — and when a pattern produces
 * a name nobody would type, this is the block that shows which tag did it.
 */
function describeNaming(result: AnalysisResult, settings: AppSettings): string[] {
  const templates = { movie: settings.movieTemplate, episode: settings.episodeTemplate }
  if (templates.movie.trim() === '' && templates.episode.trim() === '') {
    return ['(no naming pattern set — files keep the names they have)']
  }
  const tags = tagsOf(result.file)
  const stem = result.file.fileName.replace(/\.[^.]*$/, '')
  const template = templateFor(templates, tags, result.file.fileName)
  const named = nameFor(template, tags, stem)
  const out = [
    `movie pattern     ${templates.movie || '(not set)'}`,
    `episode pattern   ${templates.episode || '(not set)'}`,
    `applied           ${template || '(none)'}`,
    `current name      ${stem}`,
    `would be named    ${named.stem}${named.stem === stem ? '  (unchanged)' : ''}`
  ]
  if (named.problem) out.push(`kept its name     ${explainProblem(named.problem)}`)
  return out
}

/** The checks and repairs that are not running, which explains a silent pass. */
function describeSwitchedOff(settings: AppSettings): string[] {
  const off = [...settings.disabledModules].sort()
  const on = [...settings.enabledModules].sort()
  const out: string[] = []
  if (off.length > 0) out.push(`switched off   ${off.join(', ')}`)
  if (on.length > 0) out.push(`switched on    ${on.join(', ')}`)
  return out
}

/** What the queue made of this file, if it has been through it. */
function describeJob(job: Job): string[] {
  const out = [
    `state      ${job.state}`,
    `stage      ${job.stage}`,
    `strategy   ${job.strategy}`,
    `mode       ${job.mode}`,
    `output     ${job.outputPath}`
  ]
  if (job.message) out.push(`message    ${job.message}`)
  if (job.command) {
    out.push('', 'Command:')
    out.push(job.command.map((part) => (/[\s"\'$`\\]/.test(part) ? JSON.stringify(part) : part)).join(' '))
  }
  if (job.log.length > 0) {
    out.push('', 'Log:')
    const start = job.log[0]?.at ?? job.startedAt ?? Date.now()
    for (const entry of job.log) {
      out.push(stamp(entry, start))
      if (entry.detail) for (const line of entry.detail.split('\n')) out.push(`         ${line}`)
    }
  }
  return out
}

export interface FileReportContext {
  result: AnalysisResult
  environment?: EnvironmentInfo
  settings?: AppSettings
  /**
   * The queue entry for this file, when there is one.
   *
   * The report is most often reached for after a repair did something
   * unexpected, and "what did the queue say?" is the first question back. With
   * it in here the paste answers itself.
   */
  job?: Job
  /** The mode this file would repair in, and where that came from. */
  mode?: RepairMode
  modeSource?: string
  appVersion?: string
  platform?: string
}

/**
 * A diagnostic report for one scanned file, repaired or not.
 *
 * The job report only exists once something has been written. This is the one
 * to reach for when the question is why a file was judged the way it was —
 * above all when it passed and the expectation was that it would not.
 */
export function buildFileReport(context: FileReportContext): string {
  const { result, environment, settings } = context
  const out: string[] = []

  out.push('# Video File Fixer file report')
  out.push('')
  out.push(`generated  ${new Date().toISOString()}`)
  if (context.appVersion) out.push(`version    ${context.appVersion}`)
  if (context.platform) out.push(`platform   ${context.platform}`)
  out.push(`verdict    ${result.verdict}`)
  out.push(`strategy   ${result.plan.strategy}`)
  if (context.mode) out.push(`mode       ${context.mode}${context.modeSource ? ` (${context.modeSource})` : ''}`)
  if (result.scannedAt) out.push(`scanned    ${new Date(result.scannedAt).toISOString()}`)
  out.push(`language   ${result.primaryLanguage} (${result.primaryLanguageSource})`)

  if (environment) {
    out.push(section('Environment'))
    out.push(...describeEnvironment(environment))
  }

  if (settings) {
    out.push(section('Settings that decide this'))
    out.push(...describeSettings(settings))
  }

  if (settings) {
    const off = describeSwitchedOff(settings)
    if (off.length > 0) {
      out.push(section('Checks and repairs not at their defaults'))
      out.push(...off)
    }
  }

  out.push(...describeAnalysis(result))

  out.push(section('Tags the file carries'))
  out.push(...describeTags(result))

  if (settings) {
    out.push(section('Naming'))
    out.push(...describeNaming(result, settings))
  }

  if (result.plan.trackChanges.length > 0) {
    out.push(section('Track changes the repair would write'))
    for (const change of result.plan.trackChanges) {
      const parts: string[] = []
      if (change.setLanguage) parts.push(`language -> ${change.setLanguage}`)
      if (change.setDefault != null) parts.push(`default -> ${change.setDefault}`)
      if (change.setForced != null) parts.push(`forced -> ${change.setForced}`)
      if (change.drop) parts.push('dropped')
      out.push(`  #${change.streamIndex} ${change.kind.padEnd(9)} ${parts.join(', ') || 'no change'}`)
      if (change.reason) out.push(`      ${change.reason}`)
    }
  }

  if (result.plan.unresolved.length > 0) {
    out.push(section('Nothing in the plan addresses these'))
    for (const finding of result.plan.unresolved) out.push(`[${finding.severity}] ${finding.title} (${finding.code})`)
  }

  // The same explanation the detail pane shows, so a shared report answers
  // "why will it not fix this?" without the app open beside it.
  const blocked = blockedReasons(result)
  if (blocked.length > 0) {
    out.push(section('Why this file is blocked'))
    for (const reason of blocked) {
      out.push(`${reason.title}`)
      out.push(`    why          ${reason.why}`)
      out.push(`    what you can ${reason.youCan}`)
    }
  }

  if (context.job) {
    out.push(section('What the queue did with it'))
    out.push(...describeJob(context.job))
  }

  return out.join('\n')
}

export function buildJobReport(context: ReportContext): string {
  const { job, environment } = context
  // The job's own analysis wins. The caller passes the library's row, which is
  // as old as the last scan: a file repaired since then still has a row full
  // of findings, and printing those under "Skipped: nothing to change" reads
  // as the queue ignoring what the report itself is showing.
  const result = job.analysis ?? context.result
  const out: string[] = []

  out.push(`# Video File Fixer repair report`)
  out.push('')
  out.push(`generated  ${new Date().toISOString()}`)
  if (context.appVersion) out.push(`version    ${context.appVersion}`)
  if (context.platform) out.push(`platform   ${context.platform}`)
  out.push(`state      ${job.state}`)
  out.push(`strategy   ${job.strategy}`)
  out.push(`mode       ${job.mode}`)
  if (job.message) out.push(`message    ${job.message}`)

  if (environment) {
    out.push(section('Environment'))
    out.push(...describeEnvironment(environment))
  }

  if (result) out.push(...describeAnalysis(result))

  if (job.command) {
    out.push(section('Command'))
    out.push(job.command.map((part) => (/[\s"'$`\\]/.test(part) ? JSON.stringify(part) : part)).join(' '))
  }

  if (job.metrics) {
    out.push(section('Performance'))
    out.push(...metricsLines(job.metrics))
    const notes = diagnoseMetrics(job.metrics)
    if (notes.length > 0) {
      out.push('', 'What that points at:')
      for (const note of notes) out.push(`  • ${note}`)
    }
  }

  out.push(section('Log'))
  const start = job.log[0]?.at ?? job.startedAt ?? Date.now()
  if (job.log.length === 0) {
    out.push('(no steps recorded)')
  } else {
    for (const entry of job.log) {
      out.push(stamp(entry, start))
      if (entry.detail) {
        for (const line of entry.detail.split('\n')) out.push(`         ${line}`)
      }
    }
  }

  return out.join('\n')
}

/* ------------------------------------------------------------------ *
 * Whole-app diagnostics
 * ------------------------------------------------------------------ */

export interface DiagnosticsContext {
  about?: AboutInfo
  environment?: EnvironmentInfo
  settings?: AppSettings
  /** Every job this session knows about; finished ones carry measurements. */
  jobs: Job[]
  /** The analysis of each job's source, where the library still holds it. */
  resultsByPath?: Map<string, AnalysisResult>
  /** How the scanned library breaks down, for context on what was repaired. */
  library?: { total: number; passed: number; fixable: number; reencode: number; blocked: number }
  platform?: string
  /**
   * Leave out the running account of what the app did.
   *
   * Only for tests and for a caller that wants the summary alone; the whole
   * point of the report is that the trace is in it, because the questions it
   * answers — which call is slow, which one never came back — cannot be
   * answered from the job log.
   */
  trace?: false
}

/** The settings that decide how fast a repair runs, rather than what it does. */
function describePerformanceSettings(settings: AppSettings): string[] {
  return [
    `concurrency       ${settings.concurrency}`,
    `output placement  ${settings.outputPlacement}${
      settings.outputPlacement === 'output-dir' ? ` -> ${settings.outputDirectory || '(not set)'}` : ''
    }`,
    `temp folder       ${settings.scratchDirectory || '(off — written straight to the destination)'}`,
    `copies back       ${
      !settings.scratchDirectory
        ? 'n/a — nothing is copied back'
        : settings.copyBackParallel
          ? `up to ${copyBackWidth(settings)} at once`
          : 'one at a time'
    }`,
    `keep backups      ${settings.keepBackups}`,
    `target container  ${settings.targetContainer} (remux MKV to MP4: ${settings.remuxMkvToMp4})`,
    `resync subs       ${settings.resyncSubtitlesOnRepair}`,
    `hardware encoder  ${settings.hardwareEncoder}`,
    `transcode codec   ${settings.transcodeVideoCodec} @ quality ${settings.videoQuality}`
  ]
}

/**
 * Everything needed to answer "why was that slow?" from outside the machine.
 *
 * Deliberately one plain-text block: it is meant to be pasted into a message,
 * so it carries the build, the settings that shape a repair's cost, and the
 * measurements of what actually ran — not a log file someone has to go and
 * find.
 */
export function buildDiagnosticsReport(context: DiagnosticsContext): string {
  const { about, environment, settings, jobs } = context
  const out: string[] = []

  out.push('# Video File Fixer diagnostics')
  out.push('')
  out.push(`generated  ${new Date().toISOString()}`)
  if (context.platform) out.push(`platform   ${context.platform}`)
  if (about) {
    out.push('')
    out.push(buildAboutText(about, environment))
  } else if (environment) {
    out.push(section('Environment'))
    out.push(...describeEnvironment(environment))
  }

  if (settings) {
    out.push(section('Settings that decide repair cost'))
    out.push(...describePerformanceSettings(settings))
    out.push(section('Settings that decide the verdict'))
    out.push(...describeSettings(settings))
  }

  if (context.library) {
    const { total, passed, fixable, reencode, blocked } = context.library
    out.push(section('Library'))
    out.push(`scanned    ${total}`)
    out.push(`passed     ${passed}`)
    out.push(`fixable    ${fixable}`)
    out.push(`re-encode  ${reencode}`)
    out.push(`blocked    ${blocked}`)
  }

  const measured = jobs.filter((job) => job.metrics && phase(job.metrics, 'total'))
  out.push(section(`Repairs (${jobs.length}, ${measured.length} measured)`))
  if (jobs.length === 0) out.push('(nothing has been repaired in this session)')

  // Most recent first: the repair someone is asking about is the last one run.
  const ordered = [...jobs].sort((a, b) => (b.finishedAt ?? b.startedAt ?? 0) - (a.finishedAt ?? a.startedAt ?? 0))
  for (const job of ordered.slice(0, 25)) {
    const result = job.analysis ?? context.resultsByPath?.get(job.sourcePath)
    out.push('')
    out.push(`• ${job.sourcePath}`)
    out.push(`  ${job.state} · ${job.strategy} · mode ${job.mode}${job.message ? ` · ${job.message}` : ''}`)
    if (result) {
      out.push(
        `  ${result.file.formatName} · ${formatBytes(result.file.sizeBytes)} · ` +
          `${Math.round(result.file.durationSeconds ?? 0)}s · ${result.plan.costNote}`
      )
    }
    if (job.metrics) {
      const summary = summarizeMetrics(job.metrics)
      if (summary) out.push(`  ${summary}`)
      for (const line of metricsLines(job.metrics)) out.push(`  ${line}`)
      for (const note of diagnoseMetrics(job.metrics)) out.push(`  → ${note}`)
    }
    // A failure is the one case where the steps matter more than the timings.
    if (job.state === 'failed') {
      out.push('  Last steps:')
      for (const entry of job.log.slice(-8)) {
        out.push(`    ${entry.level === 'info' ? ' ' : entry.level === 'warn' ? '!' : 'x'} ${entry.text}`)
        if (entry.detail) for (const line of entry.detail.split('\n').slice(0, 6)) out.push(`        ${line}`)
      }
    }
  }

  const throughputs = measured
    .map((job) => job.metrics?.mbPerSecond)
    .filter((rate): rate is number => typeof rate === 'number' && rate > 0)
  if (throughputs.length > 1) {
    const sorted = [...throughputs].sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)] ?? 0
    out.push(section('Across this session'))
    out.push(`repairs measured  ${throughputs.length}`)
    out.push(`median throughput ${Math.round(median)} MB/s`)
    out.push(`slowest / fastest ${Math.round(sorted[0] ?? 0)} / ${Math.round(sorted[sorted.length - 1] ?? 0)} MB/s`)
    const slowest = measured
      .slice()
      .sort((a, b) => (phase(b.metrics!, 'total')?.ms ?? 0) - (phase(a.metrics!, 'total')?.ms ?? 0))[0]
    if (slowest) {
      out.push(`longest repair    ${formatMs(phase(slowest.metrics!, 'total')?.ms ?? 0)} — ${slowest.sourcePath}`)
    }
  }

  if (context.trace !== false) {
    out.push(section('Where the time went'))
    out.push(...traceTotals())
    out.push(section('What the app did'))
    out.push(...traceReport())
  }

  return out.join('\n')
}
