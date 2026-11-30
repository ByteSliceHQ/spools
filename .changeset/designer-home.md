---
'@swirls/spools': minor
---

Home can show each person their own pipeline and a button that adds a record.

- **`home` in `crm.config.json`.** `home.create` names an object: Home shows a
  "New <record>" button beside the greeting, which opens the same form as the list and
  then the new record. When it is the pipeline's object, the form starts with the
  person adding it as the owner. `home.pipeline` names the object people sell from, its stage
  (`select`) and owner (`user`) fields, and which stages are `won` and `lost`;
  optionally a `value` (`currency`) field to total and a `closed` (`date`) field.
- **A shorter Home.** `home.counts: false` leaves the tile per object off Home.
- **Your pipeline.** With `home.pipeline`, Home shows the signed-in person how many open
  records name them, what they add up to (and the total weighted by stage `probability`,
  when the stages have one), their win rate, and each open stage with its count and
  total. A stage opens the list filtered to it. The win rate is won over won and lost,
  for records closed in the last 90 days when `closed` is set and for every closed
  record otherwise. Someone no record names is shown the whole team's figures.
- **Reports.** With `home.pipeline`, Reports shows the same figures for everyone: each
  person's open records and total, what they won and lost, and their win rate, with a
  line for the team. New guide anchor `report-pipeline`.
- **Nothing changes without it.** A config with no `home` key gets the Home page it had.
  Run `bun run crm:gen` after adding the key: it checks the fields and regenerates
  `crm.config.schema.json`. No table changes.
- **Guides.** Two new anchors, `home-new` and `home-pipeline`, and a step for the
  pipeline in the built-in Home guide, shown only where the pipeline is.
