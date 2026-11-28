#!/usr/bin/env bun
/**
 * Seeds the tags the browser tests use (e2e/tags.ts), after scripts/seed.ts has
 * seeded the starter's own records. Run by e2e/serve.ts, in the folder its
 * database is in.
 */
import './spool.server'
import * as records from '@swirls/spools/server/records'
import { disposeRuntime, runServer } from '@swirls/spools/server/runtime'

import { SEEDED_TAGS, topic } from './tags'

// Raw creates, as scripts/seed.ts makes them: no hooks and no automations.
const create = (...args: Parameters<typeof records.createRecord>) =>
  runServer(records.createRecord(...args))

const update = (...args: Parameters<typeof records.updateRecord>) =>
  runServer(records.updateRecord(...args))

async function seeded(objectKey: string, name: string) {
  const [found] = await runServer(records.listRecords({ objectKey, q: name, limit: 1 }))

  if (!found) {
    throw new Error(`scripts/seed.ts made no ${objectKey} named ${name}`)
  }

  return found.id
}

const tag = async (name: string) => (await create('tags', { name }, 'seed')).id

const [vip, partner] = [await tag(SEEDED_TAGS.vip), await tag(SEEDED_TAGS.partner)]
await tag(SEEDED_TAGS.newsletter)

await update('contacts', await seeded('contacts', 'Ada Lovelace'), { tagsIds: [vip, partner] })
await update('contacts', await seeded('contacts', 'Grace Hopper'), { tagsIds: [vip] })
await update('companies', await seeded('companies', 'Initech'), { tagsIds: [partner] })

const topics: string[] = []

for (let n = 1; n <= SEEDED_TAGS.topics; n++) {
  topics.push(await tag(topic(n)))
}

// As many as a read brings back, then the rest a moment later: which were linked first is then certain.
const crowded = await create(
  'contacts',
  { name: SEEDED_TAGS.crowded, tagsIds: topics.slice(0, SEEDED_TAGS.shown) },
  'seed',
)

await Bun.sleep(20)
await update('contacts', crowded.id, { tagsIds: { add: topics.slice(SEEDED_TAGS.shown) } })

console.log(`✓ Seeded ${topics.length + 3} tags, and tags on 3 contacts and 1 company`)

// Closes the database, so the script ends.
await disposeRuntime()
