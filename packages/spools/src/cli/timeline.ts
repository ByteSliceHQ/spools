#!/usr/bin/env bun
/**
 * spools timeline redact: rewrite the lines already on records' timelines that
 * name records someone who reads the timeline is now kept from, as a line
 * written today would say it ("changed Client to Ada Ltd" becomes "updated
 * Client"). New lines are written that way already (src/server/service.ts);
 * run this after adding a role's `deny`, `access.default`, `assistant.deny` or
 * record scopes to a Spool whose timelines were written before. Safe to run
 * again. See docs/roles.md#access.
 */
import { disposeRuntime, runServer } from '../server/runtime/app'
import { asSystem } from '../server/scopes'
import { redactHiddenTitles } from '../server/service'

if (process.argv[2] !== 'redact') {
  console.error('Usage: spools timeline redact')
  process.exit(1)
}

// The app's Spool: its config and its database.
await import(`${process.cwd()}/src/spool.server.ts`)

// Every record's timeline, in every scope: this is the system's own work.
const changed = await runServer(asSystem(redactHiddenTitles()))
await disposeRuntime()
console.log(`✓ ${changed} timeline line(s) rewritten.`)
process.exit(0)
