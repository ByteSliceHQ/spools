import { useState } from 'react'

import type { PublicCrmConfig } from '../config'
import { fieldLabel } from '../naming'
import { controllingFields } from '../options'
import { fieldEditable } from '../rules'
import { requiredFirst } from '../sections'
import {
  type FieldData,
  FieldInput,
  type FormValue,
  formValues,
  inputName,
  type RecordData,
  type RelationTitles,
} from './fields'
import { SectionBlock, useOpenSections, useSections } from './sections'

type Obj = PublicCrmConfig['objects'][string]

export function RecordForm({
  objectKey,
  obj,
  record,
  titles,
  onSubmit,
  submitLabel,
  error,
  className = '',
}: {
  /** The object's key, for its record page sections (src/crm/sections.ts). Without it, one list. */
  objectKey?: string
  obj: Obj
  record?: RecordData
  /** Titles the page already holds for related records named in `record`. */
  titles?: RelationTitles
  onSubmit: (values: Record<string, FormValue>) => Promise<void>
  submitLabel: string
  error?: string
  className?: string
}) {
  const [pending, setPending] = useState(false)
  const [unread, setUnread] = useState<string>()
  // Fields other selects depend on (e.g. pipeline) are tracked, so their
  // dependents can offer the options that apply as the form is filled in.
  const controllers = controllingFields(obj.fields)
  // A field a record rule keeps from people (readonly, immutable once made, a lock) is not offered,
  // and not sent (src/crm/rules.ts). The server refuses it either way.
  const editable = (key: string) => fieldEditable(obj, key, record)
  // The record page's sections, for this person's roles: a section a role leaves off is left out
  // here too, and its fields are not sent (the server fills in their defaults). A required field is
  // never in a section: they all come first, open, whatever a role hides (`requiredFirst`).
  const sections = useSections(objectKey ?? '')
  const sectionOpen = useOpenSections(objectKey ?? '', sections)
  const first = sections ? requiredFirst(obj) : []
  const shownKeys = sections ? new Set([...first, ...sections.flatMap((x) => x.fields)]) : null
  const offered = (key: string) => editable(key) && (shownKeys === null || shownKeys.has(key))

  const [controlling, setControlling] = useState(() =>
    Object.fromEntries(
      [...controllers].map((key): [string, FieldData] => {
        const field = obj.fields[key]
        return [key, record?.[key] ?? (field && 'default' in field ? field.default : undefined)]
      }),
    ),
  )

  /** One field's label and input. */
  const input = (key: string) => {
    const field = obj.fields[key]

    if (!field) {
      return null
    }

    return (
      <div key={key} className="space-y-1.5">
        <label htmlFor={inputName(key, field)} className="text-c-fg2 block text-xs font-medium">
          {fieldLabel(key, field)}
          {field.required && <span className="text-c-danger"> *</span>}
          {field.encrypted && (
            <span
              className="ml-2 text-[11px] font-normal text-amber-600 dark:text-amber-400"
              title="Encryption is pending Prisma 8 support in @cipherstash/stack-prisma"
            >
              encryption pending
            </span>
          )}
        </label>
        <FieldInput
          field={field}
          fieldKey={key}
          record={record}
          titles={titles}
          controlling={
            field.type === 'select' && field.dependsOn ? controlling[field.dependsOn] : undefined
          }
        />
        {field.description && <p className="text-c-fg3 text-xs">{field.description}</p>}
      </div>
    )
  }

  return (
    <form
      className={`space-y-3.5 ${className}`}
      onChange={(e) => {
        const target = e.target

        if (target instanceof HTMLSelectElement && controllers.has(target.name)) {
          setControlling((c) => ({ ...c, [target.name]: target.value }))
        }
      }}
      onSubmit={async (e) => {
        e.preventDefault()

        const { values, unreadable } = formValues(
          new FormData(e.currentTarget),
          obj.fields,
          offered,
        )

        // Nothing is sent: saving the rest would look as if these fields had been left alone.
        if (unreadable.length > 0) {
          const labels = unreadable.map((key) => fieldLabel(key, obj.fields[key])).join(', ')

          setUnread(
            `Could not read ${labels} from this form, so nothing was saved. Reload the page and try again.`,
          )

          return
        }

        setUnread(undefined)
        setPending(true)

        try {
          await onSubmit(values)
        } finally {
          setPending(false)
        }
      }}
    >
      {sections === null ? (
        Object.keys(obj.fields).filter(offered).map(input)
      ) : (
        <>
          {first.filter(offered).map(input)}
          {sections.map((section) => {
            const keys = section.fields.filter((key) => offered(key) && !first.includes(key))

            return keys.length === 0 ? null : (
              <SectionBlock
                key={section.key}
                objectKey={objectKey ?? ''}
                section={section}
                open={sectionOpen.isOpen(section.key)}
                onToggle={() => sectionOpen.toggle(section.key)}
                // A collapsed section's inputs are still sent: its defaults and what was typed.
                keepClosed
              >
                <div className="space-y-3.5 pt-1">{keys.map(input)}</div>
              </SectionBlock>
            )
          })}
        </>
      )}
      {(unread ?? error) && (
        <p className="text-c-danger rounded-lg bg-red-500/10 p-3 text-[13px] whitespace-pre-wrap">
          {unread ?? error}
        </p>
      )}
      {/* Stays in view at the bottom of a scrolling dialog. */}
      <div className="bg-c-raised/95 sticky bottom-0 -mx-1 px-1 pt-3 pb-1 backdrop-blur">
        <button
          type="submit"
          disabled={pending}
          className="bg-c-accent hover:bg-c-accent-hov h-7 rounded-lg px-3 text-[13px] font-medium text-white disabled:opacity-60"
        >
          {pending ? 'Saving…' : submitLabel}
        </button>
      </div>
    </form>
  )
}
