# fixtures

Fake servers, devices and data that tests and evals run against.

- `serve.ts`: starts the two fixture servers on 127.0.0.1. `bun fixtures/serve.ts` runs them on the fixed ports
  and prints their URLs. The ports default to 8401 (site) and 8402 (API) and can be overridden with
  `FIXTURE_SITE_PORT` and `FIXTURE_API_PORT`. Tests and evals call `startFixtures({ sitePort, apiPort })`
  instead, with port 0 for free ports; it returns `{ siteUrl, apiUrl, stop() }`.
- `site/`: "Fixture News", plain server-rendered HTML with no scripts. `/`, `/page/2` and `/page/3` hold 20
  posts each (`article.post`, with `a.title`, `span.points` and `time`), with a `More` link to the next page.
  `/item/<id>` is the detail page. 60 posts, seeded, with points from 1 to 500.
- `api/`: a keyless weather API. `GET /cities` lists twelve cities. `GET /forecast?city=<name>` returns
  `{ city, country, current: { tempC, condition }, days: [{ date, minC, maxC, condition }] }` with five days,
  matching the city case-insensitively. Unknown cities are a 404 `{ error }`, a missing `city` a 400.
- `datasets/results/`: `results.parquet` in `v1/` and `v2/`, about 1,000 benchmark runs (`run_id`, `model`,
  `task`, `score`, `latency_ms`, `ts`). v2 keeps the rows and changes most scores. Regenerate with
  `bun fixtures/datasets/results/make.ts`.
- `datasets/monuments/`: a generated monuments dataset (CSV, JSON and SQLite, laid out as an app's
  `data/<name>/`), in a v1 and a v2 that drops, adds and renames rows. Regenerate with
  `bun fixtures/datasets/monuments/make.ts`.
