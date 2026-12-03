---
'@swirls/spools': patch
---

The Prisma database adapter reads a record whose relation leads to an object with more than 50
columns. A record page (and any read with `relations: 'full'`) brought each related record back inside
the same statement, built with one `json_build_object` call that takes two arguments a column, and
Postgres refuses a call with more than 100 ("cannot pass more than 100 arguments to a function"), so
the page failed for every record of that object. Such a read now goes as the Postgres adapter reads:
the rows in one statement, then one more read for each relation it includes. Reads of narrower records
are unchanged. No table changes.
