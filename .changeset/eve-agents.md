---
'@swirls/spools': minor
---

A second agent engine: [eve](https://eve.dev), Vercel's open source agent framework, beside
Swirls. `agents: eve()` from `@swirls/spools/agents/eve` connects a Spool to an eve agent you
run yourself (`EVE_URL`, and `EVE_TOKEN` when its route asks for one; install `eve`). A
workflow starts a session on the agent, and the assistant's chat speaks to it through the
same `/api/assistant` endpoints, with each person's chats kept apart in a new `eve_chats`
table. See [docs/eve.md](../docs/eve.md).

- A run target can be written `workflow:<name>`, whichever engine the Spool has.
  `swirls:<name>` still works and means the same.
- A workflow's line on a record's timeline is signed with the engine's own name.
- When the assistant is not connected, `assistant.*` says how to connect the engine this
  Spool chose (the adapter's `setup`).
