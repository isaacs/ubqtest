# Change Log

- `ubq convert` makes the mock object of a spied namespace also
  when the file uses other exports of the namespace. The object
  then has each real export: `{ ...depReal, load: spy(...) }`.
- `ubq convert` changes a dynamic import of a project module, in a
  file with `vi.mock` factories or spies on a namespace, to a call
  of `mockImport` with the mock objects. In a `vi.mock` factory,
  `await import()` of the replaced module is the real module.
- A spy has `next`, a list of functions for one call each:
  `s.next.push(() => 3)`. A call takes the first function of
  `next`, if there is one, and not `impl`. `ubq convert` changes
  the `Once` calls of jest and vitest (`s.mockReturnValueOnce(v)`
  and the others) to it.
- `spy.clear()` forgets the calls of each spy of the test file.
  `ubq convert` changes `vi.clearAllMocks()` to it.
- The clock of `fakeClock()` has `runPending()` and
  `runPendingSync()`. They move the clock to the time of the last
  timer that waits now, so a timer that starts itself again runs
  one time. `ubq convert` changes `vi.runOnlyPendingTimers()` and
  `vi.runOnlyPendingTimersAsync()` to them.
- `ubq convert` changes the statement `await vi.waitUntil(fn)` to
  `await assert.eventually(fn, value => !!value)`.
- `ubq convert` changes `onTestFinished(fn)` of vitest to
  `cleanup(fn)`.
- `ubq convert` changes `s.mockReset()` of a spy with no
  implementation to `s.calls.length = 0` and `s.impl = undefined`.
- `ubq convert` changes an `it.each` table to a `for` loop also
  when a value that the name uses is not a literal. The index of
  the row is in the name in place of that value. The table can
  have a cast, or be a name that the file declares as an array.
- `ubq convert` makes the mock objects of `mockImport` also in a
  file whose imports of project modules have types. The types stay
  in an import.
- `ubq convert` changes `const names = vi.hoisted(fn)` at the top
  level of a file to a call of `fn` in its place.
- `ubq convert` changes `vi.mock(path, factory)` at the top level
  of a file to a mock object of `mockImport`. On a spy of that
  object, `vi.mocked(s)` and a cast become `s`.
- A spy has the property `impl`, the function that it calls. Set
  it to change what the spy does: `s.impl = () => 2`.
- `ubq convert` changes a statement such as `s.mockReturnValue(v)`
  on a later line to `s.impl = () => v`, also for
  `mockResolvedValue`, `mockRejectedValue`, and
  `mockImplementation`.
- `ubq convert` changes the statement `s.mockClear()` to
  `s.calls.length = 0`.
- `mockImport` takes a list of loaders as its first argument. The
  modules are in one instance, and the result is a list.
- `ubq convert` changes `vi.spyOn(module, 'name')` on an `import *
  as module` to a mock object of `mockImport`. Each other import of
  a project module of the file goes into that one instance.
- `spyOn(object, key, impl)` takes a plain function for a key that
  holds a spy, such as a key of a mock object of `mockImport`. The
  types refused it before.
- `ubq convert` changes the fake timers of vitest and jest to a
  clock of `fakeClock()`, for `useFakeTimers()` in a test or in a
  `beforeEach` or `beforeAll` hook: `clock.tickSync`, `clock.tick`,
  `clock.runAllSync`, `clock.runAll`, `clock.set`, `clock.timers`,
  and `clock.restore`.
- Under `fakeClock`, `clearTimeout`, `clearInterval`, and
  `clearImmediate` clear a real timer that started before the
  clock.
- A run of one file on Node with a test in a loop that does not
  return: the store has the run, and the exit code is 1. The
  watchdog does not use inspector port 9229.
- A store of a different version of ubq: the file stays, and its
  tables start again. Two `ubq` processes that started at that
  time could lose a run.
- In workerd, the `console` of a test file shows also when the
  test passes, in a `LOG` block, as in Node.
- After a test replaces `globalThis.console` with a new object,
  the `console` of the test file is that object.
- In workerd, a test file that throws at load with no test API
  call has the place of the throw in its error.
- In workerd, a throw in a test file after `test()` is an error
  of the file, as in Node, and the tests of the file run.
- `ubq uncovered` prints a note for each file in its list that
  has coverage of a different content from a different
  environment.
- `ubq merge` and `--baseline` open a store on Bun on macOS.
- On Bun with `bunInspectorCoverage`, a run with no runner says
  one time on stderr when the inspector gives no places.
- The failure for `assert.eventually` with no `await` names
  `assert.eventually`, not `assert.rejects`.
- A stuck test of a server test process with no stack says if
  the server answers.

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
