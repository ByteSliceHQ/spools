# Introduction

Spools is an open source backend for custom business apps. Define your records and
access rules, then use the typed HTTP API from any front end. Your data stays in
your Postgres database. An app built with Spools is called a Spool.

## Start here

- **Build it yourself.** The [quickstart](quickstart.md) walks through the local API, a new field and an automation. You need Bun and no service accounts.
- **Build with a coding agent.** [Read the setup prompt](coding-agents.md) and show your agent which records, permissions and actions the app needs.
- **Connect a front end.** Use the [typed client](front-ends.md#the-typed-client) or run the [TanStack Start example](../examples/tanstack-start/README.md).
- **Evaluate Spools.** Check [when to use it](when-to-use.md), the [architecture](architecture.md) and the [security model](security.md).

## How an app fits together

A new project starts with companies, contacts and deals. To track service jobs, add
a job object and a relation to its customer in `spool.config.json`. Run `bun run gen`
to generate database definitions and TypeScript types. Choose services and modules
in `src/spool.server.ts`. Use `src/app/extensions.ts` for behavior such as creating
a follow-up task when a job is completed.

Your UI decides how a dispatcher selects a job. Fetch it by id with `records.get`.
Use [strict filters and conditional updates](search-and-filters.md#strict-reads-and-conditional-writes)
when a decision depends on the result. If another dispatcher saves first,
keep the draft and show the updated job before retrying.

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

## Find a guide

| If you want to                           | Read                                                          |
| ---------------------------------------- | ------------------------------------------------------------- |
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
