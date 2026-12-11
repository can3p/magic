# Explore your data

## What it does

Point an app at a file on your Mac, such as a Parquet, CSV, JSON or SQLite file your agent just made, and the
app can read it with SQL as a table. The table follows the file: when the file is written again, the app
updates by itself. This is how you watch an experiment's results while the agent reruns it.

The file is yours: the app asks for it by path, you allow it once in a grant sheet with Touch ID, and the
app may read (and watch) that file and nothing else. The grant never gives write access unless the app asked
for it and you allowed it separately.

## Try it

1. Make a results file. With the repo's fixture: copy `fixtures/datasets/results/v1/results.parquet` to
   `~/work/results.parquet`.
2. Ask your agent: "Make an app that explores ~/work/results.parquet: average score per model, and a table of
   the slowest runs." *You see:* a sheet saying "Read and watch ~/work/results.parquet".
3. Allow it and confirm with Touch ID. *You see:* the app opens with about 1,000 rows' worth of averages.
4. Copy `fixtures/datasets/results/v2/results.parquet` over `~/work/results.parquet` (or ask the agent to rerun
   the experiment). *You see:* the averages change within a second, without a refresh.
5. Open Permissions… and look at the app. *You see:* one file row, Allowed (Touch ID). Revoke it. *You see:* the app
   shows an error naming the file in place of its table.
6. Ask the agent to create a new app with the file as its `data` (`app_create` with `data: [path]`). *You see:* the
   same sheet, since each data path becomes a read and watch item, with the table named after the file.

## How it works

An app lists the file in `app.json` with a table name:

`"files": [{ "path": "~/work/results.parquet", "access": "read", "watch": true, "as": "results" }]`

Then `query("SELECT model, AVG(score) FROM results GROUP BY model")` works like any other table. Without `as`,
the app reads the file itself with the files SDK (`files.read`, `files.list`, `files.watch`).

## Limits

- Linked files load as CSV, JSON, SQLite or Parquet, up to 50 MB. A file that does not parse shows an error row
  naming it until it does.
- Updates arrive after the file has been still for about 200 ms.
- A folder covers everything under it; links that lead out of the allowed folder do not count.
- Your home folder itself, `/`, `~/Library` and Magic's own folders can never be allowed.
- If the path is moved or deleted, the table is empty until the file is back.
