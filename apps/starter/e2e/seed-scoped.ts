#!/usr/bin/env bun
/**
 * Seeds the scoped server of the browser tests (e2e/serve.ts runs it when
 * `E2E_SCOPES=1`): a company, a contact and a deal in each branch, each with a
 * note and a task. Every North record has "Alder" in its name and every South
 * one "Birch", so a leak is a South word on a page a North person was given.
 */
import './spool.server'
import * as records from '@swirls/spools/server/records'
import { disposeRuntime, runServer } from '@swirls/spools/server/runtime'
import { asSystem } from '@swirls/spools/server/scopes'
import * as workspace from '@swirls/spools/server/workspace'

// Nobody is signed in while a seed runs: it is the server's own work, in every branch.
const create = (objectKey: string, values: Parameters<typeof records.createRecord>[1]) =>
  runServer(asSystem(records.createRecord(objectKey, values, 'seed')))

for (const [branch, word, person, town] of [
  ['north', 'Alder', 'Nina', 'Northgate'],
  ['south', 'Birch', 'Sofia', 'Southport'],
] as const) {
  const company = await create('companies', {
    name: `${word} Works`,
    domain: `https://${word.toLowerCase()}.example`,
    industry: 'software',
    branch,
  })

  const contact = await create('contacts', {
    name: `${person} ${word}`,
    email: `${person.toLowerCase()}@${word.toLowerCase()}.example`,
    companyId: company.id,
    status: 'qualified',
    notes: `Met in ${town}`,
    branch,
  })

  await create('deals', {
    title: `${word} order`,
    value: 1000,
    stage: 'proposal',
    companyId: company.id,
    contactId: contact.id,
    branch,
  })

  const on = { objectKey: 'contacts', recordId: contact.id }

  await runServer(asSystem(workspace.createTask({ title: `Ring ${word}`, ...on }, 'seed')))

  await runServer(
    asSystem(
      workspace.createNote(
        { title: `${word} pricing`, body: `${branch}secret terms`, ...on },
        { id: 'seed', name: 'Seed data' },
      ),
    ),
  )
}

console.log('✓ Seeded a company, a contact, a deal, a task and a note in each of two branches')
// Closes the database pool, so the script ends.
await disposeRuntime()
