import { z } from 'zod'

import { ident } from './field-types'
import { conditionList, type RuleConditions } from './rules'

/**
 * The config keys of record rules (src/core/rules.ts), role access
 * (src/core/roles.ts) and live updates, and the checks the config schema makes
 * of them (`checkRules`, called from config-schema.ts). Kept apart from
 * config-schema.ts so that file only spreads them in.
 */

/** A value a condition compares with. */
const ruleLiteral = z.union([
  // Written into the schema's SQL as a quoted value (src/server/store/schema-sql.ts).
  z
    .string()
    .min(1)
    .max(200)
    .regex(/^[^`\\]*$/, 'leave out backticks and backslashes'),
  z.number().finite(),
  z.boolean(),
])

/** Up to twenty values, each once. */
const ruleLiterals = z
  .array(ruleLiteral)
  .min(1)
  .max(20)
  .refine((values) => new Set(values).size === values.length, 'name each value once')

/**
 * One condition of the closed language: a field equals a value, is one of
 * several (`in`), is none of them (`notIn`; an empty field is none), or is
 * (or isn't) empty.
 */
const ruleCondition = z.union([
  z.strictObject({ field: ident, equals: ruleLiteral }),
  z.strictObject({ field: ident, empty: z.boolean() }),
  z.strictObject({ field: ident, in: ruleLiterals }),
  z.strictObject({ field: ident, notIn: ruleLiterals }),
])

/** One condition, or a list of up to five that must all hold. */
const ruleGroup = z.union([ruleCondition, z.array(ruleCondition).min(1).max(5)])

/** At least one of two to five groups holds. Not nested: an `anyOf` holds conditions, not another `anyOf`. */
const ruleAnyOf = z.strictObject({ anyOf: z.array(ruleGroup).min(2).max(5) })

/** One clause (a condition or an `anyOf`), or a list of up to five that must all hold. */
export const ruleConditions = z.union([
  ruleCondition,
  ruleAnyOf,
  z
    .array(z.union([ruleCondition, ruleAnyOf]))
    .min(1)
    .max(5),
])

const uniqueRule = z.strictObject({
  /** What the rule is called: what a refusal names. Made from its fields when left out. */
  name: ident.optional(),
  /** Fields no two records (of the ones `where` picks out) may share the values of. */
  fields: z
    .array(ident)
    .min(1)
    .max(5)
    .refine((fields) => new Set(fields).size === fields.length, 'name each field once'),
  /** Only records that meet this are held to the rule (a partial unique index). */
  where: ruleConditions.optional(),
  /** What staff are told when a record would break the rule. */
  message: z.string().trim().min(1).max(200).optional(),
})

/** The keys an object gains: its uniqueness rules, its lock, whether it is append-only, its change signals. */
export const objectRules = {
  /**
   * Sets of fields no two records may share, each optionally only among the
   * records a condition picks out: `{ "fields": ["project", "member"],
   * "where": { "field": "checkedOutAt", "empty": true } }` is one open visit
   * per person per job. An empty value never clashes. See
   * docs/configuration.md#record-rules.
   */
  unique: z.array(uniqueRule).max(10).optional(),
  /**
   * Once a record meets `when`, nothing but the fields in `except` changes,
   * whoever asks, and it can't be deleted by a person, the assistant or code
   * with nobody said: only the server's own work (`asSystem`) deletes it
   * (`deleteRecord` in src/server/records.ts).
   */
  lock: z
    .strictObject({
      when: ruleConditions,
      except: z.array(ident).max(50).default([]),
      message: z.string().trim().min(1).max(200).optional(),
    })
    .optional(),
  /**
   * Records held by their parent's state: once the record a `relation` field
   * (`on`) points at meets `when` (conditions on that record's fields), no
   * record of this object pointing at it is added, changed or deleted, whoever
   * asks. Checked with the parent held, so a change to the parent and one to a
   * record of it happen one after the other.
   */
  parentLock: z
    .strictObject({
      on: ident,
      when: ruleConditions,
      message: z.string().trim().min(1).max(200).optional(),
    })
    .optional(),
  /** Records are added and deleted, never changed. */
  appendOnly: z.boolean().optional(),
  /**
   * Live updates: a change to one of these records also tells pages showing
   * the record its `relation` fields point at (a visit's job) that it changed.
   */
  signals: z.strictObject({ also: z.array(ident).min(1).max(5) }).optional(),
}

/** What a role may reach (docs/roles.md#access): objects it never sees, and ones it only reads. */
export const roleAccess = z.strictObject({
  /** Objects whose records this role never reads or changes: they are "not found". */
  deny: z.array(ident).max(100).default([]),
  /** `true`: every object is read-only for this role. A list: these are. */
  readOnly: z.union([z.literal(true), z.array(ident).max(100)]).default([]),
})

export type RoleAccess = z.output<typeof roleAccess>

/**
 * Live updates: how often a front end's lists and record pages should ask
 * whether what they show has changed (`changes.since`). Without this key they
 * have no reason to ask.
 */
export const liveSchema = z.strictObject({
  /** Seconds between asks while the page is shown. It asks less often while nothing changes. */
  seconds: z.number().int().min(5).max(3600),
})

/** What the config-schema's superRefine is told about one problem. */
export type RuleIssue = { path: (string | number)[]; message: string }

type FieldDef = {
  type: string
  to?: string | undefined
  encrypted?: string | undefined
  options?: { value: string }[] | undefined
  audit?: { note: string } | undefined
  readonly?: boolean | undefined
}

type ObjectDef = {
  fields: Record<string, FieldDef>
  unique?: z.output<typeof uniqueRule>[] | undefined
  lock?: { when: RuleConditions; except: string[] } | undefined
  parentLock?: { on: string; when: RuleConditions } | undefined
  signals?: { also: string[] } | undefined
}

type ConfigDef = {
  objects: Record<string, ObjectDef>
  roles?: Record<string, { access?: RoleAccess | undefined }> | undefined
  access: { default?: RoleAccess | undefined }
  assistant?: { deny?: string[] | undefined } | undefined
}

/** The types `equals` can compare: the value is held as it is written. */
const EQUATABLE = new Set([
  'text',
  'email',
  'phone',
  'url',
  'select',
  'number',
  'boolean',
  'relation',
  'user',
])

const fieldOf = (obj: ObjectDef, key: string) =>
  Object.hasOwn(obj.fields, key) ? obj.fields[key] : undefined

/** Every problem with the record rules, role access and assistant access of a config. */
export function checkRules(cfg: ConfigDef): RuleIssue[] {
  const issues: RuleIssue[] = []
  const objectKeys = new Set(Object.keys(cfg.objects))

  const checkConditions = (
    obj: ObjectDef,
    objKey: string,
    conditions: RuleConditions,
    path: (string | number)[],
  ) => {
    for (const c of conditionList(conditions)) {
      const field = fieldOf(obj, c.field)

      if (!field || field.type === 'relations') {
        issues.push({
          path,
          message: `"${c.field}" is not a field of ${objKey} with a value of its own`,
        })

        continue
      }

      if (field.encrypted) {
        issues.push({ path, message: `"${c.field}" is encrypted: a rule can't look at its value` })
      }

      const values = 'equals' in c ? [c.equals] : 'in' in c ? c.in : 'notIn' in c ? c.notIn : []

      if (values.length === 0) {
        continue
      }

      if (!EQUATABLE.has(field.type)) {
        issues.push({
          path,
          message: `"${c.field}" is a ${field.type} field: a rule can only ask whether it is empty`,
        })

        continue
      }

      for (const value of values) {
        if (field.type === 'select' && !field.options?.some((o) => o.value === value)) {
          issues.push({ path, message: `"${String(value)}" is not an option of ${c.field}` })
        } else if (field.type === 'boolean' && value !== true && value !== false) {
          issues.push({ path, message: `"${c.field}" is yes or no: compare it with true or false` })
        } else if (field.type === 'number' && !Number.isFinite(Number(value))) {
          issues.push({ path, message: `"${c.field}" is a number: compare it with one` })
        }
      }
    }
  }

  for (const [objKey, obj] of Object.entries(cfg.objects)) {
    const path = ['objects', objKey]
    const names = new Set<string>()

    for (const [i, rule] of (obj.unique ?? []).entries()) {
      const rPath = [...path, 'unique', i]
      const name = rule.name ?? rule.fields.join('+')

      if (names.has(name)) {
        issues.push({ path: rPath, message: `two rules are called "${name}": give one a "name"` })
      }

      names.add(name)

      for (const key of rule.fields) {
        const field = fieldOf(obj, key)

        if (!field || field.type === 'relations') {
          issues.push({
            path: [...rPath, 'fields'],
            message: `"${key}" is not a field of ${objKey} with a value of its own`,
          })
        } else if (field.encrypted) {
          issues.push({
            path: [...rPath, 'fields'],
            message: `"${key}" is encrypted: the database can't compare its values`,
          })
        }
      }

      if (rule.where) {
        checkConditions(obj, objKey, rule.where, [...rPath, 'where'])
      }
    }

    if (obj.lock) {
      checkConditions(obj, objKey, obj.lock.when, [...path, 'lock', 'when'])

      for (const key of obj.lock.except) {
        if (!fieldOf(obj, key)) {
          issues.push({ path: [...path, 'lock', 'except'], message: `unknown field "${key}"` })
        }
      }
    }

    if (obj.parentLock) {
      const on = fieldOf(obj, obj.parentLock.on)
      const parent = on?.type === 'relation' && on.to !== undefined ? cfg.objects[on.to] : undefined

      if (!parent || on?.to === undefined) {
        issues.push({
          path: [...path, 'parentLock', 'on'],
          message: `"${obj.parentLock.on}" must be a relation field of ${objKey}`,
        })
      } else {
        checkConditions(parent, on.to, obj.parentLock.when, [...path, 'parentLock', 'when'])
      }
    }

    for (const key of obj.signals?.also ?? []) {
      if (fieldOf(obj, key)?.type !== 'relation') {
        issues.push({
          path: [...path, 'signals', 'also'],
          message: `"${key}" must be a relation field on ${objKey}`,
        })
      }
    }

    for (const [key, field] of Object.entries(obj.fields)) {
      const note = field.audit?.note

      if (note === undefined) {
        continue
      }

      const aPath = [...path, 'fields', key, 'audit', 'note']
      const target = fieldOf(obj, note)

      if (field.type === 'relations' || field.encrypted) {
        issues.push({
          path: aPath,
          message: `${key} can't be audited: it is ${field.encrypted ? 'encrypted' : 'many records'}`,
        })
      } else if (note === key || !target || !['text', 'longtext'].includes(target.type)) {
        issues.push({
          path: aPath,
          message: `"${note}" must be another text or long text field on ${objKey}`,
        })
      } else if (target.encrypted || target.audit) {
        issues.push({
          path: aPath,
          message: `"${note}" must be a plain text field: not encrypted, and not audited itself`,
        })
      } else if (target.readonly !== true) {
        issues.push({
          path: aPath,
          message: `"${note}" must be a readonly field: a trail anyone could write is no trail`,
        })
      }
    }
  }

  const checkObjects = (keys: readonly string[], path: (string | number)[]) => {
    for (const key of keys) {
      if (!objectKeys.has(key)) {
        issues.push({ path, message: `unknown object "${key}"` })
      }
    }
  }

  const checkAccess = (access: RoleAccess | undefined, path: (string | number)[]) => {
    if (!access) {
      return
    }

    checkObjects(access.deny, [...path, 'deny'])

    if (access.readOnly !== true) {
      checkObjects(access.readOnly, [...path, 'readOnly'])
    }
  }

  for (const [key, role] of Object.entries(cfg.roles ?? {})) {
    checkAccess(role.access, ['roles', key, 'access'])
  }

  checkAccess(cfg.access.default, ['access', 'default'])
  checkObjects(cfg.assistant?.deny ?? [], ['assistant', 'deny'])

  return issues
}
