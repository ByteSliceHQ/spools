# Modules

A module is a feature set that plugs into a Spool: a package, or a folder of your own,
written only with the framework's public APIs. Time tracking, field visits, approvals: each
can be a module that any Spool lists, instead of code one app keeps to itself. The
framework never learns a module's nouns.

A module can bring:

| Part           | What it is                                                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Config         | Objects of its own (with fields, views, actions), fields, actions and uniqueness rules on objects others define, roles, automations |
| Server code    | Hooks, handlers, run-target kinds, integrations, marketing networks, an email transport, a role or scope source                     |
| Private tables | Tables that are not Spool objects: no hooks, no search, not reachable by the assistant                                              |
| Settings       | `modules.<name>` in `spool.config.json`, checked with the module's own schema                                                       |
| Endpoints      | Handlers the app answers at an address of its choosing                                                                              |

The example used on this page is [`examples/modules/approvals`](../examples/modules/approvals):
records of an object the app chooses are sent for approval, and someone approves or rejects
each request.

## Built-in modules

Four feature sets come with the framework as modules. A Spool has each one only when it lists
it, and the four together are what make the starter a CRM:

```ts
import { contactTracking, mailbox, marketing, sequences } from '@swirls/spools/modules'

export default defineSpool({
  config,
  extensions,
  modules: [sequences, mailbox, marketing, contactTracking],
  auth: clerk(),
  database: postgres(),
})
```

| Module            | What it adds                                                                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sequences`       | [Email sequences](campaigns.md): `campaigns` in the config, `"run": "campaign:<key>"`, unsubscribing and the suppression list. Tables `sequence_runs` and `email_suppressions`                        |
| `mailbox`         | [Mail and calendars](mailbox.md) from teammates' accounts on the records they are about, and sending from a teammate's own mailbox. Table `mailbox_sync`                                              |
| `marketing`       | [Marketing](marketing.md): `marketing` in the config, the site's tags, social posts and ad results, and the assistant's marketing tools. Tables `marketing_sites`, `marketing_posts`, `marketing_ads` |
| `contactTracking` | Calls and meetings logged by hand (`activities.log`) and the report of what each teammate did (`reports.activity`, `reports.activityCsv`)                                                             |

A Spool without one of them has none of it. Its tables are never made, the HTTP API answers
404 for its operations and leaves them out of the OpenAPI document, its cron and webhook
addresses are not there, its schedule does not start, and its part of `spool.config.json` is
refused with a message that names the module to add. The rest works as it does with all four:
`email.send` goes out through your email provider when there is no mailbox to send from.

`session.get` answers `features`, the built-in modules this Spool lists, so a front end offers
a page only for what is there.

Adding one to a Spool that is already running adds its tables: run `bun run gen`, then
`bun run db:push` or your migration. Taking one out leaves its tables in the database until
you drop them.

Every record keeps `lastActivityAt`, `lastContactedAt` and `nextTaskDue` with or without these
modules. "Last contacted" counts emails as well as calls and meetings, so it is filled by
`mailbox`, by `email.send` and by `contactTracking` alike.

## Use a module

List it in `src/spool.server.ts`, in the order you want its hooks to run:

```ts
import { approvals } from '@acme/spools-approvals'

export default defineSpool({
  config,
  extensions,
  modules: [approvals],
  auth: clerk(),
  database: postgres(),
})
```

Give it its settings in `spool.config.json`, under its name:

```json
"modules": {
  "approvals": { "object": "deals" }
}
```

Then:

```sh
bun run gen      # the schema now has the module's objects, fields and tables
bunx spools modules  # what each module adds
bun run db:push      # if DATABASE_URL is set
```

`spools modules` lists, for each module, its objects, the fields and uniqueness rules it adds
to others' objects, the objects it keeps from the assistant, its roles, its tables and where
its settings go.

If the module has [endpoints](#endpoints), give each an address under `routes` in
`src/server.ts`:

```ts
import { approvalHandlers } from '@acme/spools-approvals/api'

const spools = headlessServer({
  routes: { '/api/approvals/:id': approvalHandlers },
})
```

## How the parts are put together

`defineSpool` puts the modules and the app together when the server starts, and `spools gen`
does the same, so the schema and the server always agree.

- **Order.** Modules are taken in the order `modules` lists them, then the app. A module's
  objects come after the app's in the config a front end is answered; its automations run
  before the app's.
- **Nothing is defined twice.** Two contributors may not define the same object, field of one
  object, action of one object, role, handler, run-target kind, integration, marketing
  network or table. The Spool refuses to start, and `spools gen` refuses to write, with a
  message that names both:

  ```text
  objects.memos is defined by module "notes" and by module "memos". Only one of them can be used
  ```

  A module may not replace a built-in run-target kind (`swirls`, `campaign`, `local`). The
  email transport, the role source, the scope source, `files.location` and
  `marketing.canManage` are one contributor's each.

- **The app wins only where it says so.** When the app defines what a module defines, the app's
  is used only if `overrides` in `defineSpool` names it. Anything else is refused:

  ```ts
  defineSpool({
    config,
    modules: [approvals],
    overrides: ['objects.approvalRequests', 'handlers.approvalsApprove'],
    ...
  })
  ```

  | Path                                                                | The app's replaces                                                   |
  | ------------------------------------------------------------------- | -------------------------------------------------------------------- |
  | `objects.<key>`                                                     | The module's object: the app's keys over the module's, fields by key |
  | `objects.<key>.fields.<field>`                                      | A field a module adds to the app's object: the module's is left out  |
  | `roles.<key>`                                                       | The module's role                                                    |
  | `handlers.<name>`, `runTargets.<kind>`, `integrations.<id>`         | The module's code of that name                                       |
  | `marketing.posts.<key>`, `marketing.ads.<key>`                      | The module's network                                                 |
  | `email`, `roles`, `scopes`, `files.location`, `marketing.canManage` | The module's                                                         |

  The compiler knows which paths a module's fixed config gives, and refuses one it doesn't. A path
  that names nothing is refused when the Spool is defined, so a typo can't hide a clash. Two
  modules that define the same thing can't be reconciled by the app: one of them has to go.

- **The whole is checked.** The config with every module's part in it is checked against the
  contract, as `spool.config.json` alone was: a module's relation may point at the app's object,
  and the app's role may deny a module's object.
- **Record rules, role access and live updates come along.** A module's objects carry `unique`,
  `lock`, `appendOnly` and `signals`, its fields (its own, and those it adds to others' objects)
  `immutable`, `readonly`, `audit` and `untrusted`, and its roles `access`
  ([Record rules](configuration.md#record-rules), [Roles](roles.md#access)). It may add
  uniqueness rules to an object it doesn't own, over its fields or the object's own, with
  `extend.<object>.unique`: a rule of a name another contributor's rule on that object has is
  refused, naming both (`objects.<object>.unique.<name>`). `assistant: { deny: [...] }` adds
  objects to those the tool API never reaches, beside the app's. `spools rules` checks the
  composed config's rules, and `spools modules` lists what each module adds of them.

## Hooks compose

Every contributor's hooks run, modules in the order listed, then the app's.

- **`beforeCreate`, `beforeUpdate`, `beforeDelete`** run one after the other. Each `before*` value
  hook is handed the values the one before it returned. A hook that throws refuses the change:
  nothing is written or removed, the hooks after it don't run, and staff see its message.
- **`afterCreate`, `afterUpdate`, `afterDelete`** all run, even when one before them throws. The
  change stays either way. If any threw, the first failure is reported as it would be with one
  hook ("Saved, but a step after it failed"), and the config's automations don't run.

The rules for record scopes and for work bound to one record are the same for a module's hooks
as for the app's ([Hooks and record scopes](extending.md#hooks-and-record-scopes)): they run with
the access of whoever caused the change, role access included, and reach further only through
`asSystem`.

## Write a module

A module is server code. The example's files:

```text
approvals/
  settings.ts              defineModuleSettings: modules.approvals in spool.config.json
  tables.ts                moduleTable: its private tables
  approvals.server.ts      defineModule: config, extensions, tables
  api.ts                   endpoint handlers (apiRoute)
```

Name the file that defines the module `*.server.ts`: TanStack Start refuses to let browser
code import a file named so, which keeps it out of the browser bundle of an app built on it
even by mistake. The app imports it only from `src/spool.server.ts`.

### The module

```ts
import { createRecord, moduleTables, updateRecord } from '@swirls/spools/extensions'
import { defineModule } from '@swirls/spools/module'

import { settings } from './settings'
import { Decisions } from './tables'

export const approvals = defineModule({
  name: 'approvals', // camelCase: its settings key and the start of its tables' names
  label: 'Approvals',
  settings,
  tables: [Decisions],
  // A fixed part of the config is `config: { ... }`. This one depends on the settings.
  configure: ({ object }) => ({
    objects: { approvalRequests: { label: 'Approval request' /* fields, views, actions */ } },
    extend: {
      // A field and an action on the object the app chose. Its key must be new there.
      [object]: {
        fields: {
          approval: { type: 'select', options: [{ value: 'pending' }, { value: 'approved' }] },
        },
        actions: [{ id: 'requestApproval', label: 'Request approval', run: 'approval:request' }],
      },
    },
    roles: { approver: { label: 'Approver' } },
    automations: [
      { on: 'approvalRequests.updated', when: { status: ['approved'] }, run: 'approval:settle' },
    ],
  }),
  extensions: {
    handlers: { approvalsApprove: async (ctx) => ({ message: 'Approved' }) },
    runTargets: { approval: { run: async (name, ctx) => ({ message: 'Done' }) } },
    hooks: { beforeCreate: ({ objectKey, values }) => values },
  },
})
```

`extensions` is the same contract as `src/app/extensions.ts` ([Extending](extending.md)), and
the module's code calls the framework through `@swirls/spools/extensions`, as the app's does.
Handler names and run-target kinds are shared by every contributor, so name them after the
module (`approvalsApprove`).

### Settings

```ts
import { z } from 'zod'

import { defineModuleSettings } from '@swirls/spools/module'

export const settings = defineModuleSettings('approvals', z.object({ object: z.string() }))
```

They are checked when the Spool is defined, and `spools gen` puts their JSON Schema under
`modules.approvals` in `spool.config.schema.json`, so an editor checks them too. Server code reads
them with `settings.read()`, typed by the schema. Settings stay on the server: the config
`session.get` answers a front end doesn't have them.

### Private tables

```ts
import { moduleTable, table } from '@swirls/spools/module'

export const Decisions = moduleTable('approvals', {
  model: 'Decision',
  name: 'decisions',
  columns: {
    id: table.id(),
    createdAt: table.createdAt(),
    requestId: table.text(),
    decision: table.text(),
    decidedBy: table.optional(table.text()),
  },
  indexes: [['requestId']],
})
```

It is kept as `approvals_decisions` (model `ApprovalsDecision`): the module's name comes first, so
two modules can't collide, and a clash with any other table is refused. It is described as the
system tables are ([Database](database.md)), goes into the schema with them, and is made by PGlite
as the server starts. It is not a Spool object: no operation of the HTTP API reads it, it has no
hooks or automations, it isn't searched, and the assistant's tools can't reach it.

The module reads and writes it with `moduleTables`, which go through the store, so they work on
every database with no SQL:

```ts
import { moduleTables } from '@swirls/spools/extensions'

await moduleTables.insert(Decisions, {
  requestId,
  decision: 'approved',
  decidedBy: actor?.id ?? null,
})
const decisions = await moduleTables.find(Decisions, {
  where: { requestId },
  order: [{ by: 'createdAt', dir: 'asc' }],
})
```

`find`, `first`, `count`, `insert`, `update` and `remove` take only a module's table, and only
while the Spool uses that module. A private table has no record scope: in a Spool with
[record scopes](security.md#record-scopes) it is shared, as an adapter's tables are. Under a grant
made for one record it is reachable, as a connection's token is: it holds no record.

Record rules, role access and change signals are about records, and a private table holds
none: no `unique` rule, lock or audit of the config reaches it (give it a `unique` of its own,
as a system table has), no role's `access` narrows it, and writing to it touches no change
mark. Its own unique index refuses a row as the database does, not as a `Conflict`.

### Endpoints

What a module shows of its private tables, or does beyond records, it answers from endpoints
of its own. It exports handlers by method, each behind a route adapter from
`@swirls/spools/handlers` (`apiRoute` for signed-in teammates, `cronRoute`, `publicRoute`),
and the app gives them an address:

```ts
// api.ts
import { getRecord, moduleTables } from '@swirls/spools/extensions'
import { apiRoute } from '@swirls/spools/handlers'

import { Decisions } from './tables'

export const approvalHandlers = {
  GET: apiRoute<{ id: string }>('approvals.get', async ({ params }) => {
    const request = await getRecord('approvalRequests', params.id)

    if (!request) {
      return Response.json({ error: 'No such request' }, { status: 404 })
    }

    const decisions = await moduleTables.find(Decisions, {
      where: { requestId: params.id },
      order: [{ by: 'createdAt', dir: 'asc' }],
    })

    return Response.json({ id: request.id, status: request['status'], decisions })
  }),
}
```

The app mounts them under `routes` in `headlessServer`
([Use a module](#use-a-module)), where `:id` in the address is the handler's `params.id`. An
app inside a web framework mounts the same handlers in a route file of its own instead. A
module's address can't take one of the Spool's own, which are looked at first.

The handler reads through `@swirls/spools/extensions`, so role access and record scopes hold
for whoever asks, as they do in the app's own endpoints
([Endpoints of your own](extending.md#endpoints-of-your-own)). A module's objects need no
endpoint: their records are read and written with the operations every object has
(`records.list`, `records.get`, `records.create` and the rest), and its actions run with
`records.runAction`.

## Checks

| What                                    | Where it is refused                                |
| --------------------------------------- | -------------------------------------------------- |
| Two contributors define one thing       | `defineSpool` (server start) and `spools gen`      |
| Settings the module's schema refuses    | `defineSpool` and `spools gen`                     |
| Settings for a module that isn't listed | `defineSpool` and `spools gen`                     |
| Settings for a module that takes none   | `defineSpool` and `spools gen`                     |
| An override that names nothing          | `defineSpool`, and the compiler for a fixed config |
| A table of another module in `tables`   | `defineModule`                                     |

## Durable operations and quotas

Add `operations.durable` to the `modules` array in `defineSpool`. Generate, plan and migrate before enabling handlers. The module adds two private tables for quota windows and attempts. Existing Spools gain no tables unless they opt in.

Use a stable request id for the same export. Here `sendReport` is an application Effect that returns a receipt id.

```ts
import * as operations from '@swirls/spools/server/durable'

const receipt = operations.run({
  actor: user.id,
  operation: 'report.export',
  key: data.requestId,
  timeoutMs: 60000,
  quota: { subject: user.id, resource: 'exports', limit: allowance, windowMs: 86400000 },
  execute: ({ idempotencyKey, correlationId }) =>
    sendReport({ idempotencyKey, correlationId }).pipe(
      Effect.map((id) => ({ value: id, reference: id })),
    ),
})
```

Run `yield* receipt` in a staff handler after authorization. Derive actor and subject on the server. Include any tenant or scope in those identifiers. Keep a stable request key across retries. Only one caller can dispatch for each actor, operation and key. Set exclusive to a stable source id to also reject different keys for that actor and operation while the same source is running or uncertain. Reconciliation or a definitive outcome releases the source. The original request key stays reserved. Recheck access before disclosing a result reference. Use opaque ids, never prompts, credentials or response bodies. Disable transport retries unless the provider honors the supplied key. HTTP idempotency alone can expire and repeat a request.

### Recover after a lost response

The claim and charge commit together. Execution runs outside the transaction. Store a reference only after saving the result. If a crash separates these steps, locate the saved result using correlationId. The provider may have acted before a timeout or interruption. Even a typed failure defaults to uncertain. Supply rejected(error) only for confirmed non-delivery. A duplicate never runs again. Inspect status(identity). Call recover(actor) in bounded batches to mark abandoned work uncertain after timeout plus a minute. Reconcile against provider evidence using reconcile(identity, {state:'succeeded', reference}) or {state:'failed'}. Only submit a fresh key after confirmed failure and a deliberate app decision. A rejection mixed with other failures is uncertain. The persisted attempt id serves as the provider key and correlation id. Spools cannot guarantee exactly-once delivery by a provider.

### Count usage across servers

Use `consumeLimit` for simple fixed counters. For persistent reservations use reserve(quota), release(id, subject) and remaining(quota). Each reservation consumes one unit in an epoch-aligned window. Use the same server policy across instances. Both onFailure and onUncertain default to consume. Set either to release to refund that outcome permanently, including if later evidence changes. Never refund uncertain billable operations when the allowance is a spending cap. Keep attempt rows for as long as callers can resubmit their keys.
