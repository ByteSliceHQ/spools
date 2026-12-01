# @swirls/create-spools

## 0.6.0

No changes in this release.

## 0.5.0

No changes in this release.

## 0.4.0

### Minor Changes

- 7e6211b: A connection on the Integrations page can belong to the team, or to one group of it, instead
  of to the teammate who connected it.

  - **`shared` on an integration provider.** In `integrations` in `src/app/extensions.ts`,
    `shared: 'team'` makes a provider's connections everyone's (one accounting system for the
    company), and `shared: 'group'` with `groups` makes each one a group's, chosen when it is
    connected (one per branch or region). Left out, a connection is its teammate's own, as
    before. `canManage`, a list of email addresses or a function, limits who may connect,
    reconnect and disconnect a shared one; without it anyone on the access list may.
  - **`IntegrationProvider`** is exported from `@swirls/spools/extensions`, for an app that
    builds its providers with a function of its own.
  - **Using one.** `findConnections` takes `shared: 'team'`, `group: '<key>'` and `usableBy`,
    and `getAccessToken(id, { as })` takes the person the call is for. Both refuse someone who
    is not on the access list, their own connections included, and a personal connection to
    anyone but its owner. When the person named is nobody (`as: ctx.actor` or
    `usableBy: ctx.actor` in a handler that ran with no one signed in), `getAccessToken`
    refuses and `findConnections` finds nothing: a missing actor is never taken to mean
    "trusted". Code nobody is behind stays trusted by naming no person at all, exactly as
    before this release: `getAccessToken(id)` and `findConnections` without `usableBy`.
    `findConnections({ userId })` now means that teammate's own connections: it no longer
    returns one they connected for the team.
  - **Which account was connected comes from the provider.** A provider's `account` should ask
    the provider with `get`, which uses the token just issued. The callback's query string
    passes through the browser, so for a shared provider a connection whose `account` did not
    get an answer through `get` is refused. If yours reads `query.get(...)` and you add
    `shared`, have it confirm that value with `get` (docs/integrations.md, "Add a provider").
    Providers that are each person's own are not refused, but should do the same.
  - **One connection for each shared account.** Two people connecting the same account for
    the team at once now make one connection, not two, and a token renewed while its
    connection was being connected again or handed to the team no longer overwrites the new
    one.
  - **A token renewal is finished whoever asked for it.** A renewal started by a request (a
    post being published, an email being sent) used to stop when that request's browser went
    away. Everyone who needed the same connection afterwards waited on a renewal nobody was
    running, until the server restarted, and a provider that retires a refresh token when it
    is used could be left with one the CRM never stored. A renewal now runs to its end, or to
    the provider's time limit, and the next caller gets its answer.
  - **Disconnecting** no longer asks the provider to revoke the token while another connection
    holds the same account at the same OAuth client: at many providers that ended the other
    connection's access too. The stored tokens are deleted either way, and the last connection
    to an account is revoked as before.
  - **The page.** Shared connections are listed for everyone under "Shared with the team":
    the account, the whole team or which group, who connected it and when, and whether it
    needs reconnecting. Reconnect and Disconnect are for the people who may manage it.
  - **After someone leaves.** A shared connection keeps working, and stays listed with their
    name, when whoever connected it is removed from the access list. A connected mailbox still
    stops being read, as before: the built-in Google and Microsoft mailboxes can't be shared.
  - **The OAuth `state`** carries whose the connection will be, and the callback takes it from
    there alone. A shared connection's tokens are sealed for a name that includes its kind and
    group. A connection of one's own is signed and sealed exactly as it was.
  - **Marketing accounts** (LinkedIn, X, Google Ads) are shared connections now. Publishing is
    unchanged, and accounts already connected keep working without being touched. What changes:
    every teammate sees them on the Integrations page, and any teammate can reconnect or
    disconnect one, where only whoever connected it could before. To limit that, set
    `marketing.canManage` in `src/app/extensions.ts` (email addresses or a function, as
    `canManage` on a provider): only those people may then connect and disconnect the
    built-in networks' accounts, and everyone still publishes through them.

  **The tables change.** `integrations` gains `shared`, `group_key` (both default to empty),
  `connected_by_name`, `connected_at` and `owner_key`. Its unique set becomes user, provider,
  account, shared, group, and `owner_key` is unique on its own: it is filled in on a shared
  connection (provider, account, and the team or which group) and empty on a personal one, so
  there is one row per shared account whoever connected it and one per person otherwise.

  - **A Postgres you push to:** `bun run crm:gen`, then `bun run db:push`.
  - **A Postgres you migrate:** `bun run crm:gen`, then
    `bun run db:plan -- --name shared-connections`, commit the migration, and
    `bun run db:migrate`. Plan before you run `db:push` on a local database. If `db:plan`
    stops with `MIGRATION.HASH_NOT_IN_GRAPH` or `MIGRATION.PLAN_ORIGIN_UNKNOWN`, add
    `--from <the last migration's folder name>` (docs/upgrading.md, "When an update changes
    the tables").

  Either way it is the same eight operations: the old unique constraint on user, provider and
  account is dropped, the five columns are added, and the two unique constraints are added.
  Nothing is deleted, so the plan asks for no `--delete` or `--rename`, and a second run
  changes nothing. Both were run on Postgres 17 from a 0.3.0 database holding connected
  mailboxes, one inbox connected by two people, and marketing accounts: every row was kept,
  opened, renewed, and could be connected again and disconnected.

  No row needs rewriting: a row stored before is a personal connection as it stands, and a
  marketing account connected before gets its `owner_key` the next time it is connected. If
  two teammates had each connected the same marketing account, the page lists it twice and
  both rows keep working until then: each renews its own token, and either can be
  disconnected without ending the other. Connecting the account again leaves one connection,
  in the row of whoever connects it if they had one, with the other removed.

  **PGlite data directories upgrade by themselves.** PGlite's schema step now drops an index
  its table no longer declares, as well as adding what is missing. Before, a `.data/pglite`
  made by an earlier version kept the old unique index on user, provider and account, and
  anything the new rules allow but the old index did not failed with a database error:
  reconnecting a team account when you also hold that account as your own, or connecting one
  account for two groups. There is nothing to delete. An index you added to a PGlite table by
  hand is dropped too, since the table does not declare it; tables and columns are never
  dropped.

  No new route files: `?group=` is read by the connect route you already have.

## 0.3.0

### Minor Changes

- 5ecc9f2: Vercel is supported again, and an app's tests get the framework's own helpers.

  - **Vercel.** `vercel()` from `@swirls/spools/vite` packages the app as a Bun function when
    it is built on Vercel and does nothing anywhere else. A new Spool has it in
    `vite.config.ts`, with a `vercel.json`. Add `nitro` to an existing Spool to use it.
  - **No switch on Vercel.** The framework reads Vercel's own `VERCEL` variable, so the timers
    are off and `localBlobs()` is refused there without `SERVERLESS=1`. Other hosts with no
    long-lived process still set `SERVERLESS=1`.
  - **`spools check-client`** reads `.vercel/output/static` as well as `dist/client`, and
    checks a folder you name: `spools check-client build/public`.
  - **`@swirls/spools/testing`** has `run`, `failure`, `db`, `testRuntime`, `withEnv`,
    `runWithEnv`, `installStandIns`, `installLiveServices`, `bodyText` and `createFakeStore`.
  - **`@swirls/spools/guides`** has the guides the CRM offers (`resolveGuides`, `checkGuides`
    and the rest of `crm/guides`).

## 0.2.0

No changes in this release.

## 0.1.0

### Minor Changes

- 356e76b: First release of Spools. `defineSpool` puts a CRM together from a config,
  your own code and the services it runs on: auth (Clerk, Better Auth, a development
  sign-in), database (any Postgres, PGlite, Prisma 8), files (your database with local
  disk or S3, FlashDrive), email (Resend), vault (CipherStash, AES-256-GCM) and agents
  (Swirls). `bun create @swirls/spools` makes a new one.

### Patch Changes

- 356e76b: Fixes from a security and correctness review before the first release.

  - The assistant's replies never load an image, which text it had read could use to send
    CRM data to another server. Every answer now carries headers that keep the CRM out of
    another site's frame.
  - A deployment never accepts one of Clerk's test addresses (`+clerk_test`), which a
    development instance verifies for anybody, and says at start-up when it runs on a
    development instance's keys.
  - Mail sync reads whose mail it is from the address in the From header, never the name
    beside it, and with Gmail only the Sent label says a teammate sent a message.
  - Someone who isn't signed in is never shown the database's own error text.
  - A CSV import reports a bad row and carries on with the rest. It used to stop at the
    first one.
  - Sequence email is not sent without `APP_URL`. It used to go out with an unsubscribe
    link to `localhost`. **To do:** set `APP_URL` to the CRM's public address.
  - `{{field}}` in a sequence email shows a related record by its title, a choice by its
    label and a date as a date.
  - `SERVERLESS` is on only as `1` or `true`. `SERVERLESS=0` used to switch the built-in
    schedules off.
  - Running `spools init` again keeps everyone already on the access list.
  - The lint rules a new Spool ships with follow imports, so a server function or route
    can't skip the session check under another name, and they cover every file in
    `src/routes`, not only `src/routes/api`. **To do in an existing Spool:** in
    `.oxlintrc.json`, change the files of `spools/route-adapters` to `src/routes/**`.
  - `bun run check` in a new Spool no longer needs the Swirls CLI. Run `bun run swirls:check`
    after editing a `.swirls` file.
  - Creating, changing and deleting a record are each one transaction: a record is never
    saved without its line on the timeline, and two changes to one record happen one after
    the other. The store has `transaction` and `lock`. **To do in a database adapter of your
    own:** `sqlBackend` takes a second argument that runs a program as a transaction
    (`callbackTransaction` makes one from a driver's `begin`), and a `Backend` has
    `transaction` and `lock`.
  - An `after` hook runs once the change is kept. If it throws, the change stays and staff
    see "Saved, but a step after it failed".
  - A connected account's tokens are sealed for the row they are stored on and refused
    anywhere else. Tokens stored before this are tied to their row the first time they are
    used. `Vault.seal` and `Vault.open` take the owner, and `open` takes the shape expected.
  - A record made through the tool API (the assistant, a workflow) starts no automations.
  - With Microsoft, only the Sent Items folder says a teammate sent a message, and junk and
    deleted mail are read past.
  - The lint rules that were off for the framework are on, and its type assertions are gone
    but for four at the edge of a driver or a public contract, each with its reason beside it.
  - Browser tests (`bun run test:e2e`), and tests for the Swirls, Clerk and CipherStash
    adapters, the command-line tools and the scaffolder.
