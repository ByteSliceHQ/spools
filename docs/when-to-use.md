# When to use Spools

Spools is for teams that want software shaped around how their business works, a CRM or
anything else built on records, and who build it with coding agents or TypeScript.

## Choose Spools when

- **You want your agents to build it.** They write the part that is yours, the front end
  included, on sign-in, data, security and email that are already built.
- **Your objects aren't the usual ones.** You track jobs, sites, policies, or placements,
  and you want them to be first-class records with their own pipelines.
- **You want the data in your own database.** Records are ordinary tables in your Postgres,
  which your other software can read.
- **The software has to do something particular.** Winning a deal should open a project, or a new
  contact should be checked against another system. Hooks and handlers are plain TypeScript
  in your repository.
- **You have already chosen your services.** You use a certain sign-in provider, mail
  provider, or cloud, and your software should use them too.
- **The front end is your own design.** A Spool is the records, rules, roles and automations
  behind an HTTP API, with a typed client that knows your fields. Put a back office, a
  mobile app, a tool on any framework or a script in front of it
  ([Front ends](front-ends.md)).
- **You want agents working on records.** The assistant and your Swirls workflows go through
  the same checks, hooks, and timeline as your team.
- **Some records are not for everyone.** A [role](roles.md#access) can be denied an object or
  left to read it, and [record scopes](security.md#record-scopes) keep each branch to its own
  records. The server enforces both.
- **The same feature goes into several Spools.** Write it once as a [module](modules.md): its
  objects, code, tables and settings, listed in each Spool that uses it.
- **You build software for clients.** Each client's Spool is a small repository: a config, a file of
  services, and whatever is theirs alone. The framework updates as a package.

## Choose something else when

- **Nobody on the team works with code or coding agents.** Objects, fields, and services are
  changed in files, and the front end is one you build. A hosted product is a better fit.
- **You want something to look at today.** Spools has no pages. It gives a front end the state of
  a list, a form and a relation picker, and the markup and design are yours to write.
- **You need a marketplace of plugins today.** Spools has extension points, [modules](modules.md)
  and a handful of adapters. It does not have a catalog of third-party apps.
- **You need a telephone dialer, quoting, or billing.** None of these is built in.
- **You need permissions per field or per action.** A role is denied a whole object or reads
  it, and a record scope covers every record of a group. Nothing says who may see one field
  or run one action. With neither set up, everyone on the access list sees and changes
  every record.
- **You need a ready-made portal for customers.** Spools has no sign-in for people
  who are not teammates. You can build endpoints for them from
  [small helpers](extending.md#building-your-own-door), and the checks are yours to write.
  The [HTTP API](front-ends.md) is for teammates and the scripts that act as them: everyone
  who calls it is on the access list.
- **You need a stable API today.** Spools is in its 0.x releases, and minor versions may
  include breaking changes. The names of the [HTTP API](front-ends.md)'s operations and the
  shape of what they take and answer are treated as a public contract, and a change to one
  is called out as breaking.

## What you need to run one

|          |                                                               |
| -------- | ------------------------------------------------------------- |
| Runtime  | [Bun](https://bun.sh) 1.4 or newer, in a container or on a VM |
| Database | Postgres 15 or newer (tested on 17)                           |
| Sign-in  | Clerk, or Better Auth in your own database                    |
| Vault    | A CipherStash workspace, in production                        |
| Optional | A mail provider, a place for files, a Swirls project          |

Spools is written with [Effect](https://effect.website) and imports no web framework. You can
configure a Spool, write hooks and build a front end without knowing Effect. You need it to
write an adapter or to work on the framework.

## Compared with a template

Spools began as a template you copied and merged updates into. The framework is now a package. Your
repository holds your own files and a version number, so you never merge the framework.
