# Change Log

- Fixes from a trial conversion of sentry-javascript. Child
  processes: `bun build` and `bun run` work, `wrangler dev`
  keeps serving, and a Bun `.cjs` file runs (with no coverage).
  A failure shows the `cause` chain of its error, and the rerun
  line of a test that a wrapper makes names the test file.
  `ubq convert` guesses the tool, keeps names, and lists in
  `mockImport` only what reaches a mock. `ubq review`, `ubq
  check`, `ubq doctor`, and the `since` line give fewer false
  notes, and review says how many tests it did not compare.
  To turn off coverage for one child that the module of ubq
  breaks, a test sets `UBQ_CHILD_COVERAGE` to `0` in the
  environment of that child.

- `passes(fn)` tries assertions: it returns true or false, and a
  failed assertion in `fn` does not fail the test. A failed
  assertion still fails the test when other code catches it, and
  the docs now say so. `ubq doctor` names a call of `passes`
  whose result has no use, `ubq review` lists an assertion that
  moved into `passes`, and `ubq convert` writes a TODO at a `try`
  around an assertion.
  `test(name, { fails: 'reason' }, fn)` is a test that must fail:
  it passes only if an assertion fails or the test throws.
  `ubq convert` changes `test.fails`, `test.failing`, and
  Playwright `test.fail` to it. `any.string`, `any.number`,
  `any.boolean`, `any.bigint`, and `any.symbol` also match a
  boxed value, as `expect.any` does. `any.typeof('string')`
  checks only `typeof`.
  `assert.wasCalledTimes(spy, n)` and `assert.wasCalledWith(spy,
  [args])` check the calls of a spy. A failure shows the arguments
  of each call, or the differences from the nearest call. For a spy
  with no calls, it has a hint: the code under test can use a
  different instance of the module. In a pattern,
  `any.deepEqual(value)` compares by the rules of `deepEqual`: a
  function or a RegExp there is a value, not a test. `ubq convert`
  writes the spy assertions for `toHaveBeenCalledTimes`,
  `not.toHaveBeenCalled`, `toHaveBeenCalledWith`, and
  `toHaveBeenCalledExactlyOnceWith`, with `any.deepEqual` around
  each argument that can be a function or a RegExp.

- Setup and reports for CI. The `pretest` key runs a command
  before the tests, and `posttest` after them. The `service` key
  starts a command, such as a server, for the time of the run:
  its first line on stdout is `UBQ_SERVICE_OUTPUT` of each test
  process. `ubq show --junit` prints the JUnit XML of a run, and
  the `junit` key writes it to a file after each run.
  `ubq --shard 1/4` runs a part of the test files, for a split
  over CI jobs.

- `mockImport` makes a new instance only of what a mock reaches.
  A module under test, or a module in the list of loaders, that
  imports no mock is the module that the test file has, so a spy
  on it sees the calls of the code under test. For a new instance
  of a module with no mock, give it an empty mock:
  `[() => import('./a.ts'), {}]`. A mock with exports of a module
  under test is an error. A child that starts with `node
  -r tsx/cjs` runs as CommonJS: the coverage module loads with
  `--require`. `ubq convert` follows a local module that
  re-exports `test` to its tool, and `ubq review` compares the
  tests that a wrapper function makes.
  After it converts TypeScript files, `ubq convert` runs the type
  check and adds a cast, with a TODO, at each spy or stub form that
  it wrote and that has a type error. `vi.fn() as unknown as
  typeof fetch` becomes `spy<typeof fetch>()`, and `test.fails` as
  a value gets a TODO with the `fails` option. The mock object of
  `mockImport` can leave out keys at any depth. The type
  parameters of `mockImport` changed: the first is now the loader.

## 1.7

- `ubq doctor` and the `transform` key read the config that a
  package names in the `tsconfig` key of its `package.json`, for
  a tsconfig that extends the package.
- `ubq review` compares the assertions of a converted test file
  with those that `ubq convert` makes from the old file. It shows
  each assertion that a person or an agent changed after the
  command. Before, it compared only the count. It also reads the
  tests of tap, tape, and ava this way.
- On Windows, the pipe of `ubq server` has a random name, which
  is in a file in `.ubq/`. Before, a different user of the
  machine could know the name, and make a pipe with that name
  after the server died.
- `ubq convert`: a comment between the arguments of a changed
  call stays. A name of the old tool that a variable of a
  function or a block hides, such as a local `expect`, does not
  get the rules of the old tool. An assertion in a function
  declaration gets no TODO that says it is in no test.
- `ubq convert` removes the test object of tap from a helper
  function: `check(t, value)` becomes `check(value)`, and the
  assertions of the helper become those of ubq. It does this in
  the test file and in the helper files of the run, if each use
  of the object in the function has a form in ubq.
- Workers tests: a `.tsx` or `.jsx` file runs in workerd, in a
  project with the `transform` key. In such a project, a failure
  has the place of the source, and a test file loads when the
  compiler adds or removes a line. A call of a method on a
  service that is not part of the run rejects with the name of
  the service. `assert.rejects` takes the promise of such a
  call.

## 1.6

- A test file with a fixture at its top level can call `test`
  after an `await` (not on Deno). Before, that was an error.
- On Bun and Deno, `fakeClock` replaces a timer that a project
  file imports from `node:timers` or `node:timers/promises`.
- A test that ends with a timer that waits on its `fakeClock`
  fails. Before, the clock dropped the timer with no message.
  `clock.restore()` drops each timer. `ubq convert` makes
  `vi.useRealTimers()` a `clock.restore()` where a clock is in
  scope.
- `mockImport`: text in a string that looks like an import of a
  mock stays as it is, and does not cause an error. On Bun, a
  mock replaces a module that an ES module loads with `require`.

## 1.5

- `ubq --changed` finds each changed part of a file. Before, two
  changes far apart were one part, and each test that ran code
  between them ran.
- `ubq --changed` runs each test again after a change to the
  dependencies or the `ubq` key in `package.json`, to
  `tsconfig.json`, or to the lock file. The store has a new
  column for this, so the first run starts a new store. On Node
  and Deno, it also runs the tests of a test file again after a
  change to a JSON file that the test file imports.
- `ubq --failed` with no failed test, and `ubq --changed` with no
  change, exit with 0. Before, with 2.
- `--baseline` goes with `--failed` and `--changed`. The new
  `baseline` key names a command that prepares the checkout, such
  as a build.
- `ubq covers` and `ubq uncovered` do not count the coverage of a
  test file that is gone.
- A person at a terminal gets one line of progress while a run
  goes on. An agent, a pipe, and CI do not get it.
- `UBQ_COVERAGE=v8` is gone. A run with it had no load hook, so
  it did not have each feature of a run. The runner on Node has
  one collector: source counters.
- Coverage on Bun: a file with a `const` type parameter in an
  interface or in a type gets counters, and a child process that a
  test starts with a new environment has coverage.

## 1.4

- Tests of a server. `baseURL` from `'ubqtest/browser'` is the
  `browser.url` key. `browser.command` can be a list of commands,
  for more than one server. The new key `"parallel": false` runs
  the test files one at a time, for test files that share one
  server. The request object of a page (`page.request`) does not
  have the 2000 ms limit of the page.
- `browser({ pageErrors: 'allow' })`: an error that the page
  does not catch does not fail the test.
- `assert.eventually(fn, pattern, { timeout: ms })`: a time limit
  other than 2000 ms.
- `ubq convert`, for Playwright Test: the `baseURL` and `request`
  fixtures, a `test.step` that is a statement,
  `test.skip(condition, reason)`, `test.describe.configure({
  mode: 'serial' })`, and a check with a `timeout` option. The
  note for `playwright.config` names each `webServer` command,
  and the `parallel` key for `workers: 1`. The word "browser" in
  a comment does not stop the rule for `page`. The conversion
  guide has a section for many files with one `test.extend`.
- `ubq convert` writes a pattern for more matchers of `expect`:
  `expect.not.stringContaining`, `expect.not.objectContaining`,
  `stringContaining` of a value that is not a literal, and
  `stringContaining('')` (before, the file did not convert). In
  `arrayContaining`: a whole object, a name, a matcher, and a
  list that is not an array literal. A function or an import
  that builds its result from values with matchers gives a
  pattern. A spread `...(c && { ... })` is a pattern.
- `ubq convert`, for vitest and jest: `vi.waitFor` with a
  `toContain` check or a longer limit, `test.each` and
  `test.skipIf` on a test function that a helper gives as a
  parameter, `it.each(table)` with a table that the file does not
  show, and `runIf` and `skipIf` with `{ timeout: ms }`.
- `ubq convert` makes fewer type errors and load errors:
  `a.b?.length` for `toHaveLength` of a value that can be
  undefined, and `import.meta.dirname` for `__dirname` in a
  helper file that a converted test imports.
- The report of a test in a loop that does not return has the
  line of the loop more often on a machine with much load. `ubq
  doctor` asks for `playwright-core` only if a test opens a page.

## 1.3

- `beforeAll({ timeout: ms }, fn)` and `afterAll({ timeout: ms },
  fn)`: a time limit for one hook. `ubq convert` writes it for
  `beforeAll(fn, ms)`.
- `onTestFailed(fn)`: `fn` runs when the test ends, if the test
  has a failure.
- `ubq convert` gives a matcher of `expect` outside an `expect()`
  call its form in a pattern, with a note: the argument of a
  helper, or a constant that a helper gets. A function that
  returns a value with a matcher gives a pattern, also through
  an import from a file of the same run.
- `ubq mutate` runs each test that reads the left operand for a
  change of `||` or `&&`. Before, it ran only the tests that read
  the right operand, and such a change survived.
- `ubq convert` writes the ubq form for more vitest calls: a key
  with dots in `toHaveProperty`, more matchers, more `it.each`
  tables, a `Once` call on the line that makes a spy,
  `vi.waitFor` with one check, `runIf` and `skipIf`,
  `vi.mock(import(path), factory)`, and a dynamic import of a
  module with a mock object. See `CONVERT.md`.

## 1.2

- `ubq convert` does more of the work for vitest and jest tests:
  module mocks (`vi.mock`, `vi.hoisted`, a spy on a namespace, a
  dynamic import) become `mockImport`, and fake timers, `it.each`
  tables, spy calls, and constants with matchers become their ubq
  forms. See `CONVERT.md`.
- `ubq convert` no longer drops a check: `toHaveProperty(key,
  value)` compares the value, and `resolves.toMatch` checks the
  value of the promise.
- Spies: `s.impl` sets what a spy does, `s.next` holds functions
  for one call each, and `spy.clear()` forgets the calls of each
  spy of the file. A spy of `spyOn` has the type of its method.
- `mockImport` takes a list of modules under test, and gives one
  instance with all of them.
- The fake clock has `runPending()` and `runPendingSync()`.
- `assert.deepEqual` and `isDeepEqual` take an object with no
  prototype as equal to a plain object with the same content.
- `ubq mutate` applies its change in a child process that a test
  starts with a new environment (on Node).
- Fixes for workerd, for Bun, for the store, and for a test that
  does not return.

## 1.1

- `any.objectWith(pattern)`: one object of an `assert.matchOnly`
  pattern that can have other keys. `ubq convert` writes it for
  `expect.objectContaining` in an exact comparison.
- `ubq convert --undefined-keys` adds each key with the value
  `undefined` that a failure names to the expected value in the
  source. A converted `toEqual` call can need such keys.
- The hint for keys with the value `undefined` names each key,
  also for a comparison call in `assert(value)`.
- A value in a failure has 40 lines at most.
- A spy has the `length` and the `name` of its function.
- `ubq doctor` and `ubq convert <folder>` leave out the files
  that git ignores.
- `ubq convert <folder>` follows no link to a folder. A loop of
  links did not end.
- `ubq review` knows a converted test with a new name, if the
  two names have the same letters and digits.
- `clock.tickSync(ms)` and `clock.runAllSync()` of the fake
  clock run the timers with no wait and no promise callback, as
  `vi.advanceTimersByTime` and `vi.runAllTimers` do.
- `ubq doctor` reports syntax that Node cannot run also in a
  project with code for Bun. The line for Bun code is a FIX only
  if a test imports such a file.
- `ubq convert` deletes `vi.useRealTimers()`,
  `vi.unstubAllGlobals()`, and `vi.unstubAllEnvs()` at the end of
  a function or in a hook, and makes `expect(() =>
  f(x)).not.toThrow()` the call `f(x)` in a test with a different
  assertion.
- A program with no file, such as `node -e`, that loads ubqtest
  and has no test writes no run.

## 1.0

- Initial production release

## 0.0

- Beta releases
