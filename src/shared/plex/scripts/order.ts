/**
 * The order the user's own rules and scripts run in.
 *
 * Rules are a list in the settings, so their order is the list's. Scripts are
 * folders, listed by id, so their order is a separate list of ids laid over
 * that listing: what it names comes first, in its order, and anything it does
 * not name — a script added since — follows where it already was.
 */

/** The items named in `order`, in that order, then the rest in the order they came. */
export function inOrder<T>(items: readonly T[], order: readonly string[], idOf: (item: T) => string): T[] {
  const rank = new Map(order.map((id, at) => [id, at] as const))
  const rankOf = (item: T): number => rank.get(idOf(item)) ?? Number.POSITIVE_INFINITY
  return items
    .map((item, at) => ({ item, at }))
    .sort((a, b) => rankOf(a.item) - rankOf(b.item) || a.at - b.at)
    .map(({ item }) => item)
}

/** The list with the element at `from` moved to `to`; out of range leaves it as it was. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list]
  const without = list.filter((_, at) => at !== from)
  return [...without.slice(0, to), list[from], ...without.slice(to)]
}
