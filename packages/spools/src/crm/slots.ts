/**
 * Which of the panels and sidebar entries modules and the app put in the CRM's
 * slots (src/crm/ui/slots.tsx) a page shows. Pure, and shared by the browser
 * and the tests.
 *
 * Roles apply as they do to objects (src/crm/roles.ts): an entry that names an
 * `object` is left out for someone whose roles all hide that object. A
 * record's panels are not: like the record, they are reachable by link
 * whatever someone's roles are. An entry that names an object the Spool doesn't
 * have is left out for everyone: the browser half of a module whose server half
 * isn't in src/spool.server.ts (or that names another object) links to nothing.
 */

/** Who put an entry in a slot: a module by name, or the app. */
export type SlotOwner = string

/** What every entry of a slot has. */
export type SlotEntry = {
  /** Unique within its slot and its owner. */
  readonly key: string
  /** Shown and hidden with this object: left out for a role that hides it, and where the Spool hasn't it. */
  readonly object?: string
}

/** What decides which objects' record pages show a panel. Neither means every object's. */
export type RecordScope<Config> = {
  /** These objects' records. */
  readonly objects?: readonly string[]
  /** The records of objects this answers true for: an object that has the module's field, say. */
  readonly when?: (object: { objectKey: string; config: Config }) => boolean
}

/**
 * The entries someone is shown, in the order given: modules' in the order the
 * app lists them, then the app's. `objects` are the Spool's objects; `hidden`
 * those this person's roles hide.
 */
export const shownEntries = <E extends SlotEntry>(
  entries: readonly E[],
  objects: readonly string[],
  hidden: readonly string[],
): E[] =>
  entries.filter(
    (entry) =>
      entry.object === undefined ||
      (objects.includes(entry.object) && !hidden.includes(entry.object)),
  )

/** The panels a record page of this object shows. */
export const panelsFor = <P extends RecordScope<Config>, Config>(
  panels: readonly P[],
  objectKey: string,
  config: Config,
): P[] =>
  panels.filter(
    (panel) =>
      (panel.objects === undefined || panel.objects.includes(objectKey)) &&
      (panel.when === undefined || panel.when({ objectKey, config })),
  )

/** Keys used twice in one slot by one owner: a mistake in whoever wrote them. */
export const duplicateKeys = (
  entries: readonly { readonly owner: SlotOwner; readonly key: string }[],
): string[] => {
  const seen = new Set<string>()
  const twice: string[] = []

  for (const { owner, key } of entries) {
    const id = `${owner}:${key}`

    if (seen.has(id)) {
      twice.push(id)
    }

    seen.add(id)
  }

  return twice
}
