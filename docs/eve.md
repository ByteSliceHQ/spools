# eve: workflows and the assistant on an agent you run

[eve](https://eve.dev) is Vercel's open source agent framework. An eve agent is an app of
your own: a folder of instructions, tools and skills that you deploy on Vercel or run
anywhere with `eve start`. This adapter connects a Spool to one, so automations start work
on it and the assistant's chat talks to it.

Choose eve when you want to own the agent and the place it runs. Choose
[Swirls](swirls.md) when you want workflows and the assistant hosted for you, with each
person signed in as themselves. Both sit behind the same port, so the rest of the Spool
is the same on either.

## Set up

Install eve's client in the app, and choose the adapter:

```sh
bun add eve
```

```ts
// src/spool.server.ts
import { eve } from '@swirls/spools/agents/eve'

export default defineSpool({
  // ...
  agents: eve(),
})
```

Run `bun run gen` and `bun run db:push`: the adapter keeps one table, `eve_chats`.

| Variable    | What it is                                                               |
| ----------- | ------------------------------------------------------------------------ |
| `EVE_URL`   | Where the agent is served, for example `https://agent.example.com`       |
| `EVE_TOKEN` | A bearer token the agent's route accepts. Leave it out for an open route |

The agent decides who may call it, in `agent/channels/eve.ts`. A deployed agent accepts
Vercel OIDC by default, which a Spool running on Vercel can send:

```ts
import { getVercelOidcToken } from '@vercel/oidc'

agents: eve({ auth: { vercelOidc: { token: getVercelOidcToken } } }),
```

A Spool running anywhere else sends `EVE_TOKEN`, checked by an authenticator you add to the
agent (`jwtHmac`, `oidc` or one of your own; see eve's guide to route protection).

## How the Spool and the agent talk

```
Spool     ──POST /eve/v1/session { message }──────────────────▶ eve agent
Spool     ◀──POST /api/swirls/tools/<tool>  (Bearer SWIRLS_APP_TOKEN)── a tool of the agent
Front end ──/api/assistant (session)──▶ Spool ──session, event stream──▶ eve agent
```

The Spool owns every read and write. The agent calls the
[tool API](swirls.md#how-the-app-and-swirls-talk) and never connects to the database, so
validation, hooks, record rules and the timeline apply to what it does.

## Workflows

A run target names a workflow:

```json
{ "run": "workflow:new_contact" }
```

The adapter starts a session whose first message names the workflow and carries its
input as JSON: `objectKey`, `record`, `actor`, `trigger` and, in a Spool with record
scopes, `grant`. The record's timeline says the workflow started. What the agent does with
the name is yours to write, in its instructions or in a skill called `new_contact`.

A tool that lets the agent write back to the Spool:

```ts
// agent/tools/spool.ts
import { defineTool } from 'eve/tools'
import { z } from 'zod'

export default defineTool({
  description:
    'Call a tool of the business backend: describe, search, get, create, update or add_note.',
  inputSchema: z.object({
    tool: z.enum(['describe', 'search', 'get', 'create', 'update', 'add_note']),
    input: z.record(z.string(), z.unknown()),
    grant: z.string().optional(),
  }),
  async execute({ tool, input, grant }) {
    const response = await fetch(`${process.env.SPOOL_URL}/api/swirls/tools/${tool}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${process.env.SPOOL_APP_TOKEN}`,
        'content-type': 'application/json',
        ...(grant ? { 'x-spools-grant': grant } : {}),
      },
      body: JSON.stringify(input),
    })

    return response.json()
  },
})
```

`SPOOL_APP_TOKEN` in the agent is the Spool's `SWIRLS_APP_TOKEN`. In a Spool with
[record scopes](security.md#record-scopes) a call reaches only what its grant says, so
tell the agent to pass the workflow's `grant` back with each call.

A workflow that is started is never started twice: a start that times out is reported as
a failure and left alone.

## The assistant

`POST /api/assistant` and the `assistant.*` operations work as they do on any engine: a
front end points the AI SDK's `useChat` at `/api/assistant`. The adapter turns the agent's
event stream into the chunks `useChat` reads, and a session's history into its messages,
with each tool call shown as a tool part.

eve keeps what is said in a session and has no record of whose it is, so the Spool keeps
that in `eve_chats`. A person lists, opens, writes to and deletes only their own chats,
and a chat that is someone else's is refused before the agent is asked. That makes the
assistant on eve usable in a Spool with record scopes.

What differs from Swirls today:

- **Approvals, questions and sign-ins.** When the agent asks for one, the chat shows what
  it asked as text and the turn waits. Set the agent's tools up to ask for none.
- **A reply in progress.** Opening a chat again while a reply is being written shows the
  history so far, and the finished reply is there on the next load.
- **Asking again.** `canRegenerate` is false.
- **Deleting.** Deleting a chat removes it from the person's list and ends the session.
  eve keeps the session's record.
- **Who is asking.** The agent is told the person's name for the turn. Its calls to the
  tool API carry the deployment's token, so in a Spool with record scopes they reach no
  scoped record without a grant.

## Tests

`packages/spools/tests/unit/eve.test.ts` runs the adapter against a stand-in agent that
replays a turn recorded from a real agent on eve 1.9.0, read by eve's own client, and
checks every chunk it sends a browser against the AI SDK's schema. The code is
`packages/spools/src/adapters/agents/eve`.
