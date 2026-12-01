/**
 * A small concurrency-limited task queue with cancellation.
 *
 * Deliberately not a dependency: the requirements are "run N at a time, let me
 * cancel one or all of them, tell me when each finishes".
 */

import { setFact, trace } from '../trace.js'

export interface QueuedTask<T> {
  id: string
  run: (signal: AbortSignal) => Promise<T>
}

/**
 * A gate a set number of callers pass through at a time.
 *
 * Written for the copy back out of the scratch folder, and one at a time is
 * still what it does unless it is told otherwise. Several repairs read and
 * mux at once quite happily — that is what the concurrency setting is for,
 * and they are mostly reading. The copy at the end is all write, and to one
 * destination: on a disk or a share that a single stream already fills, two
 * at once make it seek between two streams or split its upstream in half, and
 * both finish later than they would have done one after the other.
 *
 * A link a single stream does *not* fill is the other case, and it is common
 * enough on a fast share to be worth a setting rather than an assumption. So
 * the width can be opened, and `@shared/plex/copy-back` measures what that
 * actually bought.
 *
 * Deliberately not a `TaskQueue`: there is no task to queue here, only a
 * stretch of an existing one to keep others out of, and the caller needs to
 * know whether it had to wait.
 */
export class Gate {
  private held = 0
  private readonly waiting: (() => void)[] = []

  /**
   * @param width how many may hold it at once; one unless said otherwise.
   */
  constructor(private width: number = 1) {
    this.width = Math.max(1, Math.round(width) || 1)
  }

  /** Whether anybody is through the gate right now. */
  get busy(): boolean {
    return this.held > 0
  }

  /** How many are through it right now. */
  get holders(): number {
    return this.held
  }

  /** How many may hold it at once. */
  get allowed(): number {
    return this.width
  }

  /**
   * Change how many may hold it at once, with effect now.
   *
   * Widening lets waiting callers straight through, up to the new width.
   * Narrowing never interrupts a copy that is already running — a file
   * part-way across a link is not worth throwing away to satisfy a number —
   * so it simply holds the next ones back until enough have finished.
   */
  setWidth(value: number): void {
    const next = Math.max(1, Math.round(value) || 1)
    if (next === this.width) return
    this.width = next
    while (this.held < this.width && this.waiting.length > 0) this.waiting.shift()?.()
  }

  /** How many are waiting their turn. */
  get waitingCount(): number {
    return this.waiting.length
  }

  /**
   * Take the gate if it is free this instant, without waiting.
   *
   * The answer is what the caller acts on: going through at once means
   * nothing else is writing, which is the case where it is worth giving up a
   * queue slot so something else can be read meanwhile.
   */
  tryEnter(): boolean {
    if (this.held >= this.width) return false
    this.held += 1
    return true
  }

  /**
   * Wait for the gate.
   *
   * Resolves true holding it, or false when the signal aborted first — in
   * which case the gate was *not* taken and must not be left.
   */
  async enter(signal?: AbortSignal): Promise<boolean> {
    if (this.tryEnter()) return true
    if (signal?.aborted) return false

    return new Promise<boolean>((resolve) => {
      let settled = false
      const take = (): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', abandon)
        this.held += 1
        resolve(true)
      }
      const abandon = (): void => {
        if (settled) return
        settled = true
        const at = this.waiting.indexOf(take)
        if (at >= 0) this.waiting.splice(at, 1)
        resolve(false)
      }
      this.waiting.push(take)
      signal?.addEventListener('abort', abandon, { once: true })
    })
  }

  /**
   * Give the gate up, handing it straight to whoever is next.
   *
   * The handover is synchronous, so there is no moment between one caller
   * leaving and the next holding it for a `tryEnter` to slip through.
   */
  leave(): void {
    if (this.held === 0) return
    this.held -= 1
    if (this.held < this.width) this.waiting.shift()?.()
  }
}

export class TaskQueue {
  private readonly pending: QueuedTask<unknown>[] = []
  private readonly controllers = new Map<string, AbortController>()
  /** Running tasks that have given their slot up early; see `releaseSlot`. */
  private readonly released = new Set<string>()
  private active = 0
  /** How many callers are currently keeping new tasks from starting. */
  private holds = 0
  /** The last reason nothing started, so the same one is not said twice. */
  private lastBlocked: string | undefined

  constructor(private concurrency: number) {}

  /**
   * Change how many run at once, with effect now rather than next time.
   *
   * Raising it starts more immediately. Lowering it never stops anything that
   * is already running — a repair part-way through writing a file is not worth
   * throwing away to satisfy a number — so the queue simply starts nothing new
   * until enough have finished to be back under the limit.
   */
  setConcurrency(value: number): void {
    const was = this.concurrency
    this.concurrency = Math.max(1, Math.min(16, value))
    if (was !== this.concurrency) trace('queue', `how many run at once: ${was} -> ${this.concurrency}`)
    this.report()
    this.pump()
  }

  /**
   * Keep new tasks from starting until the returned function is called.
   *
   * This is what lets a whole batch be added before any of it runs. Adding is
   * slow — every file is probed on the way in — and without this the first few
   * files would be running, and competing for the same disk, long before the
   * last one had even been looked at.
   *
   * Holds nest: tasks start again once the last one is released. Releasing
   * twice does nothing. Anything already running carries on regardless; this
   * only governs what has not started.
   */
  hold(): () => void {
    this.holds++
    trace('queue', `held, so nothing new starts (holds now ${this.holds})`)
    this.report()
    let released = false
    return () => {
      if (released) return
      released = true
      this.holds--
      trace('queue', `hold released (holds now ${this.holds})`)
      this.report()
      this.pump()
    }
  }

  /** Whether anything is keeping tasks from starting. */
  get held(): boolean {
    return this.holds > 0
  }

  get activeCount(): number {
    return this.active
  }

  get pendingCount(): number {
    return this.pending.length
  }

  /** Queue a task; the promise settles when that task finishes. */
  add<T>(task: QueuedTask<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pending.push({
        id: task.id,
        run: async (signal) => {
          try {
            const value = await task.run(signal)
            resolve(value)
            return value
          } catch (error) {
            reject(error)
            throw error
          }
        }
      })
      trace('queue', 'added', { ref: task.id })
      this.report()
      this.pump()
    })
  }

  /**
   * Let a running task give up its slot before it has finished.
   *
   * For the end of a repair written through a scratch folder: from the copy
   * back onwards the job only writes, and only one of those may run at a
   * time anyway. Holding a slot through it would mean a queue set to two
   * files at once was reading one file, not two, for as long as the copy
   * took. The task goes on running — it can still be cancelled — but the
   * queue is free to start another in its place.
   *
   * Returns false for a task that is not running, or has already given its
   * slot up, so the caller can tell whether it actually changed anything.
   */
  releaseSlot(id: string): boolean {
    if (!this.controllers.has(id) || this.released.has(id)) return false
    this.released.add(id)
    this.active--
    trace('queue', `gave up its slot (${this.active} of ${this.concurrency} now running)`, { ref: id })
    this.report()
    this.pump()
    return true
  }

  /** Cancel a queued or running task by id. */
  cancel(id: string): boolean {
    const queuedIndex = this.pending.findIndex((task) => task.id === id)
    if (queuedIndex >= 0) {
      this.pending.splice(queuedIndex, 1)
      return true
    }
    const controller = this.controllers.get(id)
    if (controller) {
      controller.abort()
      return true
    }
    return false
  }

  /**
   * Move a waiting task to a given place in the queue.
   *
   * `index` counts from the front of what is waiting, so 0 is next out. It is
   * clamped, which is what lets "drop it at the bottom" be expressed as a
   * number past the end rather than something the caller has to measure.
   *
   * Returns the new order of what is waiting, or `undefined` when nothing
   * changed: the task has already started, has gone, or is already there.
   *
   * Only what is waiting can be reordered. A running task has a file open and
   * a temporary half written, and "run this one sooner" cannot mean anything
   * to a repair that is already under way.
   *
   * Nothing is pumped afterwards. Reordering changes which task runs next, not
   * how many may run, and a free slot would already have been filled.
   */
  moveTo(id: string, index: number): string[] | undefined {
    const from = this.pending.findIndex((task) => task.id === id)
    if (from < 0) return undefined

    const to = Math.max(0, Math.min(this.pending.length - 1, Math.trunc(index)))
    if (to === from) return undefined

    const [task] = this.pending.splice(from, 1)
    this.pending.splice(to, 0, task)
    return this.pendingIds()
  }

  /** The ids still waiting, in the order they will be started. */
  pendingIds(): string[] {
    return this.pending.map((task) => task.id)
  }

  cancelAll(): void {
    trace('queue', `cancel all: ${this.pending.length} waiting dropped, ${this.controllers.size} running aborted`)
    this.pending.length = 0
    for (const controller of this.controllers.values()) controller.abort()
    this.report()
  }

  /**
   * Say where the queue stands, for the report.
   *
   * A state rather than an event: the question someone asks about a queue that
   * has not moved is what it looks like *now*, and a history of changes
   * answers that only by being read to the end.
   */
  private report(): void {
    setFact(
      'queue',
      `${this.active} of ${this.concurrency} running, ${this.pending.length} waiting` +
        (this.holds > 0 ? `, HELD by ${this.holds}` : '')
    )
    setFact('queue running', this.controllers.size === 0 ? '(none)' : [...this.controllers.keys()].join(' '))
  }

  /** Why nothing started, when nothing did and something was waiting. */
  private blockedBecause(): string | undefined {
    if (this.pending.length === 0) return undefined
    if (this.holds > 0) return `held by ${this.holds} caller${this.holds === 1 ? '' : 's'} still adding a batch`
    if (this.active >= this.concurrency) {
      return this.concurrency === 1 ? 'the only slot is busy' : `all ${this.concurrency} slots are busy`
    }
    return undefined
  }

  private pump(): void {
    while (this.holds === 0 && this.active < this.concurrency && this.pending.length > 0) {
      const task = this.pending.shift()
      if (!task) return
      const controller = new AbortController()
      this.controllers.set(task.id, controller)
      this.active++
      const startedAt = Date.now()
      trace('queue', `started (${this.active} of ${this.concurrency} now running)`, { ref: task.id })
      this.report()

      void task
        .run(controller.signal)
        .catch(() => {
          // The caller's promise already carries the rejection; swallowing it
          // here keeps an unhandled rejection from tearing down the process.
        })
        .finally(() => {
          this.controllers.delete(task.id)
          // A task that gave its slot up has already been counted out; taking
          // it off again would let the queue run more than it is set to.
          if (!this.released.delete(task.id)) this.active--
          trace('queue', 'finished', { ref: task.id, ms: Date.now() - startedAt })
          this.report()
          this.pump()
        })
    }

    /*
     * Said once, not once per file. A batch of eighty arrives one at a time
     * and every one of them finds the queue held, which would be eighty
     * identical lines in the middle of the one stretch of log worth reading.
     */
    const blocked = this.blockedBecause()
    if (blocked !== this.lastBlocked) {
      this.lastBlocked = blocked
      if (blocked) trace('queue', `nothing is starting: ${blocked}`)
    }
  }
}
