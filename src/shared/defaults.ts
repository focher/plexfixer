import { setField, setParam } from './plex/catalog/edit.js'
import { DEFAULT_CATALOG } from './plex/catalog/resolve.js'
import type { CatalogPatch, ParamValue } from './plex/catalog/types.js'
import type { AppSettings } from './types.js'

/**
 * Shipped defaults, tuned for "plays on anything, anywhere".
 *
 * The conservative choices here (MP4 target, H.264 Level 4.1 ceiling, HEVC
 * treated as limited) exist because the failure mode they prevent — a remote
 * client silently transcoding — is invisible until someone complains about
 * buffering.
 */
export const DEFAULT_SETTINGS: AppSettings = {
  defaultMode: 'safe-remux',

  preferredAudioLanguage: 'eng',
  preferredSubtitleLanguage: 'eng',
  fallbackAudioLanguages: ['eng'],
  assumeUndefinedIs: 'eng',
  preferForcedSubtitles: true,
  defaultSubtitleWhenForeignAudio: true,
  avoidCommentaryAsDefault: true,

  targetContainer: 'mp4',
  // MKV rewrapping, HEVC, the H.264 level and height ceilings, compatibility
  // audio and the subtitle switches are module parameters now: their shipped
  // values are in src/shared/plex/catalog/default.json. HEVC ships allowed:
  // it direct plays on every current Apple device, Chromecast with Google TV,
  // the Nvidia Shield and most recent smart TVs, and a modern library is
  // mostly HEVC — refusing it proposes re-encoding most of a library to fix a
  // problem its clients do not have.

  // Repairs replace the original; `keepBackups` is what makes that safe —
  // the original is moved into `.videofilefixer-backups/` beside it, not deleted.
  outputPlacement: 'in-place',
  outputDirectory: '',
  // Off: a repair writes straight to its destination, and the last step is a
  // rename rather than a copy. Worth setting only when the destination is
  // slow enough that writing there twice beats writing there once badly.
  scratchDirectory: '',
  keepBackups: true,
  // A week to notice a repair that went wrong, then the space comes back.
  backupRetentionDays: 7,
  outputSuffix: '.plexfixed',
  mp4Extension: 'keep',
  movieTemplate: '',
  episodeTemplate: '',

  hardwareEncoder: 'auto',
  videoQuality: 21,
  transcodeVideoCodec: 'h264',
  aacBitratePerChannel: 96,
  concurrency: 2,

  ffmpegPath: '',
  ffprobePath: '',

  // Off until a host is set: everything runs on this machine, as it always has.
  remoteEnabled: false,
  remoteHost: '',
  remotePort: 0,
  remoteKeyPath: '',
  remoteFfmpegPath: '',
  remoteFfprobePath: '',
  remoteDefaultPath: '',

  // Off by default: converting is a full re-encode that throws the Dolby
  // Vision layer away, and that is a choice to make deliberately rather than
  // one to find already made.
  dolbyVision5: 'keep',
  dolbyVision7: 'keep',

  // Empty until somebody pastes in a key of their own.
  tmdbCredential: '',

  subtitleProvider: 'opensubtitles',
  // Empty until somebody pastes in a key and an account of their own.
  openSubtitlesKey: '',
  openSubtitlesUsername: '',
  openSubtitlesPassword: '',
  // Just the preferred subtitle language until told otherwise.
  subtitleSearchLanguages: [],
  // A quarter of a second. Past that a person notices; inside it, moving the
  // file is churn.
  subtitleSyncToleranceMs: 250,

  // Local by default, because it is the one that costs nothing and sends
  // nothing anywhere. It does need a binary and a model file, and says so
  // until it has them.
  transcriptionEngine: 'whisper-local',
  whisperPath: '',
  whisperModelPath: '',
  whisperThreads: 0,
  subtitleTranscriptionEndpoint: '',
  subtitleTranscriptionCredential: '',
  subtitleTranscriptionModel: '',
  // Ten minutes: comfortably inside the 25 MB that both speech endpoints
  // accept, with room for a cut that lands late at a natural break.
  transcriptionChunkMinutes: 10,

  // Ollama for the same reason: a model on your own machine, no key, no bill.
  translationEngine: 'ollama',
  subtitleTranslationEndpoint: '',
  subtitleTranslationCredential: '',
  subtitleTranslationModel: '',
  // Forty lines is about two minutes of film — long enough for a scene to hold
  // together in one request, short enough that a batch to redo is cheap.
  translationBatchSize: 40,

  mediaExtensions: ['mkv', 'm4v', 'mp4'],
  recursive: true,

  // Every check and every repair, on. The list names what has been switched
  // off, so there is nothing to say here until someone switches something off.
  disabledModules: [],
  enabledModules: [],

  // TMDB alone until somebody says where their own services are. A library
  // manager is better at this than a database, but only for the person who
  // runs one, and a provider switched on with nowhere to reach is only an
  // error waiting to be reported.
  metadataProviders: ['tmdb'],

  radarrUrl: '',
  radarrApiKey: '',
  sonarrUrl: '',
  sonarrApiKey: '',
  bazarrUrl: '',
  bazarrApiKey: '',

  // No rules of your own until you write one.
  userModules: [],

  // Scripts run by id until they are put in an order.
  scriptOrder: { checks: [], repairs: [] },

  // Everything as shipped in default.json.
  catalog: {}
}

/**
 * Settings that used to be top-level and are now module parameters.
 *
 * A settings file written by an earlier build still has them, and they are
 * still accepted here, so nobody's tuning is lost by upgrading.
 */
export interface LegacySettings {
  remuxMkvToMp4?: boolean
  resyncSubtitlesOnRepair?: boolean
  dropImageSubtitlesOnMp4?: boolean
  compatibilityAudio?: 'add' | 'replace' | 'off'
  /** Before 0.3.7: "always add a stereo AAC track", before it grew a third answer. */
  ensureAacStereo?: boolean
  allowHevc?: boolean
  maxH264Level?: number
  maxHeight?: number
  /** 0.2.8 had one naming pattern for everything, which was a film pattern in practice. */
  filenameTemplate?: string
}

/**
 * Where each old setting went, and how its value reads there.
 *
 * Earlier entries win over later ones for the same parameter, because a value
 * already in the patch is never overwritten. That is how `compatibilityAudio`
 * beats the older `ensureAacStereo` it replaced, which is only read when it is
 * the one a settings file has — carried across rather than dropped, which would
 * silently turn the companion track back on for anybody who had turned it off.
 */
const LEGACY_PARAMS: readonly {
  key: keyof LegacySettings
  section: 'checks' | 'repairs'
  id: string
  param: string
  convert?: (value: never) => ParamValue
}[] = [
  { key: 'remuxMkvToMp4', section: 'checks', id: 'check.container-target', param: 'remuxMkvToMp4' },
  { key: 'resyncSubtitlesOnRepair', section: 'repairs', id: 'repair.resync-subtitles', param: 'resyncOnRepair' },
  { key: 'dropImageSubtitlesOnMp4', section: 'checks', id: 'check.subtitle-image', param: 'dropOnMp4' },
  { key: 'compatibilityAudio', section: 'checks', id: 'check.audio-compatible-track', param: 'compatibilityAudio' },
  {
    key: 'ensureAacStereo',
    section: 'checks',
    id: 'check.audio-compatible-track',
    param: 'compatibilityAudio',
    convert: (add: boolean) => (add ? 'add' : 'off')
  },
  { key: 'allowHevc', section: 'checks', id: 'check.video-codec', param: 'allowHevc' },
  { key: 'maxH264Level', section: 'checks', id: 'check.video-h264-level', param: 'maxLevel' },
  { key: 'maxHeight', section: 'checks', id: 'check.video-resolution', param: 'maxHeight' }
]

/**
 * Fold the old top-level settings into the catalog patch.
 *
 * - Each old threshold becomes its module's parameter.
 * - A built-in module named in `disabledModules` becomes `enabled: false` in
 *   the catalog; rules the user wrote stay in `disabledModules`, since the
 *   catalog only knows about what ships.
 *
 * A value the catalog already sets wins — it is the newer of the two — so
 * running this again changes nothing. A value equal to the shipped default is
 * not stored at all.
 */
export function migrateSettings(raw: Partial<AppSettings> & LegacySettings): Partial<AppSettings> {
  const start = raw.catalog ?? {}
  const withParams = LEGACY_PARAMS.reduce<CatalogPatch>((patch, { key, section, id, param, convert }) => {
    const value = raw[key]
    const already = patch[section]?.[id]?.params?.[param] !== undefined
    return value === undefined || value === null || already
      ? patch
      : setParam(patch, section, id, param, convert ? convert(value as never) : value)
  }, start)

  const builtIn = (id: string): 'checks' | 'repairs' | undefined =>
    id in DEFAULT_CATALOG.checks ? 'checks' : id in DEFAULT_CATALOG.repairs ? 'repairs' : undefined
  const disabled = raw.disabledModules ?? []
  const catalog = disabled.reduce<CatalogPatch>((patch, id) => {
    const section = builtIn(id)
    if (!section || patch[section]?.[id]?.enabled !== undefined) return patch
    return setField(patch, section, id, 'enabled', false)
  }, withParams)

  const rest = Object.fromEntries(
    Object.entries(raw).filter(([key]) => !LEGACY_PARAMS.some((legacy) => legacy.key === key))
  ) as Partial<AppSettings>
  // The single 0.2.8 naming pattern goes to films, unless films have one already.
  const beforeTheSplit = raw.filenameTemplate
  const movieTemplate =
    typeof beforeTheSplit === 'string' && beforeTheSplit !== '' && !raw.movieTemplate ? beforeTheSplit : undefined
  return {
    ...rest,
    ...(movieTemplate !== undefined ? { movieTemplate } : {}),
    ...(raw.disabledModules ? { disabledModules: disabled.filter((id) => builtIn(id) === undefined) } : {}),
    catalog
  }
}

/** Merge persisted settings over the defaults, folding in old ones and dropping unknown keys. */
export function withDefaults(raw: (Partial<AppSettings> & LegacySettings) | undefined | null): AppSettings {
  if (!raw) return { ...DEFAULT_SETTINGS }
  const partial = migrateSettings(raw)
  return Object.fromEntries(
    (Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]).map((key) => {
      const value = partial[key]
      return [key, value === undefined || value === null ? DEFAULT_SETTINGS[key] : value]
    })
  ) as unknown as AppSettings
}

/** Settings with some changed, old names accepted — the shape a settings file can have. */
export const settingsWith = (patch: Partial<AppSettings> & LegacySettings): AppSettings =>
  withDefaults({ ...DEFAULT_SETTINGS, ...patch })
