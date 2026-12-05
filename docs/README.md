# Introduction

Spools is the open source backend for custom business software. It handles data, access,
record rules, search, email, files and an assistant behind an HTTP API with a typed client.
It has no interface of its own, so your coding agents write the front end you want and
whatever is specific to your business. An app built with it is called a Spool. A new one
starts as a working CRM, with companies, contacts and deals, and you change it into what
your business runs on, such as jobs, policies, placements or orders.

A Spool is a config, your services and your own code, put together in one file:

```ts
// src/spool.server.ts
import { defineSpool } from '@swirls/spools'
import { swirls } from '@swirls/spools/agents/swirls'
import { clerk } from '@swirls/spools/auth/clerk/backend'
import { postgres } from '@swirls/spools/database/postgres'

import config from '../spool.config.json' with { type: 'json' }
import extensions from './app/extensions'

export default defineSpool({
  config, // your business: objects, fields, pipelines, sequences
  extensions, // your code: hooks and handlers
  auth: clerk(), // your services
  database: postgres(),
  agents: swirls(),
})
```

## What you get

- **An API for your objects.** Every operation by name at `POST /api/v1/<name>`: lists with
  filters, sorting and totals, records with a timeline, tasks, notes, reports, and CSV import
  and export. The API describes itself at `GET /api/v1` and as OpenAPI.
- **A typed client.** `createClient<SpoolObjects>()` knows every operation and, through the generated
  `src/spool.types.ts`, every field of your objects. A React front end gets the same operations
  as TanStack Query options, and the state of a list, a record form and a relation picker as
  hooks with no markup ([Front ends](front-ends.md)).
- **Search and filters.** An index of records to match as someone types, a full-text search
  of notes, emails, calls and tasks, and a search of files. Every list filters by any field,
  through relations, and by activity.
- **Email.** Sequences that keep their place in your database, one-off email from a
  teammate's own mailbox, and a timeline of the mail and meetings they have with contacts.
- **Marketing.** The tracking tags your website carries and the code for the ones it is
  missing, social posts that a teammate approves before they go out, and ad results.
- **Agents and workflows.** A Swirls assistant that reads and updates records, and
  workflows that run when a record changes or a front end runs an action.
- **Rules and roles the server keeps.** Record rules (unique, locked, append-only, immutable
  and server-only fields) hold for every writer. A role can be denied an object or left to
  read it, and a branch kept to its own records.
- **Your own code.** Hooks, handlers, endpoints, and services.
- **Modules.** Feature sets that plug into a Spool: objects, code, tables of their own
  and settings.

## Where to start

| If you want to                           | Read                                                          |
| ---------------------------------------- | ------------------------------------------------------------- |
| Build one with your agent                | [Build with coding agents](coding-agents.md)                  |
| See one running                          | [Quickstart](quickstart.md)                                   |
| Build a front end on it                  | [Front ends](front-ends.md)                                   |
| Decide whether it suits you              | [When to use Spools](when-to-use.md)                          |
| Describe your business                   | [Configuration](configuration.md)                             |
| Choose sign-in, a database, and the rest | [Adapters](adapters.md)                                       |
| Keep records right, whoever writes them  | [Record rules](configuration.md#record-rules)                 |
| Say what each role may reach             | [Roles](roles.md#access)                                      |
| Add behavior of your own                 | [Extending](extending.md)                                     |
| Package a feature set, or use one        | [Modules](modules.md)                                         |
| Let people who are not teammates in      | [Building your own door](extending.md#building-your-own-door) |
| Put it in production                     | [Deployment](deployment.md)                                   |
| Move to a new version                    | [Upgrading](upgrading.md)                                     |
| Understand how it works                  | [Architecture](architecture.md)                               |

## Where it stands

Spools is in its 0.x releases. It works end to end, and minor versions may include
breaking changes, which the [changelog](../packages/spools/CHANGELOG.md) explains. The
[status table](../README.md#status) says what has been tested and how, and the
[roadmap](../ROADMAP.md) says what is next.
