/**
 * The gate that lets one copy reach a destination at a time.
 *
 * Several repairs read and mux at once quite happily; the copy at the end is
 * all write, and to one place. Two at once make a disk seek between two
 * streams and a share split its upstream in half, and both land later than
 * they would have done in turn.
 */

import { describe, expect, it } from 'vitest'
import { Gate } from '@shared/plex/queue.js'

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('Gate', () => {
  it('lets the first caller straight through and turns the second away', () => {
    const gate = new Gate()
    expect(gate.tryEnter()).toBe(true)
    expect(gate.tryEnter()).toBe(false)
    expect(gate.busy).toBe(true)
  })

  it('is free again once the one holding it leaves', () => {
    const gate = new Gate()
    gate.tryEnter()
    gate.leave()
    expect(gate.busy).toBe(false)
    expect(gate.tryEnter()).toBe(true)
  })

  it('hands it to whoever has waited longest, in turn', async () => {
    const gate = new Gate()
    gate.tryEnter()

    const through: string[] = []
    const first = gate.enter().then(() => through.push('first'))
    const second = gate.enter().then(() => through.push('second'))
    await settle()

    expect(through).toEqual([])
    expect(gate.waitingCount).toBe(2)

    gate.leave()
    await first
    expect(through).toEqual(['first'])
    // Still only one through: the second is waiting on the first, not on the
    // caller that has already gone.
    expect(gate.busy).toBe(true)

    gate.leave()
    await second
    expect(through).toEqual(['first', 'second'])
  })

  /*
   * The handover is what makes "one at a time" true. Were the gate merely
   * freed and the next caller woken on a later tick, anything calling
   * `tryEnter` in between would go through alongside the one being woken.
   */
  it('hands over without ever being free in between', async () => {
    const gate = new Gate()
    gate.tryEnter()
    const waiting = gate.enter()

    gate.leave()
    expect(gate.tryEnter()).toBe(false)

    expect(await waiting).toBe(true)
  })

  it('gives up waiting when the job is cancelled, and does not take the gate', async () => {
    const gate = new Gate()
    gate.tryEnter()

    const controller = new AbortController()
    const waiting = gate.enter(controller.signal)
    await settle()
    controller.abort()

    expect(await waiting).toBe(false)
    expect(gate.waitingCount).toBe(0)

    // The gate is still the first caller's, and goes to nobody when it leaves
    // — a cancelled job that was handed the gate would never give it back.
    gate.leave()
    expect(gate.busy).toBe(false)
  })

  it('refuses a caller whose job was already cancelled before it asked', async () => {
    const gate = new Gate()
    gate.tryEnter()
    const controller = new AbortController()
    controller.abort()
    expect(await gate.enter(controller.signal)).toBe(false)
  })

  it('lets an uncontested caller through even when its job is cancelled', async () => {
    // Nothing is gained by refusing: there is no wait to interrupt, and the
    // caller checks its own signal straight afterwards.
    const gate = new Gate()
    const controller = new AbortController()
    controller.abort()
    expect(await gate.enter(controller.signal)).toBe(true)
  })

  /*
   * A width above one is for the other kind of link: one a single stream
   * cannot fill, where the second copy uses what the first is leaving idle
   * rather than taking half of it. Whether a library is that kind is measured
   * rather than assumed — see `@shared/plex/copy-back` — and the gate is what
   * the answer is applied to.
   */
  it('lets as many through as its width, and no more', () => {
    const gate = new Gate(2)
    expect(gate.tryEnter()).toBe(true)
    expect(gate.tryEnter()).toBe(true)
    expect(gate.tryEnter()).toBe(false)
    expect(gate.holders).toBe(2)
    expect(gate.allowed).toBe(2)

    gate.leave()
    expect(gate.tryEnter()).toBe(true)
  })

  it('lets waiting callers through when it is widened', async () => {
    const gate = new Gate()
    gate.tryEnter()
    const second = gate.enter()
    const third = gate.enter()
    await settle()
    expect(gate.waitingCount).toBe(2)

    gate.setWidth(3)
    expect(await second).toBe(true)
    expect(await third).toBe(true)
    expect(gate.holders).toBe(3)
  })

  it('narrows without interrupting a copy already running', async () => {
    // A file part-way across a link is not worth throwing away to satisfy a
    // number, so narrowing only holds the next ones back.
    const gate = new Gate(3)
    gate.tryEnter()
    gate.tryEnter()
    gate.tryEnter()

    gate.setWidth(1)
    expect(gate.holders).toBe(3)
    const waiting = gate.enter()
    await settle()

    gate.leave()
    gate.leave()
    expect(gate.holders).toBe(1)
    // Still nobody: one is already through, which is the new width.
    expect(gate.waitingCount).toBe(1)

    gate.leave()
    expect(await waiting).toBe(true)
  })

  it('treats a width below one as one', () => {
    expect(new Gate(0).allowed).toBe(1)
    const gate = new Gate(4)
    gate.setWidth(-2)
    expect(gate.allowed).toBe(1)
  })

  it('ignores a leave from somebody who never held it', () => {
    const gate = new Gate()
    gate.leave()
    expect(gate.busy).toBe(false)
    expect(gate.tryEnter()).toBe(true)
  })
})
