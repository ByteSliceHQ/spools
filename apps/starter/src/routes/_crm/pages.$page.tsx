import { createFileRoute } from '@tanstack/react-router'

import { customPage } from '@swirls/spools/pages/custom'

export const Route = createFileRoute('/_crm/pages/$page')(customPage)
