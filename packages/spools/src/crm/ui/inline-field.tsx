import { useRouter } from '@tanstack/react-router'
import { Check, X } from 'lucide-react'
import { useContext, useRef, useState } from 'react'
import { z } from 'zod'

import { heldLinksFn, updateRecordFn } from '../../server/crm.functions'
import type { CrmField } from '../field-types'
import { countKey } from '../links'
import { heldState } from '../links-form'
import { fieldLabel } from '../naming'
import { allowedOptions } from '../options'
import { useAlerts } from './alerts'
import {
  Badge,
  CrmUsersContext,
  type FieldData,
  FieldValue,
  inputName,
  type RecordData,
  relatedListSchema,
  relatedSchema,
  textOf,
  toMoment,
} from './fields'
import { cx, useDismiss } from './kit'
import { usePending } from './pending'
import { type Picked, RelationPopover } from './relation-picker'
import { useWriteReach } from './write-reach'

/**
 * A field value that edits in place: click to edit, Enter or blur to save,
 * Escape to cancel. Select and user fields open a picker of their options; a
 * relation opens a search over the related object's records, and a relations
 * field the same search, where each record ticked or unticked is saved at once.
 * Used by table cells and the record details panel.
 */

type Option = { value: string; label: string; color?: string }

type Props = {
  objectKey: string
  record: RecordData
  fieldKey: string
  field: CrmField
  titleFieldOf: (objectKey: string) => string
  /** `cell` fills a table cell; `detail` is a row in the record panel. */
  variant?: 'cell' | 'detail'
  /**
   * Shows the value and nothing that changes it. Left out, it follows what the
   * signed-in person may change (`useWriteReach`): a record of a scope they
   * only read has no editor.
   */
  readOnly?: boolean
}

const nativeType: Partial<Record<CrmField['type'], string>> = {
  text: 'text',
  email: 'email',
  url: 'url',
  phone: 'tel',
  number: 'number',
  currency: 'number',
  date: 'date',
  datetime: 'datetime-local',
}

/** Text a value is compared and picked by: ids and option values are strings. */
const textSchema = z.string()

function toInputValue(field: CrmField, value: FieldData): string {
  if (value === null || value === undefined) {
    return ''
  }

  if (field.type === 'datetime') {
    return toMoment(value)?.toISOString().slice(0, 16) ?? ''
  }

  // A nested record or a list has no text to edit.
  return textOf(value)
}

export function InlineField({
  objectKey,
  record: saved,
  fieldKey,
  field,
  titleFieldOf,
  variant = 'cell',
  readOnly,
}: Props) {
  const router = useRouter()
  const users = useContext(CrmUsersContext)
  const reach = useWriteReach()

  // Not offered when the person can't change the record, or a record rule keeps the field from people
  // (readonly, immutable once made, a lock, an append-only object: src/crm/rules.ts).
  const locked =
    readOnly ?? (!reach.record(objectKey, saved) || !reach.field(objectKey, fieldKey, saved))

  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const alerts = useAlerts()
  const name = inputName(fieldKey, field)

  /** A save the server refused: marked on the field, and said over the page (./alerts.tsx). */
  const refused = (cause: unknown) => {
    const reason = cause instanceof Error ? cause.message : 'Could not save'

    setError(reason)

    alerts.show({
      tone: 'danger',
      text: `${fieldLabel(fieldKey, field)} was not saved`,
      detail: reason,
    })
  }

  // What was just chosen, shown from the moment it is until the page has read the record again:
  // the old value never comes back unless the save failed.
  const pending = usePending<RecordData>(saved)
  const record = pending.chosen ? { ...saved, ...pending.chosen } : saved
  const current = record[name]

  // A record brings the first of its links only. For one that holds more, what the server
  // said about the records the picker listed: whether each is held, by id.
  const [asked, setAsked] = useState<ReadonlyMap<string, boolean>>(new Map())

  /** Asks which of the records the picker lists are held, when the page can't tell. */
  async function askHeld(ids: readonly string[]) {
    try {
      const held = await heldLinksFn({
        data: { objectKey, id: textOf(record.id), field: fieldKey, ids: [...ids] },
      })

      setAsked(
        (now) => new Map([...now, ...ids.map((id): [string, boolean] => [id, held.includes(id)])]),
      )
    } catch (err) {
      // Left unknown: those records stay unticked and can't be picked, and this says why.
      setError(err instanceof Error ? err.message : 'Could not check which are linked')
    }
  }

  /** Links or lets go of one record of a relations field, at once. The picker stays open for the next. */
  async function toggleLink(otherId: string, held: boolean) {
    setSaving(true)
    setError(undefined)

    try {
      await updateRecordFn({
        data: {
          objectKey,
          id: textOf(record.id),
          values: { [name]: held ? { remove: [otherId] } : { add: [otherId] } },
        },
      })

      // The page's next read may not show this one (it shows the first linked), so what was just done is kept.
      setAsked((now) => new Map([...now, [otherId, !held]]))
      await router.invalidate()
    } catch (err) {
      refused(err)
    } finally {
      setSaving(false)
    }
  }

  async function save(value: string | boolean, picked?: Picked | null) {
    setEditing(false)

    if (
      saving ||
      value === current ||
      (value === '' && (current === null || current === undefined))
    ) {
      return
    }

    const typed = value === '' ? null : value

    // A relation is shown by the related record's title, which the picker gave.
    const related =
      field.type === 'relation' && picked
        ? { id: picked.id, [titleFieldOf(field.to)]: picked.title }
        : null

    const chosen =
      field.type === 'relation' ? { [name]: typed, [fieldKey]: related } : { [name]: typed }

    setSaving(true)
    setError(undefined)
    pending.choose(chosen)

    try {
      await updateRecordFn({
        data: { objectKey, id: textOf(saved.id), values: { [name]: value } },
      })

      // What was chosen stays until the page holds the record as it now is (usePending).
      await router.invalidate()
    } catch (err) {
      // Not saved: the old value is back, and why is said.
      pending.drop()
      refused(err)
    } finally {
      setSaving(false)
    }
  }

  const options: Option[] | null =
    field.type === 'select'
      ? allowedOptions(field, field.dependsOn ? record[field.dependsOn] : undefined).map((o) => ({
          value: o.value,
          label: o.label ?? o.value,
          color: o.color,
        }))
      : field.type === 'user'
        ? users.map((u) => ({ value: u.id, label: u.name }))
        : null

  const shell = cx(
    'group/field relative flex w-full items-center text-left',
    variant === 'cell' ? 'h-full min-h-[29px]' : 'min-h-7',
    variant === 'cell' ? 'px-2.5' : 'rounded-lg px-2 hover:bg-c-hov',
    saving && 'cursor-progress',
  )

  // Whoever can't change the record is shown the value, with nothing to click or type into.
  if (locked) {
    return (
      <div className={shell} data-read-only="">
        {field.type === 'boolean' ? (
          <span
            role="img"
            aria-label={current === true ? 'Yes' : 'No'}
            className={cx(
              'flex size-4 items-center justify-center rounded border opacity-60',
              current === true
                ? 'border-c-accent bg-c-accent text-white'
                : 'border-c-line2 bg-c-raised',
            )}
          >
            {current === true && <Check className="size-3" strokeWidth={3} />}
          </span>
        ) : (
          <span
            className={cx(
              'min-w-0',
              field.type === 'longtext' && variant === 'detail' ? 'py-1.5' : 'truncate',
            )}
          >
            <FieldValue
              field={field}
              fieldKey={fieldKey}
              record={record}
              titleFieldOf={titleFieldOf}
            />
          </span>
        )}
      </div>
    )
  }

  // Booleans toggle on click; there is nothing to type.
  if (field.type === 'boolean') {
    return (
      <button
        type="button"
        className={shell}
        onClick={() => save(!(current === true))}
        title={error}
      >
        <span
          className={cx(
            'flex size-4 items-center justify-center rounded border',
            current === true
              ? 'border-c-accent bg-c-accent text-white'
              : 'border-c-line2 bg-c-raised',
          )}
        >
          {current === true && <Check className="size-3" strokeWidth={3} />}
        </span>
      </button>
    )
  }

  if (editing && field.type === 'relation') {
    const related = relatedSchema.safeParse(record[fieldKey]).data
    const relatedTitle = textSchema.safeParse(related?.[titleFieldOf(field.to)]).data
    return (
      <div className={shell}>
        <span className="min-w-0 truncate">
          <FieldValue
            field={field}
            fieldKey={fieldKey}
            record={record}
            titleFieldOf={titleFieldOf}
          />
        </span>
        <RelationPopover
          objectKey={field.to}
          selected={textSchema.safeParse(current).data}
          selectedTitle={relatedTitle}
          clearable={!field.required}
          align={variant === 'detail' ? 'right' : 'left'}
          onPick={(picked) => save(picked?.id ?? '', picked)}
          onClose={() => setEditing(false)}
        />
      </div>
    )
  }

  if (editing && field.type === 'relations') {
    const shown = (relatedListSchema.safeParse(record[fieldKey]).data ?? []).map((r) =>
      String(r.id),
    )

    const total = z.number().safeParse(record[countKey(fieldKey)]).data ?? shown.length
    const page = { shown, hidden: Math.max(0, total - shown.length), asked }

    const ticked = [...new Set([...shown, ...asked.keys()])].filter(
      (id) => heldState(page, id) === 'held',
    )

    return (
      <div className={shell} title={error}>
        <span className="min-w-0 truncate">
          <FieldValue
            field={field}
            fieldKey={fieldKey}
            record={record}
            titleFieldOf={titleFieldOf}
          />
        </span>
        {error && <span className="text-c-danger ml-2 shrink-0 text-xs">!</span>}
        <RelationPopover
          objectKey={field.to}
          selectedIds={ticked}
          // Only a record with more links than the page shows needs asking about.
          onOptions={
            page.hidden > 0
              ? (ids) => {
                  const unknown = ids.filter((id) => !shown.includes(id))

                  if (unknown.length > 0) {
                    void askHeld(unknown)
                  }
                }
              : undefined
          }
          align={variant === 'detail' ? 'right' : 'left'}
          onPick={(picked) => {
            const state = picked ? heldState(page, picked.id) : 'unknown'

            // Unknown for a moment while the server is asked: a click then would guess.
            if (picked && !saving && state !== 'unknown') {
              void toggleLink(picked.id, state === 'held')
            }
          }}
          onClose={() => setEditing(false)}
        />
      </div>
    )
  }

  if (editing && options) {
    return (
      <div className={shell}>
        <span className="min-w-0 truncate">
          <FieldValue
            field={field}
            fieldKey={fieldKey}
            record={record}
            titleFieldOf={titleFieldOf}
          />
        </span>
        <OptionPicker
          options={options}
          selected={textSchema.safeParse(current).data ?? ''}
          clearable={!field.required}
          align={variant === 'detail' ? 'right' : 'left'}
          onPick={(value) => save(value)}
          onClose={() => setEditing(false)}
        />
      </div>
    )
  }

  if (editing) {
    const common = {
      autoFocus: true,
      defaultValue: toInputValue(field, current),
      className:
        'w-full rounded-md border border-c-accent bg-c-raised px-1.5 py-0.5 text-[13px] text-c-fg ring-2 ring-c-accent/20 outline-none',
      onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        save(e.currentTarget.value),
    }

    return (
      <div className={cx(shell, 'px-1')}>
        {field.type === 'longtext' ? (
          <textarea
            {...common}
            rows={4}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setEditing(false)
              }

              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.currentTarget.blur()
              }
            }}
          />
        ) : (
          <input
            {...common}
            type={nativeType[field.type] ?? 'text'}
            step={field.type === 'currency' ? '0.01' : 'any'}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setEditing(false)
              }

              if (e.key === 'Enter') {
                e.currentTarget.blur()
              }
            }}
          />
        )}
      </div>
    )
  }

  return (
    // A real <button> can't contain the links some values render.
    <div
      role="button"
      tabIndex={0}
      className={cx(shell, 'cursor-text')}
      title={error}
      onClick={() => setEditing(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          setEditing(true)
        }
      }}
    >
      <span
        className={cx(
          'min-w-0',
          (field.type === 'longtext' || field.type === 'relations') && variant === 'detail'
            ? 'py-1'
            : 'truncate',
        )}
      >
        <FieldValue field={field} fieldKey={fieldKey} record={record} titleFieldOf={titleFieldOf} />
      </span>
      {error && <span className="text-c-danger ml-2 shrink-0 text-xs">!</span>}
    </div>
  )
}

function OptionPicker({
  options,
  selected,
  clearable,
  align,
  onPick,
  onClose,
}: {
  options: Option[]
  selected: string
  clearable: boolean
  /** Which edge of the field the picker lines up with (right inside narrow panels). */
  align: 'left' | 'right'
  onPick: (value: string) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  useDismiss(ref, onClose)

  const shown = options
    .filter((o) => o.label.toLowerCase().includes(query.toLowerCase()))
    .slice(0, 50)

  return (
    <div
      ref={ref}
      className={cx(
        'absolute top-full z-40 mt-1 w-60 rounded-xl border border-c-line2 bg-c-raised shadow-xl shadow-black/10',
        align === 'right' ? 'right-0' : 'left-0',
      )}
    >
      <input
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- The picker opens in response to a click on the field.
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && shown[0]) {
            onPick(shown[0].value)
          }
        }}
        placeholder="Search…"
        className="border-c-line text-c-fg placeholder:text-c-fg3 w-full border-b bg-transparent px-3 py-2 text-[13px] outline-none"
      />
      <div className="max-h-60 overflow-y-auto p-1">
        {shown.length === 0 && <div className="text-c-fg3 px-2 py-1.5 text-[13px]">No matches</div>}
        {shown.map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => onPick(o.value)}
            className="text-c-fg hover:bg-c-hov flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[13px]"
          >
            {o.color ? (
              <Badge color={o.color}>{o.label}</Badge>
            ) : (
              <span className="truncate">{o.label}</span>
            )}
            {o.value === selected && <Check className="text-c-accent size-3.5 shrink-0" />}
          </button>
        ))}
      </div>
      {clearable && selected && (
        <button
          type="button"
          onClick={() => onPick('')}
          className="border-c-line text-c-fg2 hover:bg-c-hov flex w-full items-center gap-2 border-t px-3 py-2 text-left text-[13px]"
        >
          <X className="size-3.5" /> Clear
        </button>
      )}
    </div>
  )
}
