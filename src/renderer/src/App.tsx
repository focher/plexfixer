import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AboutInfo,
  AnalysisResult,
  AppSettings,
  EnvironmentInfo,
  Job,
  MetadataEdit,
  ModeOverrides,
  OutputOverride,
  RepairMode,
  RepairRequest,
  ScanError
} from '@shared/types.js'
import { withQueuedOrder } from '@shared/jobs.js'
import { resolveMode } from '@shared/mode.js'
import { newId } from '@shared/ids.js'
import { isLatest, newLedger, noteWrite, reconcile } from '@shared/settings-writes.js'
import { DEFAULT_SORT, nextSort, sortResults, type SortState } from '@shared/sort.js'
import ResultsTable from './components/ResultsTable.js'
import FileDetail from './components/FileDetail.js'
import { FilterMenu, HidePassed, SearchBox } from './components/LibraryControls.js'
import MenuButton from './components/MenuButton.js'
import BulkMetadataDialog from './components/BulkMetadataDialog.js'
import BulkTracksDialog from './components/BulkTracksDialog.js'
import IntakePanel from './components/IntakePanel.js'
import type { IntakeItem } from '@shared/intake/types.js'
import { ACTIVE_STAGES } from '@shared/intake/types.js'
import type { SettingsSectionId } from '@shared/settings-sections.js'
import RepairDialog from './components/RepairDialog.js'
import { summarizeRepair, type RepairSummary } from '@shared/bulk.js'
import { looksLikeEpisode } from '@shared/plex/naming.js'
import { tagsOf } from '@shared/plex/metadata.js'
import { anythingAskable, metadataSession, type MetadataSession } from '@shared/metadata/service.js'
import { isProblem, type HttpRequest } from '@shared/metadata/providers/types.js'
import type { FileStatus, ResultFacet } from '@shared/plex/facets.js'
import { countFacets, countStatuses, fileStatus, filterResults, matchesStatus } from '@shared/plex/facets.js'
import AboutDialog from './components/AboutDialog.js'
import WhatsNewDialog from './components/WhatsNewDialog.js'
import RemoteBrowser from './components/RemoteBrowser.js'
import JobsPanel from './components/JobsPanel.js'
import SettingsPanel from './components/SettingsPanel.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { actionableSelection, pruneSelection } from '@shared/selection.js'
import { latestNotes, notesSince, type ReleaseNote } from '@shared/release-notes.js'
import { formatBytes } from './format.js'
import { readPref, readText, writePref, writeText } from './prefs.js'

const OUTPUT_OVERRIDES_KEY = 'videofilefixer.outputOverrides'

function readOutputOverrides(): Record<string, OutputOverride> {
  try {
    const raw = localStorage.getItem(OUTPUT_OVERRIDES_KEY)
    return raw ? (JSON.parse(raw) as Record<string, OutputOverride>) : {}
  } catch {
    return {}
  }
}
import {
  codecFilterActive,
  countCodecs,
  emptyCodecFilter,
  filterByCodec,
  type CodecFilter
} from '@shared/plex/codecs.js'
import {
  clearLibrary as clearStoredLibrary,
  entryFromResult,
  isWithin,
  loadLibrary,
  matchesSearch,
  probesWorthKeeping,
  stalePaths,
  writeLibrary,
  type LibraryEntry
} from './library.js'

type Tab = 'library' | 'jobs' | 'intake' | 'settings'

/**
 * Analysis per stored entry, recomputed only when the entry or the settings
 * object changes. Re-analysing a few thousand files on every row refresh would
 * be noticeable; a settings change re-analyses everything, which is the point.
 */
const analysisCache = new WeakMap<LibraryEntry, { settings: AppSettings; result: AnalysisResult }>()

function analyzeEntry(entry: LibraryEntry, settings: AppSettings): AnalysisResult {
  const cached = analysisCache.get(entry)
  if (cached && cached.settings === settings) return cached.result
  const result: AnalysisResult = {
    ...analyzeFile(entry.file, settings),
    scannedAt: entry.scannedAt,
    scanRoot: entry.scanRoot
  }
  analysisCache.set(entry, { settings, result })
  return result
}

/** The summary tiles, each also a filter. */
const STATUS_TILES: { key: FileStatus; label: string; tone: string; hint: string }[] = [
  { key: 'passed', label: 'Passed', tone: 'ok', hint: 'Show only files with nothing to do' },
  { key: 'fixable', label: 'Fixable', tone: 'info', hint: 'Show only files a lossless remux fixes' },
  { key: 'reencode', label: 'Re-encode', tone: 'warn', hint: 'Show only files that need their video re-encoded' },
  { key: 'manual', label: 'Blocked', tone: 'fail', hint: 'Show only files no automatic repair can fix' }
]

function readSort(): SortState {
  try {
    const raw = localStorage.getItem('videofilefixer.sort')
    if (!raw) return DEFAULT_SORT
    const parsed = JSON.parse(raw) as SortState
    // Anything written by an older build, or by hand, falls back rather than
    // leaving the table sorted by a column that no longer exists.
    return parsed.key && parsed.direction ? parsed : DEFAULT_SORT
  } catch {
    return DEFAULT_SORT
  }
}

/** The folders to re-scan for "Refresh all": every scan root, minus any inside another. */
function refreshRoots(entries: Iterable<LibraryEntry>): string[] {
  const roots = new Set<string>()
  for (const entry of entries) roots.add(entry.scanRoot ?? entry.path)
  const sorted = [...roots].sort((a, b) => a.length - b.length)
  const kept: string[] = []
  for (const root of sorted) if (!kept.some((outer) => isWithin(root, outer))) kept.push(root)
  return kept
}

export default function App(): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('library')
  const [settings, setSettings] = useState<AppSettings>()
  // Per-file and per-folder mode overrides, kept in the main process.
  const [overrides, setOverrides] = useState<ModeOverrides>({})
  const [environment, setEnvironment] = useState<EnvironmentInfo>()
  const [about, setAbout] = useState<AboutInfo>()
  const [aboutOpen, setAboutOpen] = useState(false)
  const [whatsNew, setWhatsNew] = useState<ReleaseNote[]>([])
  const [browsingRemote, setBrowsingRemote] = useState(false)
  // Every file ever scanned, by path; mirrored to IndexedDB.
  const [library, setLibrary] = useState<Map<string, LibraryEntry>>(new Map())
  const [libraryLoaded, setLibraryLoaded] = useState(false)
  const [query, setQuery] = useState('')
  const [scanErrors, setScanErrors] = useState<ScanError[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  /** The row whose details are open in the panel beside the list. */
  const [openPath, setOpenPath] = useState<string>()
  /**
   * Where one file's repair goes, when that is not what Settings says.
   *
   * Kept here rather than in the settings file because it belongs to a path
   * that may not exist tomorrow: a destination set on a file that has since
   * been moved or repaired is not worth carrying forward, and the settings
   * file is not the place to accumulate dead paths.
   */
  const [outputOverrides, setOutputOverrides] = useState<Record<string, OutputOverride>>(() => readOutputOverrides())
  const outputOverridesRef = useRef(outputOverrides)
  outputOverridesRef.current = outputOverrides
  // The paths a bulk metadata lookup is open for; undefined when it is not.
  const [lookingUp, setLookingUp] = useState<string[] | undefined>()
  /** Paths the bulk track editor is open over, if it is open. */
  const [editingTracks, setEditingTracks] = useState<string[] | undefined>()
  /** What the watch folders have picked up, newest first. */
  const [intake, setIntake] = useState<IntakeItem[]>([])
  /** A section Settings is being sent to, when something sent it there. */
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>()
  const [facets, setFacets] = useState<Set<ResultFacet>>(new Set())
  const [codecs, setCodecs] = useState<CodecFilter>(emptyCodecFilter)
  const [status, setStatus] = useState<FileStatus>()
  const [hidePassed, setHidePassed] = useState(() => readPref('hidePassed'))
  const [sort, setSort] = useState<SortState>(readSort)
  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState<{ processed: number; total: number; currentPath?: string }>()
  const [jobs, setJobs] = useState<Job[]>([])
  const [dragging, setDragging] = useState(false)
  const [refreshing, setRefreshing] = useState<Set<string>>(new Set())
  const [removingBackups, setRemovingBackups] = useState(false)
  // Leftover repair temporaries the last scan removed, for a line of feedback.
  const [cleaned, setCleaned] = useState<{ path: string; bytes: number }[]>([])
  /**
   * The repair waiting to be confirmed, with everything needed to start it.
   *
   * Held rather than recomputed when the dialog answers: the files were probed
   * and counted as they are now, and re-deriving them on Start would let the
   * table change underneath the question that was answered.
   */
  const [confirming, setConfirming] = useState<{
    requests: RepairRequest[]
    summary: RepairSummary
    mode?: RepairMode
    mayRename: boolean
    /** A destination already set on the file, which the dialog starts from. */
    output?: OutputOverride
  }>()

  const scanIdRef = useRef<string | undefined>(undefined)
  // Read by the scan-complete listener, registered once.
  const libraryRef = useRef(library)
  libraryRef.current = library
  // Read inside `repair`, which is created once so the rows keep their handler.
  const overridesRef = useRef(overrides)
  overridesRef.current = overrides
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  // Read inside `refreshFile`, which must not re-create itself on every job
  // update or every row would lose its handler mid-repair.
  const jobsByPathRef = useRef<Map<string, Job>>(new Map())
  // Read inside `repair`, created once, to say what a bulk repair will do.
  const resultsByPathRef = useRef<Map<string, AnalysisResult>>(new Map())

  /*
   * Telling Radarr and Sonarr that a file they own has been replaced.
   *
   * One session for a run of repairs rather than one per file: a library
   * manager's only way to match a path is to hand back everything it has, and
   * forty files would be forty copies of it. It is thrown away once the queue
   * is empty, so a film added to Radarr while the app sits open is still found
   * the next time something is repaired.
   */
  const announcerRef = useRef<MetadataSession>(undefined)
  const announcedRef = useRef<Set<string>>(new Set())
  /** Jobs that wrote an edit on its own, whose file should be read again. */
  const rescanAfterRef = useRef<Set<string>>(new Set())
  const jobsRef = useRef<Job[]>([])

  // The About menu item, which the main process routes here rather than to
  // the native panel — that one can show a version and nothing else.
  useEffect(() => window.videofilefixer.app.onShowAbout(() => setAboutOpen(true)), [])

  /* --- bootstrap ------------------------------------------------------ */

  useEffect(() => {
    void (async () => {
      const [loadedSettings, loadedOverrides, loadedAbout, entries] = await Promise.all([
        window.videofilefixer.settings.get(),
        window.videofilefixer.overrides.get(),
        window.videofilefixer.app.about(),
        loadLibrary().catch((error: unknown) => {
          console.error('Could not open the library database', error)
          return [] as LibraryEntry[]
        })
      ])
      console.info(`Loaded ${entries.length} file${entries.length === 1 ? '' : 's'} from the library`)
      setSettings(loadedSettings)
      setOverrides(loadedOverrides)
      // Held from startup rather than fetched when the panel opens: the
      // version belongs in every diagnostic report too.
      setAbout(loadedAbout)
      // The release notes, once per version. The version is recorded as soon
      // as it has been worked out rather than when the dialog closes: a quit
      // before reading them is still having been shown them, and the same
      // notes opening again every launch would be worse than missing them.
      setWhatsNew(notesSince(readText('lastSeenVersion'), loadedAbout.version))
      writeText('lastSeenVersion', loadedAbout.version)
      // Merged rather than replaced: a scan started from the command line may
      // already have streamed fresher entries in while the database opened.
      setLibrary((previous) => {
        const next = new Map(entries.map((entry) => [entry.path, entry]))
        for (const [path, entry] of previous) next.set(path, entry)
        return next
      })
      setLibraryLoaded(true)
      // Capability detection runs test encodes, so it lands after the UI.
      setEnvironment(await window.videofilefixer.environment.get())
    })()
  }, [])

  useEffect(() => {
    // Scanned files stream in one progress event each. They are batched for a
    // moment before reaching the table and IndexedDB: with several probes in
    // flight, re-sorting a large library on every file would be wasted work,
    // and a quarter-second batch still reads as live.
    let pending: LibraryEntry[] = []
    let flushTimer: ReturnType<typeof setTimeout> | undefined

    /** Merge the buffered entries, and delete `remove`, in state and in one IDB transaction. */
    const flush = (remove: string[] = []): void => {
      clearTimeout(flushTimer)
      flushTimer = undefined
      const put = pending
      pending = []
      if (put.length === 0 && remove.length === 0) return
      setLibrary((previous) => {
        const next = new Map(previous)
        for (const path of remove) next.delete(path)
        for (const entry of put) next.set(entry.path, entry)
        return next
      })
      void writeLibrary(put, remove).catch((error: unknown) => console.error('Could not save the scan', error))
    }

    const offProgress = window.videofilefixer.scan.onProgress((event) => {
      if (event.scanId !== scanIdRef.current) return
      if (event.result) {
        pending.push(entryFromResult(event.result))
        flushTimer ??= setTimeout(() => flush(), 250)
      }
      setScanProgress({ processed: event.processed, total: event.total, currentPath: event.currentPath })
    })
    const offComplete = window.videofilefixer.scan.onComplete((event) => {
      if (event.scanId !== scanIdRef.current) return
      // Files a completed scan no longer finds under its folders are dropped.
      // `libraryRef` may not yet hold the latest streamed entries, but those
      // were all found by this scan, so they could never be stale anyway.
      const remove = stalePaths(libraryRef.current.keys(), event.inputPaths, event.foundPaths, event.cancelled)
      flush(remove)
      setSelected((previous) => {
        const next = new Set(previous)
        for (const path of remove) next.delete(path)
        return next
      })
      setScanErrors(event.errors)
      setCleaned(event.cleaned ?? [])
      setScanning(false)
      setScanProgress(undefined)
    })
    /*
     * Watch folders report their own list rather than being polled for it.
     *
     * `sync` is what actually starts or stops the watcher: it reads the
     * setting and acts on it, so this is both the subscription and the switch
     * being thrown for the first time when the window opens.
     */
    const offIntake = window.videofilefixer.intake.onUpdate((items) => setIntake(items))
    void window.videofilefixer.intake
      .sync()
      .catch((error: unknown) => console.warn('Could not start watching folders', error))
    void window.videofilefixer.intake
      .list()
      .then((items) => setIntake(items))
      .catch(() => undefined)

    const offJob = window.videofilefixer.jobs.onUpdate((job) => {
      setJobs((previous) => {
        const index = previous.findIndex((entry) => entry.id === job.id)
        const next = index < 0 ? [...previous, job] : previous.with(index, job)
        jobsRef.current = next
        return next
      })
      void announceRepair(job)
      void rescanAfterEdit(job)
    })
    return () => {
      flush()
      offProgress()
      offComplete()
      offJob()
      offIntake()
    }
  }, [])

  /**
   * Tell the library manager that a repaired file is not where it was.
   *
   * Video File Fixer repairs `Dune (2021).mkv` into `Dune (2021).mp4` and moves the
   * original into the backup folder. Radarr's record still points at the
   * `.mkv`: the film reads as missing, and on its next search Radarr downloads
   * a replacement for a film sitting exactly where it left it. One rescan
   * command fixes that, and it is the same thing "Manual Import" runs.
   *
   * Asked with the *source* path, because that is the one the service still
   * knows. Asked only once per job, because a job reports itself many times
   * and a rescan is a write. Silent when nothing is set up, which is the usual
   * case and not a failure — but a refusal from a service that *is* set up is
   * written into the job's log, since a library quietly left out of date is
   * exactly the thing this exists to prevent.
   */
  const announceRepair = useCallback(async (job: Job): Promise<void> => {
    if (job.state !== 'done') return
    if (job.outcome !== 'repaired' && job.outcome !== 'renamed') return
    if (announcedRef.current.has(job.id)) return

    const settings = settingsRef.current
    const entry = libraryRef.current.get(job.sourcePath)
    if (!settings || !entry) return

    const kind = looksLikeEpisode(tagsOf(entry.file), entry.file.fileName) ? 'tv' : 'movie'
    if (!anythingAskable(settings, kind)) return

    // Marked before the request, not after: a second update for the same job
    // arrives while this one is still in flight.
    announcedRef.current.add(job.id)

    announcerRef.current ??= metadataSession(
      { fetch: (request: HttpRequest) => window.videofilefixer.metadata.fetch(request) },
      settings
    )

    try {
      const told = await announcerRef.current.tellTheLibrary(kind, job.sourcePath)
      if (told === undefined) return
      setJobs((previous) => {
        const index = previous.findIndex((entry) => entry.id === job.id)
        if (index < 0) return previous
        const existing = previous[index]
        const text = isProblem(told)
          ? `Could not tell the library manager about this: ${told.problem}`
          : `${told.name} told to look at ${told.title} again`
        const next = previous.with(index, {
          ...existing,
          log: [...existing.log, { at: Date.now(), level: isProblem(told) ? 'warn' : 'info', text }]
        })
        jobsRef.current = next
        return next
      })
    } finally {
      // Once nothing is left to repair, the library listing this was answered
      // from is no longer the freshest thing available.
      if (!jobsRef.current.some((entry) => entry.state === 'queued' || entry.state === 'running')) {
        announcerRef.current?.forget()
        announcerRef.current = undefined
      }
    }
  }, [])

  /* --- actions --------------------------------------------------------- */

  /**
   * Start a scan.
   *
   * Asking for a new folder clears the filters first. They belong to the view
   * the user was just looking at, and leaving a status tile or a chip on means
   * the files they asked to see arrive into a list that is hiding them — which
   * reads as the scan having done nothing. Re-scanning what is already in the
   * library is the opposite case: that is a refresh of the current view, so it
   * keeps them.
   */
  const startScan = useCallback(async (paths: string[], keepFilters = false) => {
    if (paths.length === 0) return
    if (!keepFilters) {
      setStatus(undefined)
      setFacets(new Set())
      setQuery('')
    }
    // The id is generated here and recorded synchronously, so events for this
    // scan are never discarded because the await had not resolved yet.
    const scanId = crypto.randomUUID()
    scanIdRef.current = scanId
    setScanning(true)
    setScanErrors([])
    setScanProgress({ processed: 0, total: 0 })
    setTab('library')
    await window.videofilefixer.scan.start(paths, scanId)
  }, [])

  /**
   * Forget every scanned file.
   *
   * The filters go with the rows they were narrowing: leaving a status tile or
   * a chip on an empty library would make the next scan arrive into a list
   * that is already hiding it. Nothing on disk is touched — this empties
   * Video File Fixer's record of what it has looked at, and a fresh scan rebuilds it.
   */
  const clearLibrary = useCallback(async () => {
    setLibrary(new Map())
    setSelected(new Set())
    setStatus(undefined)
    setFacets(new Set())
    setQuery('')
    setScanErrors([])
    await clearStoredLibrary().catch((error: unknown) =>
      console.error('Could not clear the library', error)
    )
  }, [])

  // Scan anything the app was launched with, and anything opened later from
  // Finder or a second launch.
  useEffect(() => {
    void (async () => {
      const paths = await window.videofilefixer.app.initialPaths()
      if (paths.length > 0) await startScan(paths)
    })()
    return window.videofilefixer.app.onOpenPaths((paths) => void startScan(paths))
  }, [startScan])

  /**
   * Open a picker and scan what comes back.
   *
   * `kind` is here because the native dialog cannot do both at once: a file
   * picker will not let a folder be chosen, and a folder picker will not let a
   * file be chosen. Two ways in is the price of that, and the folder is the
   * one that leads, since a library is the ordinary thing to point this at.
   */
  const choosePaths = useCallback(
    async (kind: 'files' | 'folders') => {
      // The native dialog can only see this machine, so remote mode gets its own
      // browser — picking a local folder while the work runs elsewhere would
      // scan a path that does not exist there. That browser does both, so there
      // is nothing for `kind` to choose between.
      if (settingsRef.current?.remoteEnabled) {
        setBrowsingRemote(true)
        return
      }
      const paths =
        kind === 'folders'
          ? await window.videofilefixer.dialog.pickFolders()
          : await window.videofilefixer.dialog.pickPaths()
      await startScan(paths)
    },
    [startScan]
  )

  const cancelScan = useCallback(async () => {
    if (scanIdRef.current) await window.videofilefixer.scan.cancel(scanIdRef.current)
    setScanning(false)
    setScanProgress(undefined)
  }, [])

  /** Set, or with `null` clear, the override on one file or folder. */
  const setMode = useCallback(async (path: string, mode: RepairMode | null) => {
    setOverrides(await window.videofilefixer.overrides.set(path, mode))
  }, [])

  /**
   * Re-probe what will run the work, once the setting has settled.
   *
   * A refresh is an ssh round trip to the remote host and a set of test
   * encodes locally. A toggle is one deliberate change and can have it at
   * once; a text field produces one change per keystroke, and probing a
   * half-typed hostname only produces a slow failure, so those wait until the
   * typing stops.
   */
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const refreshEnvironment = useCallback((delay: number) => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current)
    refreshTimer.current = setTimeout(() => {
      void (async () => setEnvironment(await window.videofilefixer.environment.refresh()))()
    }, delay)
  }, [])

  /** Settings are saved as they are typed; see `@shared/settings-writes`. */
  const settingWrites = useRef(newLedger())

  const updateSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      // On screen first, then to the store.
      //
      // Every field in Settings is controlled by this state, so its value has
      // to change in the same tick as the keystroke that caused it. Waiting
      // for the write to come back left the value a round trip behind what had
      // just been typed, and React puts the value it holds back onto the
      // element — which in a text box moves the caret to the end. Typing into
      // the middle of a URL or a path jumped to the end on every character.
      const write = noteWrite(settingWrites.current, patch)
      setSettings((previous) => (previous ? { ...previous, ...patch } : previous))

      // Verdicts are recomputed from the stored probes against the new settings
      // (see `results`), so nothing needs re-scanning.
      let stored: AppSettings
      try {
        stored = await window.videofilefixer.settings.update(patch)
      } catch (error) {
        // The screen is showing something that was never saved. Put back what
        // the store actually holds — unless a later keystroke is already on
        // its way, which will answer for itself.
        if (isLatest(settingWrites.current, write)) {
          const saved = await window.videofilefixer.settings.get().catch(() => undefined)
          if (saved) setSettings(saved)
        }
        throw error
      }
      setSettings((previous) =>
        previous ? reconcile(settingWrites.current, previous, stored, write) : stored
      )
      // Anything that changes *which* ffmpeg runs, or where, means the
      // environment on screen is about to be wrong.
      const typedKeys = [
        'ffmpegPath',
        'ffprobePath',
        'remoteHost',
        'remotePort',
        'remoteFfmpegPath',
        'remoteFfprobePath'
      ] as const
      if ('remoteEnabled' in patch) refreshEnvironment(0)
      else if (typedKeys.some((key) => key in patch)) refreshEnvironment(600)
    },
    [refreshEnvironment]
  )

  /**
   * Re-analyse a single row in place.
   *
   * An in-place repair that changes container renames the file, so when the
   * original path is gone we follow the finished job to the new one and the row
   * tracks the repaired file rather than disappearing.
   */
  /** Where a finished repair of `path` actually wrote its file, if it finished. */
  const finishedOutputFor = useCallback((path: string): string | undefined => {
    const job = jobsByPathRef.current.get(path)
    return job?.state === 'done' ? job.outputPath : undefined
  }, [])

  const refreshFile = useCallback(
    async (path: string) => {
      setRefreshing((previous) => new Set(previous).add(path))
      try {
        let targetPath = path
        let response = await window.videofilefixer.scan.rescanFile(path)

        if (response.missing) {
          const moved = finishedOutputFor(path)
          if (moved && moved !== path) {
            targetPath = moved
            response = await window.videofilefixer.scan.rescanFile(moved)
          }
        }

        if (response.result) {
          // A re-probe takes a moment, and nothing stops the list being
          // cleared meanwhile: Clear list is live during a refresh, which does
          // not set `scanning`. Writing the row back then would undo the clear
          // in the table and in IndexedDB, so a file the library no longer
          // holds is dropped rather than re-added.
          if (!libraryRef.current.has(path)) return
          const scanRoot = libraryRef.current.get(path)?.scanRoot
          const entries = [entryFromResult(response.result, scanRoot)]
          const remove = targetPath !== path ? [path] : []

          // A repair set to write beside the original, or into an output
          // folder, leaves the source exactly as it was: re-scanning it finds
          // the same faults, and the row rightly keeps saying so. The repaired
          // file is a different file, and nothing had ever put it in the
          // library — so the fix the user just ran was nowhere on screen, and
          // the row's "done" badge sat next to a status that had not budged.
          const output = finishedOutputFor(path)
          if (output && output !== targetPath) {
            const made = await window.videofilefixer.scan.rescanFile(output)
            if (made.result) entries.push(entryFromResult(made.result, scanRoot))
          }

          setLibrary((previous) => {
            const next = new Map(previous)
            for (const gone of remove) next.delete(gone)
            for (const added of entries) next.set(added.path, added)
            return next
          })
          void writeLibrary(entries, remove).catch((error: unknown) => console.error('Could not save the scan', error))
          if (targetPath !== path) {
            setSelected((previous) => {
              if (!previous.has(path)) return previous
              const next = new Set(previous)
              next.delete(path)
              next.add(targetPath)
              return next
            })
          }
          setScanErrors((previous) => previous.filter((entry) => entry.path !== path))
          return
        }

        if (response.missing) {
          setLibrary((previous) => {
            const next = new Map(previous)
            next.delete(path)
            return next
          })
          void writeLibrary([], [path]).catch((error: unknown) => console.error('Could not save the scan', error))
          setSelected((previous) => {
            const next = new Set(previous)
            next.delete(path)
            return next
          })
          return
        }

        if (response.error) {
          const message = response.error
          setScanErrors((previous) => [...previous.filter((entry) => entry.path !== path), { path, message }])
        }
      } finally {
        setRefreshing((previous) => {
          const next = new Set(previous)
          next.delete(path)
          return next
        })
      }
    },
    // `finishedOutputFor` reads a ref and never changes, so this stays the one
    // handler every row keeps hold of for the life of the app.
    [finishedOutputFor]
  )

  /**
   * Re-analyse just the chosen files, a few at a time. Goes through the same
   * per-row refresh rather than a scan, which would reset each file's scan root
   * to its own folder and lose the folder it was originally found under.
   */
  const refreshSelected = useCallback(
    async (paths: string[]) => {
      let cursor = 0
      const worker = async (): Promise<void> => {
        while (cursor < paths.length) await refreshFile(paths[cursor++])
      }
      await Promise.all(Array.from({ length: Math.min(4, paths.length) }, worker))
    },
    [refreshFile]
  )

  /** Re-scan every folder in the library. */
  const refreshAll = useCallback(async () => {
    await startScan(refreshRoots(libraryRef.current.values()), true)
  }, [startScan])

  /**
   * Queue repairs. The stored probe goes along with each path; the main process
   * re-probes any file that has changed on disk since it was scanned.
   *
   * `mode` forces one mode on the whole batch. Left out, each file uses its own
   * mode — its override, its folder's, or the global default — which is what
   * the per-folder settings are for.
   *
   * A batch that would re-encode video asks first, saying how many files are
   * re-encoded and how many only remuxed: a re-encode takes hours across a
   * library and is not undone by a click.
   */
  const repair = useCallback(
    async (paths: string[], mode?: RepairMode) => {
      const requests = paths.flatMap((path) => {
        const entry = libraryRef.current.get(path)
        return entry ? [{ file: entry.file, scanRoot: entry.scanRoot }] : []
      })
      if (requests.length === 0) return
      // Say what each file will actually get: Force transcode only re-encodes
      // the files that need it, and the rest are remuxed as usual.
      const analysed = requests.flatMap((request) => {
        const result = resultsByPathRef.current.get(request.file.path)
        return result ? [result] : []
      })
      const summary = summarizeRepair(
        analysed,
        overridesRef.current,
        settingsRef.current?.defaultMode ?? 'safe-remux',
        mode
      )
      const settings = settingsRef.current
      const mayRename =
        (settings?.movieTemplate.trim() ?? '') !== '' || (settings?.episodeTemplate.trim() ?? '') !== ''
      // Anything that re-encodes asks first — one file included, which used to
      // start hours of work from a single click — and the question it asks is
      // where the result goes, not only whether to go ahead.
      // A destination set on a file applies to repairs of that file. Only for
      // one at a time: a selection of twenty with four different destinations
      // is one job queue that cannot honour all of them, and quietly picking
      // one would be worse than ignoring them all.
      const output = requests.length === 1 ? outputOverridesRef.current[requests[0].file.path] : undefined

      if (summary.reencode > 0) {
        setConfirming({ requests, summary, mode, mayRename, output })
        return
      }
      await startRepair(requests, mode, output)
    },
    []
  )

  /**
   * Take what the queue just read back into the table.
   *
   * A file is probed again as it is queued, so by the time a batch is in the
   * list the library holds a staler picture of every file in it than the queue
   * does. Rows that have moved on — repaired in an earlier run, edited by
   * something else — are corrected here, which is what stops a file already
   * put right from being offered for the same repair for ever.
   *
   * One write for the batch, not one per file.
   */
  const absorbProbes = useCallback((queued: Job[]): void => {
    const fresh = probesWorthKeeping(queued, (path) => libraryRef.current.has(path))
    if (fresh.length === 0) return

    const now = Date.now()
    const entries: LibraryEntry[] = []
    for (const { path, file } of fresh) {
      const known = libraryRef.current.get(path)
      if (!known) continue
      entries.push({ ...known, file, scannedAt: now })
    }
    if (entries.length === 0) return

    setLibrary((previous) => {
      const next = new Map(previous)
      for (const entry of entries) next.set(entry.path, entry)
      return next
    })
    void writeLibrary(entries, []).catch((error: unknown) =>
      console.error('Could not save what the queue probed', error)
    )
  }, [])

  /**
   * Queue a repair that has been asked about, or needed no asking.
   *
   * `output` is this run's destination when it is not the standing one; it is
   * handed straight to the bridge, which puts it in the settings those jobs
   * are queued with and nowhere else.
   */
  const startRepair = useCallback(
    async (requests: RepairRequest[], mode?: RepairMode, output?: OutputOverride) => {
      // Switched before the files are queued, not after. Each one is re-probed
      // on its way in, so a large batch takes a while to arrive — and watching
      // it arrive, with Cancel all in reach, beats staring at the library.
      setTab('jobs')
      absorbProbes(await window.videofilefixer.jobs.enqueue(requests, mode, output))
    },
    [absorbProbes]
  )

  /**
   * Write metadata somebody set by hand.
   *
   * Queued as a safe remux rather than in the file's own mode: this was asked
   * for outright, and a file sitting in Report only is not a reason to drop an
   * instruction on the floor. The dialog has already shown what it will do.
   */
  /**
   * Queue what somebody typed on the metadata screen.
   *
   * `onlyThis` writes that edit and nothing else — for a language tag or a
   * flag, a few bytes written where the file lies rather than a copy of the
   * film. The row is then read again on its own, because the edit is often
   * the fact the rest of the rules are decided from: a video track that now
   * says it is Japanese may want a different audio track playing, and first.
   */
  const applyMetadata = useCallback(async (path: string, edits: MetadataEdit, onlyThis = false) => {
    const entry = libraryRef.current.get(path)
    if (!entry) return
    /*
     * An edit saved on its own does not move you to the queue.
     *
     * A repair is worth watching: it runs for minutes and there is a Cancel
     * all within reach. Writing a language tag is two bytes and a fraction of
     * a second, and being thrown to a different tab for it — where the job has
     * usually finished before the tab has finished rendering — reads as the
     * app having gone somewhere rather than having done something. The row
     * you were looking at carries the job's own badge and re-reads itself when
     * it is done, which is where the answer belongs.
     */
    if (!onlyThis) setTab('jobs')
    const queued = await window.videofilefixer.jobs.enqueue(
      [{ file: entry.file, scanRoot: entry.scanRoot, edits, editsOnly: onlyThis }],
      'safe-remux'
    )
    absorbProbes(queued)
    if (onlyThis) for (const job of queued) rescanAfterRef.current.add(job.id)
  }, [absorbProbes])

  /**
   * Read a file again once its own edit has been written.
   *
   * The point of saving an edit on its own is that what the file needs is a
   * different question afterwards, so the answer on screen has to be the one
   * from after. Done per job rather than for every repair: an ordinary repair
   * has already decided everything it was going to.
   */
  const rescanAfterEdit = useCallback(
    async (job: Job): Promise<void> => {
      if (!rescanAfterRef.current.has(job.id)) return
      if (job.state === 'queued' || job.state === 'running') return
      // Dropped first: a job reports itself more than once after it finishes.
      rescanAfterRef.current.delete(job.id)
      if (job.state !== 'done') return
      await refreshFile(job.sourcePath)
    },
    [refreshFile]
  )

  /**
   * The same thing for a whole selection, queued in one go.
   *
   * `onlyThis` has the same meaning it has for one file and matters more here:
   * a video language set across four hundred films is four hundred two-byte
   * header writes, where folding each one into a full repair would be four
   * hundred remuxes of a library.
   */
  const applyMetadataMany = useCallback(
    async (edits: { path: string; edit: MetadataEdit }[], onlyThis = false) => {
      const items = edits.flatMap(({ path, edit }) => {
        const entry = libraryRef.current.get(path)
        return entry ? [{ file: entry.file, scanRoot: entry.scanRoot, edits: edit, editsOnly: onlyThis }] : []
      })
      if (items.length === 0) return
      // A batch is worth watching however cheap each one is: there are
      // hundreds of them, and Cancel all is on that tab.
      setTab('jobs')
      const queued = await window.videofilefixer.jobs.enqueue(items, 'safe-remux')
      absorbProbes(queued)
      if (onlyThis) for (const job of queued) rescanAfterRef.current.add(job.id)
    },
    [absorbProbes]
  )

  /* --- drag and drop ---------------------------------------------------- */

  /**
   * Paths dropped on the window.
   *
   * The drop itself is handled natively — the page never sees a `drop` event
   * carrying files — so the paths arrive through the same channel as the ones
   * given on the command line.
   */
  const onDroppedPaths = useCallback(
    async (paths: string[]) => {
      setDragging(false)
      // A dropped file is a path on this machine; in remote mode that path
      // means nothing on the far end, and scanning it would fail file by file.
      if (settingsRef.current?.remoteEnabled) {
        setScanErrors(
          paths.slice(0, 5).map((path) => ({
            path,
            message:
              'Dropped files are on this machine. Remote mode scans the remote host — use Add folder… to browse it.'
          }))
        )
        return
      }
      await startScan(paths)
    },
    [startScan]
  )

  // The highlight under a dragged file, and the drop itself.
  useEffect(() => window.videofilefixer.app.onDragState(setDragging), [])
  useEffect(() => window.videofilefixer.app.onDroppedPaths((paths) => void onDroppedPaths(paths)), [onDroppedPaths])

  /* --- derived ---------------------------------------------------------- */

  const jobsByPath = useMemo(() => {
    const map = new Map<string, Job>()
    // Later jobs for the same file supersede earlier ones.
    for (const job of jobs) map.set(job.sourcePath, job)
    return map
  }, [jobs])

  useEffect(() => {
    jobsByPathRef.current = jobsByPath
  }, [jobsByPath])

  // Sorted by path so the table is stable across scans and restarts.
  const results = useMemo(() => {
    if (!settings) return []
    return [...library.values()]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((entry) => analyzeEntry(entry, settings))
  }, [library, settings])

  const counts = useMemo(() => countStatuses(results), [results])

  /** Arrivals still moving, which is what the tab badge counts. */
  const intakeBusy = useMemo(
    () => intake.filter((item) => (ACTIVE_STAGES as readonly string[]).includes(item.stage)).length,
    [intake]
  )

  // The folders the library was built from, for the folder-level suggestion.
  const libraryRoots = useMemo(() => refreshRoots(library.values()), [library])

  const resultsByPath = useMemo(() => {
    const map = new Map<string, AnalysisResult>()
    for (const entry of results) map.set(entry.file.path, entry)
    return map
  }, [results])

  useEffect(() => {
    resultsByPathRef.current = resultsByPath
  }, [resultsByPath])

  /*
   * The row the panel is showing.
   *
   * Read from the map rather than held in state, so a re-scan of that file
   * updates the panel instead of leaving it showing what the file used to be.
   *
   * It is also *sticky*: while a path is open, a render where the map has no
   * entry for it keeps showing the last one. A re-scan rebuilds the map, and
   * for the render where the entry is briefly absent the panel would otherwise
   * unmount — taking with it any dialog open inside it, and everything typed
   * into it. Losing a half-finished edit to a background refresh is not a
   * trade worth making for a panel that empties a few milliseconds sooner.
   */
  const lastOpen = useRef<AnalysisResult>(undefined)
  const openResult = useMemo(() => {
    if (!openPath) {
      lastOpen.current = undefined
      return undefined
    }
    const found = resultsByPath.get(openPath)
    if (found) lastOpen.current = found
    else if (lastOpen.current?.file.path !== openPath) lastOpen.current = undefined
    return found ?? lastOpen.current
  }, [openPath, resultsByPath])

  // The search narrows first, so the chips count what the search left.
  const searched = useMemo(
    () => (query.trim() ? results.filter((entry) => matchesSearch(entry.file.path, query)) : results),
    [results, query]
  )
  // Then the status tile, then "Hide passed". Picking the Passed tile is an
  // explicit ask to see passed files, so it overrides the toggle.
  const hidingPassed = hidePassed && status !== 'passed'
  const narrowed = useMemo(() => {
    let rows = searched
    if (status) rows = rows.filter((entry) => matchesStatus(entry, status))
    if (hidingPassed) rows = rows.filter((entry) => fileStatus(entry) !== 'passed')
    return rows
  }, [searched, status, hidingPassed])
  // Then the codec pickers, then the work chips, whose counts reflect the codecs.
  const codecCounts = useMemo(() => countCodecs(narrowed, codecs), [narrowed, codecs])
  const codecFiltered = useMemo(() => filterByCodec(narrowed, codecs), [narrowed, codecs])
  const facetCounts = useMemo(() => countFacets(codecFiltered), [codecFiltered])
  // Sorted last, so the filters above decide *which* rows and this decides
  // only their order.
  const visibleResults = useMemo(
    () => sortResults(filterResults(codecFiltered, facets), sort),
    [codecFiltered, facets, sort]
  )

  // A selected file that is re-scanned or repaired into something the filters
  // hide leaves the selection. Changing the filters themselves does not.
  const previousLibraryRef = useRef(library)
  useEffect(() => {
    const before = previousLibraryRef.current
    previousLibraryRef.current = library
    if (before === library) return
    const visible = new Set(visibleResults.map((entry) => entry.file.path))
    setSelected((previous) => pruneSelection(previous, before, library, visible))
  }, [library, visibleResults])

  if (!settings || !libraryLoaded) {
    return (
      <div className="app">
        <div className="titlebar">Video File Fixer</div>
        <div className="content">
          <div className="empty">Loading…</div>
        </div>
      </div>
    )
  }

  // What a bulk action gets: the ticks that are on screen, in the order they
  // are on screen. See `actionableSelection` for why the hidden ones are
  // counted rather than acted on.
  const { paths: selectedPaths, hidden: hiddenSelected } = actionableSelection(
    selected,
    visibleResults.map((entry) => entry.file.path),
    (path) => library.has(path)
  )
  const chipFiltersActive = facets.size > 0 || codecFilterActive(codecs)

  return (
    <div
      className="app"

    >
      <div className="titlebar">
        Video File Fixer
        <button
          className="ghost titlebar-about"
          onClick={() => setAboutOpen(true)}
          title="Version details"
          aria-label="About Video File Fixer"
        >
          About
        </button>
      </div>

      <div className="toolbar">
        <div className="tabs">
          <button aria-selected={tab === 'library'} onClick={() => setTab('library')}>
            Library
          </button>
          <button aria-selected={tab === 'jobs'} onClick={() => setTab('jobs')}>
            Queue{jobs.filter((job) => job.state === 'running' || job.state === 'queued').length > 0 ? ` (${jobs.filter((job) => job.state === 'running' || job.state === 'queued').length})` : ''}
          </button>
          <button aria-selected={tab === 'intake'} onClick={() => setTab('intake')}>
            Arrivals{intakeBusy > 0 ? ` (${intakeBusy})` : ''}
          </button>
          <button aria-selected={tab === 'settings'} onClick={() => setTab('settings')}>
            Settings
          </button>
        </div>

        {environment?.remote ? (
          <span
            className={`badge ${environment.ready ? 'info' : 'fail'}`}
            title={
              environment.ready
                ? `Scans and repairs run on ${environment.remote.host}${environment.remote.platform ? ` (${environment.remote.platform})` : ''}`
                : (environment.problem ?? 'The remote host is not usable')
            }
          >
            {environment.remote.host}
          </span>
        ) : null}

        <span className="spacer" />

        {tab === 'library' ? (
          <>
            {results.length > 0 ? (
              <>
                <span
                  className="muted nowrap selection-count"
                  title={
                    hiddenSelected > 0
                      ? `${selectedPaths.length} ticked in the list below, which is what Bulk acts on. ` +
                        `${hiddenSelected} more ${hiddenSelected === 1 ? 'is' : 'are'} still ticked but hidden by the ` +
                        'search, the tiles or the filters — widen the list to reach them, or Clear selection to drop them.'
                      : 'What Bulk acts on'
                  }
                >
                  {selectedPaths.length} selected
                  {hiddenSelected > 0 ? <span className="muted"> · {hiddenSelected} hidden</span> : null}
                </span>
                <button
                  onClick={() => setSelected(new Set())}
                  disabled={selected.size === 0}
                  title="Unselect every file, including any a filter is hiding"
                >
                  Clear selection
                </button>
                <MenuButton
                  label="Bulk"
                  title="Actions for the selected files"
                  disabledTitle="Select files to act on them"
                  disabled={selectedPaths.length === 0}
                  items={[
                    {
                      key: 'rescan',
                      label: refreshing.size > 0 ? 'Rescanning…' : 'Rescan',
                      hint: 'Re-scan only the selected files',
                      disabled: scanning || refreshing.size > 0,
                      onSelect: () => void refreshSelected(selectedPaths)
                    },
                    {
                      key: 'repair',
                      label: 'Repair',
                      hint: "Each file in its own mode — its override, its folder's, or the default",
                      onSelect: () => void repair(selectedPaths)
                    },
                    {
                      key: 'remux',
                      label: 'Force lossless remux',
                      hint: 'Only the lossless fixes; files that need a re-encode are skipped',
                      onSelect: () => void repair(selectedPaths, 'safe-remux')
                    },
                    {
                      key: 'transcode',
                      label: 'Force transcode',
                      hint: 'Fix everything, re-encoding video only where a remux cannot',
                      onSelect: () => void repair(selectedPaths, 'force-transcode')
                    },
                    {
                      key: 'tracks',
                      label: 'Edit tracks…',
                      hint: 'Set one thing — the video track\u2019s language — across every selected file, after seeing which of them it changes',
                      onSelect: () => setEditingTracks(selectedPaths)
                    },
                    {
                      key: 'metadata',
                      label: 'Metadata lookup',
                      hint: 'Ask Radarr or Sonarr where they know the file, themoviedb.org otherwise, and review the answers before writing',
                      disabled: !settings || settings.tmdbCredential.trim() === '',
                      disabledHint: 'Add your themoviedb.org key under Settings → Metadata first',
                      onSelect: () => setLookingUp(selectedPaths)
                    }
                  ]}
                />
              </>
            ) : null}
            {scanning ? (
              <button onClick={() => void cancelScan()}>Cancel scan</button>
            ) : (
              <>
                <button
                  onClick={() => void refreshAll()}
                  disabled={library.size === 0}
                  title="Re-scan every folder in the library"
                >
                  Refresh all
                </button>
                <button
                  onClick={() => {
                    if (
                      !window.confirm(
                        `Remove all ${library.size} file${library.size === 1 ? '' : 's'} from the list?\n\n` +
                          'This clears only what Video File Fixer has scanned. Your media files are not touched.'
                      )
                    ) {
                      return
                    }
                    void clearLibrary()
                  }}
                  disabled={library.size === 0}
                  title="Forget every scanned file. Your media files are not touched."
                >
                  Clear list
                </button>
                <button
                  onClick={() => void choosePaths('files')}
                  title="Choose one or more media files."
                >
                  Add files…
                </button>
                <button
                  className="primary"
                  onClick={() => void choosePaths('folders')}
                  title="Choose a folder. Everything beneath it is scanned."
                >
                  Add folder…
                </button>
              </>
            )}
          </>
        ) : null}
      </div>

      {/*
        The library keeps a header of its own: the tiles, the search box and the
        filter chips stay put while only the file list scrolls. The queue does
        the same with its toolbar. Every other tab scrolls as one page.
      */}
      <div className={`content${tab === 'library' || tab === 'jobs' ? ' split' : ''}`}>
        {environment && !environment.ready ? (
          <div className="banner error">
            <strong>FFmpeg not available.</strong> {environment.problem}
          </div>
        ) : null}

        {tab === 'library' ? (
          <div className="library">
            <div className="library-head">
              {scanning ? (
                <div className="banner">
                  <strong>
                    Scanning… {scanProgress?.processed ?? 0}
                    {scanProgress?.total ? ` of ${scanProgress.total}` : ''}
                  </strong>
                  {scanProgress?.currentPath ? <div className="muted mono">{scanProgress.currentPath}</div> : null}
                </div>
              ) : null}

              {cleaned.length > 0 ? (
                <div className="banner">
                  <strong>
                    Removed {cleaned.length} leftover temporary file{cleaned.length === 1 ? '' : 's'} (
                    {formatBytes(cleaned.reduce((total, entry) => total + entry.bytes, 0))}).
                  </strong>{' '}
                  {cleaned.length === 1 ? 'It was' : 'They were'} left by a repair that never finished.
                  <button className="ghost" style={{ marginLeft: 8 }} onClick={() => setCleaned([])}>
                    Dismiss
                  </button>
                </div>
              ) : null}

              {scanErrors.length > 0 ? (
                <div className="banner error">
                  <strong>
                    {scanErrors.length} file{scanErrors.length === 1 ? '' : 's'} could not be read.
                  </strong>
                  {scanErrors.slice(0, 5).map((error) => (
                    <div key={error.path} className="muted mono" style={{ fontSize: 11 }}>
                      {error.path} — {error.message}
                    </div>
                  ))}
                </div>
              ) : null}

              {results.length > 0 ? (
                <>
                  <div className="library-bar">
                    <div className="summary">
                      {STATUS_TILES.map((tile) => {
                        const on = status === tile.key
                        return (
                          <button
                            key={tile.key}
                            className={`stat ${tile.tone}${counts[tile.key] === 0 ? ' quiet' : ''}`}
                            aria-pressed={on}
                            title={on ? 'Show all files again' : tile.hint}
                            onClick={() => setStatus(on ? undefined : tile.key)}
                          >
                            <span className="value">{counts[tile.key]}</span>
                            <span className="label">
                              {tile.label}
                              {on ? <span className="clear-mark"> ×</span> : null}
                            </span>
                          </button>
                        )
                      })}
                    </div>

                    <span className="spacer" />

                    <SearchBox
                      value={query}
                      onChange={setQuery}
                      summary={
                        visibleResults.length === results.length
                          ? undefined
                          : `${visibleResults.length} of ${results.length}`
                      }
                    />

                    <HidePassed
                      on={hidingPassed}
                      count={counts.passed}
                      onChange={(hide) => {
                        setHidePassed(hide)
                        writePref('hidePassed', hide)
                        // Hiding passed files while the Passed tile is showing
                        // only them is a contradiction. The switch is the later
                        // instruction, so the tile gives way.
                        if (hide && status === 'passed') setStatus(undefined)
                      }}
                    />

                    <FilterMenu
                      counts={facetCounts}
                      active={facets}
                      codecCounts={codecCounts}
                      codecs={codecs}
                      onToggle={(facet) =>
                        setFacets((previous) => {
                          const next = new Set(previous)
                          if (next.has(facet)) next.delete(facet)
                          else next.add(facet)
                          return next
                        })
                      }
                      onToggleCodec={(kind, codec) =>
                        setCodecs((previous) => {
                          const next = new Set(previous[kind])
                          if (next.has(codec)) next.delete(codec)
                          else next.add(codec)
                          return { ...previous, [kind]: next }
                        })
                      }
                      onClear={() => {
                        setFacets(new Set())
                        setCodecs({ video: new Set(), audio: new Set() })
                      }}
                    />
                  </div>


                </>
              ) : null}
            </div>

            <div className={`library-body${openResult ? ' with-panel' : ''}`}>
              {results.length === 0 && !scanning ? (
                <div className={`dropzone${dragging ? ' active' : ''}`}>
                  <h2>Drop media files or a folder here</h2>
                  <p>
                    Video File Fixer checks whether each MKV or M4V will direct play on a remote Plex client, and fixes what it
                    can without re-encoding.
                  </p>
                  <div className="dropzone-actions">
                    <button
                      onClick={() => void choosePaths('files')}
                      title="Choose one or more media files."
                    >
                      Add files…
                    </button>
                    <button
                      className="primary"
                      onClick={() => void choosePaths('folders')}
                      title="Choose a folder. Everything beneath it is scanned."
                    >
                      Add folder…
                    </button>
                  </div>
                </div>
              ) : null}

              {results.length > 0 ? (
                <>
                  {visibleResults.length === 0 ? (
                    <div className="empty">
                      {query.trim() && searched.length === 0
                        ? `No file matches “${query.trim()}”.`
                        : hidingPassed && !status && !chipFiltersActive
                          ? 'Every file here passed. Turn off Hide passed to see them.'
                          : 'No file matches the filters you have on. Clear one to see the rest.'}
                    </div>
                  ) : null}

                  <ResultsTable
                    sort={sort}
                    onSort={(key) =>
                      setSort((previous) => {
                        const next = nextSort(previous, key)
                        try {
                          localStorage.setItem('videofilefixer.sort', JSON.stringify(next))
                        } catch {
                          /* a sort that is not remembered is not worth an error */
                        }
                        return next
                      })
                    }
                    appVersion={about?.version}
                    results={visibleResults}
                    jobs={jobsByPath}
                    selected={selected}
                    onToggleSelect={(path) =>
                      setSelected((previous) => {
                        const next = new Set(previous)
                        if (next.has(path)) next.delete(path)
                        else next.add(path)
                        return next
                      })
                    }
                    onToggleAll={() =>
                      setSelected((previous) => {
                        // Acts on the rows actually on screen: selecting files a
                        // filter is hiding is not what the header checkbox means.
                        const visible = visibleResults.map((r) => r.file.path)
                        const next = new Set(previous)
                        if (visible.every((path) => next.has(path))) for (const path of visible) next.delete(path)
                        else for (const path of visible) next.add(path)
                        return next
                      })
                    }
                    overrides={overrides}
                    defaultMode={settings.defaultMode}
                    settings={settings}
                    environment={environment}
                    onSetMode={(path, mode) => void setMode(path, mode)}
                    onRepair={(paths, mode) => void repair(paths, mode)}
                    onApplyMetadata={(path, edits, onlyThis) => void applyMetadata(path, edits, onlyThis)}
                    onSubtitleWritten={(path) => {
                      // The track list is part of the probe, so the row is
                      // re-read rather than patched: the new file is beside the
                      // film and the row should say so.
                      const film = path.replace(/\.[^.]*\.srt$/, '')
                      const row = results.find((entry) => entry.file.path.startsWith(film))
                      if (row) void refreshFile(row.file.path)
                    }}
                    onReveal={(path) => void window.videofilefixer.shell.reveal(path)}
                    onContextMenu={(path) => void window.videofilefixer.shell.fileMenu(path)}
                    onRefresh={(path) => void refreshFile(path)}
                    onLookUp={(path) => setLookingUp([path])}
                    lookUpDisabledHint={
                      settings.tmdbCredential.trim() === ''
                        ? 'Add your themoviedb.org key under Settings → Metadata first'
                        : undefined
                    }
                    refreshing={refreshing}
                    activePath={openPath}
                    onOpen={(path) => setOpenPath((current) => (current === path ? undefined : path))}
                  />
                </>
              ) : null}

              {/*
                The details of whichever row is open, beside the list rather
                than unfolded inside it. A row that grew to four hundred pixels
                pushed every other row off the screen, so comparing the file
                you opened with the one under it meant closing it again.
              */}
              {openResult && settings ? (
                <aside className="detail-panel">
                  <FileDetail
                    result={openResult}
                    job={jobsByPath.get(openResult.file.path)}
                    onReveal={(path) => void window.videofilefixer.shell.reveal(path)}
                    mode={resolveMode(openResult.file.path, overrides, settings.defaultMode)}
                    defaultMode={settings.defaultMode}
                    overrides={overrides}
                    onSetMode={(path, mode) => void setMode(path, mode)}
                    settings={settings}
                    environment={environment}
                    appVersion={about?.version}
                    onApplyMetadata={(path, edits, onlyThis) => void applyMetadata(path, edits, onlyThis)}
                    onRefresh={refreshFile}
                    onSubtitleWritten={(path) => void refreshFile(path)}
                    onClose={() => setOpenPath(undefined)}
                    outputOverride={outputOverrides[openResult.file.path]}
                    onSetOutput={(next) =>
                      setOutputOverrides((previous) => {
                        const updated = { ...previous }
                        if (next) updated[openResult.file.path] = next
                        else delete updated[openResult.file.path]
                        try {
                          localStorage.setItem(OUTPUT_OVERRIDES_KEY, JSON.stringify(updated))
                        } catch {
                          /* a destination that is not remembered is not worth an error */
                        }
                        return updated
                      })
                    }
                  />
                </aside>
              ) : null}
            </div>
          </div>
        ) : null}

        {tab === 'jobs' ? (
          <JobsPanel
            jobs={jobs}
            resultsByPath={resultsByPath}
            environment={environment}
            appVersion={about?.version}
            about={about}
            settings={settings}
            onSettings={(patch) => void updateSettings(patch)}
            libraryCounts={{
              total: results.length,
              passed: counts.passed,
              fixable: counts.fixable,
              reencode: counts.reencode,
              blocked: counts.manual
            }}
            onSave={(name, contents) => window.videofilefixer.app.saveText(name, contents)}
            onCancel={(id) => void window.videofilefixer.jobs.cancel(id)}
            onCancelAll={() => {
              void (async () => {
                // The runner says which jobs it dropped. Filtering on state
                // here instead would race a job that started in the meantime.
                const dropped = new Set(await window.videofilefixer.jobs.cancelAll())
                setJobs((previous) => previous.filter((job) => !dropped.has(job.id)))
              })()
            }}
            onClear={() => {
              void window.videofilefixer.jobs.clearFinished()
              setJobs((previous) =>
                previous.filter((job) => job.state === 'queued' || job.state === 'running')
              )
            }}
            onClearQueue={() => {
              void window.videofilefixer.jobs.clearQueued()
              // Mirrored here rather than re-fetched: the main process drops
              // the same jobs, and a removal sends no update event.
              setJobs((previous) => previous.filter((job) => job.state !== 'queued'))
            }}
            onMove={(id, index) => {
              void (async () => {
                // The runner hands back the new order of what is waiting, and
                // the same order is applied here by the same rule. Reordering
                // sends no update event — the jobs themselves have not
                // changed, only the order of them — and working the new
                // arrangement out again here would be a second guess at
                // something already decided.
                const order = await window.videofilefixer.jobs.move(id, index)
                if (!order) return
                setJobs((previous) => withQueuedOrder(previous, (job) => job.state === 'queued', order))
              })()
            }}
            onReveal={(path) => void window.videofilefixer.shell.reveal(path)}
          />
        ) : null}

        {tab === 'intake' && settings ? (
          <IntakePanel
            items={intake}
            enabled={settings.intakeEnabled}
            watching={settings.intakeWatchFolders}
            onPoll={() => void window.videofilefixer.intake.poll()}
            onRelease={(id) => void window.videofilefixer.intake.release(id)}
            onRetry={(id) => void window.videofilefixer.intake.retry(id)}
            onDiscard={(id) => void window.videofilefixer.intake.discard(id)}
            onClearSettled={() => void window.videofilefixer.intake.clearSettled()}
            onReveal={(path) => void window.videofilefixer.shell.reveal(path)}
            onOpenSettings={() => {
              setSettingsSection('watch')
              setTab('settings')
            }}
          />
        ) : null}

        {tab === 'settings' ? (
          <SettingsPanel
            settings={settings}
            environment={environment}
            openSection={settingsSection}
            overrides={overrides}
            onDetectModels={async () => {
              // The same call the subtitle screen makes, against whatever
              // endpoint Settings currently names — already saved by the time
              // this button can be pressed, since every field writes as it is
              // typed.
              const found = await window.videofilefixer.subtitles.models(newId())
              return 'problem' in found ? { problem: found.problem } : found
            }}
            canRemoveBackups={libraryRoots.length > 0}
            removingBackups={removingBackups}
            onRemoveAllBackups={() => {
              void (async () => {
                setRemovingBackups(true)
                try {
                  const { count, bytes } = await window.videofilefixer.backups.summary(libraryRoots)
                  if (count === 0) {
                    window.alert('There are no backups under the scanned folders.')
                    return
                  }
                  const ok = window.confirm(
                    `Remove ${count} backup${count === 1 ? '' : 's'} (${formatBytes(bytes)})?\n\n` +
                      'These are the originals Video File Fixer kept when it replaced a file. The repaired files are ' +
                      'not touched. Instant (cloned) backups share their data with the file, so removing them ' +
                      'frees less space than their size suggests.'
                  )
                  if (!ok) return
                  const { removed } = await window.videofilefixer.backups.removeAll(libraryRoots)
                  window.alert(`Removed ${removed} backup${removed === 1 ? '' : 's'}.`)
                } catch (error) {
                  window.alert(`Could not remove the backups: ${error instanceof Error ? error.message : String(error)}`)
                } finally {
                  setRemovingBackups(false)
                }
              })()
            }}
            onSetMode={(path, mode) => void setMode(path, mode)}
            onAddFolderOverride={() => {
              void (async () => {
                const directory = await window.videofilefixer.dialog.pickDirectory()
                if (directory) await setMode(directory, settings.defaultMode)
              })()
            }}
            onChange={(patch) => void updateSettings(patch)}
            onReset={() => {
              void (async () => {
                setSettings(await window.videofilefixer.settings.reset())
                setEnvironment(await window.videofilefixer.environment.refresh())
              })()
            }}
            onAddWatchFolder={() => {
              void (async () => {
                const directory = await window.videofilefixer.dialog.pickDirectory()
                if (!directory) return
                // A folder already on the list is not added twice; a second
                // copy of it would find every file in it twice as well.
                const already = settings.intakeWatchFolders
                if (already.includes(directory)) return
                await updateSettings({ intakeWatchFolders: [...already, directory] })
              })()
            }}
            onPickDirectory={(field) => {
              void (async () => {
                const directory = await window.videofilefixer.dialog.pickDirectory()
                if (directory) await updateSettings({ [field]: directory })
              })()
            }}
            onPickBinary={(name) => {
              void (async () => {
                const path = await window.videofilefixer.dialog.pickBinary(name)
                if (!path) return
                const field = {
                  ffmpeg: 'ffmpegPath',
                  ffprobe: 'ffprobePath',
                  whisper: 'whisperPath',
                  'whisper-model': 'whisperModelPath'
                } as const
                await updateSettings({ [field[name]]: path })
              })()
            }}
            onRefreshEnvironment={() => {
              void (async () => setEnvironment(await window.videofilefixer.environment.refresh()))()
            }}
          />
        ) : null}
      </div>

      {aboutOpen ? (
        <AboutDialog
          about={about}
          environment={environment}
          onClose={() => setAboutOpen(false)}
          // Offered only when this build has notes to show: a button that
          // opens an empty dialog is worse than no button.
          onWhatsNew={
            about && latestNotes(about.version).length > 0
              ? () => {
                  setAboutOpen(false)
                  setWhatsNew(latestNotes(about.version))
                }
              : undefined
          }
        />
      ) : null}

      {whatsNew.length > 0 ? (
        <WhatsNewDialog notes={whatsNew} onClose={() => setWhatsNew([])} />
      ) : null}

      {confirming && settings ? (
        <RepairDialog
          summary={confirming.summary}
          total={confirming.requests.length}
          mode={confirming.mode}
          settings={settings}
          mayRename={confirming.mayRename}
          onClose={() => setConfirming(undefined)}
          onConfirm={(output) => {
            const started = confirming
            setConfirming(undefined)
            void startRepair(started.requests, started.mode, output)
          }}
        />
      ) : null}

      {lookingUp && settings ? (
        <BulkMetadataDialog
          files={lookingUp.flatMap((path) => {
            const entry = library.get(path)
            return entry ? [entry.file] : []
          })}
          settings={settings}
          onClose={() => setLookingUp(undefined)}
          onApply={(edits) => {
            setLookingUp(undefined)
            void applyMetadataMany(edits)
          }}
        />
      ) : null}

      {editingTracks ? (
        <BulkTracksDialog
          files={editingTracks.flatMap((path) => {
            const entry = library.get(path)
            return entry ? [entry.file] : []
          })}
          onClose={() => setEditingTracks(undefined)}
          onApply={(edits) => {
            setEditingTracks(undefined)
            // On its own: these are header writes, and folding each one into
            // a full repair would remux the library to change a tag.
            void applyMetadataMany(edits, true)
          }}
        />
      ) : null}

      {browsingRemote ? (
        <RemoteBrowser
          host={settings.remoteHost || 'the remote host'}
          defaultPath={settings.remoteDefaultPath}
          onSetDefault={(path) => void updateSettings({ remoteDefaultPath: path })}
          onClose={() => setBrowsingRemote(false)}
          onScan={(paths) => {
            setBrowsingRemote(false)
            void startScan(paths)
          }}
        />
      ) : null}
    </div>
  )
}
