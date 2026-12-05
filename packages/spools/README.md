# @swirls/spools

**The backend for business software you vibe code.**

Spools handles sign-in, access rules, data, search, email and files behind an HTTP API with a
typed client, so your coding agents only write what is specific to your business and the front
end you want. When an agent writes something that would skip an access check, lint or the server
refuses it. A new Spool starts as a working CRM, and you change it into what your business runs
on. Spools is open source.

[Website](https://spools.codes) · [Documentation](https://spools.codes/docs) · [Quickstart](https://spools.codes/docs/quickstart) · [Source](https://github.com/ByteSliceHQ/spools)

```bash
bun create @swirls/spools my-app
```

```ts
// src/spool.server.ts
import { defineSpool } from '@swirls/spools'
import { swirls } from '@swirls/spools/agents/swirls'
import { clerk } from '@swirls/spools/auth/clerk/backend'
import { postgres } from '@swirls/spools/database/postgres'

import config from '../spool.config.json' with { type: 'json' }
import extensions from './app/extensions'

export default defineSpool({
  config,
  extensions,
  auth: clerk(),
  database: postgres(),
  agents: swirls(),
})
```

The [API reference](https://spools.codes/docs/api) lists every entry point. It needs
[Bun](https://bun.sh) 1.4 or newer. The sign-in, database, email and vault services it can run on
are optional peer dependencies: install the ones your adapters use, and React or TanStack Start
only if your front end uses the hooks or the Start helpers.

Built and maintained by the team at [Swirls](https://swirls.ai). Licensed under
[Apache-2.0](./LICENSE).
