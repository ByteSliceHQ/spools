import { expect, test } from 'bun:test'

import { spoolConfigSchema } from '@swirls/spools/config-schema'

import config from '../spool.config.json' with { type: 'json' }
import extensions from '../src/app/extensions'

test('spool.config.json is valid', () => {
  expect(spoolConfigSchema.safeParse(config).error?.issues ?? []).toEqual([])
})

test('every local: target in the config has a handler', () => {
  const targets = [
    ...Object.values(config.objects).flatMap((object) =>
      'actions' in object ? object.actions : [],
    ),
    ...config.automations,
  ].map(({ run }) => run)

  const handlers = Object.keys(extensions.handlers ?? {})

  for (const target of targets.filter((run) => run.startsWith('local:'))) {
    expect(handlers).toContain(target.replace('local:', ''))
  }
})

test("a new contact's email is kept in lower case", async () => {
  expect(
    await extensions.hooks?.beforeCreate?.({
      objectKey: 'contacts',
      values: { name: 'Ada', email: 'Ada@Example.com' },
      actor: null,
    }),
  ).toEqual({ name: 'Ada', email: 'ada@example.com' })
})
