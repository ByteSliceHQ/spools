# Build with coding agents

Open your Spool in Claude Code, Cursor, Codex or another coding agent and say what you need. This
page covers what the agent edits and what checks its work.

## Start

Paste this into your agent. It asks about your business, creates a local project and adapts the starter to your business:

```text
Read https://md.spools.codes/prompt.md and follow it to build my business software with Spools
```

[The page it reads](https://md.spools.codes/prompt.md) is plain text, so you can see what your agent
is told before you paste.

Or make the Spool yourself:

```bash
bun create @swirls/spools my-app
cd my-app
bun run db:seed
bun run dev
```

That is the backend, with its API on http://localhost:3000/api/v1. The front end is the
agent's to write, in the design you ask for ([Front ends](front-ends.md)).

Then open the folder in your agent and ask:

> Build our CRM. We sell commercial insurance, and we track companies, the people at them, policies
> with a renewal date, and claims. Policies move from quoted to bound to renewed or lost. Email the
> account manager 60 days before a policy renews.

Every new Spool has an `AGENTS.md` that tells the agent where each kind of change goes, and a
`CLAUDE.md` that points to it.

## What an agent edits

Most changes are a few lines in one of these places.

| The request                                   | Where it goes                                                                                                                 |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Track something, or move it along             | `spool.config.json`: objects, fields, pipelines, views                                                                        |
| Never two of these, never changed once sent   | [Record rules](configuration.md#record-rules) in `spool.config.json`: `unique`, `lock`, `appendOnly`, `immutable`, `readonly` |
| This role must not see that, or only read it  | `access` on a [role](roles.md#access) in `spool.config.json`                                                                  |
| Email people on a schedule                    | `campaigns` in `spool.config.json`                                                                                            |
| When something happens, do something          | `automations` in the config, or a hook in `src/app/extensions.ts`                                                             |
| Show it, in a design of your own              | A front end on the [HTTP API](front-ends.md) and its typed client, with `src/spool.types.ts` for your fields                  |
| A script or a service that calls the Spool    | The same API, with an [API key](front-ends.md#api-keys) from `bunx spools keys create`                                        |
| An endpoint nobody else needs                 | `routes` in `src/server.ts`, behind `apiRoute`, `cronRoute` or `publicRoute` from `@swirls/spools/handlers`                   |
| An endpoint for people who are not teammates  | `routes` in `src/server.ts` behind `publicRoute`, built as [your own door](extending.md#building-your-own-door)               |
| A feature set to use in more than one Spool   | A [module](modules.md), listed in `src/spool.server.ts`                                                                       |
| Use a different sign-in, database, or service | `src/spool.server.ts`                                                                                                         |

The order to reach for them is config first, then a hook or handler, then an endpoint, then an
adapter. A view in the config is a named filter and sort. How anything looks is the front
end's, so the config says nothing about columns, boards or pages.

The framework is a package, so your agent never edits it and you never merge it.

## Review the behavior

Give the agent concrete examples to test. For a job tracker, ask it to demonstrate that
a dispatcher cannot read another branch's job, an invalid filter fails, and two editors
cannot silently overwrite one another. Use synthetic data. Fetch a known record by id and
use [strict filters](search-and-filters.md#strict-reads-and-conditional-writes) for lookups
that drive decisions. Keep business permissions in the server. Treat the browser's user
id, role and price as untrusted input.

## What checks the agent's work

Ask the agent to run `bun run check` before it is done. Each of these stops with a message that says
what to change.

- **The config.** Every key it knows is checked against a schema: a view sorted by a field that
  doesn't exist, a filter on something that can't be filtered, an action that runs nothing. A key
  the schema doesn't know is ignored, so a misspelt one does nothing.
  `spool.config.schema.json` gives the agent the same checks as it types.
- **Who is asking.** Every operation of the API is answered only after the server knows the
  caller is a teammate on the access list. An endpoint of your own goes behind `apiRoute`,
  `cronRoute` or `publicRoute`, which checks who is asking before your code runs.
- **The rules.** A write that breaks a record rule is refused by the server whoever wrote the
  code, and a front end never decides who may see what. Code reaches past a role's access or a
  record scope only by saying so with `asSystem`, which is one word to look for in a review.
  `bun run db:rules` lists records that already break a `unique` rule before the database is
  given it.
- **The modules.** Two parts that define the same object, field or handler are refused when
  the server starts and by `bun run gen`, naming both.
- **Types.** Records and hooks are typed from the config. `src/spool.types.ts` is generated from
  it, so a front end stops compiling when a field it uses is renamed.
- **The browser bundle.** `bunx spools check-client` fails if server code reached a front end's
  browser bundle. Run it after the front end's build.
- **The keys.** A production server refuses to start without the keys for its sign-in and database,
  or with the development sign-in on.

Spools comes with one access check for every request, role access and record rules kept in the
data layer, row-level security on every table, tokens sealed before they are stored, and a time
limit on every read from an outside service. Read
[Architecture](architecture.md) and [Security](security.md) for how.

## What to ask for

- "Add a renewals pipeline, and a view of what is due this quarter."
- "Build the front end in Next.js: a board of policies by status, and a page for each company."
- "When a deal is won, create a project from it and give its owner a task to send the welcome pack."
- "Email new leads on day 0, day 3, and day 10. Stop when they become a customer."
- "Import this CSV of our contacts. Keep the owner and the last contacted date."
- "Add an endpoint that answers with stock levels from our warehouse API next to the open orders."
- "Use Better Auth instead of Clerk, and keep files in our S3 bucket."
- "Designers can read jobs but not change them, and never see the ledger."
- "One open visit per person per job, and nothing changes on a closeout once it is submitted."

## Moving from another CRM

Export your companies, contacts, and deals as CSV from HubSpot, Salesforce, a spreadsheet, or
wherever they are now. Describe the fields you use in `spool.config.json`, then ask your agent
for a script that sends each file's rows to `records.import`, each row keyed by field key, after
`records.matchTitles` has turned the names of related records into their ids. An import is limited
to 1,000 rows and does not fire automations, so split large files, or have the script call
`records.create` for each row.
