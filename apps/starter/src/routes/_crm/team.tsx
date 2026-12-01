import { createFileRoute } from '@tanstack/react-router'

import { teamPage } from '@swirls/spools/pages/team'

export const Route = createFileRoute('/_crm/team')(teamPage)
