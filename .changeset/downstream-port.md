---
'@swirls/spools': minor
---

What an app ported onto modules and portals had to work around, closed in the framework:

- **FlashDrive's stored size at finish.** A failed read of the kept document's size no longer
  reads as "the store can't say", which refused and deleted a portal member's upload: the
  finish fails (`upload_size_unavailable`) and the upload stays open to finish again.
  docs/files.md says how each store checks the stored size.
