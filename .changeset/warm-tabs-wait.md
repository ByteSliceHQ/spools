---
'@swirls/spools': minor
---

Add an optional `beforeRequest` hook to `startClient` for browser requests. Use `withBeforeRequest` from `@swirls/spools/start/client` to apply the same check to TanStack Start's `serverFns.fetch`. Server rendering continues to use the incoming request's session.
