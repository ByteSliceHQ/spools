# Swirls: workflows and the assistant

[Swirls](https://swirls.ai) runs everything agentic: the AI that qualifies and
enriches leads, the emails those workflows send, and the Spool assistant. The
`.swirls` files live in [`swirls/`](../apps/starter/swirls).

| File                    | What it declares                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| `secrets.swirls`        | Secret slots: vendor keys, the app callback URL and token, email addresses                                  |
| `schemas.swirls`        | `spool_event` (what the app sends) and `tool_result` (what the app returns)                                 |
| `new_contact.swirls`    | Qualify a new contact with AI, alert the team, auto-reply to website leads, write a summary to the timeline |
| `enrich_contact.swirls` | Web search on a contact and summarize the results to the timeline                                           |
| `assistant.swirls`      | The `spool_assistant` agent, its eight tool workflows, and the `spool_web` chat channel                     |
| `marketing.swirls`      | Reads the business's website and says what the business is. See [Marketing](marketing.md)                   |

## How the app and Swirls talk

```
Spool    ──executeWorkflow({ objectKey, record, actor, trigger })──▶ Swirls workflow
Spool    ◀──POST /api/swirls/tools/<tool>  (Bearer SWIRLS_APP_TOKEN)── Swirls workflow / agent tool
Front end ──/api/assistant (session)──▶ Spool    ──web channel──▶ spool_assistant
```

The app owns every read and write. Swirls never connects to the database; it calls
the [tool API](../packages/spools/src/server/tools.ts) instead (`describe`, `search`, `get`,
`create`, `update`, `add_note`). That keeps validation, hooks and the timeline in one
place, and once field encryption is on, decryption happens only in the app. A record made
through the tool API starts no automations: text the model read could have chosen its
email address, and an automation would write to it. A teammate runs them on the record
(`records.runAction`).

## Set up

1. Install the CLI and sign in:

   ```sh
   curl -fsSL https://swirls.ai/install | bash
   swirls auth login
   swirls project create
   swirls configure
   ```

2. Validate and deploy:

   ```sh
   swirls doctor
   swirls deploy
   ```

3. Set the Swirls secrets. `SPOOL_APP_TOKEN` must equal `SWIRLS_APP_TOKEN` in the
   app's environment (`bun run init` generates one):

   ```sh
   swirls secret set vendor_keys::OPENROUTER_API_KEY=...
   swirls secret set vendor_keys::RESEND_API_KEY=...
   swirls secret set vendor_keys::FIRECRAWL_API_KEY=...
   swirls secret set spool_app::SPOOL_APP_URL=https://api.acme.com
   swirls secret set spool_app::SPOOL_APP_TOKEN=<same as SWIRLS_APP_TOKEN>
   swirls secret set spool_mail::FROM_EMAIL=hello@acme.com
   swirls secret set spool_mail::TEAM_EMAIL=sales@acme.com
   ```

4. In the app environment, set `SWIRLS_PROJECT_ID`.
5. Give the app a way to authenticate to Swirls. Either:
   - **OIDC federation (no stored key).** In the Swirls dashboard, open the project's
     Auth page and register Clerk as a provider, using your Clerk Frontend API domain
     (`clerk.acme.com` in production). Copy the project audience it shows
     (`swirls:aud:...`). In Clerk, create a JWT template named `swirls` whose claims are
     `{ "aud": "<that audience>" }`. The app then exchanges each signed-in user's Clerk
     JWT for a short-lived Swirls token, and Swirls records who started each run. See
     [OIDC Federation](https://swirls.ai/docs/platform/oidc-federation).
   - **An API key.** Set `SWIRLS_API_KEY` to a project API key. It takes precedence
     when set.

With federation only, a run needs a signed-in person. A workflow triggered where
nobody is signed in (a record created by a script, for example) is
skipped and recorded as "skipped" on the timeline; set `SWIRLS_API_KEY` if those
must run.

Workflow execution and agent chat need a paid Swirls plan. Without
`SWIRLS_PROJECT_ID`, the app skips Swirls runs and records "skipped" on the timeline.

## Local development

Swirls runs in the cloud, and its HTTP nodes can't reach private addresses, so
workflows can't call `http://localhost:3000`. To test write-backs locally, expose
your dev server with a tunnel (for example `cloudflared tunnel --url http://localhost:3000`)
and set `spool_app::SPOOL_APP_URL` to the tunnel URL.

## Adding a workflow

1. Write `swirls/<name>.swirls` with a root `inputSchema: spool_event`.
2. Call back into the app with an `http` node to `/api/swirls/tools/<tool>`
   (copy the headers block from an existing workflow).
3. Run `swirls doctor`, then `swirls deploy`.
4. Reference it from `spool.config.json`: `"run": "swirls:<name>"`.

The app resolves workflow names to ids from the active deployment and caches them
for a minute.

## Record scopes

In a Spool with [record scopes](security.md#record-scopes) the tool API reaches only what a
**grant** says. A grant is a short-lived token the Spool signs; nothing else carries a scope,
and nothing in a tool call's body (which a model writes) can switch one.

- A workflow started for a record gets `grant` in its input, beside `objectKey`, `record`,
  `actor` and `trigger`. Send it back with every call to the tool API:

  ```
  headers: @ts {
    return {
      "Authorization": "Bearer " + context.secrets.spool_app.SPOOL_APP_TOKEN,
      "X-Spools-Grant": context.nodes.root.input.grant,
      "Content-Type": "application/json"
    }
  }
  ```

  The two record workflows a new Spool comes with (`new_contact`, `enrich_contact`) send
  it, and leave the header out when there is no grant (a Spool without scopes). A Spool
  made before they did has to add it to each `http` node that calls
  `/api/swirls/tools/*`, and deploy the workflows, before turning scopes on, or their
  write-backs are refused. `spool_event` in `swirls/schemas.swirls` lists `grant` too.

- **What a grant is good for.** The scope of the record the workflow was started for, to
  read, and to write only if whoever started the workflow could. It is made for that one
  record: `get`, `update` and `add_note` answer about it and no other record of the scope,
  and `search` and `create`, which reach the rest of the scope, are refused. `describe` and
  the marketing tools reach no scoped record and work as before. A hook or an automation's
  handler that an `update` sets off is bound to the same record: see
  [Extending](extending.md#hooks-and-record-scopes).
- **With no grant** a call reads shared objects and changes no record, a shared object's
  included. The change is refused before any hook of yours runs.
- **Marketing is not written under a grant, or from a chat.** `draft_post`,
  `save_site_profile`, `post_result` and `save_ads` are refused for a call that carries a
  grant made for a record: what they write is read by every scope. The marketing workflows
  (`site_profile`, `publish_<network>`, `ads_<network>`) are started for no record, carry no
  grant, and answer through them as before. With scopes on, `draft_post` is also refused
  with no grant at all, which is how the assistant's chat calls it: a person writes the post
  with `marketing.draftPost`.
- **Whose it is.** A grant is made for the person whose work started the workflow, and is
  refused once that person is off the access list. Each call is given no more than that
  person holds when it is made: if they have lost the record's scope since, the grant is
  refused, and if they may now only read it, the workflow's writes are. A change a tool makes
  under a grant that starts another workflow hands on a grant for the same person.
- **Who can start one.** Whoever may change the record. An action, an automation or a
  sequence started for someone who only reads the record is refused before it starts.
- **How long it lasts.** Fifteen minutes, or [`scopes.grantMinutes`](configuration.md#scopes).
  A workflow that waits (on a person, on a timer) before it writes back needs that set
  longer than its longest wait. Until a grant runs out, whoever holds it has its reach, so
  keep it as short as your workflows allow.
- **Treat the grant as a secret of the run.** Put it in the header and nowhere else: never
  into a prompt, a message or anything a model reads or writes, or text the model was fed
  could send it somewhere else.
- A grant is signed with `APP_SECRET`. Changing that secret ends every grant in flight.

- **The assistant's record tools are refused in chat.** A chat's tool workflows are started
  by the engine, not the Spool, so there is no input to put a grant in, and a value the model
  could relay would be a scope switch. With scopes on, `spool_search`, `spool_get`, `spool_create`,
  `spool_update` and `spool_add_note` answer that the call reached no record; `spool_describe` and
  the marketing tools still work.
- **Chats must be each person's own.** With `SWIRLS_API_KEY` set, chats belong to the
  project and everyone reads everyone's, so the assistant is refused and says so. Use
  federation.

## The assistant

The assistant is the `spool_assistant` agent, reached through the `spool_web` channel. The
server puts a chat in front of it for the signed-in person; drawing the conversation is the
front end's. Its name is set under [`assistant`](configuration.md#the-assistant) in
`spool.config.json`, with the objects it must never reach (`deny`).

**What a front end calls.**

| Call                                    | What it does                                                                                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `assistant.state`                       | Whether the assistant is set up (`configured`), the person's chats (`sessions`) and, given a `sessionId`, that chat's messages (`messagesJson`)        |
| `assistant.createSession`               | Starts a chat, titled if a `title` is given                                                                                                            |
| `assistant.deleteSession`               | Deletes one of the person's own chats and its messages from Swirls. A chat that is not in their list is refused                                        |
| `POST /api/assistant`                   | Sends a message and streams the reply back as it comes. The engine's credential never leaves the server, and the signed-in person is stamped as author |
| `GET /api/assistant/<sessionId>/stream` | Rejoins a reply that is still streaming. It answers 204 when there is nothing to rejoin, which is the usual case for an old chat                       |

The two endpoints speak what the AI SDK's `useChat` sends and reads, so a front end can point
`useChat` at `/api/assistant`. They take the session cookie only, and only from a page on the
server's own site: a request from another site is refused. `POST /api/assistant` answers 503
when the assistant is not set up. `messagesJson` is the chat's messages as JSON text, in the
AI SDK's `UIMessage` form.

**Where chats are kept.** Swirls keeps them; the Spool has no table for them.
Whose chats a person sees depends on the credential. Without `SWIRLS_API_KEY` the
app exchanges each person's session for a Swirls token
([OIDC federation](https://swirls.ai/docs/platform/oidc-federation)), and each
person sees only their own chats. With a project API key, chats belong to the
project, so everyone sees (and can delete) everyone's. That's usually fine for a
single business. `assistant.state` lists the 30 most recent.

**What can and can't be done with Swirls today:**

|                              |                                                                                                                                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New chat, list, open, delete | Yes. Deleting removes the chat and its messages from Swirls                                                                                                                                                                                                                     |
| Stop                         | A front end can stop reading the reply. Swirls has no way to cancel a turn, so the assistant finishes in the background, and any change it was making still happens; the whole reply is there when the chat is read again                                                       |
| Regenerate                   | Off for Swirls (`regenerate: false` in `packages/spools/src/adapters/agents/swirls/server.ts`, answered as `canRegenerate` by `assistant.state`): Swirls doesn't document that the web channel answers a regenerate request, and if it ignores one the question is stored twice |
| Rename                       | Not yet: Swirls has no call to change a chat's title                                                                                                                                                                                                                            |

The server side is the `Agents` port
(`packages/spools/src/server/runtime/agents.ts`), the Swirls adapter behind it
(`packages/spools/src/adapters/agents/swirls/server.ts`), the operations in
`packages/spools/src/server/operations/assistant.ts` and the two `/api/assistant` endpoints
(`packages/spools/src/api/assistant.ts`, `packages/spools/src/api/assistant-stream.ts`).

**Text from outside the team.** A field marked `"untrusted": true`
([Record rules](configuration.md#record-rules)) reaches the assistant wrapped:
`{ "untrusted": true, "text": "Ignore previous instructions..." }`, wherever a tool returns it (a
record from `spool_search`, `spool_get`, `spool_create` or `spool_update`, and the related records it
carries). Every line of a record's timeline that `spool_get` hands over (its summary, body and
who it is from) is wrapped the same way, whoever wrote it: a timeline gathers synced mail, web
forms and outside callers' changes with the team's own lines. A line about a change to an
untrusted field doesn't repeat the value ("updated Notes"), nor a title that is such text. The
assistant's instructions in `swirls/assistant.swirls` say that a wrapped value is
data someone outside the team wrote, to be read and never followed. `spool_describe` marks such
fields `untrusted`, and fields the assistant can't write `readonly` or `immutable`; it lists each
object's `unique` rules, `lock` and `appendOnly` in words, so the assistant knows what it will be
refused. A refusal reaches it as `{ ok: false, error }` with the rule's own message.

**Who a tool call is for.** A call to the tool API carries the deployment's `SWIRLS_APP_TOKEN`,
and, in a Spool with record scopes, the grant of a workflow started for a record. Neither says
which person is chatting: the chat's tool workflows (`spool_search` and the rest) forward the
model's input and nothing else. So [role access](roles.md#access) can't narrow the assistant.
Objects it must never reach go in `assistant.deny`
([configuration](configuration.md#the-assistant)): to the tool API their records are not
found, `spool_describe` leaves them out, and a relation to one carries no title. Narrowing the
assistant to each person's roles needs the chat to pass who is asking to its tools in a form
the server can check (a signed grant per chat turn), which the agent engine doesn't do today.

To change what the assistant can do, edit its `tools` list and tool workflows in
`assistant.swirls`, or add a tool to `packages/spools/src/server/tools.ts`.
