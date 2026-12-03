import { getRouteApi, notFound } from '@tanstack/react-router'
import type { ReactNode } from 'react'

import { pageLayout } from '../crm/layouts'
import { ObjectIcon } from '../crm/ui/icons'
import { LayoutView } from '../crm/ui/openui/render'
import { TopBar } from '../crm/ui/shell'
import { useCrmConfig } from '../crm/ui/use-crm'

const route = getRouteApi('/_crm/pages/$page')

/** One of the Spool's own pages: its layout, under the CRM's top bar. */
export function CustomPage(): ReactNode {
  const { page } = route.useParams()
  const config = useCrmConfig()
  const source = pageLayout(config, page)
  // Every reload of the page (a save somewhere, a live refresh) reads the layout's queries again.
  const { at } = route.useLoaderData()

  if (source === null) {
    throw notFound()
  }

  const { label, icon } = config.ui?.pages?.[page] ?? { label: page, icon: undefined }

  return (
    <>
      <TopBar icon={<ObjectIcon icon={icon ?? 'file'} size="sm" />} title={label} />
      {/* Keyed by the page: another page's layout starts from nothing. */}
      <LayoutView key={page} source={source} refreshKey={at} />
    </>
  )
}
