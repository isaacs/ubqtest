# ubq feedback from sentry-javascript

This is a report from one trial of ubq 1.0.0 in the sentry-javascript
monorepo. A coding agent (Claude) did the work and wrote this report.
It has three parts: a pilot conversion of one package, a dry-run
survey of all packages, and feedback.

## Setup

- Node 26.5.0 (the repo pins 24.22.1, so pnpm prints a warning on each
  command). pnpm 12 workspaces, Nx, oxlint, oxfmt, TypeScript 7.0.2.
- The old tool is vitest 4. Each package has a `vite.config.ts` that
  spreads a shared config (`vite/vite.config.ts`). That config has
  `define: { __DEBUG_BUILD__: true }` and one plugin.
- Workspace packages (such as `@sentry/core`) resolve to their build
  output (`build/esm`), not to source.

## Pilot: `@sentry/opentelemetry`

11 test files, 189 tests, about 4,800 lines of test code.

### Result

| | vitest | ubq |
| --- | --- | --- |
| Tests | 189 pass | 189 pass |
| Type check of tests | none | yes, 0 errors |
| Wall time of a full run | about 1 s | about 0.45 s, with the type check |

`ubq check` passes. It lists two tests as "removed". I renamed them to
take ` > ` out of the names, so they are not really removed.

### What the work was

1. `pnpm add -D ubqtest --filter @sentry/opentelemetry`, then `ubq
   doctor`. Doctor gave no problem other than "convert the files".
2. `ubq convert --dry test`, then `ubq convert test`. It made about 940
   changes and 30 TODOs, then ran oxfmt on the test files.
3. I added `"ubq": { "define": { "__DEBUG_BUILD__": true } }` by hand.
   The note told me to do this, because the config spreads a shared
   config.
4. I did the 30 TODOs. 24 of them were `expect.objectContaining` in an
   exact comparison. See "objectContaining in an exact pattern" below.
5. First run: 148 pass, 23 fail, 9 type errors. Most failures were keys
   with the value `undefined` that `toEqual` ignored.
6. About 15 more runs to get to 189 pass and 0 type errors.
7. Clean-up: `"test:unit": "ubq"`, removed `test:watch` and
   `vite.config.ts`. `nx run @sentry/opentelemetry:test:unit` runs ubq
   and passes.

### Changes to tests that are more than a change of form

- 81 `key: undefined` lines in expected values, for `toEqual` calls
  that are now `deepEqual` or `matchOnly`. These make the tests longer
  and they record fields that have no value, such as `links`,
  `parent_span_id`, `org_id`, `release`, and `profile_id`.
- A new helper, `test/helpers/objectWith.ts`, for
  `expect.objectContaining` in an exact pattern.
- `not.toHaveBeenLastCalledWith({ name: 'inner2' })` is now
  `assert(!isMatch(lastArgs, [{ name: 'inner2' }]))`. The new form is a
  partial match, so it is a stronger check than before.
- `vi.fn((a, b) => a + b)` in one test is now a plain function, because
  the test checks the `length` of a bound function (see "spy() does not
  keep length").
- Four type errors were real defects of test code that vitest did not
  check: `TimeInput` casts, an `unknown` event, optional `spans`, and
  `WeakRef` with `lib: es2020`.

## What went well

- **Install and doctor.** Doctor found the correct test files and the
  correct `tsconfig.json`. Its notes were correct and short.
- **Convert.** About 97% of changes were automatic and correct. The
  report has one line for each TODO, with the number of a hint, and
  each hint is printed one time. The TODO texts were correct and gave
  enough data to act.
- **Failure output.** This is the best part. Each failure block has the
  source line, the path of the first difference, and the command to run
  the test again. The hint for "a key with the value undefined that
  toEqual ignored" saved much time. For `assert(list.some(x =>
  isMatchOnly(...)))`, ubq shows each call of `isMatchOnly`, also calls
  inside my own helper function. vitest cannot do that.
- **The type check in each run.** It found four real problems in test
  code. TypeScript 7 makes this fast: the full run with the type check
  is faster than vitest with no type check.
- **`ubq failures <run>`.** The run number in the summary line made it
  easy to read the failures again, and to feed them to a script.
- **`ubq check`.** It read the old vitest tests from git and compared.
  This gave a clear "done" signal.
- **`mockImport` with a workspace package.** A scratch test replaced
  `makeWeakRef` of `@sentry/core` (a pnpm workspace link that resolves
  to `build/esm`) for a module in `src/`. It worked the first time.

## What I like

- The rules that fail a test (no assertion, a promise with no `await`,
  work after the test ended) are correct for agents. An agent cannot
  make a test pass by accident.
- The guide is in the package and matches the installed version. `ubq
  guide convert` is long, but each section answered a real question.
- Short output on a pass. One line.

## What was hard or limited

### `toEqual` and keys with the value `undefined`

This was the largest cost of the pilot. Sentry events have many
optional fields that the SDK sets to `undefined`. Each `toEqual` of an
event or of a trace context failed. The fix is mechanical (add `key:
undefined`), but:

- A run shows only the first failed assertion of each test. A test with
  four such assertions needs four runs.
- The paths in one failure block were not complete: one run gave 8 of
  10 missing keys, and the next run gave the other 2.
- I wrote a script that reads `ubq failures N`, finds the pattern in
  the source with the TypeScript AST, and adds the keys. It works, but
  it parses text output. TypeScript 7 has no JS API, so the script had
  to load TypeScript 5.8 from another place in `node_modules`.

In the full repo, this cost repeats across about 1,000 files.

### `expect.objectContaining` in an exact pattern

`toHaveBeenCalledWith(expect.objectContaining({...}), { event_id:
expect.any(String) })` is very common in Sentry tests. The first
argument is partial at its top level, and its values are exact. The
second argument is exact. ubq has no pattern for "partial at this
level, exact below". The command converted the call to
`isDeepEqual(call.args, [expect.objectContaining(...), ...])` and wrote
a TODO, so the import of vitest stayed.

I wrote a 10-line helper, `objectWith(sample)`, a pattern function that
calls `isMatchOnly` on each key. It works, but:

- In a failure, ubq prints `[Function (anonymous)]` as the expected
  value. It cannot show the path of the difference, and it does not
  give the hint about `undefined` keys.
- When the difference is inside such a function, the failure printed
  the whole actual value. For a Sentry transaction this was 1,500 lines
  (it includes the `Scope` and the `Client`).

### `spy()` does not keep `length`

`spy((a: number, b: number) => a + b).length` is `0`, and `name` is
`''`. `vi.fn(impl)` keeps the `length` of `impl`. One test failed
because it checked that `bind()` keeps the `length` of a function.

### Small problems

- `ubq convert` wrote `.oxlintrc.json` again with each array on many
  lines. It ran oxfmt on the test files that it changed, but not on
  this file.
- `ubq convert --dry .` (the package root) lists each file in `src/`
  and `build/` as "a file with no known test tool". In `@sentry/core`
  that is 536 files. The list is noise: none of these files has
  `.test.` in its name.
- `ubq doctor` in `packages/core` gave "FIX 2 files use the Bun global"
  for a file in `build/types/` (a `.d.ts` file of the build output).
- `ubq doctor` in `packages/core` did not report
  `src/utils/lru.ts`, which has a parameter property (`public
  constructor(private readonly _maxSize: number)`). Node cannot load
  it (`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`). The same file in a small
  project gets the FIX line. I did not find the cause. Maybe a limit
  on the count of files, or a check that runs only after the project
  can import ubqtest.
- `ubq check` shows a renamed test as "removed". A note such as
  "removed, and a new test with a similar name is at line N" would
  help.
- ubq has no watch mode. The package had `test:watch: vitest --watch`.
  `ubq --changed` is close, but it is not the same for a person.
- `node -e "require('ubqtest')"` (outside of a test file) wrote a run
  to the store: `fail: 0 failed, 0 passed (run 3)`.

## Suggestions

1. **A codemod for `undefined` keys.** For example `ubq fix
   undefined-keys <run>`: for each failure with the `undefined` hint,
   add `key: undefined` to the pattern in the source. ubq has the
   paths and the source locations. An alternative is a JSON form of
   `ubq failures`, so that agents can write this safely.
2. **All differences in one failure block.** For `deepEqual` and
   `matchOnly`, list each missing key, not the first N.
3. **A matcher for `objectContaining`.** For example
   `any.objectWith({ ... })`: partial at its level, exact below. Then
   `ubq convert` can convert `toHaveBeenCalledWith(objectContaining(...),
   ...)` with no TODO, and failures can show the path of the
   difference.
4. **Limit the size of a value in a failure.** Show the first
   difference, and a few lines around it, for a large actual value.
5. **Keep `length` and `name` in `spy(impl)`**, as `vi.fn` does.
6. **Format each file that convert changes**, also config files.
7. **Skip build output and source files** in convert and doctor: only
   report files that have a test-file name or import a test tool.

## The rest of sentry-javascript

I ran `ubq convert --dry .` in each of the 50 packages (no file
changed). Totals: about 1,080 test files, 7,344 TODOs. The TODOs by
kind (the first sentence of each hint):

| TODOs | Kind |
| ---: | --- |
| 1,023 | A spy gets its implementation as an argument (`mockReturnValue` on a later line) |
| 1,320 | `spyOn` of a module namespace (`vi.spyOn(SentryCore, 'x')`), and asserts on that export |
| 675 | `expect.*` matchers in an exact pattern |
| 609 | `mockClear` and similar: forget the calls of a spy |
| 498 | `vi.mock`: use `mockImport` |
| 348 | `vi.mocked(x)` |
| 854 | fake timers: `clock.tick`, `clock.runAll`, `clock.set`, `fakeClock` |
| 391 | `it.each` or `describe.each` with a table that convert cannot make a loop of |
| 338 | delete a call (`unstubAllGlobals` and similar) |
| 238 | types of vitest (`Mock`, `MockInstance`) |
| 149 | `not.toThrow()` |
| 140 | `toHaveProperty('a.b')` |
| 93 | inline snapshots |
| 92 | `vi.hoisted` |

The largest packages are `core` (177 files, 1,369 TODOs),
`replay-internal` (652), `nextjs` (529), `react-router` (473),
`cloudflare` (456), and `nuxt` (393).

### What I expect

- **Easy (a few hours each):** packages with few TODOs, such as
  `vercel-edge`, `wasm`, `effect`, `svelte`, `esbuild-plugin`,
  `rollup-plugin`, `vite-plugin`, `webpack-plugin`, `replay-worker`.
- **Mock-heavy packages are the real work.** About 3,500 TODOs are
  about mocks. A `vi.spyOn` of an ESM namespace, such as
  `vi.spyOn(currentScopes, 'getClient')` in `core`, must become
  `mockImport` of the module under test. In `core` the mocked modules
  are imported by many other modules, so `mockImport` makes new
  instances of a large part of `core`. I did not test how this works
  with `core`'s global state (the carrier on `globalThis`, `instanceof`
  checks of `Scope` and `Client`).
- **Fake timers (854 TODOs)** need a person to read each one, because
  `clock.tick()` is async and `vi.advanceTimersByTime()` is not.
- **`toEqual` with `undefined` keys** will repeat the pilot's work in
  each package that asserts on events, unless suggestion 1 or 3
  exists.

### Decisions for the maintainers, not for ubq

- **Syntax that Node cannot run.** `core` (`src/utils/lru.ts`),
  `nestjs` (an `enum`, decorators), `cloudflare`, `angular`, `nuxt`,
  `server-utils`, `sveltekit`, and `bundler-plugins` have parameter
  properties, enums, or decorators in source or tests. ubq gives three
  choices (`--transform=typescript`, `--transform=swc`, or Bun). The
  owners must choose.
- **The vite plugin.** The shared config has a plugin that removes
  `/*! rollup-include-cjs-only */` blocks, so that tests see only the
  ESM code. With no plugin, both blocks run. In `packages/node` the
  blocks are only `debug.log` calls, so the effect is small there. The
  other 9 files with these markers need a check.
- **Cloudflare Workers tests** need the `workers` key and run in
  workerd. I did not try them.
- **`.test-d.ts` files** (vitest type tests) in `browser` and
  `cloudflare` need `assert.type`.
- **Bun-only code** in `core` makes doctor ask for runs on Bun.
- **CI and the Node version.** ubq needs Node 22.18 or later. The
  `job_node_unit_tests` job of `.github/workflows/build.yml` runs the
  `test` script of each package on Node 20.19, 22, 24, 26, and 27. On
  20.19 the converted `@sentry/opentelemetry` tests will not run. The
  maintainers must choose: drop Node 20 from that job, skip converted
  packages on Node 20, or keep vitest until Node 20 support ends.
