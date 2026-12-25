# Change Log

## 2.0

Breaking: a project that passes on 1.11 can fail on 2.0 in these
eight cases.

- `calls[n].args` of a typed spy has the types of the parameters.
  It was `unknown[]`. An `assert.deepEqual` or `assert.equal` on
  `args` with an expected value of a different type is a type
  error. Correct the expected value, or compare on purpose with
  `assert.deepEqual<unknown>(...)`. The hint names that form.

- A mock of `mockImport` with a key that is not an export of the
  real module is an error, when the real module loads. Before,
  such a key replaced nothing, and the call passed. Remove the
  key, or correct its name.

- With `"typecheck": "warn"`, a type error in a file of type
  tests (`*.test-d.ts`, `*.spec-d.ts`) fails the run. Before, it
  was a warning. Correct the type test.

- The type check reads the test files of the run, what they
  import, and the declaration files (`*.d.ts`) and files of type
  tests that the `tsconfig.json` lists. Before, it read each file
  of the config, which took 42 seconds at the root of a large
  repository. A `declare global` or a `declare module` in a `.ts`
  file that no test file imports is not read, and a use of such a
  name is a type error. Move the declaration to a `.d.ts` file. A
  type error in a source file that no test file imports is not
  reported: `tsc --noEmit` reports it.

- ubq does not read `UBQ_COVERAGE_CHECK`. In place of
  `UBQ_COVERAGE_CHECK=0`, set `UBQ_COVERAGE=null`: each key of
  the configuration with a plain value has such a variable. A run
  with the old variable prints a note, and `ubq doctor` has a FIX
  for a script or a workflow that has it.

- `clock.next()` and `clock.nextSync()` of a fake clock do not run
  a timer that starts in the call. Before, a `setImmediate` in a
  timer callback, and with `runZeroSync` a `setTimeout(fn, 0)`
  there, ran in the same call. That is how vitest does it, so a
  converted `advanceTimersToNextTimer` needs no change. Call
  `next()` one more time, or use `tick(0)`.

- With `browser.command`, ubq starts the server for each run.
  Before, it started the server only if the text of a test file
  of the run had `ubqtest/browser`, so a test file that gets its
  browser tests from a helper had no server. A run of other tests
  now needs a command that can start. If only some test files
  need the server, put the `browser` key in an entry of the
  `runs` key that has those files as its `include`.

- `assert.eventually` resolves to the value that matched. It was
  `Promise<void>`. A function with the return type
  `Promise<void>` that returns the call is a type error. Add
  `await` and no `return`.

New:

- A mock of `mockImport` for a name that the runtime cannot
  resolve or cannot load, such as `$app/stores` of a framework or
  `cloudflare:workers` on Node, is the full module. An import of a
  name that the mock does not have is an error that names it. See
  "A name that the runtime cannot find" in GUIDE.md.

- For "the tests ended, but the process did not exit", ubq runs
  the file one more time on Node and Deno, and a `HANG` block
  names the line that opened each timer, server, or socket, and
  its test. A timer with `unref()` is not in a `HANG` block.

- `assert.wasCalledWith` takes an array literal for an array
  parameter, and more values than the spy has parameters. The
  type check of such a call is much faster.

- A path with `--changed` or `--failed` is a filter: `ubq
  --changed test/api` runs only the tests of that folder that the
  option selects. `ubq --exclude <pattern>` leaves a file, a
  folder, or the files of a glob pattern out of a run. `ubq
  --watch` runs `ubq --changed` now, and again after each change
  to a file, until Ctrl-C. A change only in comments selects no
  test. The last
  line of a project with the `runs` key has the sum of the test
  counts of its entries.

- The `restoreEnv` key names environment variables that a test
  can leave changed, such as one that the code under test sets.
  The old value comes back after each test, with no failure.

- `timersMayStay(reason)` at the top of a test file: a timer
  that the test cannot stop, such as an interval of a package,
  can be open when the tests end.

- The name of a test or of a group can have ` > ` in it. In the
  ID of the test it has a backslash: `x.test.ts > a \> b`. It was
  an error before.

- Configuration: `UBQ_<KEY>` in the environment replaces a key
  for one run, such as `UBQ_TYPECHECK=false` in one job of CI.
  The `conditions` key gives export conditions to each test
  process, on each runtime. The `alias` key gives the module
  that an import name loads, as `resolve.alias` of vite and the
  `paths` of a tsconfig do, and `ubq doctor` reads it. The
  `compile` key names a module of the project whose function
  makes the code of a file from its source, such as a `.svelte`
  file. The value of `runs` can be the path of a module whose
  default export is the list.

- `ubq review` and `ubq check` read through `as` casts and `!`,
  count a call of an assertion helper as an assertion, give one
  note with a count for new `undefined` keys, show at most 200
  characters of an assertion, and do not list a test that moved
  into a loop as removed. `ubq check` prints the review notes on a
  pass.

- `ubq doctor` has a FIX for a test file that imports `ubqtest`
  and a different test tool, for an import of a module that is
  not there, and for a test file with `Deno.test` calls. On Node,
  it has a FIX for a JSON import with no attribute, an import of
  a file that Node cannot load, and `require()` in an ES module.
  It has a note for test files in a folder with a `package.json`
  of its own, and for a project with no `tsconfig.json`. The
  class field note names the files.

- Messages say more. `still open:` has the address of a socket
  and the port of a server. A test that changed an environment
  variable gets the old and the new value. A named import that a
  CommonJS package does not have gets the fix of Node.

- `ubq convert` does more forms: the types `Mock` and
  `MockInstance`, `vi.mocked(spy)`, `process.env['NAME']`, a
  getter spy that returns a value, `vi.mock` above an import, and
  more. It keeps the import of a local function with the name of
  a test function, gives a TODO for an assertion in `waitFor`, and
  for two tests with one name. A type import of `@playwright/test`
  comes from `playwright-core`. `mockReset()` and
  `vi.resetAllMocks()` write the first implementation of each spy
  that the file shows. `mockRestore()` in the middle of a test is
  `s.restore()`. A `vi.fn()` in an object with a cast gets a
  variable, so that `assert.wasCalledTimes` has a typed spy.
  `rejects.toBe(x)` is `assert.equal(await assert.rejects(p), x)`.
  See CONVERT.md.

- A call of `passes(fn)` that gives true is one assertion of the
  test, if `fn` ran an assertion. A test whose only check is a
  search with `passes` no longer fails with "the test ran no
  assertions". `ubq convert` gives a TODO that names a spy and
  `assert.wasCalledTimes` for `expect.assertions(n)` with a count
  of more than one.

- The spy of `spyOn` has `restore()`, which puts the method back
  before the test ends. Its type is `MethodSpy`.

- `assert.rejects(promise)` with no expected value passes for
  each rejection, and resolves to the reason as `unknown`. It is
  for a reason that is not an Error.

- A failed test has a hint if its file has an
  import statement for a linked package of the workspace that
  `mockImport` made a new instance of. The guide has the form for
  an import that must fail, and the rule for `import.meta.url`.

- `mockImport(subject, mocks, { fresh: true })` gives a new
  instance of the modules under test and of each module of the
  project that they import, with their own state. `ubq convert`
  writes it for `t.mockImport` of tap with no mocks, and names it
  for `vi.resetModules()`.

- `assert.containsMatch(list, pattern)` passes if an element of
  the iterable matches the pattern, by the rules of
  `assert.match`. A failure shows the differences of the element
  with the fewest differences. `ubq convert` writes it for
  `toContainEqual` with a matcher.

- `markSource(path)` says that a file or a folder is data that the
  test reads, with `readFileSync` or in a child process. A change
  to it then selects the test for `ubq --changed`, and `ubq check`
  asks for a new run. A call in a test or in a helper is for that
  test. A call at the top level is for each test of the file. See
  "After a change" in GUIDE.md.

- A failure of `assert.deepEqual` for two lists, where one is the
  other with more elements at the start or in the middle, shows
  only those elements. Before, one more element at the start gave a
  difference for each index.

- `ubq review` compares more tests of a conversion: a test of a
  callback that gets the test function as a parameter, a test of
  a `test.extend()` result of the old tool, and a test with a new
  name and the body that `ubq convert` makes. A note names the
  test files in which a hook, a mock, or a fake clock changed,
  and a second note counts the `expect.assertions` calls of the
  old files.

- `ubq uncovered` does not list a file that git ignores, such as
  build output that a child process of a test runs. The last
  line names the files that the list leaves out.

- `ubq check` names the entry of the `runs` key of a failed test.
  `ubq convert` names the snapshot files of the old tool that
  stay.

- `ubq convert` prints the count of type errors that are left,
  and the count before the conversion. It writes `s.restore()`
  for a helper that gives `{ restore: () => spy.mockRestore() }`.

- The `browser` key has three more parts. `"trace": true`: a
  failed test keeps a Playwright trace of each page in
  `.ubq/traces`, and the failure names the file. `"pageErrors":
  "allow"`: an error that a page does not catch fails no test.
  `"timeout"`: the time that the server of `"command"` has to
  answer, in milliseconds. The default is 60 seconds.

- `apiRequest()` of `'ubqtest/browser'` gives a request context of
  Playwright with the `browser.url` address, and starts no
  browser. `ubq convert` writes it for a test of Playwright Test
  that has only the `request` fixture.

- Each process that runs tests of ubq has `UBQ_TEST=1` in its
  environment, and so does a process that a test starts. A helper
  that a different test tool also loads reads it before it
  imports `ubqtest`.

- `ubq convert`: for `mockReturnValue(make())`, a `const` above
  the statement has the value. A `vi.useRealTimers()` call that is
  the first statement of a test goes, if nothing else of the
  project makes a fake clock. `toMatchObject` with a function in
  its pattern gets a TODO. A check that keeps its `expect` and a
  TODO keeps its matchers too. A file with `__dirname` that a
  converted test imports is not changed: a note names it.
  `toContainEqual` on a property writes `?.some(...)`, for a
  property that can be undefined. Playwright Test: a hook with no
  fixture becomes the hook of ubq, `test.fail(true, 'reason')` in
  a test becomes the `fails` option, one test with the `browser`
  fixture does not stop the other tests of its file, and a
  config with `defineConfig` stays as it is. Notes for more keys
  of an old config: `globalSetup`, `reporters`, `fakeTimers`,
  `typecheck`, and `trace` and the server `timeout` of a
  Playwright config.

- `ubq convert` makes a loop for more forms of `it.each`: a rest
  parameter, a default, a time limit, a template name, a table
  from an expression, a tagged table, a table that reads a name
  of the loop, and `it.for` and `describe.for` of vitest. A name
  with `%j` or `%o` has the JSON text of the value. A TODO for
  `it.each` says its cause.

- `ubq convert` changes the tests of `Deno.test`, with the
  assertions of the standard library of Deno (`@std/assert`).

Fixed:

- The code that a child process runs after its test ended is
  coverage of the test that started the child. Before, it was
  coverage of the test that ran at that time, so `ubq covers` and
  `ubq mutate` used the wrong test for a server that lives until
  the cleanup of the file.

## 1.11

- With `"transform": "swc"`, a decorator of JavaScript compiles to
  the `2023-11` version of the proposal, as `tsc` does. The
  `decoratorVersion` key selects `"2022-03"`, the version of ubq
  1.10. See `decoratorVersion` in docs/config.md.

- Fixes from a second trial conversion of sentry-javascript.
  Tests: a test can emit `beforeExit` or a signal, a library can
  replace the global `Promise`, a file that throws while it loads
  with a timer open ends, and a last test that never settles gets
  no false `process.exit` error. Mocks: paths with no extension
  on Bun, a `require` in a `.js` file of a package with no
  `"type"`, a package with a second file for `require`, and text
  that looks like an import in a type or a comment. Coverage: a
  `beforeAll` hook in a helper does not remove the coverage of
  the load of the file. Browser: the stop of the browser takes
  milliseconds, not seconds, on macOS and Linux, the server of
  `command` has 60 seconds to answer (it had 30), and a `browser`
  of an entry of `runs` with a `command` uses the top-level `url`. Output: an
  `AggregateError` shows its errors, a long type shows its start
  and end, and `wasCalledTimes` shows one line for each call.
  `"transform": "swc"` keeps import attributes, and
  `"transform": "typescript"` refuses TypeScript 4. `ubq convert`
  reads `define` from a shared vite config, and no longer writes
  wrong code for the forms that the trial found.

## 1.10

- The `typecheck` key sets what a type error does. `true` (the
  default) fails the run. `"warn"` prints the type errors on
  stderr, and the run can pass. `false` does not check the types,
  as `"skipTypecheck": true` does. `ubq convert` writes `"warn"`
  if more than 5 type errors are left. See "Type checks" in
  GUIDE.md.

- Tests in Firefox and WebKit: the `type` and `launch` parts of
  the `browser` key, also in an entry of `runs`, `browser({ launch
  })` for one test, and the `browserName` export. Each entry of
  `runs` has its own snapshot files. See "Tests in a browser" in
  GUIDE.md.

- `ubq convert` changes `toMatchInlineSnapshot(text)` to
  `assert.snapshot(value)`, and writes the text to the snapshot
  file of the test file. See "toMatchInlineSnapshot" in
  CONVERT.md.

- The fake clock has `next()` and `nextSync()`, which run the next
  timer and return the count of timers that ran. `ubq convert`
  writes them for `advanceTimersToNextTimer`. `fakeClock({
  runZeroSync: true })` runs a `setTimeout` of 0 ms at the current
  time, as vitest, jest, and sinon do. `ubq convert` writes this
  option for a test that needs it. A delay that is text is its
  number, as in Node.

- The `retries` key: a test that fails runs again, in a new
  process. If it then passes, the run passes, and shows the test as
  flaky. The default is 0. An entry of `runs` can have its own.
  `ubq convert` writes the key from `retry` of a vitest config. See
  `retries` in docs/config.md.

- The `parallel` key also takes a count of test files that run at
  once (`4`), or a percentage of the CPUs (`"50%"`).
  `UBQ_PARALLEL` in the environment replaces the key for one run.
  `ubq convert` writes the key from a vitest config. See
  `parallel` in docs/config.md.

- An empty mock of `mockImport` works for a module whose export is a
  `Set`, a `Map`, a `Date`, or an object with private fields.

- A `spyOn(process, 'exit')` at the top level of a test file stays
  until the file ends, also in a run of one file.

## 1.9

- The `runs` key runs the tests more than one time, each with its
  own files, `env`, and `timeout`, as the `projects` of vitest.
  `ubq --run <name>` runs one entry. An `include` pattern can name
  the test files of a different package with `../`. `ubq convert`
  writes `runs` from the `projects` of a vitest config. See `runs`
  and `include` in docs/config.md.

- Fixes. On Linux, `ubq server` did not answer for a minute after
  a test process that loads many modules ended: a test from the
  server then failed with a time limit. A runner that got SIGKILL
  while it started could leave a test process. On Node 22, a child
  process of a test with a worker thread could end with a fatal
  error of Node (`Module::IsGraphAsync`) when it ended.

## 1.8

- A function in a pattern that is not a test: the type hint and
  the failure note name `any.deepEqual`. `ubq --help` lists
  `ubq convert --transform=<name>`.

- Fixes from a trial conversion of sentry-javascript, in child
  processes, failure output, `ubq convert`, `ubq review`, and
  `ubq doctor`. A test can set `UBQ_CHILD_COVERAGE=0` to turn off
  coverage in one child process. See "Tests that start a process"
  in GUIDE.md.

- New in the API: `passes(fn)` tries assertions and returns true
  or false. The `fails` option marks a test that must fail.
  `assert.wasCalledTimes` and `assert.wasCalledWith` check the
  calls of a spy, with clear failure messages. `any.deepEqual`
  compares a part of a pattern as a value. `ubq convert` writes
  these forms. See "API" in GUIDE.md and "Assertions" in
  docs/api-design.md.

- Setup and reports for CI: the `pretest`, `posttest`, `service`,
  and `junit` keys, `ubq show --junit`, and `ubq --shard`. See
  "CI" and "Commands before and after the tests" in GUIDE.md.

- `mockImport` makes a new instance only of what a mock reaches,
  so a spy on a module with no mock sees the calls of the code
  under test. The type parameters of `mockImport` changed. See
  "Mocks" in GUIDE.md. `ubq convert` runs the type check after
  it converts TypeScript files and adds a cast where a spy form
  has a type error. See "The type check" in CONVERT.md.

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
