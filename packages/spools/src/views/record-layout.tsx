import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { X } from 'lucide-react'
import { type ReactNode, useEffect } from 'react'

import { textOf } from '../crm/ui/fields'
import { IconButton } from '../crm/ui/kit'
import { useLiveRefresh } from '../crm/ui/live'
import { LayoutView } from '../crm/ui/openui/render'
import { rememberOpened } from '../crm/ui/search'
import { TopBar } from '../crm/ui/shell'
import { useCrmObject } from '../crm/ui/use-crm'

const route = getRouteApi('/_crm/$object/$id')

/**
 * A record's page as the Spool lays it out (`ui.records` in crm.config.json).
 * The classic page is one click away, and is what anyone the layout is not for
 * gets (src/views/record.tsx decides).
 */
export function LayoutRecord({ source }: { source: string }): ReactNode {
  const { object, id } = route.useParams()
  const data = route.useLoaderData()
  const { obj } = useCrmObject(object)
  const navigate = useNavigate()
  // A change to this record, or to one that says it is about it, reloads the page (`live` in the config).
  useLiveRefresh([`${object}:${id}`])
  // Search offers what was opened lately first.
  const title = textOf(data.record[obj.titleField], 'Untitled')
  useEffect(() => rememberOpened({ objectKey: object, id, title }), [object, id, title])

  return (
    <>
      <TopBar
        left={
          <div className="flex min-w-0 items-center gap-1">
            <IconButton
              label={`Back to ${obj.labelPlural.toLowerCase()}`}
              data-guide="record-back"
              onClick={() => navigate({ to: '/$object', params: { object } })}
            >
              <X className="size-3.5" />
            </IconButton>
            <Link to="/$object" params={{ object }} className="text-c-fg2 hover:text-c-fg ml-1">
              {obj.labelPlural}
            </Link>
          </div>
        }
      >
        <Link
          to="/$object/$id"
          params={{ object, id }}
          search={{ view: 'classic' }}
          data-guide="classic-view"
          className="text-c-fg2 hover:text-c-fg text-xs"
        >
          Classic view
        </Link>
      </TopBar>
      {/* Keyed by the record: the next record's layout starts from nothing. */}
      <LayoutView
        key={`${object}:${id}`}
        source={source}
        objectKey={object}
        recordId={id}
        refreshKey={data}
        held={data}
      />
    </>
  )
}
