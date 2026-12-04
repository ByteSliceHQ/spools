import { lazyRouteComponent } from '@tanstack/react-router'
import { z } from 'zod'

import { listAddress } from '../crm/list-state'
import { getListFn } from '../server/workspace.functions'

/** A list page's address: the view, the search, the page and any unsaved filters and sort. */
export const listSearch = listAddress.extend({
  /** Open the new-record dialog (set by the command palette). */
  new: z.boolean().optional(),
})

export const listPage = {
  validateSearch: listSearch,
  loaderDeps: ({ search: { new: _new, ...deps } }: { search: z.output<typeof listSearch> }) => deps,
  loader: ({
    params,
    deps,
  }: {
    params: { object: string }
    deps: Omit<z.output<typeof listSearch>, 'new'>
  }) =>
    getListFn({
      data: {
        objectKey: params.object,
        viewId: deps.view,
        q: deps.q,
        page: deps.page ?? 1,
        filters: deps.f,
        sort: deps.s,
      },
    }),
  component: lazyRouteComponent(() => import('../views/list'), 'ObjectList'),
}
