---
'@swirls/spools': patch
---

A connection is no longer renewed a second time when a request read its stored tokens before a renewal wrote new ones. Some providers retire a refresh token as soon as it is used, so the second renewal was refused and the connection had to be connected again.
