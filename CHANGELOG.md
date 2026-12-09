# Change Log

- `assert.eventually(fn, pattern, { timeout: ms })`: a time limit
  other than 2000 ms. `ubq convert` writes it for `vi.waitFor`
  and `vi.waitUntil` with a longer limit, and for a check of
  Playwright with a `timeout` option.
- `ubq convert` writes a pattern for more matchers of `expect`:
  `expect.not.stringContaining` and `expect.not.objectContaining`
  become a function, `stringContaining('')` becomes `any.string`
  (before, the file did not convert), a whole object in
  `arrayContaining` becomes a function with `isMatchOnly`, and a
  function that builds its result from constants with matchers
  gives a pattern, also through an import. `stringContaining` of
  a value that is not a literal becomes a function.
  `arrayContaining` takes a name as an element, and a list that
  is not an array literal, and a matcher that is its element
  gets its form (before, `expect.any(Object)` stayed there). A
  spread `...(c && { ... })` in an
  expected object is a pattern.
- `ubq convert` changes `vi.waitFor` with a `toContain` check to
  `assert.eventually`.
- `ubq convert` changes `test.each` and `test.skipIf` on a test
  function that a helper gives as a parameter with the name
  `test`. Before, the call stayed, and failed in the run.
- `ubq convert` makes a loop for `it.each(table)` with a table
  that the file does not show, if the test takes names of a row.
  `runIf` and `skipIf` with the option `{ timeout: ms }` become
  the `skip` option in the same object.
- `ubq convert` writes `a.b?.length` for `toHaveLength` of a
  property, and of a name whose value comes from `x?.y`: no type
  error if the value can be undefined.
- `browser({ pageErrors: 'allow' })`: an error that the page
  does not catch does not fail the test.
- For tests of a server: `baseURL` from `'ubqtest/browser'` is
  the `browser.url` key, `browser.command` can be a list of
  commands, and the new key `"parallel": false` runs the test
  files one at a time. `ubq convert` changes the `baseURL` and
  `request` fixtures of Playwright Test, a `test.step` that is a
  statement, `test.skip(condition, reason)`, and
  `test.describe.configure({ mode: 'serial' })`. The word
  "browser" in a comment does not stop the rule for `page`.
- `ubq convert` writes `import.meta.dirname` for `__dirname` in a
  helper file that a converted test imports.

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
