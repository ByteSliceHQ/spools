---
'@swirls/spools': minor
---

A pipeline can have more than one person on each record.

- **`home.pipeline.owner` takes a list** of up to three `user` fields:
  `"owner": ["owner", "designer"]`. A record is in someone's pipeline on Home when any of
  the fields names them, and is counted once however many do. A single field name works
  as before.
- **Home.** "View all" and each stage open the list filtered to the records that name the
  person in any of the fields. The New button fills in the first field with the person
  adding the record.
- **Reports** shows one table for each owner field: the same records by who sold them and
  by who designs them.
- No table changes. Run `bun run crm:gen` after changing the config.
