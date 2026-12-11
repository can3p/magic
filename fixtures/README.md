# fixtures

Fake servers, devices and data that tests and evals run against.

- `datasets/monuments/`: a generated monuments dataset (CSV, JSON and SQLite, laid out as an app's
  `data/<name>/`), in a v1 and a v2 that drops, adds and renames rows. Regenerate with
  `bun fixtures/datasets/monuments/make.ts`.
