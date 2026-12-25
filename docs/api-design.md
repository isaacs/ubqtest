# API design

This page gives the reasons for the shape of the test file API: what
each part looks like, and which mistake it prevents. It is not a
reference and not a guide. [GUIDE.md](../GUIDE.md) tells how to write
and run tests. [api.md](api.md) lists each export with its type.
[design.md](design.md) has the design of the other parts of ubq.

## Goals

- **Short to write.** No chains, no wrappers, and no setup code that
  repeats in each file.
- **Clear to read.** A test file is a plain program. `test` and
  `describe` are function calls, and a loop makes many tests.
- **No globals.** Each name is an import from `'ubqtest'`. So the
  type checker knows each name, and `node test/a.test.ts` runs the
  file with no runner.
- **Strict types.** An assertion narrows a type, an expected value
  must fit the actual value, and a mock must fit its module.
- **A test cannot pass for a wrong reason.** The API has only the
  strict form of each comparison. Rules at run time fail a test that
  checks nothing or that leaves work open.
- **One way to do each thing.** There are no aliases, so there is no
  wrong choice to make.
- **The first guess works, or the error names the fix.** The names
  are those of `node:assert`, vitest, jest, and tap. A frequent
  wrong guess, such as `test.skip` or `assert.ok`, is a type error
  whose text is the correct call.

## Tests and groups

```ts
import { assert, describe, test } from 'ubqtest'
import { parse } from '../src/parse.ts'

describe('parse', () => {
  for (const [input, kind] of [['c', 'circle'], ['s', 'square']] as const)
    test(`kind of ${input}`, () => {
      assert.match(parse(input), { kind })
    })

  test('reads a large file', { timeout: 10_000, skip: !hasFixture && 'no fixture' }, async ({ signal }) => {
    assert.equal((await load(big, { signal })).length, 3)
  })
})
```

**No test object.** The test function gets only `{ signal, skip }`.
Assertions and fixtures are imports. They find the test that runs
through `AsyncLocalStorage`. The reason is types: an imported
function with a declared type can narrow its argument. A method of a
callback argument cannot, because TypeScript needs an explicit type
on the object of such a call.

**One kind of group, and no test in a test.** `describe` gives its
tests a name prefix, options, and hooks. A call of `test` or
`describe` in a running test is an error. Subtests let a test grow
state that its children share. With `describe` as the only group,
each test can run alone, by its ID.

**A file knows its tests when it loaded.** The function of `describe`
runs at once and must not be async. So each test has its ID,
`file > group > test`, before the first test runs, and the command
line can select a test by its ID or its line. For the same reason a
name must be unique in its group. A ` > ` in a name is ` \> ` in the ID.

**Three options: `skip`, `fails`, and `timeout`.** Each other option
throws. `skip` is the reason, as text, so a skipped test always says
why. `false` means "do not skip", which permits a condition in the
option. For a condition that the test knows only while it runs, the
test function calls `skip('reason')`. `fails` is also a reason: the
test must fail, and it fails if it passes. There is no `only`: a
selection belongs to one run, not to the file.

**One test at a time, in the order of the file.** Each test has its
own coverage record, and two tests that run at the same time cannot
have that. Test files run in parallel, each in its own process, in a
random order: a fixed order hides a file that depends on a different
file.

**Hooks have the names and the rules of jest and vitest.**
`beforeEach`, `afterEach`, `beforeAll`, and `afterAll` exist because
agents know them and write them correctly at the first try. Each
difference from those tools removes a second way to do one thing:

- `beforeEach` and `afterEach` are part of the test. They have its
  time limit, a fixture in them lasts until the test ends, and a
  failure in them fails the test. So fixtures need no new rule.
- A hook takes a function, and an argument after it throws. A
  `beforeAll` or an `afterAll` hook has the `timeout` of its group,
  or its own limit as an option before the function: `beforeAll({
  timeout: ms }, fn)`. That is the place of the options of `test`.
- The function that a hook returns does not run. `cleanup(fn)` does
  that work.
- An assertion in a hook does not count for the rule that a test
  must run an assertion. One check in an `afterEach` would turn that
  rule off for each test of the file.
- The hooks are imports. In a test file with a DOM (the `dom` key),
  they are also globals: Testing Library looks for a global
  `afterEach` when it loads.

## Assertions

`assert` is one import: a function, with the other assertions as its
methods. A failed assertion throws, so a test stops at its first
failure and a failure block has one cause.

```ts
const shape = parse('c')
assert(shape)                      // narrows away undefined
assert(shape.kind === 'circle')    // narrows the union
assert.equal(shape.r, 1)
const error = assert.throws(() => parse('?'), RangeError)
assert.equal(error.message, 'unknown shape: ?')
```

**`assert(value)` narrows, and `assert.equal` does not.** A test
often reads a field, runs the code under test, and reads the field
again. An `equal` that narrows makes the second comparison a type
error in a correct test.

**The expected value must have the type of the actual value.**
`assert.equal(count, '1')` is a type error if `count` is a number.
A pattern must fit the type of its value in the same way. A
comparison of two different types on purpose is explicit:
`assert.equal<unknown>(a, b)`.

**Only strict comparisons.** `equal` is `Object.is`. `deepEqual`
compares structure, values, and prototypes. There is no loose form,
so there is no choice between `equal` and `strictEqual`. A key with
the value `undefined` is a key: `deepEqual` and `matchOnly` fail if
only one side has it. A second, weaker comparison would hide a real
difference. The failure has a hint that names each such key.

**`throws` and `rejects` need the expected error.** A test that
accepts each error also accepts a typing mistake in the code under
test. The expected value is a `RegExp` for the message, a class, or
an object pattern. An Error instance is not permitted: it would be a
fourth meaning for one parameter. The two assertions return the
error, so more assertions can follow. `rejects` must be awaited: a
check that nothing awaits has no result when the test ends.
`rejects` with no expected value gives the reason as `unknown`.
It is for a reason that is not an Error, such as text or a Symbol,
which a class or a message cannot name. The type `unknown` makes
the test assert on the reason.

**Assertions that show values.** `assert(text.includes(x))` and
`assert(a > b)` are correct, but a failure shows only `false`. So
`contains`, `notContains`, `greaterThan`, `lessThan`,
`greaterThanOrEqual`, `lessThanOrEqual`, and `close` exist: a failure
shows the two values. Their first argument can be `null` or
`undefined` in the type, so `row?.count` needs no `!`, and such a
value fails: in plain JavaScript, `null <= 5` is true.

**`isDeepEqual`, `isMatch`, and `isMatchOnly` in place of many
assertions.** They give true or false, and they are not assertions.
With `assert` and `some`, they state a condition on a list, such
as "no element has this shape":
`assert(!list.some(item => isMatch(item, { id: 7 })))`. "The list
has an element of this shape" is the most frequent such check, and
a failure of the `some` form cannot say which element is the
closest. So it has an assertion: `assert.containsMatch(list, {
id: 7 })`. If such an
`assert` fails, the report shows the result of each of these calls,
8 at most.

**Two assertions for spies.** `assert.wasCalledTimes(s, n)` and
`assert.wasCalledWith(s, [args])` read `s.calls`. A check such as
`assert.equal(s.calls.length, 2)` reports only the two numbers. The
spy assertions show the arguments of each call, or the differences
from the nearest call. For a spy with no calls, they give a hint:
the code under test can use a different instance of the module.

`assert.type<Actual, Expected>()` checks types: the type check of
the run fails if the two types are not the same.

## Patterns and `any`

Three assertions compare a structure. They differ in what the value
can have that the expected value does not name.

| Assertion | Other keys in the value | Forms of a pattern |
| --- | --- | --- |
| `deepEqual` | none | none: each value is compared as a value |
| `matchOnly` | none, at each depth | yes |
| `match` | permitted, at each depth | yes |

`match` keeps a test short when the full value is large. `matchOnly`
is for a value with a part that changes from run to run. Without it,
the test must choose between `deepEqual` with a copy of the changing
value, which checks nothing about it, and `match`, which lets
unexpected keys pass.

```ts
assert.matchOnly(event, { id: 1, time: any.number })
assert.match(res, { rows: any.arrayWith({ id: 7 }), next: /^\/page\// })
```

In a pattern:

- An object lists keys. An array has the same length as the value,
  and a pattern for each element.
- A `RegExp` tests a string.
- A function tests the value at its place. A result that is not
  `true` or `false` fails.
- Each other value is compared with `Object.is`.

**A function in a pattern must have the type `(value: unknown) =>
boolean`.** Each other function is a type error. Where the value
is a function, the error names `any.deepEqual`. So a function that the test wants to compare as
a value is not called by accident.

**`any` has the frequent functions.** `any.number`, `any.string`,
`any.defined`, `any.instanceOf(Class)`, and the others are plain
functions of that type, so a pattern has no new rule for them. A
failure shows the name, `any.number`, not the code. `any.object`
does not take `null`: a matcher that takes `null` hides a missing
value.

**Two functions of `any` relax one part of a pattern.**
`any.arrayWith(a, b)` is an array that has an element for each
pattern, with other elements, in each order. `any.objectWith({...})`
is an object that can have other keys at its own level, also in
`matchOnly`.

**`any.deepEqual(value)` compares one part of a pattern as a
value**, by the rules of `deepEqual`. A function or a `RegExp` in
it is a value, not a test.

## Spies and module mocks

```ts
const charge = spy(async (card: string, cents: number) => ({ id: 'r1', cents }))
const { checkout } = await mockImport(() => import('../src/cart.ts'), [
  [() => import('../src/payment.ts'), { charge }],
])
await checkout(items, 'card-1')
assert.wasCalledWith(charge, ['card-1', 700])
```

**A spy is a function with a list of calls.** `spy.calls` has one
plain record for each call: `{ args, result, error, this }`. The
normal assertions can read it. `assert.wasCalledTimes` and
`assert.wasCalledWith` also show the calls when they fail.
`args` has the types of the parameters of the function, and then
`unknown` for each argument after them: the code under test can
pass more arguments than the type of the function has, so the
exact type of the parameters is not the truth. For a spy with no
type, and for a function with overloads, `args` is `unknown[]`.

**A spy changes through two plain fields.** `s.impl = fn` sets
what each call does from then on. `s.next.push(fn)` sets what one
call does. `spy.results(a, b)` gives a different result to each
call, and a call after the last result throws: a call that the test
did not expect is a failure. `spy.clear()` forgets the calls of
each spy.

**`spyOn` and `stub` put the old value back.** They are fixtures:
the old property comes back when the test ends, with no call in the
test. The key of `spyOn` must name a function of the object.
`restore()` of a `spyOn` spy puts the method back before the test
ends, for the few tests where later code needs the original.

**`mockImport` gives a new instance of each module that a mock
reaches.** The mock exists only in those instances. Nothing moves
to the top of the file, and nothing needs a reset. The mocks are
normal values in normal scope.

- The two loaders have the form `() => import('...')`. The types
  come from them: a mock with a wrong signature, or with a key that
  the real module does not export, is a type error. Such a key is
  also an error at run time, for a file with no type check.
- A mock gives only the exports to replace. Each other export is the
  real one.
- Only the modules that must be new are new: each mocked module,
  and each module that imports a mock, also the module under test.
  A module under test that imports no mock is the instance that the
  test file has. For a new instance with no mock, give the module an
  empty mock: `[() => import('./a.ts'), {}]`. For a new instance of
  each project module that the modules under test import, give
  `{ fresh: true }`. That is an option and not the rule: with new
  instances for all, a test with a spy on a module that it imports,
  or with a helper that has state, does not have the same module as
  the code under test. So a class
  (`instanceof`) or a shared object of each other module is the same
  in the test and in the code under test.
- A mock with exports of a module under test is an error. A mock
  replaces the imports of the modules under test, not a module
  under test.
- One call at the top level of a file is the mock for each test of
  the file. `spyOn` or `stub` on the mock object changes it for one
  test.
- A mock that no import of the new instance got fails the test.
  Without this rule, the code runs the real dependency and the test
  can pass.

## Fake clock

**`fakeClock()` gives a clock object that belongs to its test.** The
real clock comes back when the test ends, at `clock.restore()`, or
at the end of a `using` block. No test gets the fake time of a
different test. Only one clock can be active.

**It replaces all that it can:** the timers, `Date`,
`performance.now`, `process.hrtime`, and `AbortSignal.timeout`. A
clock that replaces only some of them gives code that is half in
fake time.

**Time moves only when the test moves it.** `tick` and `runAll` are
async: promise callbacks run after each timer, so a chain of `await
sleep(10)` calls ends in one `tick`. `tickSync` and `runAllSync` are
for a place that cannot await. `clock.set(time)` changes `Date` and
runs no timer. `runAll` fails after 10000 timers: an interval never
ends. The time limit of the test uses the real clock.

**`next` returns the count of timers that ran.** With no timer it
does nothing and returns 0, so a test that expects a timer can check
that there was one.

**A time of 0 is 1 ms, as in Node.** A test on the fake
clock then shows what the code does on the real one. `runZeroSync` is
for tests from vitest, jest, or sinon, where a `setTimeout` of 0 is
due at the current time. It is not a number: the behavior is that of
the real timers, or that of those tools.

**A timer that a test leaves on its clock fails the test.** A real
timer in that place keeps the process alive, which is an error of
the file, so a fake one must not hide it. `clock.restore()` drops
each timer, for a test that leaves one on purpose. A timer with
`unref()` and the timer of `AbortSignal.timeout` do not count, as
with the real ones.

## Fixtures and cleanup

A fixture is a function that a test calls. It sets something up, and
removes it when the test ends. The test cannot forget the removal,
and the removal also runs if the test fails.

- `cleanup(fn)` is the base form. The functions run in reverse
  order, and an error in one fails the test.
- `env(vars)` sets or deletes values of `process.env`, which a test
  must put back: see the rules below.
- `stub(object, key, value)` sets a property. A put-back by hand is
  easy to get wrong: a property that did not exist, or a getter.
- `testdir(files)` makes a folder with files in it. Its path comes
  from the test ID, so two tests do not share a folder. The folder
  stays if the test fails, and the failure block prints its path.

`markSource(path)` is not a fixture: it sets nothing up. It says
that a file or a folder is data that the test reads, so that a
change to it selects the test. The place of the call sets its
reach in the same way: in a test, for that test, and at the top
level, for each test of the file.

**The place of the call sets the life of the fixture.** In a test or
a `beforeEach` hook: until the test ends. In a `beforeAll` hook:
until the group ends. At the top level of the file: until the file
ends. That last form shares a costly resource with no `afterAll`.

## Snapshots

`assert.snapshot(value)` compares the text of a value with saved
text. Each test file has one snapshot file in `ubq-snapshots/`, or
one for each entry of the `runs` key: a value can be different in
each entry, such as in each browser.

- **A value with no saved text fails, and a plain run never writes
  the file.** Only `ubq --update` writes. A run that writes new
  snapshots without a request accepts each value as correct.
- **The key has the test name, the message of the assertion, and a
  number.** A person can find the assertion of an entry.
- **Each entry of an array or an object is on its own line.** A
  change of one entry is a change of one line in a diff.

## Time limits

Each test has a time limit: the `timeout` option of the test or of
its group, or the `timeout` of the configuration, or 5000 ms. The
test function gets `signal`, which aborts at the limit, so `fetch`
and child processes stop with the test.

- A test that ends after its limit fails too. A timer cannot stop a
  function that does not await, and the limit must mean the same
  for it.
- A timeout failure lists what the test left open.

## What is absent on purpose

| Absent | Use | Reason |
| --- | --- | --- |
| Globals (`test`, `expect`, hooks with no import) | `import { ... } from 'ubqtest'` | A test file is a plain program, and the type checker knows each name. |
| `it`, `before`, `after`, `assert.ok`, `strictEqual`, `deepStrictEqual` | `test`, `beforeAll`, `afterAll`, `assert(value)`, `equal`, `deepEqual` | One name for each thing. Each comparison is strict. |
| `expect(x).toBe(y)` chains | `assert.equal(x, y)` and the other assertions | A chain cannot narrow a type, and is longer. |
| `test.only`, `describe.only` | `ubq <file>:<line>`, `ubq '<test id>'` | A selection belongs to one run, not to the file. |
| `test.skip`, `test.todo`, `skipIf` | `{ skip: 'reason' }`, or `skip('reason')` in the test | One form, and a skip always has its reason. |
| `test.fails`, `test.failing` | `{ fails: 'reason' }` | One form, and a test that must fail always has its reason. |
| `test.each` | a `for` loop around `test()` | A loop is plain code, and the name is a template string. |
| `retry` of a test | the `retries` key, for a project or an entry of `runs`. The default is 0 | A project can need it. A pass on a retry is a pass, and the run shows the test as flaky, so a retry does not hide it. |
| Subtests, `t.plan`, `t.end` | `describe`. A test ends when its function ends. | Subtests share state, and one cannot run alone. |
| `doesNotThrow` | call the function, then assert on its result | A function that throws fails the test in any case. |
| Assertions for spies (`toHaveBeenCalledWith`) | `assert.wasCalledWith`, `assert.wasCalledTimes` | Calls are plain records in `spy.calls`. The two assertions show the calls when they fail. |
| `vi.mock`, `jest.mock` | `mockImport` | No code moves to the top of the file, and the mock has the types of the module. |
| Soft assertions | none | One failure for each test keeps the output short. |

Some of these names exist in the types as properties that cannot be
called: `test.skip`, `test.todo`, `test.fails`, `test.only`,
`test.each`, `assert.ok`, `assert.strictEqual`,
`assert.deepStrictEqual`, and `assert.toMatchSnapshot`. The type
error has the text of the correct call, and a call at run time throws
the same text.

## Rules at run time

Each rule fails a test, or its file, that would pass for a wrong
reason. Two have an exception that the project must name: the
`restoreEnv` key, and `timersMayStay(reason)`.

| Rule | Reason |
| --- | --- |
| A test with zero assertions fails. A call of a function of `node:assert` counts, and so does a call of `passes(fn)` that gives true. An assertion in a hook does not, and a test that calls `skip()` needs none. | A test with no check passes for each behavior of the code. |
| `assert.rejects` or `assert.eventually` with no `await` fails the test. | The check did not end before the test ended. |
| An assertion or an error that comes after its test ended fails that test. A fixture call after the test ended throws. | The test did not await its work. |
| A test that changes `process.env` or the working directory and does not put the change back fails. ubq puts the old values back. A variable of the `restoreEnv` key gets its old value with no failure. | The next test must not depend on this test. |
| A failed assertion fails the test, also if code catches its error. `passes(fn)` tries assertions and gives true or false. | A `catch` in a helper must not hide a failure. |
| A test that takes more than its time limit fails, also a test that does not await. | A test that hangs must not stop the run. |
| A test whose promise can never settle fails. | The event that the test waits for cannot come. |
| If the tests ended and the process does not exit, the file has an error. `timersMayStay(reason)` at the top of the file permits a timer, not a server or a socket. | A test or the file left something open. |
| Two tests with the same name in one group are an error of the file. The other tests run. | The name is the ID of the test. |
| A ` > ` in a name of a test or a group is ` \> ` in the ID. | ` > ` separates the parts of an ID, and a name can have each text. |
| `test()`, `describe()`, or a hook in a running test throws, and so does an async function of `describe`. | Each test of a file is known before the first one runs. |
| A call of `process.exit` before the tests ended is an error of the file. | Exit code 0 with no summary would look like a pass. |
| A mock of `mockImport` that replaced no import fails the test. | The code ran the real dependency. |
| A value with no snapshot fails. | Only a person or an agent who read the new text accepts it. |

Each run also checks the types of a TypeScript project, so the type
rules of this page fail a run too.
