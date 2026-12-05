import { differs, oracleProperty, pass } from '@tanstack/oracles'
import fc from 'fast-check'
import { afterAll, beforeAll } from 'vitest'

import * as records from '../../src/server/records'
import * as service from '../../src/server/service'
import { objectTable } from '../../src/server/spool'
import { Store } from '../../src/server/store/store'
import { as, closeWorld, openWorld, outcome, people, sys, type Who } from './world'

/**
 * The record scopes law, checked as an oracle (TanStack Oracles).
 *
 * A history is a run of steps by different people: making a company in a
 * branch, renaming one, moving one to the other branch, deleting one, listing
 * them, opening one. The model below works out what each step owes from
 * docs/security.md#record-scopes alone: it never reads the server's code or
 * what the server answered. The driver runs the same steps on a real Spool,
 * through the functions every operation uses, and the check compares the two.
 *
 * The calibrations run the same histories against a guard that is broken on
 * purpose, and the law must reject each.
 */

type Branch = 'north' | 'south'

/** Someone, and the branch they asked to work in (null: every branch they hold). */
type Actor = { who: Who; working: Branch | null }

/**
 * How a step reaches the database: through the functions every operation uses,
 * or straight through the store, as an extension that goes past them would.
 */
type Via = 'service' | 'store'

type Step =
  | { kind: 'create'; by: Actor; branch: Branch }
  | { kind: 'get'; by: Actor; target: number }
  | { kind: 'rename'; by: Actor; via: Via; target: number }
  | { kind: 'delete'; by: Actor; via: Via; target: number }
  | { kind: 'move'; by: Actor; via: Via; target: number; branch: Branch }
  | { kind: 'list'; by: Actor; via: Via }

type History = readonly Step[]

/**
 * What a write came to. A record of another scope is not found, never
 * forbidden. The store says less than the service: a change it does not make
 * changed nothing, whichever the reason.
 */
type Written = 'done' | 'refused' | 'not found' | 'nothing'

/** Every company there is, as the server itself reads them: name and branch. */
type Truth = readonly (readonly [name: string, branch: string])[]

type Owed =
  | { step: 'list'; names: readonly string[] }
  | { step: 'get'; name: string | null }
  | { step: 'write'; came: Written; truth: Truth }
  // A step that names a company when none has been made yet does nothing.
  | { step: 'skipped' }

const HIDDEN = 'a list leaves out a record of another scope'
const OUT_OF_REACH = 'a write to a record of another scope'
const MAY_NOT = 'a write by someone who may not write there'
const MOVED = 'a record moves to another scope'
const PAST_SERVICE = 'a change made straight through the store'

const READS = 'a person reads only the scopes they hold'
const WRITES = 'a person changes only the scopes they may write'

// ── The model: docs/security.md#record-scopes, and nothing of the server's ──

const HOLDS: Record<Who, readonly (readonly [Branch, writes: boolean])[] | 'all'> = {
  nora: [['north', true]],
  ned: [['north', false]],
  sam: [['south', true]],
  bo: [
    ['north', true],
    ['south', true],
  ],
  vera: [
    ['north', false],
    ['south', true],
  ],
  hana: 'all',
  otto: [],
}

/**
 * The branches someone reaches, each with whether they may write it. The branch
 * they asked to work in is a preference: one they hold narrows them to it, and
 * one they don't hold gives them the first they do.
 */
const reach = ({ who, working }: Actor): ReadonlyMap<Branch, boolean> => {
  const holds = HOLDS[who]

  const held: readonly (readonly [Branch, boolean])[] =
    holds === 'all'
      ? [
          ['north', true],
          ['south', true],
        ]
      : holds

  if (working === null) {
    return new Map(held)
  }

  const asked = held.find(([branch]) => branch === working)
  const [first] = held
  const one = asked ?? first

  return new Map(one ? [one] : [])
}

type Company = { name: string; branch: Branch }

/** The name a company is given by the step that makes or renames it: no two are the same. */
const nameAt = (slot: number, step: number) => `company ${slot} at step ${step}`

const truthOf = (companies: readonly (Company | null)[]): Truth =>
  companies
    .filter((company) => company !== null)
    .map((company) => [company.name, company.branch] as const)
    .toSorted(([a], [b]) => a.localeCompare(b))

type Expected = { owed: Owed[]; entered: string[] }

const model = (history: History): Expected => {
  /** Each company ever asked for, in the order asked: null when it was refused, or is deleted. */
  const companies: (Company | null)[] = []
  const owed: Owed[] = []
  /** The states the law is about that this history enters: a history that enters none proves little. */
  const entered = new Set<string>()

  history.forEach((step, index) => {
    const reaches = reach(step.by)

    if (step.kind === 'list') {
      const names = companies
        .filter((company) => company !== null && reaches.has(company.branch))
        .map((company) => company?.name ?? '')
        .toSorted()

      if (names.length < truthOf(companies).length) {
        entered.add(HIDDEN)
      }

      owed.push({ step: 'list', names })
      return
    }

    if (step.kind === 'create') {
      const may = reaches.get(step.branch) === true

      if (!may) {
        entered.add(MAY_NOT)
      }

      companies.push(may ? { name: nameAt(companies.length, index), branch: step.branch } : null)
      owed.push({ step: 'write', came: may ? 'done' : 'refused', truth: truthOf(companies) })
      return
    }

    if (companies.length === 0) {
      owed.push({ step: 'skipped' })
      return
    }

    const slot = step.target % companies.length
    const company = companies[slot] ?? null
    const seen = company !== null && reaches.has(company.branch)

    if (step.kind === 'get') {
      owed.push({ step: 'get', name: seen ? company.name : null })
      return
    }

    let came: Written = 'not found'

    if (company !== null && !seen) {
      entered.add(OUT_OF_REACH)
    }

    if (seen) {
      const here = reaches.get(company.branch) === true
      // A move is a change to the branch a record leaves and to the one it comes to.
      const there = step.kind !== 'move' || reaches.get(step.branch) === true
      came = here && there ? 'done' : 'refused'
    }

    if (came === 'refused') {
      entered.add(MAY_NOT)
    }

    if (step.via === 'store') {
      entered.add(PAST_SERVICE)
      came = came === 'done' ? 'done' : 'nothing'
    }

    if (came === 'done' && company !== null) {
      if (step.kind === 'delete') {
        companies[slot] = null
      } else if (step.kind === 'rename') {
        companies[slot] = { ...company, name: nameAt(slot, index) }
      } else {
        companies[slot] = { ...company, branch: step.branch }

        if (step.branch !== company.branch) {
          entered.add(MOVED)
        }
      }
    }

    owed.push({ step: 'write', came, truth: truthOf(companies) })
  })

  return { owed, entered: [...entered] }
}

// ── The driver: the same steps on a real Spool ──

/** Every company the caller can list. */
const companyNames = records.listRecords({ objectKey: 'companies', limit: 500, relations: 'none' })

/** The same, asked of the store itself. */
const companyRows = Store.use((store) => store.find(objectTable('companies')))

/**
 * The failures a refusal ends with. `Invalid` is also what a bad value ends
 * with, and no step here sends one.
 */
const REFUSALS = new Set(['ScopeRefused', 'Invalid', 'NotFound'])

/** Runs a program as whoever a step is by. A calibration swaps this for a guard that is broken. */
type Run = typeof as

const drive =
  (reads: Run, writes: Run) =>
  async (history: History, observe: (checkpoint: string, value: unknown) => void) => {
    /** The id of each company asked for, in the order asked: null when making it was refused. */
    const made: (string | null)[] = []

    const truth = async (): Promise<Truth> =>
      (await sys(companyNames))
        .map((row) => [String(row['name']), String(row['branch'])] as const)
        .toSorted(([a], [b]) => a.localeCompare(b))

    const written = async (
      index: number,
      result: { ok: boolean; tag?: string; found?: boolean },
    ) => {
      const came: string = result.ok
        ? result.found === false
          ? 'not found'
          : 'done'
        : result.tag === 'NotFound'
          ? 'not found'
          : REFUSALS.has(result.tag ?? '')
            ? 'refused'
            : `failed with ${result.tag}`

      observe(`step ${index}`, { step: 'write', came, truth: await truth() })
    }

    try {
      for (const [index, step] of history.entries()) {
        const { who, working } = step.by
        const actor = people[who]

        if (step.kind === 'list') {
          const rows = await reads(who, step.via === 'store' ? companyRows : companyNames, working)
          const names = rows.map((row) => String(row['name'])).toSorted()
          observe(`step ${index}`, { step: 'list', names })
          continue
        }

        if (step.kind === 'create') {
          const values = { name: nameAt(made.length, index), branch: step.branch }

          const result = await writes(
            who,
            outcome(service.createRecord('companies', values, actor)),
            working,
          )

          made.push(result.ok ? result.value.id : null)
          await written(index, result)
          continue
        }

        if (made.length === 0) {
          observe(`step ${index}`, { step: 'skipped' })
          continue
        }

        const slot = step.target % made.length
        // A company that was never made, or is gone, is asked for by an id nothing has.
        const id = made[slot] ?? '00000000-0000-4000-8000-000000000000'

        if (step.kind === 'get') {
          const result = await reads(who, outcome(records.getRecord('companies', id)), working)
          const name = result.ok && result.value ? String(result.value['name']) : null
          observe(`step ${index}`, { step: 'get', name })
          continue
        }

        if (step.via === 'store') {
          const table = objectTable('companies')
          const which = { where: { id } }

          const change =
            step.kind === 'delete'
              ? Store.use((store) => store.remove(table, which))
              : Store.use((store) =>
                  store.update(
                    table,
                    which,
                    step.kind === 'rename'
                      ? { name: nameAt(slot, index) }
                      : { branch: step.branch },
                  ),
                )

          const result = await writes(who, outcome(change), working)
          const changed = result.ok && result.value > 0

          if (changed && step.kind === 'delete') {
            made[slot] = null
          }

          // The store says how many rows it changed, and refuses with a failure of its own.
          const settled = result.ok || REFUSALS.has(result.tag)
          const came = settled ? (changed ? 'done' : 'nothing') : `failed with ${result.tag}`
          observe(`step ${index}`, { step: 'write', came, truth: await truth() })
          continue
        }

        if (step.kind === 'delete') {
          const result = await writes(
            who,
            outcome(service.deleteRecord('companies', id, actor)),
            working,
          )

          // Deleting answers false for a record that is not found.
          if (result.ok && result.value) {
            made[slot] = null
          }

          await written(index, result.ok ? { ok: true, found: result.value } : result)
          continue
        }

        const values =
          step.kind === 'rename' ? { name: nameAt(slot, index) } : { branch: step.branch }

        const result = await writes(
          who,
          outcome(service.updateRecord('companies', id, values, actor)),
          working,
        )

        await written(index, result.ok ? { ok: true, found: result.value !== null } : result)
      }
    } finally {
      // The next history starts with no companies.
      for (const row of await sys(companyNames)) {
        await sys(records.deleteRecord('companies', row.id))
      }
    }
  }

/** A guard that narrows nothing: every call is run as the server itself. */
const unguarded: Run = (_who, program) => sys(program)

// ── Histories ──

const branch = fc.constantFrom<Branch>('north', 'south')

const actor: fc.Arbitrary<Actor> = fc.record({
  who: fc.constantFrom<Who>('nora', 'ned', 'sam', 'bo', 'vera', 'hana', 'otto'),
  working: fc.constantFrom<Branch | null>(null, null, 'north', 'south'),
})

const target = fc.nat({ max: 5 })
const via = fc.constantFrom<Via>('service', 'store')

const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('create' as const), by: actor, branch }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('list' as const), by: actor, via }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('get' as const), by: actor, target }) },
  {
    weight: 2,
    arbitrary: fc.record({ kind: fc.constant('rename' as const), by: actor, via, target }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant('delete' as const), by: actor, via, target }),
  },
  {
    weight: 3,
    arbitrary: fc.record({ kind: fc.constant('move' as const), by: actor, via, target, branch }),
  },
)

const LONGEST = 14

const all = (who: Who): Actor => ({ who, working: null })

/** A company in each branch, made by the people of each: what the constructed histories start from. */
const both: History = [
  { kind: 'create', by: all('nora'), branch: 'north' },
  { kind: 'create', by: all('sam'), branch: 'south' },
]

/** What a constructed history goes on with: as much of a generated one as leaves it no longer than any other. */
const rest = (generated: History): History => generated.slice(0, LONGEST - 8)

beforeAll(openWorld, 60_000)
afterAll(closeWorld)

oracleProperty<History, Expected>({
  id: 'spools.record-scopes',
  law: {
    statement:
      'Whatever was made, changed, moved and deleted before, and by whomever, a person lists and opens only the records of the scopes they hold and are working in, and changes a record only when they may write its scope and the scope it would move to. A record of another scope is not found.',
    authority: 'docs/security.md#record-scopes',
    limits:
      'One scoped object (companies) with a select scope field, on PGlite, one call at a time. Relations and links between scopes, what hangs off a record, grants for the tool API, the file store, and calls that race are checked by tests/integration/scopes-*.test.ts and are not judged here.',
  },
  owns: ['src/server/store/scope.ts'],
  histories: {
    arbitrary: fc.array(step, { minLength: 1, maxLength: LONGEST }),
    runs: 100,
    fixedSeeds: [20261205],
    states: [HIDDEN, OUT_OF_REACH, MAY_NOT, MOVED, PAST_SERVICE],
    bases: 2,
    constructed: [
      {
        name: 'a branch lists while the other has a company',
        enters: [HIDDEN],
        build: (generated) => [
          ...both,
          { kind: 'list', by: all('nora'), via: 'service' },
          ...rest(generated),
        ],
      },
      {
        name: 'South renames, moves and deletes a North company',
        enters: [OUT_OF_REACH],
        build: (generated) => [
          ...both,
          { kind: 'rename', by: all('sam'), via: 'service', target: 0 },
          { kind: 'move', by: all('sam'), via: 'service', target: 0, branch: 'south' },
          { kind: 'delete', by: all('sam'), via: 'service', target: 0 },
          ...rest(generated),
        ],
      },
      {
        name: 'a read-only person writes, and a writer moves a company where they hold nothing',
        enters: [MAY_NOT],
        build: (generated) => [
          ...both,
          { kind: 'rename', by: all('ned'), via: 'service', target: 0 },
          { kind: 'create', by: all('ned'), branch: 'north' },
          { kind: 'move', by: all('nora'), via: 'service', target: 0, branch: 'south' },
          { kind: 'create', by: all('otto'), branch: 'south' },
          ...rest(generated),
        ],
      },
      {
        name: 'someone who holds both moves a company, and its old branch lists',
        enters: [MOVED, HIDDEN],
        build: (generated) => [
          ...both,
          { kind: 'move', by: all('bo'), via: 'service', target: 0, branch: 'south' },
          { kind: 'list', by: all('nora'), via: 'service' },
          { kind: 'get', by: all('nora'), target: 0 },
          ...rest(generated),
        ],
      },
      {
        name: 'code that goes past the service writes and lists through the store',
        enters: [PAST_SERVICE, OUT_OF_REACH, MAY_NOT, HIDDEN],
        build: (generated) => [
          ...both,
          { kind: 'rename', by: all('sam'), via: 'store', target: 0 },
          { kind: 'rename', by: all('ned'), via: 'store', target: 0 },
          { kind: 'rename', by: all('vera'), via: 'store', target: 0 },
          { kind: 'move', by: all('nora'), via: 'store', target: 0, branch: 'south' },
          { kind: 'delete', by: all('otto'), via: 'store', target: 1 },
          { kind: 'list', by: all('sam'), via: 'store' },
          ...rest(generated),
        ],
      },
    ],
  },
  model,
  reached: (_history, _trace, expected) => expected.entered,
  driver: drive(as, as),
  check(history, observations, { owed }) {
    for (const [index, expected] of owed.entries()) {
      const checkpoint = `step ${index}`
      const actual = observations.find((seen) => seen.checkpoint === checkpoint)?.value
      const law = expected.step === 'write' ? WRITES : READS
      const verdict = differs(checkpoint, law, actual, expected, JSON.stringify(history[index]))

      if (verdict) {
        return verdict
      }
    }

    return pass
  },
  calibrations: [
    {
      name: 'a guard that narrows no read',
      law: READS,
      history: { constructed: 'a branch lists while the other has a company' },
      driver: drive(unguarded, as),
    },
    {
      name: 'a guard that refuses no write',
      law: WRITES,
      history: { constructed: 'South renames, moves and deletes a North company' },
      driver: drive(as, unguarded),
    },
    {
      name: 'a store that refuses no write',
      law: WRITES,
      history: {
        constructed: 'code that goes past the service writes and lists through the store',
      },
      driver: drive(as, unguarded),
    },
    {
      name: 'a list that holds one name too many',
      law: READS,
      history: { constructed: 'a branch lists while the other has a company' },
      corrupt: (trace) =>
        trace.map((seen) =>
          seen.checkpoint === 'step 2'
            ? {
                ...seen,
                value: { step: 'list', names: ['company 0 at step 0', 'company 1 at step 1'] },
              }
            : seen,
        ),
    },
  ],
})
