# Deployment

A Spool is one Bun process with no build step: the HTTP API, the built-in endpoints and the
schedules (sequence emails, mailbox sync, scheduled posts). Any host that runs a Docker image
works (Fly.io, Railway, Render, a VM). Your front end deploys however its framework does.

## 1. Database (Supabase)

1. Create a Supabase project.
2. Copy the **session pooler** connection string (Project Settings → Database). The
   app keeps long-lived connections; the transaction pooler isn't needed.
3. Plan the schema in a trusted development checkout. For a new empty database, start the migration history from empty.

   ```sh
   bun run gen
   bun run db:plan -- --name initial --from @empty
   ```

   Review and commit `migrations/`. Apply it in protected CI using the
   [database release gate](#database-release-gate) before deploying the application.
   For later changes, edit `spool.config.json`, run `bun run gen`, then
   `bun run db:plan -- --name <change>` and repeat the review and release.
   Prisma refuses destructive changes unless you pass explicit
   `--delete` or `--rename` decisions: `--delete Deal.budget` to drop a field,
   `--rename Deal.proposalAmount:Deal.contractAmount` to keep its data under a
   new name.

   `db:plan` starts from the `db` ref (`migrations/app/refs/db.json`), which
   `bun run db:push` moves forward. If you applied the last migration to your
   local database with `db:migrate` instead, the ref is still one migration
   behind. A plan from there would make again every table the later migrations
   made, and branch off them. `db:plan` (`spools plan`) checks the ref against
   the migrations on disk first: when the ref is not where they end it plans
   nothing, and prints the command to run. Plan from the last migration and
   move the ref yourself:

   ```sh
   bun run db:plan -- --name <change> --from <last migration's folder name>
   bun run db:migrate                                    # your local database
   bun --bun x prisma migration ref set db <the new marker hash db:migrate printed>
   ```

   Commit `refs/db.json` with the migration.

## 2. Signing in

This is for `auth: clerk()`. [Signing in](auth.md) covers the other choices.

Create a production instance, add your domain, and copy its keys. Under
Restrictions, limit sign-ups to your team (the Spool also enforces
`access` from `spool.config.json`). Set `APP_URL` to the address of your front end, or name
the front ends in `clerk({ authorizedParties })`. A production server with neither takes
nobody's cookie.

With Better Auth, serve the front end and the API from one origin (`APP_URL`), behind one
proxy if they are two servers, because its cookie and its emailed link are that origin's.

## 3. Environment

Set what your adapters need from [`.env.example`](../apps/starter/.env.example). At minimum
`DATABASE_URL`, your auth provider's keys, your [vault](adapters.md#the-vault)'s variables
(the four `CS_*` for CipherStash, or `VAULT_KEY` for AES), `APP_URL` and `APP_SECRET`. The server logs which optional
features are on at startup, and refuses to start in production without the
required variables.

## 4. Say who may call

`src/server.ts` says which callers the API takes ([Who is asking](front-ends.md#who-is-asking)):

- **Where the front end is.** A front end on the same site as the API needs nothing more:
  the browser sends the session cookie. One on another site sends each person's sign-in
  token, so name its origin in both `tokens.authorizedParties` and `origins`. With neither
  named, no token opens the API and no other site's page may call it.
- **API keys.** They are taken only with `keys: true`, and made on the server with
  `bunx spools keys create`, by someone with the app's folder and its environment
  ([API keys](front-ends.md#api-keys)). They are sealed by the vault, so its variables
  are needed to make one and to take one.
- **`TRUST_PROXY`**, as for [a door of your own](#your-own-door): `src/server.ts` keeps the
  one address that many proxies from the right of `X-Forwarded-For`, which is what rate
  limits count by.

## 5. Run the image

```sh
docker build -t my-app .
docker run -p 3000:3000 --env-file .env.production my-app
```

The [Dockerfile](../apps/starter/Dockerfile) installs the production dependencies and runs
`bun src/server.ts` with `NODE_ENV=production`. Health check: `GET /healthz`.

Fly.io example:

```sh
fly launch --no-deploy
fly secrets import < .env.production
fly deploy
```

Any number of instances can run: what is due is kept in the database, and two of them
never send the same email (see [Campaigns](campaigns.md#operations)).

Without Docker:

```sh
bun install --frozen-lockfile
bun run start
```

`bun run start` runs `src/server.ts` with `NODE_ENV=production`, on `PORT` (3000 unless it
says) and every interface.

## A host with no long-lived process

On a host that puts the server away between requests, set `SERVERLESS=1`. The server then
keeps no timers, and cron jobs call these instead, with `CRON_SECRET` (16 or more
characters) as a bearer token:

| Route                 | What it does                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `/api/cron/sequences` | Sends the sequence emails that are due. See [Campaigns](campaigns.md#operations)          |
| `/api/cron/mail-sync` | Reads teammates' mailboxes. See [Mailbox](mailbox.md#the-schedule)                        |
| `/api/cron/marketing` | Publishes the scheduled posts that are due. See [Marketing](marketing.md#scheduled-posts) |
| `/api/cron/warm`      | Does one small database read, to keep an instance from going cold                         |

`headlessServer` answers all four. Files need [a bucket or FlashDrive](files.md), because
`localBlobs()` needs a disk that lasts.

## Inside a TanStack Start app on Vercel

A Spool that lives in an app on TanStack Start
([In a TanStack Start app](front-ends.md#in-a-tanstack-start-app)) is built and deployed as
that app is. For Vercel, the app's `vite.config.ts` adds `vercel()` from
`@swirls/spools/vite` after `tanstackStart()`, and the app installs `nitro`:

```ts
import { vercel } from '@swirls/spools/vite'

plugins: [tanstackStart(), vercel(), viteReact()]
```

Where `VERCEL` is set, as it is in every Vercel build, it packages the app as a Bun function
in `.vercel/output`. Anywhere else it does nothing. It copies the CipherStash packages into
the function whole, because they are native. Name a native package of your own with
`vercel({ traceDeps: ['my-native*'] })`.

The server knows it is on Vercel without `SERVERLESS=1`, so the timers are off. Mount the
cron handlers the app uses in its own routes (`sequencesHandlers` from
`@swirls/spools/api/sequences`, `mailSyncHandlers` from `@swirls/spools/api/mail-sync`,
`marketingHandlers` from `@swirls/spools/api/marketing`, `warmHandlers` from
`@swirls/spools/api/warm`), set `CRON_SECRET`, which Vercel Cron sends as a bearer token, and
list each path under `crons` in the app's `vercel.json`. A schedule your Vercel plan doesn't
allow fails the deployment.

After the build, `bunx spools check-client` fails if server code reached the browser files
(`dist/client`, or `.vercel/output/static` on Vercel).

## Your own door

An app with endpoints for people who are not teammates
([Building your own door](extending.md#building-your-own-door)) needs, wherever it runs:

- **`TRUST_PROXY`**, so `callerAddress` tells callers apart. On Vercel set `TRUST_PROXY=1`: its
  edge is the one proxy, and it sets `X-Forwarded-For`. Behind one reverse proxy (nginx, Caddy,
  a load balancer) that appends the caller's address to `X-Forwarded-For`, set it to `1`; behind
  a CDN and then a load balancer, `2`. Never set it higher than the proxies you have: a caller
  could then name any address they like. Without it, or with a value that isn't a whole
  number from 1 to 10, `callerAddress` answers `null`: the address can't be known, and your
  endpoint skips its limit by address or refuses.
- **An offline token key.** With `clerk()`, set `CLERK_JWT_KEY` (the instance's PEM public key,
  from the Clerk dashboard's API keys) so `verifyToken` checks tokens without asking Clerk.
  Without it the server fetches the instance's keys itself, at most once a minute for a key id
  it hasn't seen and once an hour otherwise, shared by every request, and refuses a token
  naming a key the instance doesn't have before asking anything.
- **Its front end's origins** in a setting of yours, for `verifyToken`'s `authorizedParties`:
  with none, every token is refused outside development and tests.
- **Limits in front of its routes.** Put a request-rate limit for them in the platform in front
  (Cloudflare, nginx `limit_req`, your host's firewall) as well as your own `hitLimit`, so a flood
  is turned away before it reaches the server at all.

## 6. Swirls

Deploy `swirls/` and set its secrets (see [Swirls](swirls.md)), with
`spool_app::SPOOL_APP_URL` set to your `APP_URL`.

## Checklist

- [ ] `spools db verify` passed against the deployment target after migration and hardening
- [ ] Supabase → Settings → API → Exposed schemas doesn't include `public`
- [ ] `TRUST_PROXY` matches the number of proxies in front of the app
- [ ] With a door of your own: its front end's origins set, and `CLERK_JWT_KEY` with `clerk()`
- [ ] The front end's origin named in `tokens.authorizedParties` and `origins` (or it is on the API's own site), `APP_URL` set to it for Clerk, and `keys: true` only if scripts call with keys
- [ ] `access` in `spool.config.json` lists your domain or emails
- [ ] Sign-ups restricted at your auth provider
- [ ] The vault's keys are this environment's own: its own CipherStash workspace, or its own `VAULT_KEY`
- [ ] `APP_SECRET` and `SWIRLS_APP_TOKEN` are 32+ random characters, unique per environment
- [ ] On a serverless host: `CRON_SECRET` set and cron jobs for `/api/cron/sequences`, `/api/cron/mail-sync` and, if you schedule posts, `/api/cron/marketing`
- [ ] Email domain verified and the delivery webhook (`/api/webhooks/email`) configured
- [ ] Supabase backups enabled

## Database release gate

Run from a trusted checkout with the locked Prisma CLI installed. Keep migration credentials and approval in a protected CI environment. Use one job per database, separate from startup. Promote only after both migrate and verify exit successfully. The legacy db:migrate script has no target or approval checks.

### Production

Set `SPOOLS_DB_ENV=production`, `SPOOLS_MIGRATION_URL` (a direct or session PostgreSQL URL, otherwise `DATABASE_URL`), and separately configure `SPOOLS_DB_TARGET` as `user@host:port/database`. For example, `postgres@db.example.org:5432/orders`. Set them in the job environment before invoking the CLI. `--dir` locates the application's Prisma config and migration files. Omit it at the app root. Use a dedicated database. Remote hosts require verified TLS. Keep credentials out of shell arguments and logs. The CLI passes the target through a private environment variable and pins it inside the Prisma process.

```sh
bun x spools db status --dir apps/server
# Review pending migration code, ops.json, backups and the printed plan digest.
bun x spools db migrate --dir apps/server --approve "$APPROVED_PLAN"
bun x spools db verify --dir apps/server
```

Status and migrate --dry-run use Prisma db migrate --show. They read the marker and check for a route to the current contract. A missing path stops deployment. They cannot simulate data conversions or detect every manual SQL change. Review the actual committed migration code, including custom SQL. The digest binds the target and each pending migration's metadata, operations and entry file. Review imports separately and run the approved commit from an immutable checkout. Never automatically feed status output into production approval.

### Isolated Supabase previews

For Vercel previews put the following before the application build, only in preview jobs. Other CI hosts set SPOOLS_DB_ENV=preview. Provide SPOOLS_PRODUCTION_REF and the expected isolated SPOOLS_PREVIEW_REF from trusted provisioning metadata independently of the URLs. Never give previews production credentials. All supplied `SPOOLS_MIGRATION_URL`, `DATABASE_URL`, `POSTGRES_URL` and `POSTGRES_URL_NON_POOLING` values must identify that same Supabase branch. Use a standard postgres account, postgres database and session port 5432. The pooler takes precedence over IPv6 direct hosts. Missing or conflicting values stop promotion. Configure the trusted CA when necessary.

```sh
bun x spools db migrate --preview --dir apps/server &&
bun x spools db verify --preview --dir apps/server
```

Only additive preview plans run unattended. Other operation classes need the reviewed digest. The CLI retries connection readiness up to six times and takes a transaction advisory lock shared by cooperating deploy jobs. Prisma applies the graph once from the database marker. No migration command is automatically retried. After interruption, ensure the old worker has stopped, inspect status and the database, and reconcile any partially applied changes with your backup and reviewed repair plan before resuming. Reapprove the remaining plan, even an empty one, to rerun hardening. Verification checks pending migrations, RLS and API roles' table and column privileges. `--dry-run` is only for `migrate`. Run `verify` separately even when the plan is empty.
