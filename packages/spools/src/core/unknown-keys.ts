/**
 * The keys of a config that the contract doesn't have. The schema reads a
 * config and leaves out what it doesn't know, so a key an update removed (a
 * view's `columns`, an object's `icon`) or one that is misspelled does nothing,
 * and nothing says so. Comparing what was written with what was read finds
 * them: a key that went in and did not come out is one nothing uses.
 *
 * Pure: `spools gen` reads the file, checks it and prints what this finds.
 */

/** A config, or any part of one, as JSON holds it. */
export type Json =
  | string
  | number
  | boolean
  | null
  | readonly Json[]
  | { readonly [key: string]: Json }

/** One step down a config: into an object by a key, or into a list by a place. */
export type PathStep = { readonly key: string } | { readonly index: number }

/** A key nothing reads: where it is, and what to do about it when an update removed it. */
export type UnknownKey = {
  /** From the top of the config: objects, deals, views, the first, columns. */
  readonly path: readonly PathStep[]
  /** What became of it, for a key an update removed. */
  readonly hint?: string
}

type JsonObject = { readonly [key: string]: Json }

/** A list, an object, or neither: the three things a part of a config can be. */
const shapeOf = (
  value: Json | undefined,
): { list: readonly Json[] } | { object: JsonObject } | null => {
  if (value === undefined || value === null) {
    return null
  }

  if (Array.isArray(value)) {
    return { list: value }
  }

  // What is left that has keys of its own is an object: text, numbers and booleans have none.
  return Object(value) === value ? { object: Object.fromEntries(Object.entries(value)) } : null
}

const LOOKS = "how a page looks is the front end's now"
const LIST = `${LOOKS}: ask records.list for "fields", "pageSize" and "calculations"`

/**
 * Keys updates removed, by where they were. `*` stands for any one key or
 * place in a list. The first that fits is the one said.
 */
const REMOVED: readonly (readonly [pattern: readonly string[], hint: string])[] = [
  [['ui'], `removed in 0.13: ${LOOKS}`],
  [['guides'], `removed in 0.13: ${LOOKS}`],
  [['objects', '*', 'icon'], `removed in 0.13: ${LOOKS}`],
  [['objects', '*', 'sections'], `removed in 0.13: ${LOOKS}`],
  [['objects', '*', 'views', '*', 'type'], `removed in 0.13: ${LIST}`],
  [['objects', '*', 'views', '*', 'columns'], `removed in 0.13: ${LIST}`],
  [['objects', '*', 'views', '*', 'groupBy'], `removed in 0.13: ${LIST}`],
  [['objects', '*', 'views', '*', 'cardFields'], `removed in 0.13: ${LIST}`],
  [['roles', '*', 'record'], `removed in 0.13: ${LOOKS}`],
  [['roles', '*', 'hide'], `removed in 0.13: ${LOOKS}`],
  [['roles', '*', 'home', 'create'], `removed in 0.13: ${LOOKS}`],
  [['home', 'create'], `removed in 0.13: ${LOOKS}`],
  [['home', 'counts'], `removed in 0.13: ${LOOKS}`],
  [['home', 'links'], `removed in 0.13: ${LOOKS}`],
  [['assistant', 'greeting'], `removed in 0.13: ${LOOKS}`],
  [['assistant', 'suggestions'], `removed in 0.13: ${LOOKS}`],
]

const said = (step: PathStep): string => ('key' in step ? step.key : String(step.index))

const hintFor = (path: readonly PathStep[]): string | undefined =>
  REMOVED.find(
    ([pattern]) =>
      pattern.length === path.length &&
      pattern.every((part, i) => {
        const step = path[i]
        return part === '*' || (step !== undefined && part === said(step))
      }),
  )?.[1]

/**
 * The keys of `written` that `read` (the same config, as the schema read it)
 * doesn't have. A key under an unknown key is not listed: the one above it
 * says it all.
 */
export function unknownKeys(written: Json, read: Json): UnknownKey[] {
  const found: UnknownKey[] = []

  const walk = (a: Json | undefined, b: Json | undefined, path: readonly PathStep[]) => {
    const [mine, theirs] = [shapeOf(a), shapeOf(b)]

    if (mine && theirs && 'list' in mine && 'list' in theirs) {
      // A list the schema reordered or shortened can't be compared item by item.
      if (mine.list.length === theirs.list.length) {
        for (const [index, item] of mine.list.entries()) {
          walk(item, theirs.list[index], [...path, { index }])
        }
      }

      return
    }

    if (!mine || !theirs || !('object' in mine) || !('object' in theirs)) {
      return
    }

    for (const [key, value] of Object.entries(mine.object)) {
      const at = [...path, { key }]

      if (!Object.hasOwn(theirs.object, key)) {
        const hint = hintFor(at)
        found.push(hint === undefined ? { path: at } : { path: at, hint })
        continue
      }

      walk(value, theirs.object[key], at)
    }
  }

  walk(written, read, [])
  return found
}

/** A path as a config's reader would say it: `objects.deals.views[0].columns`. */
export const keyPath = (path: readonly PathStep[]): string =>
  path.reduce<string>(
    (text, step) =>
      'index' in step ? `${text}[${step.index}]` : text === '' ? step.key : `${text}.${step.key}`,
    '',
  )

/** `written` without the keys given. The config itself is left as it was. */
export function withoutKeys(written: Json, keys: readonly UnknownKey[]): Json {
  const without = (value: Json, path: readonly PathStep[]): Json => {
    const shape = shapeOf(value)

    if (!shape) {
      return value
    }

    if ('list' in shape) {
      return shape.list.map((item, index) => without(item, [...path, { index }]))
    }

    return Object.fromEntries(
      Object.entries(shape.object).flatMap(([key, part]): [string, Json][] => {
        const at = [...path, { key }]
        const gone = keys.some((each) => keyPath(each.path) === keyPath(at))
        return gone ? [] : [[key, without(part, at)]]
      }),
    )
  }

  return without(written, [])
}
