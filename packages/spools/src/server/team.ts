import { Effect } from 'effect'

import { actor } from './access'
import { resolveTeam, rolesOf } from './roles'
import { spoolConfig } from './spool'
import { Users } from './users'

export const list = Effect.fn('team.list')(function* (
  options: { roles?: readonly string[]; userIds?: readonly string[] } = {},
) {
  yield* actor
  const visible = yield* (yield* Users).team

  const members = yield* resolveTeam(
    visible.filter((person) => !options.userIds || options.userIds.includes(person.id)),
    (person, roles) => ({
      id: person.id,
      name:
        person.name.trim().toLowerCase() === person.email.toLowerCase()
          ? 'Staff member'
          : person.name,
      roles,
    }),
  )

  return members.filter(
    (person) => !options.roles || options.roles.some((role) => person.roles.includes(role)),
  )
})

export const rolesFor = Effect.fn('team.rolesFor')(function* (userId: string) {
  yield* actor
  const users = yield* Users

  const person = users.member
    ? yield* users.member(userId)
    : (yield* users.team).find((p) => p.id === userId)

  if (!person || !spoolConfig().roles) {
    return []
  }

  return yield* rolesOf(person, { fresh: true })
})

export const isEligible = Effect.fn('team.isEligible')(function* (input: {
  userId: string
  role: string
}) {
  return (yield* rolesFor(input.userId)).includes(input.role)
})
