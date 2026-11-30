---
'@swirls/spools': minor
---

Sequences can start when a record reaches a stage, and write to a related record's address.

- **`when` on an automation.** `{ "on": "deals.updated", "when": { "stage": ["lost"] },
  "run": "campaign:winBack" }` runs only for records whose `select` fields hold one of the
  values named. On `.updated` it runs when a record comes to hold them, not each time a
  record that already does is changed. An automation without `when` runs as before.
- **A campaign's `emailField` may be a related record's.** `"emailField": "contact.email"`
  on a campaign for deals writes to the contact each deal names. The sequence stays the
  deal's: its timeline, its `stopWhen`. A deal with no contact, or a contact with no
  address, has the email skipped.
- **`{{relation.field}}` in a subject or body** prints a field of the related record:
  `{{contact.name}}`.
- **Compose email on a record with no address of its own.** A deal's page offers
  "Compose email" to the first related record that has an address (its contact). The
  message is kept on the deal's timeline.
- The Workflows page shows an automation's `when` beside it. `crm:gen` checks the fields
  and values each names. No table changes.
