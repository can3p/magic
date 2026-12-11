# Drivers: the recipe

A **driver** gives apps one capability (`net`, `files`, `notifications`, later `midi`, `secrets`, …). Every
driver has the same parts, so adding one is a recipe, not a design. The broker (`core/broker.ts`) is the
only caller: it validates, checks grants, runs, audits. A driver never decides whether a call is
granted; it says which allowed item covers the call, and the broker checks that item.

Read with: `core/drivers/driver.ts` (the `Driver` type), the "Capabilities" section of
`core/contracts.ts` and of `docs/architecture.md`.

## The parts

| Part | Where | Holds |
|---|---|---|
| Key | `DRIVER_KEYS` in `core/contracts.ts` | the `app.json` `capabilities` key and the driver's name |
| Wire API | `CapMethods` and `CAP_METHOD_NAMES` in `core/contracts.ts` | each method's args and result |
| Driver | `core/drivers/<key>/index.ts`, registered in `core/drivers/index.ts` | `items`, `methods` (below) |
| Tests | `core/drivers/<key>/*.test.ts` | every refusal, limits, shadow kind (below) |
| SDK wrapper | `sdk/caps/<key>.ts`, exported from `"magic"` | typed calls over `__magic.caps` |
| Reference | a `` ### `<key>` `` section under "Capabilities" in `sdk/REFERENCE.md` | what an agent needs, in a few lines |
| Host side | `host/`, only if the driver emits a host event | showing it natively |
| Fixture | `fixtures/` | a local stand-in, so evals never touch a real service |
| Guide and eval | `docs/guide/`, `evals/` | a "Try it" a person can follow; a prompt an agent builds from |

`core/drivers/drivers.test.ts` fails when a registered driver lacks its methods, wrapper or reference
section.

## `items(request, env)`: from `app.json` to grant items

Takes `capabilities[key]` as written (unknown: validate everything) and returns the `GrantItem`s the
user will see, one per thing they can allow or deny:

- `item`: the stable key grants are stored under. Normalize it (lowercase hosts, `~` expanded, no
  trailing slash), so the same request always gives the same key.
- `text`: the sheet line, a plain sentence naming the thing: "Reach api.example.com", "Read and watch
  ~/work/results.parquet". Show `~/` for paths under home.
- `sensitive`: true when allowing it needs Touch ID (which items do is in `docs/architecture.md`,
  "Capabilities").
- Throw `DriverError("invalid", …)` for a malformed request and `DriverError("refused", …)` for one that
  no user may grant (`files` on `~/Library`). Both become a `manifest` error on `app_write`, and nothing
  is committed.

## `methods`: one entry per wire method

Each is `method<Args>({ kind, stream?, parse, cover, run, summary, bytes? })`:

1. `parse(args)`: validate the page's JSON into `Args`; throw `DriverError("invalid", …)`. The page is
   untrusted: check types, lengths and ranges, never trust a field because the SDK sends it.
2. `cover(args, allowed, env)`: return the allowed item that covers this call, or `undefined` (the
   broker answers `not-granted` and audits `denied`). Throw `DriverError("refused", …)` for calls no grant
   may cover (`net` to an app port). Return an element of `allowed` itself: the broker checks it is one.
3. `run(args, ctx)`: do it. `ctx.item` is the covering item, `ctx.allowed` all allowed items of this driver
   as they stand when read (for checks mid-call, such as a redirect hop), `ctx.signal` aborts on revoke or disconnect,
   `ctx.emit` sends a host event, `ctx.push` a stream event. Return JSON (`{ base64 }` for bytes). Throw
   `DriverError("failed" | "limit", …)` for expected failures; anything else is reported as `failed`.
4. `kind`: `read` methods run in a shadow (the hidden copy where checks run); `write` methods (anything
   with an effect a user would notice: writing, notifying, opening) are answered `null` there and
   audited `suppressed`.
5. `stream: true`: `run` resolves with the first answer, then pushes events until `ctx.signal` aborts.
6. `summary(args)`: one audit line: what and where, no secrets, no query strings.

Limits (sizes, rates, concurrency) are constants in `core/contracts.ts` and enforced in the driver:

- Limits that count effects (rates, concurrency) are checked in `run`. The broker answers a shadow's
  `write` call without calling `run`, so a suppressed call never counts.
- Per-app state (rate windows, in-flight counts) lives in a module-level `Map` keyed by `ctx.app.id`. Export
  a `reset…()` for tests, and fake time by stubbing `Date.now`.
- `parse` fills absent optional fields with the values `run` needs (`body` → `""`), so `run` never
  checks for `undefined`.

## The SDK wrapper

`sdk/caps/<key>.ts` exports plain functions that call `globalThis.__magic.caps.call(key, method, args)`
(or `subscribe` for streams) with exactly the wire args, and return the wire result, converted only where
the page has a better type (`net.html` → `Document`). It adds no checks of its own: the core does them. The runtime always installs `__magic.caps`, so the
wrapper does not guard for its absence. Test it in `sdk/caps/<key>.test.ts` with a fake transport that
records the calls, and keep the reference section true to it.

## Tests a driver needs

- Each refusal: not covered, `refused` cases, invalid args, every limit.
- Each method's `kind`, and for streams, that aborting `signal` stops events.
- `items` on good, malformed and never-grantable requests.
- Run with a temp directory or a local server, never a real service.

## Worked example: a `clock` driver (illustration only)

```ts
import { DriverError, type Driver, method } from "../driver.ts";

export const driver: Driver = {
  key: "clock",
  items(request) {
    if (request !== true) throw new DriverError("invalid", "clock: expected true");
    return [{ driver: "clock", item: "clock", text: "Read the system clock", sensitive: false }];
  },
  methods: {
    now: method<Record<string, never>>({
      kind: "read",
      parse: () => ({}),
      cover: (_args, allowed) => allowed.find((g) => g.item === "clock"),
      run: async () => Date.now(),
      summary: () => "now",
    }),
  },
};
```
