# ubq guide

How to write and run tests with `ubqtest`. This text comes from
the installed package, so it is correct for the installed version.
`ubq guide` prints its core: what each test and each run needs.
The list of topics at the end of the core names the other
sections: `ubq guide <topic>` prints one, and `ubq guide all`
prints the whole guide. `ubq guide convert` tells how to move a
project from a different test tool. `ubq doctor` checks the setup
of a project: it prints one `FIX` line for each problem, and its
exit code is 1 if there is a problem.

## A test file

```ts
// test/parse.test.ts
import { assert, describe, test } from 'ubqtest'
import { parse } from '../src/parse.ts'

describe('parse', () => {
  test('circle', () => {
    const shape = parse('c')
    assert(shape) // narrows away undefined
    assert.equal(shape.kind, 'circle')
  })

  test('unknown input', () => {
    assert.throws(() => parse('?'), /unknown shape/)
  })

  for (const [input, kind] of [['c', 'circle'], ['s', 'square']] as const)
    test(`kind of ${input}`, () => {
      assert.match(parse(input), { kind })
    })
})
```

- The name of a test file ends in `.test.ts` (or `.test.js`,
  `.test.mts`, `.test.tsx`, and so on). The file can be in any
  folder of the project, but not in `node_modules`, in a folder
  whose name starts with a dot, in a folder with its own
  `package.json`, or in `dist` at the root.
- Import each function from `'ubqtest'`. ubq adds no globals,
  except the hooks in a test file with a DOM (`ubq guide dom`).
- Import source files with their extension: `'../src/parse.ts'`.
  Under `ubq`, `'../src/parse.js'` and `'../src/parse'` also find
  `parse.ts`, and `'../src'` finds `src/index.ts`. Source that
  imports files with no extension needs no change.
- A test file needs no build step and no configuration.

## Run

```
ubq                      all test files of the project
ubq test/parse.test.ts   one file (or a folder)
ubq test/parse.test.ts:9 the test at that line
ubq '<test id>'          one test, or the tests of a group
ubq --failed             the tests that failed in their last run
ubq --changed            the tests that ran code that changed, new or changed test files, and the tests that failed in their last run
ubq --changed test/api   the same, and only in the test files of that folder (also with --failed)
ubq --exclude 'test/slow/**'  all test files but these: a file, a folder, or a glob pattern. Also with a selection
node test/parse.test.ts  a test file is a plain program (also: deno run -A, bun)
```

A first word that is the name of a ubq command, such as `diff` or
`sql`, is the command. If a file or folder has that name too, ubq
prints a note. `ubq run <paths>` treats each argument as a path,
so `ubq run diff` runs the tests in the folder `diff`. `./diff`
also works. `ubq --help` lists the commands, and `ubq <command>
--help` prints the lines of one command.

Put this script in `package.json`:

```json
"scripts": { "test": "ubq" }
```

`npm test` runs the tests. `ubq --update` runs them and writes
their snapshots. `ubq --update <file>` writes only the snapshots
of that file.

Each run also runs the type checker, if the project has
`tsconfig.json` and the `typescript` package. Each type error is a
`TYPE` block, and the run fails. The tests run in any case. The
checker reads the test files of the run and what they import. A
run of a selection reports only the type errors of the files that
it used. `ubq guide types` has the rest.

Use `npx ubq` if `ubq` is not on the path. On Bun: `bun
node_modules/ubqtest/cli.js`.

The last line of the output is the summary: `pass: 12 tests (run 7)`
or `fail: 2 failed, 10 passed (run 8: ubq failures 8)`. The command in
a failed summary prints the failures of that run again. Use it with
the number: with no number, `ubq failures` shows the newest run of the
store, and a different person or agent can have a newer run. Passed
tests print nothing. After a selection, `N not selected` counts the
tests that did not run in the files that ran. It does not count the
tests of files that did not run.

A run does not list code that no test ran. `ubq uncovered` lists
it, and `ubq check` names the changed lines that no test ran. To
fail a run of all tests for such code, set `"coverage": "full"`
(`ubq guide config`). The run then lists the code if it has
fewer than 5 ranges. `ubq uncovered` also exits with 1 if it
lists code.

Exit codes: 0 pass (also if each test skipped), 1 failure, 2 no
tests matched, 4 wrong command or configuration. In a run of more
than one file, a file of the command with no test that matches
is an error of that file: 1. `ubq --failed`
with no failed test, and `ubq --changed` with no change, exit
with 0.

A failure block has the test ID, the message, the location, the
source line, the difference, and the command that runs the test
again:

```
FAIL test/parse.test.ts > parse > circle
  expected values to be equal
  at test/parse.test.ts:9:12
  > assert.equal(shape.kind, 'circle')
  actual:   'square'
  expected: 'circle'
  since run 7, where it passed, these lines that it runs changed: src/parse.ts:12-14
  rerun: ubq test/parse.test.ts:6
```

The message of an error has a `cause:` line for each error of its
`cause` chain, 5 at most, such as `cause: Error: connect
ECONNREFUSED 127.0.0.1:3000` under `TypeError: fetch failed`.

The `since` line is in the block of a test that passed in an
earlier stored run. It names the lines that the test ran in that
run and that are different now: the change that most likely broke
it. A place can be `src/a.ts:12 (lines removed)` or `src/a.ts
(removed)`. The line leaves out files of the `build` key and files
that git ignores: a test can write such a file on each run. A test
that fails again keeps the line of its first failure. If no line
that the test runs changed, the line names the changed lines that
ran while its test file loaded, such as a constant of a module.
If none of those changed, the line says so: then the cause is
outside the code, such as a data file, a snapshot, the
environment, the time, or the order of the tests.
`ubq --repeat 10 '<test id>'` tells if the test is flaky. If no
code changed and the version of ubq changed since that run, the
line names the two versions.

With the `retries` key (`"ubq": { "retries": 2 }`), a test that
fails runs again, that many times at most. If it then passes, it is
a pass, and the run prints its first failure in a `FLAKY` block.
The last line counts them: `pass: 41 tests, 1 flaky`. The default
is 0: a test passes the first time, or the run fails. Do not add
the key to make a failure go away: find the cause. `ubq history
'<test id>'` has the runs in which the test was flaky.

A run prints 20 failure blocks at most, and 20 type error blocks at
most. Then one line gives the count of the others: `and 3 more
failures.` The command of the summary line prints all of them. In CI
(`CI` is set), each failure block prints.

At a terminal, `FAIL`, `ERROR`, `TYPE`, `SURVIVED`, and `fail` are
red, and `pass` is cyan. There is no color in a pipe or a file, in
CI, with `NO_COLOR` set, or with `FORCE_COLOR=0`.

For a person at a terminal, a run shows one line of progress on
stderr while it runs, and removes the line at its end: `ubq: 3 of
8 files ended: 0 failed, 41 passed, 2 s`. The line shows only if
stdout and stderr are terminals, `CI` is not set, and no coding
agent started the command (ubq reads the variables that the
agents set, such as `CLAUDECODE`). The output of an agent does
not have it.

Console output of a test is captured. A failed test shows the last
20 lines of it in its failure block (in CI, all of it). The `console` of a test file shows also
when the test passes, in a `LOG` block: a `console.log` in a test
is a choice of the person who wrote it.

```
LOG test/parse.test.ts > reads the header
  | { len: 12 }
```

The output of the code under test shows only for a failure, and
in `ubq show`. If a passing run has such output, one line says so,
with the `ubq show` command.

- `globalThis.console.log` in a test file is hidden, as the output
  of the code under test is.
- `spyOn(console, 'error')` in a test file is a spy on the global
  console: it sees the calls of the code under test.
- In a test file that gets `ubqtest` with `require`, or that
  assigns `console` (`console = fake`), the `console` is the
  global console: its output shows only for a failure.

## Rules that fail a test

- A test with zero assertions fails. There is no opt-out. A call
  of a function of `node:assert` (`assert.strictEqual`) counts,
  for a library that checks with it. A call of the module itself
  (`assert(value)`) does not.
- `assert.rejects` or `assert.eventually` with no `await` fails.
- An assertion or an error that comes after the test ended, such
  as in a timer callback or in a promise with no `await`, fails
  that test.
- A test that ends with a timer that waits on its `fakeClock`
  fails. Clear the timer, or run it with `clock.runAll()`. To drop
  each timer, call `clock.restore()`. A timer with `unref()` and
  the timer of `AbortSignal.timeout` do not count.
- A test that changes `process.env` or the working directory and
  does not put the change back fails. Use `env()` and `cleanup()`.
  A variable that the `restoreEnv` key names is not a failure: its
  old value comes back (`ubq guide config`).
- A test that takes more than its time limit fails (default 5000 ms),
  also a test that does not await: it fails when it ends. The message
  lists what the test left open. On Node, a socket has its address:
  `still open: TCPSocketWrap (localhost:3031)`. Then, on Node and Deno, ubq runs
  that test one more time, and a `HANG` block names the line that opened each thing:
  `Timeout opened at test/a.test.ts:18:32`. A run makes 3 such
  reruns at most.
- A test file whose process stays alive after its tests is an
  error: "the tests ended, but the process did not exit". A timer,
  a server, or a socket is still open. On Node and Deno, ubq runs
  the file one more time, and a `HANG` block names the line that
  opened each thing, and the test that ran the line:
  `Timeout opened at src/poll.ts:94:5, in test: test/a.test.ts > polls`.
  The line can be in a package: then close what the package opened,
  or use `fakeClock()` so that its timers do not start. For a timer
  that the test cannot stop, such as an interval that a package
  starts when it loads, call `timersMayStay(reason)` at the top of
  the test file: then a timer can be open when the tests end. A
  server or a socket is an error as before.
- Two tests with the same name in one group are an error. The
  other tests run, and the run shows each duplicate.
- The ID of a test is `file > group > test`. A ` > ` in the name
  of a test or of a group has a backslash in the ID: the test
  `a > b` of `x.test.ts` has the ID `x.test.ts > a \> b`.
- A call to `process.exit` in a test file is an error.
- A failed assertion fails the test, also if code catches its
  error. To try assertions, use `passes(fn)`.
- A test with the `fails` option fails if it does not fail.

Do not weaken a test to get a pass. Each of these rules catches a
test that would pass for the wrong reason.

## API

[Complete API reference](https://ubq.dev/api/)

```ts
test(name, fn)
test(name, { skip?: string | false, fails?: string | false, timeout?: number }, fn)
// fn gets { signal, skip }. skip('reason') ends the test as skipped, for a condition that the test knows only while it runs.
describe(name, fn)                 // a name prefix for its tests. fn is sync: an async fn throws a TypeError.
describe(name, { skip?, fails?, timeout? }, fn)
beforeEach(fn)   afterEach(fn)     // before and after each test of the file, or of the describe that calls it. fn gets { signal, skip }
beforeAll(fn)    afterAll(fn)      // one time: before the first test and after the last test of the file, or of the describe
beforeAll({ timeout: 60_000 }, fn) // a time limit for this hook. The same for afterAll

assert(value, message?)            // truthy. Narrows the type.
assert.equal(actual, expected)     // Object.is. Does not narrow the type.
assert.notEqual(actual, expected)
assert.deepEqual(actual, expected) // strict: same structure, values, prototypes. An object with no prototype equals a plain object
assert.match(actual, pattern)      // a partial object. A RegExp tests a string. A function tests a value: { id: any.number }, or your own: { n: (v: unknown) => v !== 0 }
assert.matchOnly(actual, pattern)  // as match, and the value has no key that the pattern does not have, at each depth. For an exact comparison with a value that changes: { id: 1, time: any.number }
assert.contains(actual, expected)  // text in text, or an element of an array, Set, or other iterable
assert.notContains(actual, expected)
assert.containsMatch(list, pattern) // an element of the iterable matches the pattern, by the rules of match. A failure shows the element with the fewest differences.
assert.greaterThan(value, target)  // value > target. A failure shows the two values. The value can be row?.count: null and undefined fail.
assert.lessThan(value, target)     // value < target
assert.greaterThanOrEqual(value, target)   // value >= target
assert.lessThanOrEqual(value, target)      // value <= target
assert.close(value, target, precision?)   // the difference is less than 10 ** -precision / 2. The default precision is 2: less than 0.005.
assert.wasCalledTimes(spy, n)      // the spy has n calls. A failure shows the arguments of each call, one line for each.
assert.wasCalledWith(spy, [a, b])  // a call of the spy has the arguments, as matchOnly. A failure shows the differences from the nearest call.
assert.throws(fn, expected)        // expected is required. Returns the error.
await assert.rejects(promise, expected)   // resolves to the error
await assert.rejects(promise)      // passes for each rejection. Resolves to the reason, as unknown: for a reason that is not an Error
await assert.eventually(fn, pattern)      // as match. Calls fn again until it matches, 2000 ms at most. Resolves to the value that matched.
await assert.eventually(fn, pattern, { timeout: 10_000 })   // a different time limit
await assert.eventually(fn, pattern, { timeout: 180_000, interval: 5000 })   // the wait between two calls: 20 ms if not given
assert.snapshot(value)             // compares with saved text
assert.fail(message)
assert.type<typeof value, Expected>()   // the type check fails if the two types differ. At run time, one assertion that does nothing.
// Each assertion takes a message as its last argument: assert.equal(a, b, `case ${name}`). A failure shows it first.
any.number  any.string  any.boolean  any.bigint  any.symbol  any.function  any.object  any.array   // functions for a pattern: a value of that type. any.string also takes new String('a'), and so on for number, boolean, bigint, symbol.
any.typeof('string')               // typeof gives the name. Not new String('a').
any.defined                        // each value but null and undefined
any.instanceOf(URL)                // an instance of the class
any.arrayWith({ id: 7 }, /^b/)     // an array that has an element for each pattern, with other elements, in each order. An object is partial, as in match.
any.objectWith({ id: 7 })          // in matchOnly: an object that can have other keys at this level. The objects below it can not.
any.deepEqual(handler)             // a value that deepEqual passes for. A function or a RegExp in it is a value, not a test.
isDeepEqual(a, b)                  // true or false, by the rules of deepEqual. Not an assertion. A failed assert(value) shows the values of its calls.
isMatch(actual, pattern)           // true or false, by the rules of match. Not an assertion. assert(!list.some(item => isMatch(item, { id: 7 })))
isMatchOnly(actual, pattern)       // true or false, by the rules of matchOnly
passes(() => check(item))          // true if no assertion in the function failed. A failed one does not fail the test. Async function: a promise

spy(impl?)                         // records calls in spy.calls: { args, result, error, this }. args has the types of the parameters of impl, and is unknown[] with no impl or with overloads. this is not enumerable: deepEqual of a call does not see it
spyOn(object, key, impl?)          // replaces a method until the test ends. A second spyOn on the key wraps the first: with no impl, the first spy also records the call. s.restore() puts the method back before the test ends.
await mockImport(() => import('../src/a.ts'), [
  [() => import('../src/dep.ts'), { fn: replacement }],
])                                 // a new instance of a.ts. In it, fn of dep.ts is the replacement, and each other export of dep.ts is the real one

testdir({ 'a.txt': 'hi', sub: { 'b.json': '{}' } })  // a new folder, returns its path
env({ NAME: 'value', OTHER: undefined })             // set or delete, until the test ends
stub(globalThis, 'navigator', value)                 // set a property, until the test ends. undefined fits each key
cleanup(() => server.close())                        // runs when the test ends
onTestFailed(() => console.error(child.output))      // runs when the test ends, if the test has a failure
timersMayStay('the router starts an interval')       // at the top of the file: a timer can be open when the tests end
markSource('test/fixtures')                          // a file or a folder that the test reads as data: a change to it selects the test for ubq --changed
const clock = fakeClock({ now: 0 })                  // await clock.tick(ms), await clock.runAll(), await clock.runPending(), await clock.next(), clock.set(time), and clock.tickSync(ms), runAllSync(), runPendingSync(), nextSync()
```

- `await clock.next()` moves the clock to the next timer, runs each
  timer that is due at that time, and returns their count: 0 if no
  timer waits. A timer that starts in the call, such as a
  `setImmediate` in a timer callback, runs in a later call.
  `clock.nextSync()` has the same rule. A
  `setTimeout(fn, 0)` is due after 1 ms, as in
  Node. With `fakeClock({ runZeroSync: true })` it is due at
  the current time, as in vitest, jest, and sinon.
- `expected` of `throws` and `rejects` is a `RegExp` for the
  message, an error class, or a partial object. An Error instance
  is a type error: use `{ message: error.message }`. `rejects`
  with no `expected` passes for each rejection, and gives the
  reason as `unknown`. Use it only for a reason that is not an
  Error, and assert on the reason: `assert.equal(await
  assert.rejects(stop()), 'stopped')`. `throws` has no such form.
- An object pattern of `match` permits extra keys in the value, at
  each depth. `matchOnly` permits none: use it for an exact
  comparison of a value with a part that changes. An array pattern
  must have the same length: for an array that has some elements,
  `any.arrayWith(a, b)`. For one object of a `matchOnly` pattern
  that can have other keys, `any.objectWith({ ... })`.
- For a value that changes from run to run, such as a time or an
  id, use a function of `any` in the pattern: `{ id: any.string,
  at: any.instanceOf(Date) }`. Do not write a helper for it. For a
  check that `any` does not have, write the function: `{ n: (v:
  unknown) => v !== 0 }`. Import `any` from `'ubqtest'`: with no
  import, `any` is the type of TypeScript, and the type error has
  a `hint:` line.
- A failed assertion fails the test, also if code catches its
  error: a `try` in a helper, a `.catch`, or `assert.throws`
  around it. ubq records the failure before the throw, so a
  `catch` cannot hide it. This differs from vitest, jest, and
  `node:assert`, where a caught assertion is only an error.
- To try assertions and get true or false, use `passes(fn)`:
  `const found = envelopes.find(e => passes(() =>
  checkEnvelope(e)))`. A failed assertion in `fn` gives `false`,
  with no record. Another error, such as a `TypeError`, goes
  through to the test. A call that gives `true` is one assertion
  of the test, if `fn` ran an assertion. A call that gives
  `false` is none, so a test whose calls all give `false` must
  fail in its own way: `if (!found) checkEnvelope(envelopes[0])`
  gives the report. Use the result of each call: `ubq doctor` names a call
  whose result has no use, and `ubq review` lists an assertion
  that moved into `passes` as a weaker test. There is no
  `fails(fn)`: use `!passes(fn)`.
- "A call of the spy has these arguments":
  `assert.wasCalledWith(s, [pattern])`. "The spy has n calls":
  `assert.wasCalledTimes(s, n)`. A failure shows the calls. If a
  spy has no calls, the failure has a hint: the code under test
  can use a different instance of the module of the spy.
- A call of a spy has no order number. To test the order of the
  calls of two spies, give each one an implementation that adds a
  name to one list: `const a = spy(() => order.push('a'))`. Then
  `assert.deepEqual(order, ['a', 'b'])`.
- A `spyOn` spy puts its method back when the test ends. For code
  in the test that needs the original method before that:
  `s.restore()`. The spy keeps its calls. A spy of `spy()` has no
  `restore`, and `stub` has no such call.
- "The list has an element of this shape":
  `assert.containsMatch(list, pattern)`. For a condition that no
  assertion states, such as "no element has this shape":
  `assert(!list.some(item => isMatch(item, pattern)))`.
  `isDeepEqual` and `isMatchOnly` are
  the same with the rules of `deepEqual` and of `matchOnly`. If the
  assertion fails, the report shows each call, with the place of
  its first difference.
- The pattern must fit the type of the value. For a pattern that
  does not, on purpose: `assert.match<unknown>(value, pattern)`.
- The expected value of `equal` and `deepEqual` must have the type
  of the actual value. If the type checker refuses a comparison,
  make the value exact (`value!`, or narrow it with
  `assert(value)`). To compare two different types on purpose:
  `assert.equal<unknown>(a, b)`. A type error in the expected
  value has a `hint:` line that says so.
- `assert(value)` narrows the type of `value`. `assert.equal` does
  not: a second `assert.equal` on a value that the code changed
  is not a type error. To narrow a union: `assert(shape.kind ===
  'circle')`.
- `spy()` with no implementation takes any arguments. A spy with an
  implementation has its types: if the test calls the spy itself,
  give the implementation the parameters of that call,
  `spy((event: Event) => event)`. The `args` of a call have the
  types of the parameters, and `unknown` for each argument after
  them: `s.calls[0]!.args[0].id`. For a spy with no type, and for
  a function with overloads, `args` is `unknown[]`: compare them with `assert.wasCalledWith`, or
  test the type of an argument before you read a property of it.
- To change what a spy does after it is made, set `impl`:
  `s.impl = () => 2`. The change stays until the code sets `impl`
  again. For one call only: `s.next.push(() => 3)`. Each call
  takes the first function of `next`, if there is one, and not
  `impl`. For a different result in each
  call: `spy.results(a, b)` gives `a`, then `b`. A result that is
  an Error instance is thrown, and a call after the last result
  throws. For an async function:
  `spy.results(Promise.resolve(a), Promise.reject(error))`. To
  forget the calls: `s.calls.length = 0`. For each spy of the
  file: `spy.clear()`.
- The test function gets `{ signal }`. The signal aborts at the
  time limit. Pass it to `fetch` and to child processes.
- `skip` is the reason, as text: `{ skip: 'needs a GPU' }`. A
  condition: `{ skip: process.platform === 'win32' && 'needs fork' }`.
  For a condition that the test knows only while it runs, the
  test function gets `skip`: `test('x', async ({ skip }) => { if
  (!(await ready())) skip('the service is not there') ... })`.
- `fails` is the reason that the test must fail, as text:
  `{ fails: 'issue #12' }`. The test passes only if an assertion
  in it fails (also if code catches its error), or if its
  function throws or rejects. An error that nothing caught, while
  the test runs, also counts. A time limit, no assertion, a
  failed `beforeEach` hook, and a failure in `passes(fn)` do not
  count. If the test does not fail, it fails, with the reason. A
  condition: `{ fails: onBun && 'a bug of Bun' }`.
- An assertion outside a test is a function that throws if its
  check fails: at the top level of a file, or in a `cleanup()` of
  the file. A failure there is an `ERROR` block of the file, with
  the values. `assert.snapshot` needs a test.
- Tests of a file run one at a time, in the order of the file.
  Test files run in parallel, each in its own process, in a random
  order. A run with a failure prints the seed. `ubq --seed <n>`
  repeats the order. `"parallel": false` in the `ubq` key runs
  the files one at a time. `"parallel": 4` runs 4 at once, at
  most, and `"parallel": "50%"` runs a file for each 2 CPUs: for
  tests that start heavy processes. `UBQ_PARALLEL=2` in the
  environment replaces the key for one run, such as on a small CI
  machine.
- `fakeClock` replaces the global timers and `Date`. It also
  replaces a name that a file imported from `node:timers` or
  `node:timers/promises`. On Bun and Deno, that is for the files
  of the project in a run of `ubq`. There, a package keeps the
  real timer, and so does a test file that `bun` or `deno` runs
  with no `ubq`. A timer that started before the clock stays
  real, and `clearTimeout` clears it.
- The hooks have the rules of jest and vitest. A hook is for the
  `describe` whose function calls it, and for the groups in it. At
  the top level of a file, it is for each test of the file.
  - `beforeEach`: the hooks of an outer group run first.
    `afterEach`: the hooks of an inner group run first, and they
    run also if the test failed.
  - `beforeEach` and `afterEach` are part of the test. They have
    its time limit. A fixture in them (`cleanup`, `env`,
    `testdir`, `spyOn`) lasts until the test ends. A failure in
    them fails the test.
  - `beforeAll` runs before the first test of its group that runs,
    and `afterAll` after the last one. They do not run if each
    test of the group is skipped or not selected. A fixture in
    `beforeAll` lasts until the group ends. If `beforeAll` fails,
    each test of the group fails. Their time limit is the
    `timeout` option of the group, or of the config. For a
    different limit for one hook: `beforeAll({ timeout: ms }, fn)`
    and `afterAll({ timeout: ms }, fn)`.
  - `beforeEach` and `afterEach` take one argument, the function.
    A function that a hook returns does not run: use
    `cleanup(fn)`.
  - `onTestFailed(fn)` in a test or in a `beforeEach` hook: `fn`
    runs when the test ends, if the test has a failure at that
    point. It runs with the `cleanup` functions, in reverse
    order. Use it for a report that helps only then, such as the
    output of a child process.
  - An assertion in a hook does not count for the rule that a test
    must run an assertion.

  ```ts
  describe('the store', () => {
    let db: Db
    beforeEach(async () => {
      db = await open(':memory:')
      cleanup(() => db.close())
    })
    test('adds a row', () => {
      db.add(1)
      assert.equal(db.count(), 1)
    })
  })
  ```
- `testdir`, `env`, `cleanup`, and `spyOn` at the top level of a
  file (before the first `test`) last until the file ends. A file
  can call `test` after an `await`: the file ends after its last
  line. On Deno, a file with such a fixture must call `test` with
  no `await` after the first call. A hook of the file
  (`beforeEach` and the others at the top level) must come before
  the first `await` that follows a `test` call.
  `mockImport` at the top level gives one instance that all tests
  of the file share.
- A failed test keeps its `testdir` folder, and the failure block
  prints the path.
- `mockImport` gives the module under test with its mocks.
  The two loaders must have the form `() => import('...')`. A mock
  with a spy:

  ```ts
  test('checkout charges the card', async () => {
    const charge = spy(async (card: string, cents: number) => ({ id: 'r1', cents }))
    const { checkout } = await mockImport(() => import('../src/cart.ts'), [
      [() => import('../src/payment.ts'), { charge }],
    ])
    await checkout(items, 'card-1')
    assert.wasCalledWith(charge, ['card-1', 700])
  })
  ```

  - **A mock gives only the exports to replace.** Each other
    export of the dependency is the real one. Do not spread the
    real module into the mock. The real dependency loads only if
    the code uses an export that the mock does not have: a mock
    with each export that the code uses keeps a module that
    cannot load in a test out of the instance. Code in the
    dependency that calls its own export calls the real one. An
    object export of the mock can leave out keys, also in its
    objects: the code under test gets `undefined` for a key that
    is not there.
  - **More than one module under test.** Give a list of
    loaders. The modules are in one instance, and the result is a
    list. A test that imports a helper of the project, or a second
    source module, puts each of them in the list:

    ```ts
    const [{ checkout }, { reset }] = await mockImport(
      [() => import('../src/cart.ts'), () => import('./helpers.ts')],
      [[() => import('../src/payment.ts'), payment]],
    )
    ```

  - **Which modules are new.** Only what a mock reaches: each
    mocked project module, and each project module that imports a
    mock, directly or through other project modules. A linked
    package of the workspace is project code: see `ubq guide
    mock`. Each other
    module, also a module under test, is the one that the test
    file has: its state, its classes (`instanceof`), and its
    objects, such as a React context, are the same in the test and
    in the code under test. A spy on an object of such a module
    sees the calls of the code under test. For a new instance of a
    module with no change to it, also a module under test, give an
    empty mock: `[() => import('../src/config.ts'), {}]`.
  - **A new instance of all of it.** With `{ fresh: true }` as
    the third argument, the modules under test and each module of
    the project that they import are new, with their own state:
    `await mockImport(() => import('../src/sdk.ts'), [], { fresh:
    true })`. Two such calls give two instances that share no
    state. Use it for code with state in modules, in place of an
    empty mock for each such module. A package is not new, also a
    link to a package of the workspace, unless it imports a mock.
    The test file has the old instances: a spy on an object that
    the test file imports does not see the calls of the new
    instance. Get such a module from the same call, in the list
    of modules under test.
  - **A mock for each test of a file.** Call `mockImport` one
    time, at the top level of the file, with the mock object in a
    `const`. To change the mock for one test, use `spyOn` or
    `stub` on that object. The change is in the instance too, and
    the old value comes back when the test ends. A plain
    assignment to the object does not change the instance.
    `ubq guide mock` has the rest: types, a package that imports
    the module, and a mock that replaced no import.

    ```ts
    const payment = { charge: spy(async (card: string, cents: number) => ({ id: 'r1', cents })) }
    const { checkout } = await mockImport(() => import('../src/cart.ts'), [
      [() => import('../src/payment.ts'), payment],
    ])
    test('a card that the bank refuses', async () => {
      spyOn(payment, 'charge', async () => {
        throw new Error('refused')
      })
      await assert.rejects(checkout(items, 'card-1'), /refused/)
    })
    ```

- Snapshots are in `ubq-snapshots/`. Commit them. A value with no
  saved text fails. Only `ubq --update [file or test id]` writes
  them. Read the new text before you commit it. Each entry of an
  array or an object is on its own line in the text. The key of a
  snapshot has the test name, the message of the assertion if it
  has one, and a number: `basic tests > a*b 1`.
- With the `runs` key, each entry has its own snapshot file, with
  its name: `ubq-snapshots/test/a.test.ts.firefox.snap`. `ubq
  --update` writes the files of all entries, and `ubq --run
  firefox --update` those of one. An entry with no file reads
  `test/a.test.ts.snap`, if the project has it from a time with
  no `runs` key. Remove that file when each entry has its own.
  A plain `node test/a.test.ts` has no entry. To give it one, set
  `UBQ_RUN=firefox`.

## Names that do not exist

| Do not use | Use |
| --- | --- |
| `it` | `test` |
| `expect(x).toBe(y)`, `toEqual` | `assert.equal(x, y)`, `assert.deepEqual(x, y)` |
| `assert.ok`, `strictEqual`, `deepStrictEqual` | `assert(value)`, `assert.equal`, `assert.deepEqual` |
| `before`, `after` of `node:test` and mocha | `beforeAll`, `afterAll` |
| `test.only`, `describe.only` | `ubq <file>:<line>` or `ubq '<test id>'` |
| `test.skip`, `test.todo`, `skipIf` | `test(name, { skip: 'reason' }, fn)` |
| `test.fails`, `test.failing` | `test(name, { fails: 'reason' }, fn)` |
| `test.each` | a `for` loop around `test()` |
| `retry` | the `retries` key, for each test of the project or of an entry of `runs`. `ubq --repeat <n>` counts the failures of a flaky test. |
| `vi.mock`, `jest.mock` | `mockImport` |
| `vi.fn`, `jest.fn` | `spy` |
| `vi.useFakeTimers` | `fakeClock` |
| `toMatchSnapshot`, `toMatchInlineSnapshot` | `assert.snapshot(value)` |
| `expectTypeOf(x).toEqualTypeOf<T>()` | `assert.type<typeof x, T>()` |
| `assert.doesNotThrow` | call the function, then assert on its result |
| a subtest in a test, `t.plan`, `t.end` | `describe`. A test ends when its function ends. |

## After a change

Coverage is always on, for each test. Before a change to a line,
`ubq covers <file>:<line>` names the tests that protect it.

After a change to the source, do these in order:

```
ubq --changed           runs only the tests that ran the code that changed, new or changed test files, and the tests that failed in their last run
ubq uncovered --diff    lists the code that you changed and that no test runs: write a test for it
ubq mutate --diff       a mutation check of the lines that you changed (below)
```

`ubq --watch` is for a person who edits code by hand: it runs `ubq
--changed` now, and again after each change to a file of the
project that git does not ignore, until Ctrl-C. It takes files and
folders, `--exclude`, and `--run`, as `ubq --changed` does. An
agent knows when its change is ready: it runs `ubq --changed` at
that time, such as in a stop hook, and does not use `--watch`.

A change only in comments and in white space of a source file
selects no test (not with the `transform` or the `compile` key,
and not in a JSX file). Such a change in a test file runs the
tests of that file.

`ubq --changed` also runs each test again after a change to the
`ubq` key in `package.json`, to `tsconfig.json`, or to the
installed packages that the lock file names. For a lock file of
npm 7 or later, of pnpm, and for `bun.lock`, only a change to an
installed package counts: not the layout of the file, the version
of the project, or a range in a `package.json`. For each other
lock file, each change to the file counts. With no lock file, a
change to the dependencies in `package.json` counts.
A JSON file that a test
file imports counts as code that the test file runs (not on
Bun). ubq has no record of a file that a test reads with a
function, such as `readFileSync`, or that a child process of the
test reads. `ubq --changed` and `ubq check` do not see a change to
such a file. Name it with `markSource`:

```ts
import { markSource } from 'ubqtest'

// At the top level: for each test of the file.
markSource('test/fixtures')

// In a helper: for the test that calls it.
const startScenario = (dir: string) => {
  markSource(dir)
  return spawn('node', [join(dir, 'scenario.mjs')])
}
```

- The file then counts as code that the test ran. A change to it
  selects the test, and a failure names the lines that changed.
- A call in a test, in a `beforeEach` hook, or in a function that
  the test calls is for that test. A call at the top level of a
  test file or in a `beforeAll` hook is for each test of the file.
- A relative path is from the project root. A path outside the
  project is an error.
- A folder is each file below it at the time of the call, without
  the files that git ignores and without `node_modules`. A file
  that comes into the folder later is not a change, until the
  test runs again.
- A file that does not exist is permitted, such as the output of a
  build step. When the file exists, that is a change.

`--diff` is the difference from the last git commit, with files
that git does not have yet. `--diff=main` is the difference from
a different commit.

A mutation check tells if the tests of a file are strong:

```
ubq mutate src/cart.ts       makes small changes to the file, one at a time, and runs the tests of the changed code
ubq mutate src/cart.ts:20    only the changes on that line
ubq mutate --diff            only the lines that you changed
```

It changes an operator, a number, or a boolean (`-` to `+`, `<` to
`<=`, `0` to `1`), in the test processes only. The file does not
change. Each `SURVIVED` block is a change that no test failed for:
add a test for that case. The block names the tests that ran the
changed code, the closest first: a test of a test file with the
name of the source file (`test/cart.test.ts` for `src/cart.ts`),
then the tests that run the least other code. The first is usually
the best place for an assertion that the change breaks. Some
changes cannot make a test fail,
because the changed code does the same thing. Do not change
correct code for them. Run the tests before the check (`ubq`).
With the `runs` key, each test runs in its entry, with the `env`
and `timeout` of the entry, and a change survives only if no test
fails for it in any entry. `ubq mutate --run <name>` checks one
entry.

## Before you say that the work is done

```
ubq check                 is the last result of the tests the result of the code as it is now?
ubq check --diff=<commit> the same, with the lines that differ from that commit (default: the last commit)
```

`ubq check` runs no test. It reads the store, and fails (exit code
1) if:

- a test failed in its last run, or a test file did not load
  (`ubq --failed`);
- code changed after the last run of the tests that ran it, or a
  test file never ran (`ubq --changed`);
- the last run had type errors (not with `"typecheck": "warn"`);
- code in the lines that differ from the last git commit ran in no
  test, or a changed file with code is loaded by no test. ubq
  checks the lines only when the other checks pass, and only in a
  git repository.

Each problem is a line that names the command to run. The last
line is the result: `fail: 2 failed tests, 1 test file to run
again`, or `pass: 17 tests pass on the code as it is now, and each
change ran in a test.` A result of `ubq` that is older than your
last change is not a result of your change. Run `ubq check` before
you tell the user that the tests pass.

On a pass, `ubq check` also lists the changes to the tests that a
person must look at (the items and the notes of `ubq review`, in
a git repository). A note says what review did not compare. This
output is the end of the work: put it at the end
of your last message, or in the description of a pull request.

```
ubq review                 the changes to the tests that a person must look at
ubq review --diff=main     the same, from where the branch left main
```

`ubq review` reads the git diff, the test files at the base commit
and now, and the store. It lists, with the most serious first:

- `configuration`: the `ubq` key of `package.json` changed. It can
  leave tests out.
- `removed`: a test that the base commit has, and the code does
  not. A test with a new name, and the same body or each of the
  old assertions, is not removed: review compares it as `<new ID>
  (was <old name>)`. A test that is now in a loop, such as a test
  of `describe.each` before, is not removed, if the last run has a
  test with each part of its ID.
- `skipped`: a test with a new `skip`.
- `fewer assertions`: a test with fewer assertion calls than
  before, with the calls that went away (`-`) and the new ones
  (`+`).
- `assertions changed`: a test with the same count of assertions,
  and different ones. A change of only the format of the code, of
  a type argument such as `<unknown>`, of a cast (`as any`), or of
  a non-null mark (`!`) is no change. An assertion whose only
  change is new keys with the value `undefined` in an object, as
  `ubq convert --undefined-keys` adds them, is not an item: one
  note gives the count of such assertions.
- `cannot fail`: a new `assert` of a constant, such as
  `assert(true)`, in each file. It counts as an assertion and
  checks nothing.
- `snapshot removed`, `snapshot changed`: entries of
  `ubq-snapshots/`.
- `not measured`: a new `// ubq: not measured:` comment.

A test file that had the tests of a different tool at the base
commit is compared by test ID: a test that went away is
`removed`, and a new skip is `skipped`. For the assertions,
review makes the text that `ubq convert` gives for the old file,
and compares each test of the file with that text. An assertion
that is not as the command made it is a change by a person or an
agent after the command: a new expected value, a weaker assertion,
or the code for a `TODO(ubq)`. Such a test is `fewer assertions`
or `assertions changed`, with the calls of the command (`-`) and
the calls now (`+`). A change of only the format of the code is
no change. Review compares only the assertions, not the other
code of a test.

If the command cannot convert the old file, review compares only
the count of the assertion calls. Tests with names that are not
plain text, such as those of `it.each` and of a loop, are not
compared. A note names the count of files with no test that
review can compare.

Review also compares the tests of a wrapper function: a function
at the top level of the test file, or one that it imports from a
path, that calls `test` with a name and a function from its own
arguments.
The name of the test is the name in the call of the wrapper, with
the text that the wrapper adds to it, as in `` `${name} [esm]` ``
or `name + ' [cjs]'`. A wrapper that calls `test` two times makes
two tests. The assertions are those of the function argument that
the wrapper gives to `test`, or that the function of its test
calls. Review does not follow a function that the wrapper calls.
At the base commit, the wrapper of a converted file can call the
`test` of the old tool.

Two more forms give tests that review compares:

- A callback that gets the test function as a parameter with the
  name `test` or `it`, such as `each((mode, test) => { test('a',
  fn) })`. Review compares the test by the name in the source. The
  function that calls the callback can give the test a different
  name in the run, such as `a [esm]`, or make more than one test
  of it.
- At the base commit, the result of `test.extend()` of the old
  tool, in the test file or in a file that it imports from a
  path: `export const myTest = test.extend({ ... })`.

Review shows tests and assertions, not the other code of a test
file. A note gives the test files in which a hook, a mock
(`mockImport`, `spyOn`, `stub`), `env`, or a fake clock changed,
or is new or gone: read the diff of that code. For a converted
file, the change is from what `ubq convert` makes of the old
file. A second note gives the count of `expect.assertions(n)`
and `expect.hasAssertions()` calls of the old files, which ubq
does not have.

A call of an assertion helper is one assertion: a function at
the top level of the test file, or one that the file imports from
a path, with a call of `assert` in its body. For a module that the
file loads with `import()`, such as an argument of `mockImport`, a
call of the name of the export counts.

Review does not compare a test that it cannot find this way, such
as a test of a wrapper that makes the name at run time, or that
takes its arguments as `...rest`. For the changed test files, a
note names the count of tests of their last run that the source
does not show, at the base commit or now. It names the 10 files
with the most such tests, each with its count, and the count of
tests of the base commit that review did not list as removed
because a test of a loop has their names.

An item shows no more than 200 characters of an assertion. For a
longer one, it shows the start, then the text from the first
difference from the assertion at the same place on the other side,
and the full length: `assert.matchOnly(options, { … transport:
any.deepEqual(options.transport), … (572 characters)`.

An item about assertions says if the test runs code that changed:
`The test runs code that changed: src/math.ts:12`. An expected
value that changed with the code it checks is correct only if the
old value was wrong. Say why in your report. The exit code is 1 if
the list has an item. The list is not a list of errors: a person
decides. Only tests with names of plain text are compared: a name
with `${}` is not known before its file runs.

## Topics

`ubq guide <topic>` prints one section. `ubq guide all` prints the
whole guide.

| Topic | Section | Read it for |
| --- | --- | --- |
| `ubq guide mock` | Mocks | a mock that fails the type check, a module that a package imports, a package of the workspace, a name that the runtime cannot find, "replaced no import" |
| `ubq guide types` | Type checks | a `TYPE` block, a tsconfig with `references`, a monorepo |
| `ubq guide stored` | Questions about stored runs | an earlier run, a flaky or slow test, coverage, SQL, a run that does not end |
| `ubq guide ci` | CI | GitHub Actions: annotations, the cache, the summary, a review comment. JUnit XML. Shards |
| `ubq guide agents` | Agents | the skill, and the stop hook of Claude Code |
| `ubq guide dom` | Tests with a DOM | a component, Testing Library, jsdom, happy-dom |
| `ubq guide browser` | Tests in a browser | code that runs in a browser |
| `ubq guide runtimes` | Code for more than one runtime or system | code that runs only on Bun, Deno, or one system |
| `ubq guide processes` | Tests that start a process | a test that starts a command or a server |
| `ubq guide service` | Commands before and after the tests | a database or a server for all test files, Docker, `globalSetup` |
| `ubq guide workers` | Tests of a Cloudflare Worker | a project with a wrangler config |
| `ubq guide server` | Faster runs | many short runs |
| `ubq guide editors` | Editors | Neovim, VS Code, a language server |
| `ubq guide config` | Configuration | the `ubq` key, aliases, export conditions, `not measured` comments |
| `ubq guide requirements` | Requirements | versions, tsconfig options, `enum`, decorators, and JSX on Node |

## Mocks

More rules of `mockImport`. The core of the guide has the first
ones.

- **Types.** Each export of the mock must have the type of the
  real export. For a function with overloads, such as
  `fs.readdirSync`, a mock that fits one form can fail the type
  check: write `fakeReaddir as typeof fs.readdirSync`, or `as
  unknown as typeof fs.readdirSync` if the compiler rejects that
  cast (TS2352). A function with properties, such as
  `realpathSync` with `.native`, needs `as unknown as typeof
  fs.realpathSync`.
- **A fake that has a part of a large type.** A mock function
  that returns an object with 2 of the 40 methods of a `Client`
  fails the type check, and the check is correct. Cast the fake,
  one time, where the test makes it. The mock object then needs
  no cast, and the test keeps the types of its spies:

  ```ts
  const send = spy(async () => ({ ok: true }))
  const client = { send } as unknown as Client
  const { report } = await mockImport(() => import('../src/report.ts'), [
    [() => import('../src/sdk.ts'), { getClient: () => client }],
  ])
  test('report sends one event', async () => {
    await report('x')
    assert.wasCalledTimes(send, 1)
  })
  ```

  For a mock object that the test builds before the call, the
  type is `MockOf<typeof import('../src/sdk.ts')>`.
- A project module is new if its imports reach a mock, directly
  or through other project modules, in the text of the files. An
  `import()` with a name from a variable is not found:
  give that module an empty mock. With `fresh: true`, on Node and
  Deno, such an import of a project module is also new. On Bun it
  is the module of the test file. An `import type`, and an
  `import('x')` in a type or in a comment, load no module and make
  no module new. An import statement at the start of a line counts,
  also in a block comment or in a string of more than one line.
- A mock with exports of a module under test is an error. A mock
  replaces the imports of the modules under test. An empty mock of
  a module under test gives a new instance of it.
- **A key that is not an export.** A mock replaces exports of the
  real module. A key that the real module does not export, most
  often a name with a mistake in it, replaces nothing, and
  `mockImport` fails: "the mock of src/dep.ts has the key "helpr",
  which is not an export of the module". The check runs when the
  code under test also uses a real export of the module, because
  only then does the real module load. A CommonJS module can have
  its exports on its exports object only. The keys `default` and
  `__esModule` are permitted.
- **An import that must fail.** For code that handles a module
  that is not there, such as `try { await import('parser') }
  catch { ... }`, give the mock a getter that throws. The
  instance reads each key of the mock when the mock module loads,
  so the import fails with that error:

  ```ts
  const parser = {
    get parse(): never {
      throw new Error('not installed')
    },
  }
  ```
- **`import.meta.url` of a new instance** ends with `?mock=<n>`.
  `import.meta.filename` and `import.meta.dirname` do not. Code
  that makes a path from the URL must use `fileURLToPath`, which
  drops the query. Text operations on the URL keep it.
- **`require`.** On Node, a mock also replaces a module that the
  code loads with `require`. For a package with one file for
  `import` and a different file for `require`, one mock replaces
  the two files. On Bun, it replaces one that an ES
  module loads with `require('./name')`. On Bun and Deno, a
  module that a CommonJS file loads with `require` is the real
  one, and on Deno so is one that an ES module loads with
  `require`.
- **A name that the runtime cannot find.** A mock can replace a
  module that the runtime cannot resolve or cannot load: a virtual
  module of a build tool (`$app/stores`), a name of an alias, a
  package that is not installed, or `cloudflare:workers` on Node.
  No real module exists, so the mock is the full module: the code
  under test gets only the exports of the mock. The name in the
  loader must be the name in the import of the code under test.

  ```ts
  const stores = { page: () => 'a page' }
  // @ts-expect-error: only the build tool knows the name
  const { read } = await mockImport(() => import('../src/read.ts'), [[() => import('$app/stores'), stores]])
  ```

  - If an import statement of the code under test has a name that
    the mock does not have, `mockImport` fails: "the code under
    test imports "navigating" from $app/stores. The mock does not
    have it, and no real module has it". Add the name to the mock.
  - A namespace import (`import * as stores`) and an `import()`
    get `undefined` for a name that the mock does not have. A
    default import gets the `default` key of the mock, or the mock
    object if it has no such key.
  - On Node, a `require` of the name in a CommonJS file of the
    instance gives the mock object.
  - A path with no file (`'./nope.ts'`) is not such a name.
  - The type check does not know the name. Declare the module in a
    `.d.ts` file, or put `// @ts-expect-error` above the loader.
- **A dependency of a dependency.** A mock replaces a module in
  the project modules of the new instance. A project module is a
  code file whose real path has no `node_modules` folder. A mock
  does not go into a package of `node_modules`. If a package
  imports the module that you want to replace, make an instance of
  the package with the mock, and give that instance as the mock of
  the package:

  ```ts
  const reader = await mockImport(() => import('reader'), [[() => import('node:fs'), fs]])
  const { find } = await mockImport(() => import('../src/find.ts'), [[() => import('reader'), reader]])
  ```

  On Node, `'fs'` and `'node:fs'` are one module: one mock is
  enough. `'node:fs/promises'` is a different module.
- **A package of the workspace.** A link in `node_modules` to a
  package of the workspace (pnpm, npm, and yarn make such links)
  has its real path outside `node_modules`. So the files of that
  package are project modules: a mock goes into them, and a file
  of the package that imports a mock is a new instance. A mock of
  `@acme/core` thus also replaces the import of `@acme/core` in
  the files of `@acme/utils`, with no second `mockImport`.

  The cost: a test file with a static import of such a package
  has a different instance of it than the code under test. State
  of the package, such as a `WeakMap` or a list of handlers, is
  not the same in the two. The symptom is a call in the test that
  the code under test does not see:

  ```ts
  import { addHandler } from '@acme/utils' // imports @acme/core
  const { run } = await mockImport(() => import('../src/run.ts'), [[() => import('@acme/core'), core]])
  ```

  Put the package in the list of modules under test, and use that
  result:

  ```ts
  const [{ run }, { addHandler }] = await mockImport(
    [() => import('../src/run.ts'), () => import('@acme/utils')],
    [[() => import('@acme/core'), core]],
  )
  ```

  If a test fails in a file with such an import statement, the
  failure has a `hint:` line that names the package.

- A mock that no import of the new instance got is a failure of
  the test, when the test ends: "the mock of node:fs replaced no
  import". If the test has a different failure, that failure has
  the text as a `hint:` line. A package has the name that the
  loader has. If a project file of the instance names the module,
  the message has that file: the import is in code that did not
  run, or, on Deno, the file loads the module with `require`.

## Type checks

Each run also runs the type checker, if the project has
`tsconfig.json` and the `typescript` package. Each type error is a
`TYPE` block, and the run fails. The tests run in any case. The
`typecheck` key sets what a type error does:

| `typecheck` | |
| --- | --- |
| `true` (the default) | A type error fails the run. |
| `"warn"` | The run prints the `TYPE` blocks on stderr, and does not fail for them. The summary has their count. For a project with many old type errors in its tests. A type error in a file of type tests (`*.test-d.ts`, `*.spec-d.ts`) still fails the run: such a file checks only types. |
| `false` | No check. The project runs its type checker as a separate step. |

- With no `tsconfig.json` from a test file up to the project
  root, no run checks the types, also if the project has a config
  with a different name, such as `tsconfig.test.json`. `ubq doctor`
  has a note for such a project.
- A folder with its own `tsconfig.json` is checked too, if a test
  file of the run is in it.
- If a folder has `tsconfig.ubq.json`, the check reads that file,
  and not the `tsconfig.json` of the folder.
- A `tsconfig.json` with only `references` (each project of an
  Nx monorepo has one) gives the checker no file. For such a
  folder, ubq writes `tsconfig.ubq.json` one time, and prints a
  note. The file extends the referenced config that has the test
  files (`tsconfig.spec.json`), with `composite` off. The checker
  then reads the source of the other projects, and they need no
  build. The file is yours: change it as the project needs, and
  commit it.
- A `tsconfig.json` with `references` and its own files reads
  each referenced project from its build output. If that output
  is not there, the checker reports TS6305: build the referenced
  projects (`tsc -b`) before the tests, in CI too. If the build
  puts test files in `dist`, ubq does not run them: with no
  `include` key, it does not look in the `dist` folder of the
  root.
- The checker reads the test files of the run that the config
  lists, and what they import. It does not read the other source
  files of the config, so a run of 3 test files in a large
  repository is fast. A type error in a source file that no test
  file imports is not an error of the run: `tsc --noEmit` reports
  it.
- The checker also reads each declaration file (`*.d.ts`) and
  each file of type tests (`*.test-d.ts`, `*.spec-d.ts`) that the
  config lists. A `declare global` or a `declare module` in a
  `.ts` file that no test file imports is not read: put it in a
  `.d.ts` file.
- A JavaScript test file is checked only if the config has
  `allowJs` or `checkJs`.
- A run of a selection (`ubq <file>`, `ubq --changed`) reports
  the type errors of the files that it used: its test files, and
  the files that their tests ran. It does not fail for the
  others, such as a file that a test file imports only a type
  from. The summary has their count: `12 type errors in other
  files`. `ubq failures` prints them.
- If the type checker stops with no result, a `TYPE` block says
  so, and the run fails as for a type error. Run again.
- `assert.type<A, B>()` passes only if the two types are the same.
  For "`A` is assignable to `B`", write the condition as a type,
  and compare it with `true`:

  ```ts
  type Extends<A, B> = [A] extends [B] ? true : false
  assert.type<Extends<Circle, Shape>, true>()
  assert.type<Extends<Shape, Circle>, false>()
  ```

## Questions about stored runs

Each run is stored in `.ubq/runs.db` (git ignores `.ubq/`). These
commands read the store and run no test:

```
ubq failures [run]        the failures of a run again (default: the last run)
ubq show '<test id>'      the last result of a test, with its console output
ubq show --junit [run]    a run as JUnit XML (default: the last run)
ubq history '<test id>'   the result of a test in each stored run. Says if the test is flaky.
ubq diff [run] [run]      the tests whose status differs in two runs
ubq slow [run]            the slowest tests of the last run of all tests, or of a run
ubq uncovered [file]      code that no test ran, in each file that a test loaded. Not test files, and not test helpers. Exit code 1 if it lists code.
ubq uncovered --diff      code that no test ran, in the lines that you changed (from the last git commit)
ubq merge <store>...      adds the coverage of other stores: a project folder, a .ubq folder, or a runs.db file
ubq covers <file>:<line>  the tests that ran a line
ubq sql '<query>'         a read-only SQL query, as JSON lines
```

[The tables of the store](https://ubq.dev/store/), with their
columns and example queries for `ubq sql`.

What the store is, and what to expect from it:

- **Where.** `.ubq/` is in the project folder, next to
  `package.json`. Each package of a monorepo has its own. A git
  worktree is a different folder, with its own store.
- **Not in git.** ubq writes `.ubq/.gitignore`. So the store is the
  same on each branch, and a new branch or a new session does not
  start at run 1: the run numbers go on.
- **What it has.** The results of the last 50 runs, the coverage of
  the last run of each test, a cache of the source with counters
  (`counters/`), and the folders of `testdir`. Older runs go away.
- **Safe to remove.** It has no data that a run cannot make again,
  but the history. `rm -rf .ubq` is correct if a stored result is
  no longer true and you cannot run its file again. The next run of
  all tests makes the store again.
- **One store for each process in the folder.** If two agents, or
  an agent and a person, run tests in one checkout, the newest run
  can be the run of the other one. Use the run number of your own
  summary line: `ubq failures 12`.
- **Only the test files of the project count.** `ubq check`, `ubq
  --failed`, and `ubq --changed` read the last result of each test
  file that `ubq` with no arguments runs. A file that you ran by
  its path (`ubq scripts/try.ts`), and that is no test file by the
  configuration, was a trial: its result is in the history, and
  these commands do not read it. The result of a file that is
  gone does not count.
- **A test that is gone does not count.** If a failed test is no
  longer in its file, its result does not count after the next
  run of the file, also a run of a different test of that file.
- **After `ubq` passes, with no change to a file, `ubq check`
  names no failed test.** If it does, that is a fault of ubq.
- **A new version of ubq** can need a different form of the store.
  It then removes the stored data, and the history starts again.

A run record has the variables of the environment that can change a
result: `NODE_OPTIONS`, `NODE_ENV`, `TZ`, `LANG`, `LC_ALL`,
`UBQ_BROWSER`, `UBQ_PARALLEL`, and each
variable that replaces a key of the configuration, and the
version of ubq. If they differ from the run before, `ubq failures`
and `ubq show` print a line that names them: `environment: TZ=UTC. In run 7: TZ not set`.

More run commands:

```
ubq --repeat <n> <selection>        run the tests n times, count the failures of each
ubq --baseline <commit> <selection> show only the failures that the git commit does not have. Also with --failed or --changed
ubq --max-time <ms> <selection>     stop the run after that time
```

The checkout of `--baseline` has only the files of the commit:
no build output, no `.env`, no submodule. If the tests need such
files, the `baseline` key names a command that makes them. ubq
runs it in the checkout before the tests: `"ubq": { "baseline":
"npm run build" }`. `--baseline` does not go with `--repeat`.

With `--max-time`, each file that runs at that time stops, with
the processes that its tests started. Files that did not start
do not start. Each of these files is an error of the run, and the
exit code is 1. The type check still runs to its end. Use it for
a run in the background that must not run for a long time.

`ubq status` shows the runs in progress in the project: for each
one, the files that ended and the counts of their results, each
file that runs now with its time, and the test that runs in that
file with its time. Use it when a run takes longer than you
expect, to find the test that hangs. A run of one file shows only
after the top-level code of its file. If the process of a run is
gone (it was stopped), `ubq status` says so. `ubq failures` and
`ubq sql` read the results that a run in progress has stored.

```
run 12: ubq test/ (pid 4242, 31.0 s)
37 of 40 files ended: 0 failed, 212 passed
test/cart.test.ts, 30.2 s: test/cart.test.ts > checkout sends the order, 29.8 s
```

## CI

In GitHub Actions (`GITHUB_ACTIONS` is `true`), each `FAIL`,
`ERROR`, and `TYPE` block also prints a line in the form of an
annotation of GitHub: the failure shows at its line in the view of
the changes of a pull request. `ubq uncovered` and `ubq uncovered
--diff` do the same for each range that no test ran, as a warning.
A step that runs `ubq uncovered --diff` puts the changed code with
no test next to the change. The path is from the root of the
repository (`GITHUB_WORKSPACE`), so a project in a folder of the
repository works too. GitHub shows 10 annotations of each kind for
each step.

A job in CI starts with no `.ubq` folder, so each run makes the
cache of the source with counters again. Keep the folder
`.ubq/counters` between jobs, and a run is as fast as on your
machine (for 20 test files on 2 CPUs: 0.8 s, not 1.0 s, and a
quarter less CPU time). The name of each entry comes from the
text of its file, so an old entry is never wrong. With GitHub
Actions:

```yaml
- uses: actions/cache@v6
  with:
    path: .ubq/counters
    key: ubq-counters-${{ github.sha }}
    restore-keys: ubq-counters-
```

If `GITHUB_STEP_SUMMARY` is set, as it is in GitHub Actions, a run
also adds a section to the summary of the step: the result line, a
table of the failures, errors, and type errors (20 rows at most),
with the place and the command that runs each again, and the notes
of the run. Type errors that are warnings are only in the count of
the result line. The summary is on the page of the run, above the logs.

For a CI tool that reads test results as JUnit XML,
`ubq show --junit > results.xml` writes the last run in that form,
and the `"junit": "results.xml"` key writes the file after each
run. Each test file is a `testsuite`. Each test is a `testcase`,
with the path of the file as its `classname`, and its groups and
name as its `name`. A failed test, also one that timed out, has
a `failure` with the place, the difference, and what the test
left open. A file that did not load is a `testcase` with an
`error`. A skipped test has `skipped` with the reason, also for a
todo. The console output of a test is in `system-out` and
`system-err`. The file has only the tests of the run: a run of one
file gives a report of one file.

To split the tests over CI jobs, give each job a part:
`ubq --shard 1/4` in the first job, `ubq --shard 2/4` in the
second, and so on. `--shard=1/4` also works. A shard is a part of
the selected test files: the files in the order of their paths,
and each fourth file from the first, second, third, or fourth. So
each job gets the same parts with no shared state, and the jobs
run each file one time. The summary names the shard: `pass: 30
tests, shard 1/4 (run 12)`. A shard with no file passes, with a
note. The `pretest`, `service`, and `posttest` commands run in
each job that has a test file, and
they and the tests get the shard in `UBQ_SHARD`, such as `1/4`: a
service can use it to choose a port or a database. A shard has
only part of the coverage, so a run of a shard does not do the
check of `"coverage": "full"`. `ubq merge` joins the stores of the
jobs (`ubq guide runtimes`).

In GitHub Actions, the list of `ubq review` can be a comment on
each pull request.
The job needs the base commit, and a run of the tests first: then
an item says if the test runs code that changed.

```yaml
  review:
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    permissions: { contents: read, pull-requests: write }
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 }
      - uses: actions/setup-node@v7
      - run: npm ci
      - run: npx ubq || true
      - env: { GH_TOKEN: '${{ github.token }}' }
        run: |
          npx ubq review --diff=origin/${{ github.base_ref }} > review.txt || [ $? = 1 ]
          { echo '```text'; cat review.txt; echo '```'; } > review.md
          gh pr comment ${{ github.event.pull_request.number }} --edit-last --create-if-none --body-file review.md
```

The pull request gets one comment, and each push changes it.
`--edit-last` changes the last comment of the user of the token:
if the workflow writes other comments, find the comment by a
marker instead. The workflow of ubq (`.github/workflows/ci.yml`)
does that, uses the coverage of all its CI jobs (`ubq merge`),
writes a comment only once the list has an item, and writes the
list to the job summary for a pull request from a fork, whose
token cannot write a comment.

## Agents

`ubq skill` writes the `use-ubq` skill to the skill folders of the
project and of the agent that runs the command. To select the
place, name the agent or a folder: `ubq skill cursor`, `ubq skill
.myagent/skills`.

`ubq skill` does not change the settings of the agent. For Claude
Code, it prints a note: ask the user about a stop hook. If the user
wants it, `ubq skill --hook` adds `ubq check --hook` to
`.claude/settings.json` as a stop hook of Claude Code, and says so. A
hook of an older ubq gets the new command with no `--hook`. The hook
does nothing in a project that does not have `ubqtest`, such as one
that removed it: remove the entry in `hooks.Stop` of that file too.
While `ubq check` finds a problem, Claude Code cannot end its turn: it
gets the report and works on. When it stops again with the same
report, the hook lets it stop, so that it can tell the user what it
could not do. A different report blocks again.

## Tests with a DOM

For code that reads `document` or `window`, such as a component of
React, Vue, Svelte, or Preact, with no browser. The `dom` key
gives a test file the DOM of jsdom or of happy-dom, as the
`environment` of vitest and the `testEnvironment` of jest do. Set
up one time:

```
npm install --save-dev jsdom
```

```json
{ "ubq": { "dom": { "package": "jsdom", "include": ["src/**/*.test.tsx"] } } }
```

| Key | Meaning |
| --- | --- |
| `package` | `"jsdom"` or `"happy-dom"`. The project must have the package. |
| `include` | Glob patterns of the test files that get the DOM, from the project root. With no `include`, each test file gets it. A DOM takes time to load: give it only to the files that need it. |
| `url` | The address of the page. The default is `http://localhost:3000/`. |

The test process makes the DOM before the test file loads. So a
library that reads `document` when it loads, such as Testing
Library, works with no setup, and with its imports in each order:

```ts
import { fireEvent, render, screen } from '@testing-library/react'
import { assert, test } from 'ubqtest'
import { Counter } from '../src/Counter.tsx'

test('a click adds one', () => {
  render(<Counter />)
  fireEvent.click(screen.getByRole('button'))
  assert.equal(screen.getByRole('button').textContent, 'count 1')
})
```

- The globals are those of a page: `window`, `document`,
  `navigator`, `location`, `localStorage`, `HTMLElement`, `Event`,
  `getComputedStyle`, and each other name of the window. `window`
  is `globalThis`.
- The timers, `URL`, `TextEncoder`, `crypto`, `performance`, and
  `console` are those of the runtime. So `fakeClock` works. With
  jsdom, `fetch`, `Request`, `Response`, and `Headers` are those
  of the runtime, and they take a signal of the `AbortController`
  of the page. happy-dom has its own.
- **What a test renders goes away when the test ends.** In a test
  file with a DOM, `beforeAll`, `afterAll`, `beforeEach`, and
  `afterEach` are also globals. Testing Library looks for a global
  `afterEach` when it loads, and gives it its `cleanup`. Do not
  call that `cleanup` in the test. Import the hooks in your own
  code, as in each other test file.
- `waitFor(fn)` of Testing Library calls the function again after
  it throws. A failed assertion of ubq fails the test also if
  other code catches its error, so do not put an assertion in
  that function. Use `await assert.eventually(() => value,
  pattern)`, or throw a plain error in the function: `if
  (!isMatch(value, pattern)) throw new Error('not yet')`.
- One DOM is for the whole test file. `document.body` is empty at
  the start of a test only if the test before removed what it
  added: Testing Library does. A value that a test sets, such as
  `localStorage` or `location`, stays for the next test. Put it
  back with `cleanup()`, or set it in a `beforeEach` hook.
- To set a property of the page that the DOM does not have, or to
  change one: `stub(window, 'matchMedia', fn)`,
  `stub(window, 'innerWidth', 500)`. The old value comes back when
  the test ends.
- With jsdom, `jsdom` is a global, as in jest and vitest:
  `jsdom.reconfigure({ url: 'http://localhost/page' })`.
- jest-dom checks (`toBeInTheDocument`, `toHaveTextContent`) are
  for `expect`, which ubq does not have. Assert on the element:
  `assert(screen.queryByRole('alert'))`,
  `assert.equal(element.textContent, 'saved')`,
  `assert.equal(input.value, 'x')`.
- Node does not run JSX. For `.tsx` and `.jsx` files on Node, the
  project needs the `transform` key: `ubq doctor` has the choices
  ("Source that Node cannot run"). Bun runs such files with no key.
- Run a test file with a DOM with `ubq`. As a plain program (`node
  file`), the DOM exists only after `ubqtest` loads: a library
  that the file imports above `ubqtest` then finds no `document`.
- The key is for Node and Bun. jsdom and happy-dom do not load in
  a test process of Deno.
- A DOM is not a browser: it has no layout, no navigation, and no
  real focus. For those, see `ubq guide browser`.

## Tests in a browser

For code that runs in a browser. The driver is Playwright, with
Chromium, or with Firefox or WebKit (see below). Set up one time:

```
npm install --save-dev playwright-core
npx ubq browser install     downloads the browsers of the configuration, if they are not there
```

```ts
import { assert, test } from 'ubqtest'
import { browser } from 'ubqtest/browser'

test('the button counts', async () => {
  const page = await browser()           // a Page of Playwright, in a new context
  await page.goto('/test/pages/count.html')
  await page.click('#add')
  await assert.eventually(() => page.textContent('#total'), '1')
})
```

- `browser()` gives a `Page` of Playwright. Use the Playwright
  API for all work with the page: `goto`, `click`, `fill`,
  `locator`, `getByRole`, `evaluate`. There is no `expect`: read
  a value from the page and use `assert`.
- A page changes with time. For a value that is not there at
  once, use `await assert.eventually(() => value, pattern)`. Do
  not use a fixed wait.
- The page closes when the test ends. An error that the page
  does not catch fails the test. For a page that makes such an
  error on purpose: `browser({ pageErrors: 'allow' })`. For a
  project where most pages do that: `"browser": { "pageErrors":
  "allow" }` in the `ubq` key.
- An action waits 2000 ms for its element. Then it fails, and the
  message names the element. A wait for an event has the same
  limit: `page.waitForRequest`, `page.waitForResponse`,
  `page.waitForEvent`. For a page that needs more time, call
  `page.setDefaultTimeout(30_000)`, or give the call its own
  limit: `page.waitForRequest(url, { timeout: 30_000 })`.
- The first `browser()` call of a file starts the browser. On a
  slow machine that takes seconds: give such a test a longer
  limit, `{ timeout: 30_000 }`.
- `browser(options)` takes the options of `browser.newContext`
  of Playwright, such as `viewport` and `locale`, and
  `pageErrors` and `launch`.
- A test can start a browser itself, with the Playwright of the
  project: for a server of its own, or for headers that
  `browser()` does not give. Such a page gives no coverage of the
  code that it runs.

Firefox and WebKit: `"browser": { "type": "firefox" }` in the `ubq`
key. The types are `chromium` (the default), `firefox`, and
`webkit`. A run has one browser. For more than one, use the `runs`
key. The `browser` of an entry adds to the top-level `browser`:

```json
"browser": { "url": "http://localhost:5173", "command": "npm run dev" },
"runs": [
  { "name": "chromium" },
  { "name": "firefox", "browser": { "type": "firefox" } },
  { "name": "webkit", "browser": { "type": "webkit" } }
]
```

- `ubq` runs each entry. A job of a CI matrix runs one: `npx ubq
  browser install --run firefox`, then `npx ubq --run firefox`.
- A test reads the type: `import { browserName } from
  'ubqtest/browser'`, then `test(name, { skip: browserName ===
  'webkit' && 'the reason' }, fn)`.
- Each entry has its own snapshot files.
- An entry with no `include` runs all test files. To run only the
  browser tests in Firefox, give the entry an `include`.

Launch options: the `launch` part of the `browser` key has the
options of `launchServer` of Playwright for each browser of the
run: `"launch": { "args": ["--lang=de"] }`. For one test:
`browser({ launch: { channel: 'chromium' } })`. The options of the
call add to those of the key. Such a call starts one more browser.
The calls of a file with the same `launch` share it. `ubq browser
install` reads only the key: for a `channel` or `headless: false`
in a call, run `npx playwright-core install chromium`.

Traces: with `"browser": { "trace": true }` in the `ubq` key, a
failed test keeps a Playwright trace of each page of `browser()`,
with screenshots and DOM snapshots. The failure names the file:

```
trace: npx playwright-core show-trace .ubq/traces/test/cart.test.ts/total.zip
```

- A test that passes keeps no trace. Each run removes the traces
  of the run before it.
- A second page of one test has `-2` at the end of the name. An
  entry of the `runs` key has its own folder:
  `.ubq/traces/<name>/`.
- In CI, upload the `.ubq/traces` folder of a failed job.
- The record of a trace makes each browser test slower.

Coverage: only Chromium records it. A test in Firefox or WebKit
gives no coverage of the code that its page runs. So `ubq
--changed` does not select that test for a change to that code,
and a line that only Firefox runs shows as not run. In Chromium,
the code of the project that a page runs is coverage of the
test, as the code that the test process runs. So `ubq
--changed`, `ubq uncovered`, and `ubq covers` work for it.

Which files a script of a page is coverage of:

- With no source map: the project file at the URL path of the
  script. The script is the file as it is.
- With a source map: each source of the map that is a file. The
  script can be a bundle of many files, and its URL can be any
  URL, such as one that `page.route` answers. The map is at the
  end of the script, or in the file that the last line of the
  script names. ubq reads that file from the disk, or asks the
  server of the script for it.
- A source that is a built file with a map of its own, or with a
  `.map` file next to it: the sources of that map. So a bundle
  of the output of a compiler is coverage of the source of the
  compiler. ubq follows 4 such steps.
- A name of webpack (`webpack://name/./src/a.ts`) is a path from
  the project root.
- A source in a different package of the same git repository
  counts for `ubq --changed` and `ubq covers`, as a file of an
  `include` pattern that starts with `../`. A file in
  `node_modules` does not count.

A bundler can write the name of a source with the wrong folder.
webpack does this for a source that a loader read from the map
of a built file. ubq then looks for the files of the repository
that have the same end of the path. The source is the file with
the text that the map has for it (`sourcesContent`). If the map
has no text, the source is the file that has the names of the
script at the places that the map gives.

Limits:

- A bundle with no source map gives no coverage. Build with
  source maps for the tests.
- Code that the bundler left out of the bundle shows as code
  that ran, if the bundle has code of that file before and after
  it.
- Build before the run. If a source is not the text that the map
  has for it, ubq cannot find its places in the script. It
  counts all of that file as code that ran, so a later change to
  it selects the test. A map with no `sourcesContent` does not
  always show this.

Which page `page.goto('/path')` loads:

- With no configuration: the file at that path from the project
  root. No server runs. The browser gets files as they are, so a
  page cannot load TypeScript: build first, or use a server.
- With `"ubq": { "browser": { "url": "http://localhost:5173" } }`
  in `package.json`: the path at that URL. Add `"command": "npm
  run dev"` and `ubq` starts the server for each run, if nothing
  answers at the URL, and stops it after the run. `"command"` can
  be a list of commands, for more than one server. `node <test
  file>` does not start the server. The server has 60 seconds to
  answer. For a different limit: `"timeout": 120000` in the
  `browser` key, in milliseconds. If only some test files need
  the server, put the `browser` key in an entry of the `runs` key
  that has those files as its `include`.
- A test with no page reads the URL: `import { baseURL } from
  'ubqtest/browser'`, then `fetch(baseURL + '/api')`. It is
  undefined with no `browser.url`. For the request object of
  Playwright with no browser: `const request = await
  apiRequest()`, also from `'ubqtest/browser'`. It takes the
  options of `request.newContext` of Playwright, and it ends when
  the test ends. For the request object of a page, with its
  cookies: `page.request`. The 2000 ms limit of a page does not
  apply to them.
- `"command"` with a list: ubq waits for `url` only. If the
  servers need different times to start, `url` must be the
  address of the slowest one.
- If the test files share one server and cannot run at the same
  time, add `"parallel": false` to the `ubq` key.
- A full URL always works: `page.goto('https://example.com')`.

A different browser version, or a shared download:

- The browser version comes from the version of `playwright-core`
  in the project.
- `PLAYWRIGHT_BROWSERS_PATH=<folder>` sets the folder of the
  download, for `ubq browser install` and for the tests. Use it
  for a cache that many CI jobs share.
- `UBQ_BROWSER=<path of a Chromium or Chrome program>` makes the
  tests use that program. No download is necessary then. It has
  no effect on Firefox and WebKit.

## Code for more than one runtime or system

Some code runs only on Bun, or only on Windows. One run cannot
run each line of such a project. The store keeps the coverage of
each environment (a runtime and a system, such as `bun-darwin`),
and `ubq uncovered` lists the code that no environment ran.

`ubq uncovered` tells you when you need this: it prints a note if
a range is on a line that names a runtime or a system
(`process.platform`, `Bun`, `Deno`).

On one machine, run the tests on each runtime. The second run
does not remove the coverage of the first:

```
npx ubq                           on Node
bun node_modules/ubqtest/cli.js   on Bun
npx ubq uncovered                 code that no runtime ran
```

For other systems, each CI job keeps its store, and one job
merges them. With GitHub Actions:

```yaml
jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-latest, macos-latest, windows-latest]
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
      - run: npm ci
      - run: npx ubq
      - uses: actions/upload-artifact@v7
        with:
          name: store-${{ matrix.os }}
          path: .ubq/runs.db*
          include-hidden-files: true
  coverage:
    needs: test
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
      - run: npm ci
      - uses: actions/download-artifact@v8
        with:
          pattern: store-*
          path: stores
      - run: npx ubq merge stores/*
      - run: npx ubq uncovered       # exit code 1 if no job ran some code
```

- `ubq merge <store>...` takes a project folder, a `.ubq` folder,
  or a `runs.db` file.
- Coverage of a file counts only if the file has the same content
  as now. Make each store from the same commit. If a file in the
  list of `ubq uncovered` has coverage of a different content from
  a different environment, a note names the file.
- `ubq --changed` uses only the last run of each test.

## Tests that start a process

A test can start the program under test as a child process: a
command, or a server. The code of the project that the child runs
is coverage of the test, as the code that the test process runs.
So `ubq --changed`, `ubq uncovered`, `ubq covers`, and `ubq
mutate` work for code that only a child runs. No setup is
necessary.

```ts
import { spawnSync } from 'node:child_process'
import { assert, test } from 'ubqtest'

test('the command prints its version', () => {
  const r = spawnSync('node', ['src/cli.ts', '--version'], { encoding: 'utf8' })
  assert.match(r.stdout, /^\d+\.\d+\.\d+\n$/)
})
```

- It works for a child on Node, Bun, or Deno, and for the
  processes that the child starts. For Deno, the test process
  must be Node, and the test must start `deno run`, `deno test`,
  or `deno serve` itself, not through a shell. ubq then adds the
  module to the arguments of the child. A Deno child does not
  load the module from `NODE_OPTIONS`. A Deno child that runs
  CommonJS code which requires an ES module package can fail with
  `Cannot resolve module`: Deno has this fault with each load hook
  (denoland/deno#37129). Turn off coverage for such a child, as
  the last item of this list says. On Bun, the
  `.cjs` and `.cts` files of a child have no coverage: Bun does
  not run CommonJS code that a plugin gives it.
- The code of a child is coverage of the test that started it,
  also if the child runs the code after that test ended. A child
  that no test started, such as a server from a `beforeAll` hook,
  gives its code to the test that runs at the time. If the runner
  is Deno, a child knows its test from the environment of the
  test process at the time of the start. So a child that gets a
  copy of `process.env` from an earlier time gives its code to
  the test of that time.
- Stop a server with `child.kill()` in `cleanup`, and wait for its
  `close` event. The child writes its counts when it gets the
  signal. A child that ends with SIGKILL, and each child that is
  killed on Windows, can lose the counts of its last 200 ms.
- ubq adds a module to `NODE_OPTIONS` and `BUN_OPTIONS` in the
  environment of the test process, so that each child loads it. A
  child with a new environment gets it too, if the runner is Node
  or Bun. `NODE_OPTIONS` loads the module with `--require`, so
  that a child with a require hook, such as `node -r tsx/cjs`,
  runs its main module as CommonJS. The files that such a hook
  loads have no coverage. With the module, a Node child
  does not start in a folder whose `package.json` is not JSON.
- On Node 22, a worker thread of a child counts from a moment
  after its code starts: the first files that the thread loads can
  have no coverage from it.
- An error stack that the child prints has the correct lines. The
  columns can be too large, because the code has counters.
- If the module breaks a child, turn off coverage for that child:
  set `UBQ_CHILD_COVERAGE` to `0` in the environment that the test
  gives it. ubq then does not add the module to that child or to
  the processes below it, and the code that only they run shows
  as not run. The variable does nothing in the environment of the
  `ubq` command: each test process sets it again. If the runner is Deno, also remove the module from
  `NODE_OPTIONS` and `BUN_OPTIONS`. Please report the problem, so
  that ubq can work with that child.

  ```ts
  spawnSync('wrangler', ['dev'], { env: { ...process.env, UBQ_CHILD_COVERAGE: '0' } })
  ```

## Commands before and after the tests

Three keys of the configuration run commands for each run. Each
command runs in a shell, in the project root.

```json
"ubq": {
  "pretest": "docker compose up -d --wait",
  "service": "node test/server.ts",
  "posttest": "docker compose down"
}
```

- `pretest` runs to its end before the tests start. If it fails,
  no test runs: the run shows its output, and the exit code is 4.
- `service` starts after `pretest`, and runs while the tests run.
  It is ready when it writes its first line to stdout. Write one
  line, such as a URL or JSON. Each test process gets that line,
  with no newline, in `UBQ_SERVICE_OUTPUT`. If the service writes
  no line in 30 seconds, or ends before it writes one, no test
  runs: the run shows its output, and the exit code is 4.
- The stdout and stderr of the service go to `.ubq/service.log`.
- If the service ends before the tests end, the run shows a
  warning with the last lines of the log.
- When the tests end, ubq stops the service: SIGHUP, then SIGTERM
  after 1.5 seconds, then SIGKILL after 1.5 more seconds. The
  signals go to the service and to the processes that it started.
  On Windows, ubq stops the service and its processes with no
  signal.
- `posttest` runs after the service stops, also if a test or
  `pretest` failed, and also after Ctrl-C. If it fails, the run
  shows its output, and the exit code is 4.

```ts
import { assert, test } from 'ubqtest'

const { url } = JSON.parse(process.env.UBQ_SERVICE_OUTPUT!) as { url: string }

test('the server answers', async () => {
  assert.equal((await fetch(url)).status, 200)
})
```

- The keys apply to each run of tests: all tests, some files,
  `--failed`, `--changed`, and one file. A run with no test to run
  does not run them. With `--repeat`, they run one time for all
  repeats. `ubq mutate` runs them one time for all its changes
  (with the `runs` key, one time for each entry).
- With `ubq server`, each run starts its own service. The service
  does not stay between runs, so it has the code of the run.
- With `--shard`, each CI job runs the commands, and they get the
  shard in `UBQ_SHARD`, such as `1/4` (`ubq guide ci`).
- In a monorepo, each workspace runs the keys of its own
  `package.json`. The keys of the root do not apply to the
  workspaces. The workspaces run at the same time: two services
  must not use the same port.
- `ubq --baseline` runs the keys of the commit in its checkout,
  before the service of the run starts.

## Tests of a Cloudflare Worker

The test file runs in workerd, the runtime of Workers, with the local
bindings of the wrangler config (D1, R2, KV, Durable Objects,
Workflows, vars). The project must have `wrangler`. Tell ubq which
test files are Workers tests, in `package.json`:

```json
{
  "ubq": {
    "workers": [
      { "config": "wrangler.jsonc", "include": ["test/**/*.test.ts"], "vars": { "API_KEY": "a test value" } }
    ]
  }
}
```

`vars` is optional. Its values go on top of the `vars` of the
wrangler config.

```ts
import { env } from 'cloudflare:workers'
import { assert, test } from 'ubqtest'
import { executionContext, migrate } from 'ubqtest/workers'
import worker from '../src/index.ts'

await migrate('DB')                      // the files of migrations_dir, for the D1 binding DB

test('lists the notes', async () => {
  const ctx = executionContext()
  const response = await worker.fetch(new Request('http://x/notes'), env, ctx)
  await ctx.settled()                    // the promises of ctx.waitUntil
  assert.deepEqual(await response.json(), [])
})
```

- `env` comes from the runtime (`cloudflare:workers`), not from
  ubq. It has the bindings of the wrangler config.
- To send a request to the Worker as a client does, use `exports`
  of the runtime: `import { exports } from 'cloudflare:workers'`,
  then `await exports.default.fetch('http://example.com/path')`.
  It calls the default export of the `main` module of the
  wrangler config, with the bindings and an execution context of
  the runtime, in the isolate of the test: the modules and their
  state are the same. The test does not wait for the work that
  the handler gave to `ctx.waitUntil`. To wait for it, call the
  handler with `executionContext()`, as the example above does.
- A test does not get the values of `.dev.vars` or `.env`. Those
  files can have real secrets. Give test values in `vars` of the
  `workers` entry.
- A service binding to a Worker that is not this one gets a
  stand-in: `fetch` on it answers 503, and a call of a method
  rejects. The text of each one names the service and the
  binding. To test code that uses the service, give the handler
  an `env` object with your own value for that binding.
- Only the test file can do I/O at its top level (`await
  migrate('DB')`, a query, a `fetch`). A module that the test
  file imports cannot: workerd does not permit I/O while a module
  loads. Export a function from that module, and await it at the
  top level of each test file.
- Packages load as wrangler loads them: the `alias` key of the
  wrangler config works, and a CommonJS package gives its named
  exports.
- A wrangler config with `containers` works, but no container
  starts in a test run.
- `'ubqtest/workers'` has three functions:
  `executionContext()` makes the third argument of a handler,
  `scheduledController({ cron, scheduledTime })` makes the first
  argument of a `scheduled` handler, and `migrate(binding)`
  applies the D1 migrations.
- Each test file gets a new workerd process with empty storage.
  The tests of one file share that storage. A write of one test
  is there for the next test of the file.
- A project with more than one Worker has one entry in `workers`
  for each wrangler config.
- Coverage works as for other tests: `ubq --changed`, `ubq
  uncovered`, and `ubq covers`.
- `ubq` adds the `nodejs_compat` flag for the test run, because
  the test API uses modules of Node.
- A Workers test file is not a plain program: `node <test file>`
  cannot run it. Use `ubq <test file>`.

A `.tsx` or `.jsx` file needs the `transform` key (`ubq guide
requirements`): workerd does not run JSX.

Not available in a Workers test file: `testdir`, `mockImport`, and
`assert.snapshot`. A test that goes over its time limit fails, but the
report does not list what the test left open. `SELF` of the vitest
plugin is `exports.default` of `cloudflare:workers`.

## Faster runs

`ubq server` starts a background server for the project. It keeps
test processes ready, so a run of a few files is about 30 ms
faster, and the first run after an edit about 45 ms. `--repeat`
is about 3 times faster. The commands,
the output, and the exit codes do not change. It stops after 30
minutes with no use, or with `ubq server stop`. It is optional.
The test processes that it keeps ready are Node processes. A
Workers test file starts its own workerd, so the server does not
make it faster.

## Editors

`ubq lsp` is a language server: an editor starts it, and talks to
it over stdin and stdout. It reads the store, and shows in each
open file of the project:

- the code that no test ran, as information;
- the failure of the last run of each test, and the error of the
  last run of each test file, as an error at its place;
- on hover, the tests that ran the code there;
- a code action, "Run the tests that ran this line (ubq)". It runs
  `ubq run` with those tests. The editor shows the start and the
  summary line, and the diagnostics change when the run ends;
- the places of the tests that ran the code at the cursor, for the
  commands below that go to them. Code that runs while a test file
  loads gives the first line of that file.

When a run ends, the open files show the new results. If a file
differs from the file of the last run of its tests (an edit in
the editor or on disk), the server shows only that fact, until a
run of those tests: `ubq --changed`.

For Neovim 0.12 or later, `ubq nvim` writes two files to the
configuration folder of Neovim: `lsp/ubq.lua` and
`plugin/ubq.lua`. Neovim then starts the server for a JavaScript
or TypeScript file in a project that has ubq in
`node_modules/.bin`, in its own folder or a folder above it. It
does not start the server in other projects. To keep these files
in your own configuration instead, copy them from
`node_modules/ubqtest/nvim/`.

`:UbqRunLine` runs the tests that ran the line of the cursor. It
is the code action, which `gra` also lists.

`:UbqTests` goes to the tests that ran the code of the cursor. If
there is one, it opens it. If there are more, it puts them in the
quickfix list, as `gd` does for a definition with many places.

To give each command a key:

```lua
vim.keymap.set('n', '<leader>tl', '<cmd>UbqRunLine<cr>', { desc = 'ubq: run the tests of this line' })
vim.keymap.set('n', '<leader>tt', '<cmd>UbqTests<cr>', { desc = 'ubq: go to the tests of this code' })
```

After an update of ubq, run `ubq nvim` again to get new commands.

The VS Code extension is in `vscode/` of the repository. It is not
on the Visual Studio Marketplace or Open VSX yet. It starts the
server for the first workspace folder that has ubq in
`node_modules/.bin`, in its own folder or a folder above it. The
command "ubq: Run the tests that ran this line" (`ubq.runLine`) is
the code action, with no menu. The command "ubq: Go to the tests of
this code" (`ubq.tests`) opens the test if there is one, and the
peek view if there are more, as Go to Definition does.

## Configuration

Most projects need none. The keys of the `ubq` key of
`package.json`:

| Key | Value |
| --- | --- |
| `include`, `exclude` | Lists of glob patterns for test files. A pattern can start with `../` for the test files of a different package. `ubq --changed` sees a change in the files of that package, and `ubq mutate` can change them. |
| `helpers` | Glob patterns for test helpers: see below. |
| `build` | Glob patterns for build output and build tools: see below. |
| `timeout` | The time limit of a test, in milliseconds. |
| `hangRerun` | `false` turns off the rerun of a test that timed out, and of a file whose process did not exit. |
| `bunInspectorCoverage` | `true` records coverage for a plain `bun <test file>`, with places that can be wrong. If the Bun version gives no places, the run says so on stderr. `ubq <test file>` on Bun does not need it. |
| `dom` | The DOM of jsdom or of happy-dom: `ubq guide dom`. |
| `browser` | `ubq guide browser`. |
| `parallel` | How many test files run at once, at most: a count (`4`), a percentage of the CPUs (`"50%"`), or `false` for one at a time, for test files that share one server or one database. `UBQ_PARALLEL` in the environment replaces it. |
| `baseline` | A command that `ubq --baseline` runs in its checkout before the tests, such as `"npm run build"`. |
| `pretest`, `service`, `posttest` | Commands before, while, and after the tests run: `ubq guide service`. |
| `workers` | `ubq guide workers`. |
| `define` | Global values that the source reads, as the `define` of vite gives them: `"define": { "__DEBUG__": true }`. |
| `env` | Values of the environment for each test process: `"env": { "MODE": "dev" }`. See below. |
| `restoreEnv` | Names of environment variables that a test can leave changed, such as one that the code under test sets: `"restoreEnv": ["NODE_ENV"]`. The old value comes back after each test, with no failure. |
| `conditions` | Export conditions for the imports of each test process: `"conditions": ["browser"]`. See below. |
| `alias` | Import names and the module that each one loads: `"alias": { "$lib/*": "./src/lib/*" }`. See below. |
| `typecheck` | `"warn"`: a type error does not fail the run, but one in a file of type tests (`*.test-d.ts`) does. `false`: no type check. See `ubq guide types`. |
| `coverage` | `"full"` fails a run of all tests if code ran in no test. See below. |
| `transform` | A compiler for source that Node cannot run: `ubq guide requirements`. |
| `compile` | A module of the project whose function makes the code of a file from its source, such as a `.svelte` file: `ubq guide requirements`. |
| `decoratorVersion` | With `"transform": "swc"`, the version of the decorators proposal: `"2023-11"` (the default, as `tsc`) or `"2022-03"`. |
| `junit` | A path from the project root, such as `"results.xml"`: each run writes its JUnit XML there. See `ubq guide ci`. |
| `retries` | How many times a test that failed runs again, at most. See "Run". |
| `runs` | Runs of the tests, each with its own files, `env`, `timeout`, `retries`, `conditions`, and `browser`. See below. |

A variable of the environment replaces a key for one run, such
as in one job of CI: `UBQ_<KEY>`, for each key whose value is not
a list or an object. `UBQ_TYPECHECK=false` turns off the type
check, `UBQ_TIMEOUT=30000` sets the time limit, and
`UBQ_HANG_RERUN=false` is the `hangRerun` key. The value is JSON,
or text if it is not JSON. `null` removes the key:
`UBQ_COVERAGE=null`. An empty value changes nothing.

`env`: a value of the key is before a value of the shell.
`NODE_OPTIONS` is different: ubq adds the value of the key to the
value of the shell, and starts each test process with it, so an
option such as `--conditions=source` works. Bun and Deno get its
export conditions in `BUN_OPTIONS` and `DENO_CONDITIONS`. A test
file that runs as a plain program (`node test/a.test.ts`) started
before ubq read the key: give it the option on the command line.

`UBQ_TEST`: each process that runs tests of ubq has `UBQ_TEST=1`
in its environment, and so does a process that a test starts. A
helper that a different test tool also loads reads it before it
imports `ubqtest`:

```ts
if (process.env.UBQ_TEST) (await import('ubqtest')).cleanup(stop)
```

`runs`: a list of runs of the tests, as the `projects` of vitest.
Each entry has a `name`, and `include`, `exclude`, `env`,
`timeout`, `retries`, `conditions`, and `browser` that replace
the top-level keys. Its
`env` and `browser` add to the top-level ones:

```json
"runs": [
  { "name": "node" },
  { "name": "bun", "env": { "RUNTIME": "bun" }, "exclude": ["test/node-only/**"] }
]
```

`ubq` runs each entry, one after the other, with the same
arguments: `ubq --failed` runs the failed tests of each entry.
`ubq --run bun` runs one entry, and a rerun line names it. The
last line has the sum of the test counts of the entries. Each
entry has its own results and snapshot files, and `"coverage": "full"` checks the
coverage of all entries. With no run number, `ubq failures` shows
the last run of each entry. `ubq show` and `ubq history` name the
entry of each result, and `ubq diff` compares a run with the run
before it of the same entry. For a list that depends on the runtime or
its version, a test file skips itself: `test(name, { skip: cond &&
'the reason' }, fn)`.

The value of `runs` can be the path of a module, for a list that
code computes: `"runs": "./ubq-runs.ts"`. The default export of the
module is the list. The module loads in each process of a run,
with `require`: it must not use `await` at the top level, and it
must give the same list each time.

```ts
// ubq-runs.ts
const skipped: string[] = [
  'test/node-only/**', // the reason
]
export default ['node', 'bun'].map(name => ({ name, env: { RUNTIME: name }, exclude: skipped }))
```

`"coverage": "full"`: the code is what `ubq uncovered` lists. The
output shows fewer than 5 ranges, or else names the command. A run
of some tests does not check. `UBQ_COVERAGE=null` in the
environment turns the check off for one run, such as in a CI job
on a system where many tests skip.

A folder with its own `package.json` is a different project: run
`ubq` in that folder, or give its test files as arguments. `ubq
doctor` has a note with the count of such files. At the root of a monorepo with no tests of
its own, `ubq` runs each workspace: the folders of `workspaces` in
`package.json`, or of `packages` in `pnpm-workspace.yaml`. The
workspaces run at the same time, and their test files share the
processes of one run. The `parallel` key of the root, or
`UBQ_PARALLEL`, sets the count for all of them together. Each
workspace also keeps to its own key. The output of each workspace is in the order
of the list.

Build output and build tools are not source of the program. `ubq
uncovered` does not list them. With no `build` key, they are the
files in `dist/` and `scripts/` of the project, and each config
file of a tool (`*.config.ts`, `*.config.js`). The key replaces
that rule: `"build": ["out/**", "tools/**"]`. An empty list means
that each file is source. A file that git ignores is not source
in each case, such as the output of a build that a child process
of a test runs. The last line of `ubq uncovered` names the files
that the list leaves out, and `ubq uncovered <file>` shows each
file. If a test loads a built file that has a
source map, the coverage is coverage of the source files that the
map names: the result is the same as for a test that loads the
source. After a change to a source file, build again before the
tests run: until then, the run has no coverage of that file.

A test helper is a file that is part of the tests and is not a test
file: a setup module, or the scenario of an end-to-end test. `ubq
uncovered` does not list its code, and `ubq mutate --diff` does not
change it. Do not write tests for a helper. With no `helpers` key, a
helper is each file in a folder with the name `test`, `tests`, or
`__tests__`. The key replaces that rule: `"helpers":
["src/testing/**"]`. An empty list means that no file is a helper.
`include` and `exclude` choose the test files, and a test file is
never a helper: the rule is for the other files that the tests load,
such as a module of test data. A change to a helper still makes `ubq
--changed` run the tests that loaded it.

Code that no test can run can have a comment with the reason:
`// ubq: not measured: <reason>`. Examples: a fallback for a
value that is never absent, or code that runs before the coverage
hooks start. Put the comment on a line of its own above the code,
or at the end of the first line of the code. For a block, the
first line in the block also works. The comment marks a range
that starts on its line or on the next line. For a branch in an
expression of more than one line, such as `: 'posix'` of a
ternary, put the comment on its own line above the branch, in the
expression. `ubq uncovered` does not list
that code, and it prints how many ranges it left out. A comment
with no reason does not count. For a file that no test can load,
such as the entry of a browser worker, put the comment before the
first code of the file: `ubq check` then does not fail for a
change to that file. Look for a test first: the comment
is for code that a test cannot reach.

ubq counts the code that runs with counters in the code of the
project. The text of a function, from `String(fn)` or
`fn.toString()`, has no counters: code that reads the text, or
that runs it in a sandbox, a worker, or `new Function`, gets the
function as it is in the source. On Bun, the text can have a pair
of brackets that the source does not have.

### Aliases and export conditions

The runtime does not read an alias of imports, such as
`resolve.alias` of vite or the `paths` of a tsconfig. The best
name is one that the runtime finds, because then the tests load
each import as production does:

- The `imports` key of `package.json`. Each name starts with `#`.
  Node, Bun, Deno, and TypeScript (`"module": "nodenext"`) read
  it:

  ```json
  { "imports": { "#lib/*": "./src/lib/*" } }
  ```

  ```ts
  import { add } from '#lib/math.ts'
  ```

- A package of the workspace, with its name.
- A relative path.

For a name that must stay, the `alias` key gives the module that
each import name loads:

```json
"alias": { "$lib/*": "./src/lib/*", "solid-js": "solid-js-2" }
```

A name has one `*` at most, and the target has the text of the
`*` in the place of its own `*`. A target that starts with `./` is
a path from the project root, and a path with no extension gets
the search of `./a` for `./a.ts`. A different target is a name
that the runtime finds, such as a package. The first entry that
matches wins. The key is for each import of a test process, also
an import in a package, and `mockImport` can replace a module
that has such a name. On Bun, an import in a package gets only a
name with no `*`. The type checker does not read the key: keep
the `paths` of the tsconfig for it. A test file that runs as a
plain program does not get the key.

For an export condition, such as `browser`, or a `source`
condition that points to the TypeScript of the packages of a
workspace, use the `conditions` key: `"conditions": ["source"]`.
Each test process gets them in the form of its runtime, and so
does each process that a test starts. An entry of `runs` can have
its own list, which replaces the top-level one.

A test file that imports the name of an alias that the key does
not have does not load. The failure has a hint that names the
config with the alias, and the entry to add to the key. To
replace a module with such a name for the code under test, see "A
name that the runtime cannot find" in `ubq guide mock`.
`ubq doctor` has a FIX for each import statement, in a file that
the tests load, of a relative path or a package that is not there.
On Bun and Deno, it checks only relative paths. It does not check
an `import()` call, an import of only types, or a module that a
test file names in `import()`, which can be a mock. With the
`transform` key, on Bun, and on Deno, an import whose names the
code uses only as types is also an import of only types.
On Node, it also has a FIX for each import of a JSON file with no
`with { type: 'json' }`, for each import of a file that Node
cannot load, such as a `.svelte` or a `.css` file, and for each
`require()` call in an ES module.

## Requirements

Node 22.18 or later, or Bun 1.4 or later, or Deno. Bun before 1.4
has no `node:sqlite` module: a project that runs on an older Bun
must move to a newer one, in CI and on each machine that runs the
tests. `ubq doctor` tests the
functions of Node that ubq needs, not the version number. Two
limits of older versions:

- Node 23, and Node 24.0 to 24.2, print `ExperimentalWarning: Type
  Stripping is an experimental feature` to stderr for each process
  that loads a TypeScript file.
- In a CommonJS test file, `require('./file')` with no extension
  finds `./file.ts` on Node 24.18 or later of Node 24, and on
  Node 26.5 or later. It does not on Node 22, 25, or 26.0.
  An `import` finds it on each version.

On Bun before 1.4.6, `ubq` cannot run a CommonJS file of the
project: a test file with `require('ubqtest')`, or a CommonJS
source file that a test loads. The cause is a fault in Bun
([oven-sh/bun#50205](https://github.com/oven-sh/bun/issues/50205)).
Bun 1.4.6 has the fix. With an older Bun, run such a project on
Node or Deno.

TypeScript runs with no build
step, so the code must use only syntax that can be erased: no
`enum`, no `namespace`, no parameter properties. Node also does
not run decorators (`@Injectable()`). A project with such syntax,
such as a NestJS project, sets the `transform` key: see "Source
that Node cannot run". In
`tsconfig.json`, set `"noEmit": true` and `"erasableSyntaxOnly":
true`. If a file imports a path with the `.ts` extension, as the
examples of this guide do, also set `"allowImportingTsExtensions":
true`. An import with no extension needs no option. If the project
builds JavaScript from that tsconfig (for example with tshy), and
has imports with `.ts`, set `"rewriteRelativeImportExtensions":
true` in place of `"noEmit"` and `"allowImportingTsExtensions"`.
It needs TypeScript 5.7 or later.
`ubq doctor` has a FIX line for each option that the project
needs, and a note for `"erasableSyntaxOnly"`, if the tsconfig does
not set it: the doctor finds
the files with such syntax itself, and the option makes the type
check report new such syntax. Do not set
`"erasableSyntaxOnly"` if source files that no test loads keep
such syntax: the type checker then reports them in each run.
`ubq doctor` asks for the option only if no file has the syntax.

Bun and Deno run `.tsx` and `.jsx` files with no key, with
coverage. Node runs them only with the `transform` key.

Tests of a Cloudflare Worker run in workerd, and the project must
have `wrangler`: `ubq guide workers`.

### Source that Node cannot run

If the source of a project has syntax that cannot be erased (`enum`,
`namespace`, a parameter property, a decorator), or a test loads a
`.tsx` or `.jsx` file, `ubq doctor` names the files. The person who
owns the project chooses one of three. Do not choose for them: a
compiler in the test run, or a change of runtime, is a surprise to a
maintainer.

1. **The TypeScript of the project.** `ubq convert
   --transform=typescript` sets `"transform": "typescript"` in the
   `ubq` key of `package.json`. The `typescript` package of the
   project then makes the JavaScript of each TypeScript file, one
   file at a time, as `ts-jest` with `isolatedModules` does. It
   needs TypeScript 5 or 6: TypeScript 7 has no function that
   compiles one file. For a project with a different version,
   `ubq doctor` does not offer this choice. The cost is about 4 ms for a file of 10 KB,
   one time for each change of the file: the result is in
   `.ubq/`. A process that must compile a file also loads the
   compiler, which is about 110 ms.
2. **swc.** `ubq convert --transform=swc` installs `@swc/core` as
   a devDependency with the package manager of the project, and
   sets `"transform": "swc"`. It is about 10 times faster (0.4 ms
   for the same file, and 20 ms to load), and it is a second
   compiler: its JavaScript is not in each case the JavaScript of
   `tsc`. With no `experimentalDecorators`, it compiles a
   decorator to the `2023-11` version of the proposal, as `tsc`
   does. `"decoratorVersion": "2022-03"` in the `ubq` key selects
   the older draft.
3. **Bun.** `bun node_modules/ubqtest/cli.js` runs such syntax
   with no key. Coverage on Bun has gaps that coverage on Node
   does not have. On Bun, a class with decorators does not load
   if a parameter of its constructor has a type that the file
   imports with no `import type`.

With each of the three, do not set `"erasableSyntaxOnly"`.

For source that needs a compiler of its own, such as a `.svelte`
file, the JSX of Solid, or a block that a plugin of the build
removes, the `compile` key names a module of the project:
`"compile": "./test/compile.ts"`. Its default export is a function
that gets the source of a file and its path from the project
root, and returns the code of the file, or `undefined` for no
change:

```ts
// test/compile.ts
import { compile } from 'svelte/compiler'
export default (source: string, file: string): string | undefined =>
  file.endsWith('.svelte') ? compile(source, { filename: file }).js.code : undefined
```

- The function gets each file of the project that a test process
  loads, and no file of a package. It does not use `await`.
- For a `.ts` or `.js` file, the result is source of the same
  kind: ubq removes its types and adds its counters as for the
  file itself. For each other file, such as `.tsx` or `.svelte`,
  the result is the JavaScript of an ES module.
- Coverage has the places of the result. If the result keeps each
  position of the source, such as with spaces in the place of a
  block that it removes, the places are those of the source.
- On Bun, the function gets only JavaScript and TypeScript files.
- A change of the module runs each test again with `ubq
  --changed`. A test file that runs as a plain program does not
  get the function.
- This is a build step in the test run, and the tests then run
  code that production does not have in that form. It is a choice
  for the person who owns the project.

With the `transform` key, on Node:

- The compiler gets these options from the `tsconfig.ubq.json` or
  `tsconfig.json` of the folder of the file, or of the nearest
  folder above it: `experimentalDecorators`,
  `emitDecoratorMetadata`, `useDefineForClassFields` (and
  `target`, for its default), `verbatimModuleSyntax`,
  `esModuleInterop`, and `module`. For a `.tsx` or `.jsx` file,
  also `jsx`, `jsxImportSource`, `jsxFactory`, and
  `jsxFragmentFactory`.
- The compiler also makes the JavaScript of each `.tsx` and
  `.jsx` file of the project. With `"jsx": "react"`, an element is
  a call of `jsxFactory`. With `"react-jsxdev"`, the file imports
  the development form of that runtime. With each other value,
  and with none,
  the file imports the functions for its elements from
  `jsxImportSource` (the default is `react`), as with `"jsx":
  "react-jsx"`. A `.js` file with JSX is not compiled: give it the
  name `.jsx`.
- The JavaScript is CommonJS if `module` is `commonjs`, or if it
  is `node16` or `nodenext` and the package does not have
  `"type": "module"`. If not, it is an ES module. A CommonJS test
  file has `require` and `__dirname`, and no `import.meta`.
- The compiler removes an import that the file uses only as a
  type. It reads one file at a time, so it does not know if a
  name of a different file is a type. With
  `emitDecoratorMetadata`, a type of a constructor parameter is
  a value in the JavaScript. In CommonJS that is not a problem.
  In an ES module, the import of an interface for such a
  parameter must be `import type`, or the file does not load.
- The compiler does not check types. The type check of the run
  does that, as before.
- A stack trace, a failure block, and coverage have the lines of
  the source.
- `mockImport` works for CommonJS and for ES modules. In a
  CommonJS instance, a dependency that is an ES module is not a
  new instance.
- Bun and Deno compile TypeScript themselves, and do not read
  the key.
