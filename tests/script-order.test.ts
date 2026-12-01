import { describe, expect, it } from 'vitest'
import { inOrder, moved } from '@shared/plex/scripts/order.js'

const id = (item: { id: string }): string => item.id
const items = ['a', 'b', 'c', 'd'].map((name) => ({ id: name }))
const ids = (list: readonly { id: string }[]): string[] => list.map(id)

describe('inOrder', () => {
  it('leaves the list as it came when there is no order', () => {
    expect(ids(inOrder(items, [], id))).toEqual(['a', 'b', 'c', 'd'])
  })

  it('puts what the order names first, in its order, and the rest after as they came', () => {
    expect(ids(inOrder(items, ['c', 'a'], id))).toEqual(['c', 'a', 'b', 'd'])
  })

  it('ignores ids that name nothing', () => {
    expect(ids(inOrder(items, ['gone', 'd', 'also-gone'], id))).toEqual(['d', 'a', 'b', 'c'])
  })

  it('does not change the list it was given', () => {
    inOrder(items, ['d', 'c', 'b', 'a'], id)
    expect(ids(items)).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('moved', () => {
  const list = ['a', 'b', 'c', 'd']

  it('moves an element up and down', () => {
    expect(moved(list, 2, 1)).toEqual(['a', 'c', 'b', 'd'])
    expect(moved(list, 1, 2)).toEqual(['a', 'c', 'b', 'd'])
  })

  it('moves an element to either end', () => {
    expect(moved(list, 3, 0)).toEqual(['d', 'a', 'b', 'c'])
    expect(moved(list, 0, 3)).toEqual(['b', 'c', 'd', 'a'])
  })

  it('leaves the list as it was for a move out of range or to the same place', () => {
    expect(moved(list, 1, 1)).toEqual(list)
    expect(moved(list, -1, 2)).toEqual(list)
    expect(moved(list, 1, 4)).toEqual(list)
  })

  it('does not change the list it was given', () => {
    moved(list, 0, 3)
    expect(list).toEqual(['a', 'b', 'c', 'd'])
  })
})
