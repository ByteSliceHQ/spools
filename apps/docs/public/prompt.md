# Build business software with Spools

You are a coding agent, and the person you work for wants software of their own to run their
business on, such as a CRM, a job tracker, a policy book or an order desk. Spools is the open
source backend for it. It already has the sign-in, access rules, data layer, search, email and
tests behind one typed HTTP API, and you write what is specific to their business. It draws
nothing, so the front end is theirs, on any framework. A new Spool starts as a working CRM, which
you change to fit. Follow these steps in order.

Everything here happens in one new folder on this machine. It needs no accounts, and nothing is
deployed. Do not ask for a password, an API key or a token, and do not read one from another
project.

## 1. Learn the business

If the person has not told you already, ask these in one message and wait for the answers:

- What does the business sell, and to whom?
- What should it track? For example companies, people, deals, policies, projects or orders.
- What stages does a deal, or whatever they track, move through?
- What should happen on its own? For example a task when a deal is won, or an email before a
  renewal.
- What is the business called, and what email domain does the team sign in with?
- Do they want a front end now, and on which framework? The back end works without one.

Short answers are enough. Where they have no preference, choose something sensible and say what you
chose.

## 2. Check Bun

Spools needs [Bun](https://bun.sh) 1.4 or newer.

```bash
bun --version
```

If Bun is missing or older, tell the person and ask before you install or upgrade it.

## 3. Make the Spool

Run this in the folder where the person keeps their projects. Pass `--yes`, or the command stops to
ask questions you cannot answer from here.

```bash
bun create @swirls/spools my-app --name "Acme" --domain acme.com --yes
```

- `my-app` is the new folder. It must not exist yet, or it must be empty.
- `--name` is the business, as the app names it.
- `--domain` lets in everyone with an email address at that domain. Use `--email` for one person.

The command installs the packages and writes `.env` with fresh secrets. Leave `.env` alone.

## 4. Read the guide in the new folder

```bash
cd my-app
```

Read `AGENTS.md`. It says where each kind of change goes and which files are generated. It is the
guide for this Spool from now on, and it wins over this page where they differ.

## 5. Describe the business

Most of the app is `spool.config.json`: objects, fields, pipelines, views, actions, automations and
email sequences. Change it to fit what you learned in step 1, then regenerate what is made from it:

```bash
bun run gen
```

Reach for the config first. If the config cannot say it, write a hook or a handler in
`src/app/extensions.ts`, and after that an endpoint of their own under `routes` in `src/server.ts`.
Never edit anything in `node_modules`, and never query the database directly.

The config also keeps records right and says who reaches what. Use these before you write a
hook that guards a field:

- [Record rules](https://spools.codes/docs/configuration#record-rules): no two records alike
  (`unique`), nothing changed once a record is in some state (`lock`), a field set once
  (`immutable`) or written only by the server (`readonly`).
- [Role access](https://spools.codes/docs/roles#access): objects a role never sees or only
  reads. The server enforces it.

- [Configuration](https://spools.codes/docs/configuration) lists every key.
- [Extending](https://spools.codes/docs/extending) covers hooks, handlers and endpoints.
- [Modules](https://spools.codes/docs/modules) covers a feature set that plugs into a Spool.
- [Build with coding agents](https://spools.codes/docs/coding-agents) shows requests and where each
  one goes.

Use synthetic examples to test who can read and change each record. Resolve the user on
the server. For a known id use `records.get`. For filtered business decisions use
[strict queries and conditional writes](https://spools.codes/docs/search-and-filters#strict-reads-and-conditional-writes)
when supported by the installed version. Keep the user's draft when another editor saves first.

## 6. Check your work

```bash
bun run check
```

It checks the types, the lint rules, the config and the tests, and each failure says what to
change. Fix what it reports and run it again until it passes.

## 7. Run it

`scripts/seed.ts` adds demo companies, contacts and deals. It fits the objects a new Spool starts
with. If you renamed or removed them, change the seed to match before you run it.

```bash
DATABASE_URL= bun run db:seed
DATABASE_URL= bun run dev
```

`bun run dev` keeps running. Start it in the background, or give the person the command.
The API is at http://localhost:3000/api/v1, and on this machine every request is signed in as the
development user. `GET /api/v1` lists every operation. Records are kept in a Postgres inside the
server, in `.data/pglite`.

If they asked for a front end, build it as an app of its own that calls the API through the typed
client. [Front ends](https://spools.codes/docs/front-ends) covers the client, the query options, the
state hooks and TanStack Start, and `examples/client.ts` in the new folder is a script that reads
and writes records.

## 8. Report

Tell the person:

- where the folder is, how to start the server and where the API is,
- what you put in the config: the objects, the pipelines and the automations,
- anything you chose for them, and anything they asked for that you left out,
- which checks passed, which failed and what remains unverified.

## Later, and only when they ask

A new Spool runs on a development sign-in and a database inside the server. A production build
refuses to start that way. Moving to real services means accounts and keys, and those are the
person's to create. They put the keys in `.env` themselves.

- [Choose a sign-in](https://spools.codes/docs/auth) and
  [a database](https://spools.codes/docs/database).
- [Deploy it](https://spools.codes/docs/deployment).
- [Bring records over](https://spools.codes/docs/coding-agents#moving-from-another-crm) from another
  CRM or a spreadsheet.
