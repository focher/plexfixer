/**
 * Whether a converted arrival is good enough to go into the library.
 *
 * The rules are the ones already set — every check and repair module, every
 * compatibility setting, the same `analyzeFile` the library list is built
 * from. There is deliberately no second, looser set of rules for arrivals: a
 * file that the library would flag is a file that will be flagged the moment
 * it is scanned, and placing it anyway only means finding it again later with
 * less idea of where it came from.
 *
 * So the question asked here is the strict one — **is there anything left to
 * say about this file?** — and it is asked of the converted file, after the
 * repair, not of what arrived. Three things fail it:
 *
 *   - something no repair fixes, which is what the library calls blocked
 *   - a plan that still wants work, which means the conversion did not finish
 *     the job: the container is still wrong, or a track still needs writing
 *   - a file that cannot be read at all
 *
 * A note that calls for nothing — an advisory warning, an informational
 * finding — does not hold a file. Those are the rules saying "worth knowing",
 * not "wrong", and holding on them would hold most of a real library.
 */

import type { AnalysisResult } from '../types.js'
import { blockingFindings } from '../plex/blocked.js'

/** The leftover plan in the words the queue uses for the same thing. */
function stillWants(strategy: AnalysisResult['plan']['strategy']): string {
  switch (strategy) {
    case 'remux':
      return 'a remux (stream copy)'
    case 'transcode-audio':
      return 'a remux plus an added AAC track'
    case 'transcode-video':
      return 'a video re-encode'
    default:
      return 'nothing'
  }
}

export interface Compliance {
  ok: boolean
  /** Why it is being held, in the words the list shows. Empty when it passed. */
  reasons: string[]
}

export function complianceOf(result: AnalysisResult): Compliance {
  const reasons: string[] = []

  if (result.verdict === 'error') {
    reasons.push('The converted file could not be read back.')
    return { ok: false, reasons }
  }

  for (const finding of blockingFindings(result)) {
    reasons.push(`${finding.title} — ${finding.detail}`)
  }

  /*
   * A plan left over is the conversion not having finished.
   *
   * This is the check that catches the quiet failures: a file that was muxed
   * to MP4 but whose audio still needs a companion track, or one whose
   * container could not change because of a stream in it. The repair ran and
   * reported success; the rules still want something, and the rules are what
   * "complies" means.
   */
  if (result.plan.strategy !== 'none') {
    reasons.push(
      `The rules still want ${stillWants(result.plan.strategy)} done to it. ` +
        'The conversion did not leave it in a state the library would accept.'
    )
  }

  return { ok: reasons.length === 0, reasons }
}
