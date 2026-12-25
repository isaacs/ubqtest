# ubqtest API

Each export of the `ubqtest` package, with its type and its doc
comment. `npm run docs` makes this file from the type
declarations of the built package. Do not change it by hand. A
test fails if it is not current.

For how to use the API, with examples and the rules of a test,
read [GUIDE.md](../GUIDE.md) (`ubq guide`).

The package has three entry points. A test file imports most
names from `'ubqtest'`. `'ubqtest/browser'` is for a test of
front-end code, and `'ubqtest/workers'` is for a test of a
Cloudflare Worker. In each part of this page, the items are in
the order of the alphabet.

## Contents

- [`ubqtest`](#ubqtest)
  - [`afterAll`](#afterall)
  - [`afterEach`](#aftereach)
  - [`any`](#any)
  - [`assert`](#assert)
    - [`assert()`](#assert-1), [`assert.close`](#assert-close), [`assert.contains`](#assert-contains), [`assert.containsMatch`](#assert-containsmatch), [`assert.deepEqual`](#assert-deepequal), [`assert.equal`](#assert-equal), [`assert.eventually`](#assert-eventually), [`assert.fail`](#assert-fail), [`assert.greaterThan`](#assert-greaterthan), [`assert.greaterThanOrEqual`](#assert-greaterthanorequal), [`assert.lessThan`](#assert-lessthan), [`assert.lessThanOrEqual`](#assert-lessthanorequal), [`assert.match`](#assert-match), [`assert.matchOnly`](#assert-matchonly), [`assert.notContains`](#assert-notcontains), [`assert.notEqual`](#assert-notequal), [`assert.rejects`](#assert-rejects), [`assert.snapshot`](#assert-snapshot), [`assert.throws`](#assert-throws), [`assert.type`](#assert-type), [`assert.wasCalledTimes`](#assert-wascalledtimes), [`assert.wasCalledWith`](#assert-wascalledwith), [Names that `assert` does not have](#names-that-assert-does-not-have)
  - [`beforeAll`](#beforeall)
  - [`beforeEach`](#beforeeach)
  - [`cleanup`](#cleanup)
  - [`describe`](#describe)
  - [`env`](#env)
  - [`fakeClock`](#fakeclock)
  - [`isDeepEqual`](#isdeepequal)
  - [`isMatch`](#ismatch)
  - [`isMatchOnly`](#ismatchonly)
  - [`markSource`](#marksource)
  - [`mockImport`](#mockimport)
  - [`onTestFailed`](#ontestfailed)
  - [`passes`](#passes)
  - [`spy`](#spy)
    - [`spy()`](#spy-1), [`spy.clear`](#spy-clear), [`spy.results`](#spy-results)
  - [`spyOn`](#spyon)
  - [`stub`](#stub)
  - [`test`](#test)
    - [Names that `test` does not have](#names-that-test-does-not-have)
  - [`testdir`](#testdir)
  - [`timersMayStay`](#timersmaystay)
- [`ubqtest/browser`](#ubqtest-browser)
  - [`apiRequest`](#apirequest)
  - [`baseURL`](#baseurl)
  - [`browser`](#browser)
  - [`BrowserLaunch`](#browserlaunch)
  - [`browserName`](#browsername)
  - [`BrowserOptions`](#browseroptions)
    - [`BrowserOptions.launch`](#browseroptions-launch), [`BrowserOptions.pageErrors`](#browseroptions-pageerrors)
  - [`prepareContext`](#preparecontext)
- [`ubqtest/workers`](#ubqtest-workers)
  - [`executionContext`](#executioncontext)
  - [`migrate`](#migrate)
  - [`scheduledController`](#scheduledcontroller)
- [Types](#types)
  - [`Assert`](#assert-2)
  - [`EventuallyOptions`](#eventuallyoptions)
    - [`EventuallyOptions.interval`](#eventuallyoptions-interval), [`EventuallyOptions.timeout`](#eventuallyoptions-timeout)
  - [`FakeClock`](#fakeclock-1)
    - [`FakeClock[Symbol.dispose]`](#fakeclock-symbol-dispose), [`FakeClock.next`](#fakeclock-next), [`FakeClock.nextSync`](#fakeclock-nextsync), [`FakeClock.now`](#fakeclock-now), [`FakeClock.restore`](#fakeclock-restore), [`FakeClock.runAll`](#fakeclock-runall), [`FakeClock.runAllSync`](#fakeclock-runallsync), [`FakeClock.runPending`](#fakeclock-runpending), [`FakeClock.runPendingSync`](#fakeclock-runpendingsync), [`FakeClock.set`](#fakeclock-set), [`FakeClock.tick`](#fakeclock-tick), [`FakeClock.tickSync`](#fakeclock-ticksync), [`FakeClock.timers`](#fakeclock-timers)
  - [`FakeClockOptions`](#fakeclockoptions)
    - [`FakeClockOptions.now`](#fakeclockoptions-now), [`FakeClockOptions.runZeroSync`](#fakeclockoptions-runzerosync)
  - [`Files`](#files)
  - [`HookOptions`](#hookoptions)
    - [`HookOptions.timeout`](#hookoptions-timeout)
  - [`MethodSpy`](#methodspy)
  - [`MockImportOptions`](#mockimportoptions)
    - [`MockImportOptions.fresh`](#mockimportoptions-fresh)
  - [`MockOf`](#mockof)
  - [`Pattern`](#pattern)
  - [`SameType`](#sametype)
  - [`Spy`](#spy-2)
  - [`SpyCall`](#spycall)
  - [`SpyFunction`](#spyfunction)
  - [`TestContext`](#testcontext)
    - [`TestContext.signal`](#testcontext-signal), [`TestContext.skip`](#testcontext-skip)
  - [`TestFn`](#testfn)
  - [`TestOptions`](#testoptions)
    - [`TestOptions.fails`](#testoptions-fails), [`TestOptions.skip`](#testoptions-skip), [`TestOptions.timeout`](#testoptions-timeout)
- [Types of the signatures](#types-of-the-signatures)
  - [`AnyFn`](#anyfn)
  - [`Args`](#args)
  - [`ArgsPattern`](#argspattern)
  - [`Arr`](#arr)
  - [`BrowserLaunch`](#browserlaunch-1)
  - [`BrowserName`](#browsername-1)
  - [`BrowserOptions`](#browseroptions-1)
    - [`BrowserOptions.launch`](#browseroptions-launch-1), [`BrowserOptions.pageErrors`](#browseroptions-pageerrors-1)
  - [`Checked`](#checked)
  - [`CheckedError`](#checkederror)
  - [`CheckedFn`](#checkedfn)
  - [`CleanupFn`](#cleanupfn)
  - [`Describe`](#describe-1)
  - [`Equal`](#equal)
  - [`ErrorMatch`](#errormatch)
  - [`GroupHook`](#grouphook)
  - [`Hint`](#hint)
  - [`Impl`](#impl)
  - [`Keyed`](#keyed)
  - [`Keys`](#keys)
  - [`Loaded`](#loaded)
  - [`Loader`](#loader)
  - [`MethodKeys`](#methodkeys)
  - [`MockValue`](#mockvalue)
  - [`Obj`](#obj)
  - [`PatternList`](#patternlist)
  - [`Predicate`](#predicate)
  - [`Prim`](#prim)
  - [`Same`](#same)
  - [`Test`](#test-1)
  - [`TypeofName`](#typeofname)
  - [`Val`](#val)

## `ubqtest`

Import from `'ubqtest'`.

### `afterAll`

Runs `fn` one time, after the last test of the group that calls
it. At the top level of a file: after the last test of the file.
It runs only if a test of the group ran. A failure in `fn` is an
error of the file. `fn` has the time limit of its group. For a
different limit: `afterAll({ timeout: 60_000 }, fn)`.

```ts
afterAll(() => pool.end())
```

```ts
afterAll(fn: () => unknown): void;
afterAll(options: HookOptions, fn: () => unknown): void;
```

### `afterEach`

Runs `fn` after each test of the group that calls it, and of the
groups in it, also if the test failed. The hooks of an inner group
run first, and the hooks of one group run last first. They run
before the `cleanup` functions of the test. An assertion in `fn`
does not count for the rule that a test must run an assertion.

```ts
afterEach(() => {
  assert.deepEqual(errors, [])
})
```

```ts
const afterEach: (fn: (ctx: TestContext) => unknown, ...more: never[]) => void;
```

### `any`

Functions for a pattern of `assert.match`, `assert.matchOnly`,
`isMatch`, and the other places that take a pattern. Each one
tests the value at its place.

```ts
assert.matchOnly(event, { id: any.number, at: any.instanceOf(Date) })
assert.match(res, { rows: any.arrayWith({ id: 7 }) })
```

```ts
const any: {
    /** A number, or an object that boxes one: `new Number(1)`. */
    number: Predicate;
    /** A string, or an object that boxes one: `new String('a')`. */
    string: Predicate;
    /** A boolean, or an object that boxes one: `new Boolean(true)`. */
    boolean: Predicate;
    /** A bigint, or an object that boxes one: `Object(1n)`. */
    bigint: Predicate;
    /** A symbol, or an object that boxes one: `Object(Symbol())`. */
    symbol: Predicate;
    function: Predicate;
    /**
     * A value for which `typeof` gives the name. Not an object that
     * boxes a value: `any.typeof('string')` does not match
     * `new String('a')`, and `any.string` does.
     */
    typeof: (name: TypeofName) => Predicate;
    /** An object or an array. Not `null`, and not a function. */
    object: Predicate;
    array: Predicate;
    /** Each value but `null` and `undefined`. */
    defined: Predicate;
    /** A value that is an instance of the class. */
    instanceOf: (type: abstract new (...args: any[]) => unknown) => Predicate;
    /**
     * An array that has, for each pattern, an element that matches
     * it by the rules of `assert.match`: an object in a pattern is
     * partial. The array can have other elements, in each order.
     */
    arrayWith: (...patterns: unknown[]) => Predicate;
    /**
     * An object that has each key of the pattern. The object can have
     * other keys. The values of the keys follow the rules of the
     * assertion: in `assert.matchOnly`, an object below this level
     * can have no other keys. A failure shows the path of each
     * difference.
     *
     * ```ts
     * assert.matchOnly(call.args, [any.objectWith({ type: 'event' }), { id: any.string }])
     * ```
     */
    objectWith: (pattern: object) => Predicate;
    /**
     * A value that is deeply equal to `value`, by the rules of
     * `assert.deepEqual`. A function or a RegExp in `value` is a value
     * to compare, not a test. A failure shows the path of each
     * difference.
     *
     * ```ts
     * assert.wasCalledWith(on, ['click', any.deepEqual(handler)])
     * ```
     */
    deepEqual: (value: unknown) => Predicate;
};
```

### `assert`

The assertions. `assert(value)` passes if `value` is truthy, and
each method is one check. A failed assertion throws, and the test
stops there. The report has the place, the source line, and the
values. Each assertion takes a `message` as its last argument: it
goes before the text of the failure.

A failed assertion fails the test also if code catches the error:
a `try` in a helper, a `.catch`, or `assert.throws` around it.
ubq records the failure before the throw. To try assertions and
get true or false, use `passes(fn)`. To test a value with no
assertion, use `isMatch` or `isDeepEqual`.

A test must run one assertion or more.

#### `assert()`

Passes if `value` is truthy. Narrows the type of `value`.

```ts
const user = find('ann')
assert(user)
assert(user.kind === 'admin')
assert(error instanceof RangeError, 'the kind of error')
```

```ts
assert(value: unknown, message?: string): asserts value;
```

#### `assert.close`

Passes if `value` is near `target`: the difference is less than
`10 ** -precision / 2`. The default `precision` is 2, a difference
of less than 0.005. Two values that are equal pass.

```ts
assert.close(0.1 + 0.2, 0.3)
assert.close(ratio, 1.15, 6)
```

```ts
assert.close(value: number | null | undefined, target: number, precision?: number, message?: string): void;
```

#### `assert.contains`

Passes if the text `actual` has the text `expected` in it, or if
an element of the iterable `actual` is `expected`. Fails on null
and undefined. For long text, a failure shows the part near
the longest start of `expected` that the text has.

```ts
assert.contains(page, 'Welcome')
assert.contains(new Set(roles), 'admin')
```

```ts
assert.contains(actual: string | null | undefined, expected: string, message?: string): void;
assert.contains<T>(actual: Iterable<T> | null | undefined, expected: T, message?: string): void;
```

#### `assert.containsMatch`

Passes if an element of the iterable `actual` matches `pattern`,
by the rules of `assert.match`. Fails on null and undefined. A
failure shows the differences of the element with the fewest
differences.

```ts
assert.containsMatch(users, { id: 7 })
```

```ts
assert.containsMatch<T, const P extends Pattern<T> = Pattern<T>>(actual: Iterable<T> | null | undefined, pattern: P & Checked<P>, message?: string): void;
```

#### `assert.deepEqual`

Passes if both have the same structure, values, and prototypes.
It is strict: `1` is not `'1'`, and a class instance is not a
plain object. One exception: an object with no prototype
(`Object.create(null)`) equals a plain object with the same
content. A failure shows each difference with its path.

```ts
assert.deepEqual(parse('a=1'), { a: '1' })
```

```ts
assert.deepEqual<T>(actual: T, expected: NoInfer<T>, message?: string): void;
```

#### `assert.equal`

Passes if `Object.is(actual, expected)`. It does not narrow the
type of `actual`: a test often reads a value again after the
code under test changed it. To narrow, use `assert(a === b)`.
`expected` must have the type of `actual`. To compare two
different types on purpose: `assert.equal<unknown>(a, b)`.

```ts
assert.equal(add(1, 2), 3)
```

```ts
assert.equal<T>(actual: T, expected: NoInfer<T>, message?: string): void;
```

#### `assert.eventually`

As `match`, for a value that changes with time, such as the text
of a page. Calls `fn` again and again until its value matches
`pattern`. Fails after 2000 ms with the last value, or after
the `timeout` of the options. The `interval` option is the
wait between two calls: the default is 20 ms. The result must
be awaited. It is the value that matched.

```ts
await assert.eventually(() => page.title(), 'Done')
const port = await assert.eventually(() => server.port, any.number, { timeout: 10_000 })
await assert.eventually(() => status(id), 'done', { timeout: 180_000, interval: 5000 })
```

```ts
assert.eventually<T, const P extends Pattern<Awaited<T>> = Pattern<Awaited<T>>>(fn: () => T, pattern: P & Checked<P>, message?: string): Promise<Awaited<T>>;
assert.eventually<T, const P extends Pattern<Awaited<T>> = Pattern<Awaited<T>>>(fn: () => T, pattern: P & Checked<P>, options: EventuallyOptions, message?: string): Promise<Awaited<T>>;
```

#### `assert.fail`

Fails the test.

```ts
if (kind === 'never') assert.fail('this case cannot occur')
```

```ts
assert.fail(message: string): never;
```

#### `assert.greaterThan`

Passes if `value > target`. A failure shows the two values.
The type of `value` can have `null` and `undefined` in it, for
a value such as `row?.count`: they fail.

```ts
assert.greaterThan(items.length, 0)
```

```ts
assert.greaterThan(value: number | bigint | null | undefined, target: number | bigint, message?: string): void;
```

#### `assert.greaterThanOrEqual`

Passes if `value >= target`. A failure shows the two values.

```ts
assert.greaterThanOrEqual(value: number | bigint | null | undefined, target: number | bigint, message?: string): void;
```

#### `assert.lessThan`

Passes if `value < target`. A failure shows the two values.

```ts
assert.lessThan(elapsed, 100)
```

```ts
assert.lessThan(value: number | bigint | null | undefined, target: number | bigint, message?: string): void;
```

#### `assert.lessThanOrEqual`

Passes if `value <= target`. A failure shows the two values.

```ts
assert.lessThanOrEqual(value: number | bigint | null | undefined, target: number | bigint, message?: string): void;
```

#### `assert.match`

Passes if `actual` has the shape of `pattern`. Each key in the
pattern must match. Extra keys in `actual` are fine. A RegExp
tests a string. A function in the pattern gets the value at
its place, and the value matches if the function returns
true. The object `any` has the frequent ones: `{ id:
any.number }`. A key
that `actual` does not have gives `undefined`. To compare a
function as a value, use `assert.equal`. An array in the
pattern must have the same length as the array in `actual`.

```ts
assert.match(user, { name: /^A/, roles: ['admin'] })
assert.match(line, /^pass: /)
```

```ts
assert.match<T, const P extends Pattern<T> = Pattern<T>>(actual: T, pattern: P & Checked<P>, message?: string): void;
```

#### `assert.matchOnly`

As `match`, and `actual` must have no key that the pattern
does not have, at each depth. Use it for an exact comparison
with a value that changes: a function in the pattern tests
that value.

```ts
assert.matchOnly(event, { id: 1, time: any.number })
```

```ts
assert.matchOnly<T, const P extends Pattern<T> = Pattern<T>>(actual: T, pattern: P & Checked<P>, message?: string): void;
```

#### `assert.notContains`

The opposite of `contains`. Fails on null and undefined.

```ts
assert.notContains(actual: string | null | undefined, expected: string, message?: string): void;
assert.notContains<T>(actual: Iterable<T> | null | undefined, expected: T, message?: string): void;
```

#### `assert.notEqual`

Passes if not `Object.is(actual, expected)`.

```ts
assert.notEqual(nextId(), firstId)
```

```ts
assert.notEqual<T>(actual: T, expected: NoInfer<T>, message?: string): void;
```

#### `assert.rejects`

As `throws`, for a promise, or for a function that returns one.
The result must be awaited: a test that does not await it
fails. It resolves to the value that the promise rejected with.

```ts
await assert.rejects(load('gone'), /not found/)
```

With no `expected`, it passes for each rejection, and resolves
to the reason as `unknown`. Use that form only for a reason
that is not an Error, and assert on the reason.

```ts
assert.equal(await assert.rejects(stop()), 'stopped')
```

```ts
assert.rejects<const P extends ErrorMatch>(promise: PromiseLike<unknown> | (() => PromiseLike<unknown>), expected: P & CheckedError<P>, message?: string): Promise<Error>;
assert.rejects(promise: PromiseLike<unknown> | (() => PromiseLike<unknown>)): Promise<unknown>;
```

#### `assert.snapshot`

Passes if the text of `value` is the text in the snapshot file
of the test file. `ubq --update <test>` writes the file. The
files are in `ubq-snapshots/`: commit them. Each entry of the
`runs` key has its own file. The key of the entry
has the message: `parse > circle > radius 1`.

```ts
assert.snapshot(value: unknown, message?: string): void;
```

#### `assert.throws`

Passes if `fn` throws an error that fits `expected`: a RegExp
tests the message, a class tests `instanceof`, an object is a
`match` pattern. `expected` is required. Returns the error.
A failed assertion in `fn` fails the test, also if `throws`
catches it: to try assertions, use `passes(fn)`.

```ts
assert.throws(() => parse('?'), /unknown shape/)
const error = assert.throws(() => parse('?'), RangeError)
assert.throws(() => open(path), { code: 'ENOENT' })
```

```ts
assert.throws<const P extends ErrorMatch>(fn: () => unknown, expected: P & CheckedError<P>, message?: string): Error;
```

#### `assert.type`

The type check of the run fails if the type `Actual` is not
exactly `Expected`. When it runs, it is one assertion, and it
does nothing. A project with `"typecheck": false` checks it in
its own type check step.

```ts
const shape = parse('c')
assert.type<typeof shape, Shape | undefined>()
```

```ts
assert.type<Actual extends SameType<Actual, Expected>, Expected extends SameType<Actual, Expected>>(): void;
```

#### `assert.wasCalledTimes`

Passes if the spy has `times` calls. A failure shows the
arguments of each call.

```ts
assert.wasCalledTimes(send, 1)
```

```ts
assert.wasCalledTimes(spy: Spy, times: number, message?: string): void;
```

#### `assert.wasCalledWith`

Passes if a call of the spy has the arguments `args`, by the
rules of `matchOnly`: a function of `any` tests the value at its
place. A failure shows the differences from the call that is
nearest.

```ts
assert.wasCalledWith(send, ['ann', { id: any.number }])
```

```ts
assert.wasCalledWith<A extends unknown[], const P extends ArgsPattern<A> = ArgsPattern<A>>(spy: Spy & ((...args: A) => unknown), args: P & Checked<P>, message?: string): void;
```

#### Names that `assert` does not have

Each of these names is a compile error, with the name to use in its place.

| Name | Use |
| --- | --- |
| `assert.deepStrictEqual` | Use assert.deepEqual (it is always strict) |
| `assert.matchSnapshot` | Use assert.snapshot(value) |
| `assert.ok` | Use assert(value) |
| `assert.strictEqual` | Use assert.equal (it is always strict) |
| `assert.toMatchSnapshot` | Use assert.snapshot(value) |

### `beforeAll`

Runs `fn` one time, before the first test of the group that
calls it. At the top level of a file: before the first test of
the file. It does not run if no test of the group runs. A
fixture in `fn` (`cleanup`, `env`, `testdir`, `spyOn`) lasts until
the group ends. If `fn` fails, each test of the group fails.
`fn` has the time limit of its group. For a different limit:
`beforeAll({ timeout: 60_000 }, fn)`.

```ts
describe('the server', () => {
  let server: Server
  beforeAll(async () => {
    server = await listen(0)
    cleanup(() => server.close())
  })
  test('answers', async () => {
    assert.equal((await fetch(server.url)).status, 200)
  })
})
```

```ts
beforeAll(fn: () => unknown): void;
beforeAll(options: HookOptions, fn: () => unknown): void;
```

### `beforeEach`

Runs `fn` before each test of the group that calls it, and of the
groups in it. At the top level of a file: before each test of the
file. The hooks of an outer group run first. `fn` is part of the
test: it gets the argument of the test function, it has the time
limit of the test, a fixture in it lasts until the test ends, and
a failure in it fails the test. A promise that it returns is
awaited. Any other result is not used.

```ts
let db: Db
beforeEach(async () => {
  db = await open(':memory:')
  cleanup(() => db.close())
})
test('adds a row', () => {
  db.add(1)
  assert.equal(db.count(), 1)
})
```

```ts
const beforeEach: (fn: (ctx: TestContext) => unknown, ...more: never[]) => void;
```

### `cleanup`

Runs `fn` when the test ends. Outside a test: when the file ends.
In a `beforeAll` hook: when the group of the hook ends.
The functions run in reverse order. An error in one fails the test.

```ts
const server = listen(0)
cleanup(() => server.close())
```

```ts
const cleanup: (fn: CleanupFn) => void;
```

### `describe`

A group of tests. Its name is a part of the ID of each test in
it: `file > group > test`. `fn` runs while the file loads, and it
must not be async. The options are the default for each test of
the group.

```ts
describe('parse', () => {
  test('a circle', () => {
    assert.equal(parse('c')?.kind, 'circle')
  })
})
```

```ts
describe(name: string, fn: () => void): void;
describe(name: string, options: TestOptions, fn: () => void): void;
```

### `env`

Sets environment variables, or deletes them with `undefined`.
The old values come back when the test ends.

```ts
env({ NODE_ENV: 'production', DEBUG: undefined })
```

```ts
const env: (vars: Record<string, string | undefined>) => void;
```

### `fakeClock`

Replaces the timers and the clocks of the process with a clock
that moves only when the test moves it. The real ones come back
when the test ends, or at `clock.restore()`.

```ts
const clock = fakeClock()
const done = spy()
setTimeout(done, 1000)
await clock.tick(1000)
assert.equal(done.calls.length, 1)
```

```ts
const fakeClock: (options?: FakeClockOptions) => FakeClock;
```

### `isDeepEqual`

True if the two values are deeply equal, by the rules of
`assert.deepEqual`: the same structure, values, and prototypes. An
object with no prototype equals a plain object.
It is not an assertion. Use it for a condition that
`assert.deepEqual` cannot state, such as "the list has an element
that equals this": `assert(list.some(item => isDeepEqual(item,
expected)))`. If that assertion fails, the report shows the values
of each call.

```ts
const isDeepEqual: (a: unknown, b: unknown) => boolean;
```

### `isMatch`

True if `actual` has the shape of `pattern`, by the rules of
`assert.match`. It is not an assertion. Use it for a condition
that `assert.match` cannot state, such as "no element of the
list has this shape": `assert(!list.some(item => isMatch(item,
{ id: 7 })))`. If that assertion fails, the report shows the
values of each call. For "the list has an element of this
shape", use `assert.containsMatch`.

```ts
const isMatch: <T, const P extends Pattern<T> = Pattern<T>>(actual: T, pattern: P & Checked<P>) => boolean;
```

### `isMatchOnly`

True if `actual` has the shape of `pattern` and no other keys, by
the rules of `assert.matchOnly`. It is not an assertion. Use it as
`isMatch`:
`assert(list.some(item => isMatchOnly(item, { id: 7 })))`.

```ts
const isMatchOnly: <T, const P extends Pattern<T> = Pattern<T>>(actual: T, pattern: P & Checked<P>) => boolean;
```

### `markSource`

Says that a file is part of the source of the test: a file that
the test reads as data, with `readFileSync` or in a child
process. ubq has no record of such a read. After the call, the
file counts as code that the test ran: a change to it selects
the test for `ubq --changed`, and `ubq check` asks for a new run.

In a test, a `beforeEach` hook, or a function that the test
calls, the mark is for that test. At the top level of a test
file or in a `beforeAll` hook, it is for each test of the file.

`path` is a file or a folder. A relative path is from the project
root. A folder is each file below it at the time of the call,
without the files that git ignores, and without `node_modules`. A
file that does not exist is permitted: when it exists, that is a
change. A path outside the project is an error.

```ts
const dir = import.meta.dirname
markSource(join(dir, 'fixtures'))
test('parses each fixture', () => { ... })
```

```ts
const markSource: (path: string) => void;
```

### `mockImport`

Loads a module with the dependencies in `mocks` replaced. A mock
gives only the exports to replace: each other export is the real
one. Only what a mock reaches is new: a project module that
imports a mock, directly or through other project modules, is a
new instance. Each other module, also a module under test, is the
one that the test file has, with the same state. For a new
instance of a module with no mock, give it an empty mock:
`[() => import('../src/a.ts'), {}]`. For a new instance of each
module of the project that the modules under test import, give
`{ fresh: true }` as the third argument. The mock of a name that the
runtime cannot resolve or cannot load, such as `$app/stores`, is
the full module.

```ts
const { greet } = await mockImport(() => import('../src/greet.ts'), [
  [() => import('../src/db.ts'), { fetchUser }],
])
```

With a list of loaders, the modules are in one instance, and the
result is a list: `const [a, b] = await mockImport([() =>
import('../src/a.ts'), () => import('../src/b.ts')], mocks)`.

At the top level of a file, the instance is for each test of
the file. To change a mock for one test, use `spyOn` or `stub`
on the mock object: the old value comes back when the test ends.
The instance reads each key of the mock one time, when it loads:
a getter of the mock does not run again.

```ts
const db = { fetchUser: spy(async (id: number) => ada) }
const { greet } = await mockImport(() => import('../src/greet.ts'), [[() => import('../src/db.ts'), db]])
test('no user', async () => {
  spyOn(db, 'fetchUser', async () => undefined)
  assert.equal(await greet(7), 'hello, stranger')
})
```

```ts
function mockImport<const S extends Loader<unknown> | readonly Loader<unknown>[], const D extends readonly unknown[]>(subject: S, mocks: {
    [K in keyof D]: readonly [Loader<D[K]>, MockOf<D[K]>];
}, options?: MockImportOptions): Promise<Loaded<S>>;
```

### `onTestFailed`

Runs `fn` when the test ends, if the test has a failure at that
point. For a report that helps only then, such as the output of
a child process. Call it in a test, or in a `beforeEach` hook.
`fn` runs with the `cleanup` functions of the test, in reverse
order: it sees what a `cleanup` before it did not close yet.

```ts
const child = start()
cleanup(() => child.kill())
onTestFailed(() => console.error(child.output))
```

```ts
const onTestFailed: (fn: () => void | Promise<void>) => void;
```

### `passes`

Runs `fn`, and returns true if no assertion in it failed. A failed
assertion in `fn` does not fail the test. A call that returns
true is one assertion of the test, if `fn` ran an assertion. A
call that returns false is none. Use it to try
checks, such as "the first item that fits these assertions":
`items.find(item => passes(() => check(item)))`. An assertion
that code in `fn` catches also gives false. Each other error goes
through to the test. Spy calls and the other effects of `fn` stay.
For an async `fn`, it returns a promise. Use the result: a call
whose result has no use checks nothing.

```ts
const passes: <R>(fn: () => R) => [R] extends [never] ? boolean : R extends PromiseLike<unknown> ? Promise<boolean> : boolean;
```

### `spy`

#### `spy()`

A function that records each call in `calls`, and then calls
`impl`. With no `impl`, it takes any arguments and returns
`undefined`.

```ts
const send = spy((to: string) => to.length)
notify(send)
assert.wasCalledTimes(send, 1)
assert.wasCalledWith(send, ['ann'])
```

For a result that changes, set `impl`: `s.impl = () => 2`.

```ts
spy<F extends AnyFn = AnyFn>(impl?: F): Spy<F>;
```

#### `spy.clear`

Forgets the calls of each spy of the test file. `impl` and
`next` of each spy stay. For one spy: `s.calls.length = 0`.

```ts
beforeEach(() => spy.clear())
```

```ts
spy.clear(): void;
```

#### `spy.results`

A spy with a list of results: call 1 gives the first one, call
2 the second one. A result that is an Error instance is
thrown. A call after the last result throws.

```ts
const read = spy.results('a', 'b', new Error('no more'))
assert.equal(read(), 'a')
assert.equal(read(), 'b')
assert.throws(() => read(), /no more/)
```

For an async function, the results are promises. A promise
that is rejected in the list is not an unhandled rejection.

```ts
const load = spy.results(Promise.resolve(user), Promise.reject(new Error('gone')))
```

```ts
spy.results<R>(...results: (R | Error)[]): Spy<(...args: any[]) => R>;
```

### `spyOn`

Replaces the method `key` of `object` with a spy. The spy calls
`impl`, or the original method. The original comes back when the
test ends. A second `spyOn` on the same key wraps the first: with no `impl`,
the first spy also records the call.

```ts
const log = spyOn(console, 'log', () => {})
greet('ann')
assert.wasCalledWith(log, ['hello, ann'])
```

For code that needs the original before the test ends, call
`restore()` of the spy: `log.restore()`.

```ts
const spyOn: <T extends object, K extends MethodKeys<T>>(object: T, key: K, impl?: Impl<T[K]>) => MethodSpy<Extract<T[K], AnyFn>>;
```

### `stub`

Sets `object[key]` to `value`. The old property comes back when
the test ends: its value or its getter, or no property if the
object had none of its own. For a function, `spyOn` also records
the calls. The value `undefined` fits each key: it is the form
for code that tests if a global is there.

```ts
stub(globalThis, 'navigator', { userAgent: 'test' })
stub(globalThis, 'performance', undefined)
```

```ts
const stub: <T extends object, K extends PropertyKey>(object: T, key: K, value: K extends keyof T ? T[K] | undefined : unknown) => void;
```

### `test`

Defines a test. The tests of a file run one at a time, in the
order of the file, after the file loaded. A test passes if its
function ends, or its promise resolves, with no failed assertion
and no error. It must run one assertion or more.

```ts
test('adds two numbers', () => {
  assert.equal(add(1, 2), 3)
})
test('loads the user', { timeout: 10_000 }, async ({ signal }) => {
  assert.match(await load('ann', { signal }), { name: 'Ann' })
})
test('reads the log', { skip: !hasGit && 'git is not installed' }, () => {
  assert.contains(log(), 'first commit')
})
```

ubq has no `test.only` and no `test.each`. Select a test on the
command line (`ubq <file>:<line>`), and call `test` in a loop.

```ts
test(name: string, fn: TestFn): void;
test(name: string, options: TestOptions, fn: TestFn): void;
```

#### Names that `test` does not have

Each of these names is a compile error, with the name to use in its place.

| Name | Use |
| --- | --- |
| `test.each` | Use a for loop around test() |
| `test.fails` | Use test(name, { fails: "reason" }, fn) |
| `test.only` | ubq has no .only. Select tests on the command line: ubq \<file>:\<line> |
| `test.skip` | Use test(name, { skip: "reason" }, fn) |
| `test.todo` | Use test(name, { skip: "todo: reason" }, fn) |

### `testdir`

Makes a new folder with `files` in it and returns its path:
`.ubq/testdir/<test file>/<test name>`. The folder is removed
when the test ends. If the test fails, the folder stays.

```ts
const dir = testdir({ 'package.json': '{}', src: { 'a.ts': 'export {}' } })
assert.deepEqual(list(dir), ['package.json', 'src/a.ts'])
```

```ts
const testdir: (files?: Files) => string;
```

### `timersMayStay`

Tells ubq that a timer can be open when the tests of this file
end. It is for a timer that the test cannot stop, such as an
interval that a package starts when it loads. With this call,
the process ends after the last test, with no error. A server or
a socket that is open is an error as before. `reason` says who
owns the timer. Call it at the top of the test file.

```ts
timersMayStay('the router package starts an interval when it loads')
```

```ts
const timersMayStay: (reason: string) => void;
```

## `ubqtest/browser`

Import from `'ubqtest/browser'`.

### `apiRequest`

Import from `'ubqtest/browser'`. The project needs the
`playwright-core` package. No browser starts.

A request context of Playwright, for a test of a server that
needs no page. A path is from the `browser.url` key of the
configuration. The context ends when the test ends.

```ts
const request = await apiRequest()
assert.equal((await request.get('/api/health')).status(), 200)
```

`options` are the options of `request.newContext` of Playwright,
such as `extraHTTPHeaders`.

```ts
const apiRequest: (options?: NonNullable<Parameters<APIRequest['newContext']>[0]>) => Promise<APIRequestContext>;
```

### `baseURL`

Import from `'ubqtest/browser'`. The `browser.url` key of the
configuration: the address of the server of the tests. Undefined
if the configuration has no such key. For a test that sends a
request to the server: fetch(baseURL + '/api').

```ts
const baseURL: string | undefined;
```

### `browser`

Import from `'ubqtest/browser'`. The project needs the
`playwright-core` package, and `ubq browser install`.

A new page of a browser, as a `Page` of Playwright. The browser is
Chromium, or the one of the `browser.type` key. Use the API of
Playwright for all work with the page. The page closes
when the test ends. An error that the page does not catch fails
the test. With `pageErrors: 'allow'` it does not: for a page that
makes such an error on purpose.

`page.goto('/a/page.html')` loads a file of the project, from the
project root. If the configuration has `browser.url`, the path is
from that URL.

`options` are the options of `browser.newContext` of Playwright,
such as `viewport` or `locale`, and `pageErrors` and `launch`.

With the `browser.trace` key of the configuration, a failed test
keeps a trace of the page in `.ubq/traces`, and the failure names
the file.

The code that a page runs is coverage of the test in Chromium
only: Firefox and WebKit do not record it.

```ts
const browser: ({ pageErrors, launch, ...options }?: BrowserOptions) => Promise<Page>;
```

### `BrowserLaunch`

The options of the start of a browser, as `launchServer` of Playwright takes them.

```ts
type BrowserLaunch = NonNullable<Parameters<BrowserType['launchServer']>[0]>;
```

### `browserName`

Import from `'ubqtest/browser'`. The browser of `browser()`: the
`browser.type` key of the configuration, or `'chromium'`. For a
test that is different in one browser:

```ts
test('paste', { skip: browserName === 'webkit' && 'no clipboard' }, fn)
```

```ts
const browserName: BrowserName;
```

### `BrowserOptions`

The options of `browser()`.

#### `BrowserOptions.launch`

Options for the start of the browser, such as `{ channel:
'chromium' }` or `{ args: [...] }`. They add to the
`browser.launch` key of the configuration. The calls of a file
with the same `launch` share one browser, and a different
`launch` starts one more.

```ts
launch?: BrowserLaunch;
```

#### `BrowserOptions.pageErrors`

`'allow'`: an error that the page does not catch does not fail
the test. The `browser.pageErrors` key of the configuration
gives this option to each call.

```ts
pageErrors?: 'allow';
```

### `prepareContext`

Import from `'ubqtest/browser'`.

A test does not need this call: the text of a function that the
test gives to `page.evaluate` has no coverage counters. The
function stays for tests that call it.

It gives a browser context that the test started itself, with
the Playwright of the project, an object for the counters of ubq
that keeps nothing.

```ts
const context = await chromium.launch().then(b => b.newContext())
await prepareContext(context)
```

```ts
const prepareContext: (context: {
    addInitScript(script: string): Promise<unknown>;
}) => Promise<void>;
```

## `ubqtest/workers`

Import from `'ubqtest/workers'`.

### `executionContext`

Makes the third argument of a handler: `worker.fetch(request,
env, ctx)`. `await ctx.settled()` waits for the promises that
the handler gave to `ctx.waitUntil`. The test also waits for
them when it ends.

```ts
const executionContext: () => ExecutionContext & {
    settled(): Promise<void>;
};
```

### `migrate`

Applies the migrations of a D1 database to its local copy.
`binding` is the name of the database in the wrangler config,
such as `'DB'`. The files come from its `migrations_dir`.

```ts
const migrate: (binding: string) => Promise<void>;
```

### `scheduledController`

Makes the first argument of a `scheduled` handler.

```ts
const scheduledController: (options?: {
    scheduledTime?: number;
    cron?: string;
}) => ScheduledController;
```

## Types

The types that the package exports.

### `Assert`

The type of [`assert`](#assert). Its members are in that part.

### `EventuallyOptions`

The options of `assert.eventually`.

#### `EventuallyOptions.interval`

The wait between two calls of the function, in ms. The default is 20.

```ts
interval?: number;
```

#### `EventuallyOptions.timeout`

The time limit in ms. The default is 2000.

```ts
timeout?: number;
```

### `FakeClock`

The clock that `fakeClock()` returns.

#### `FakeClock[Symbol.dispose]`

The same as `restore()`, for `using clock = fakeClock()`.

```ts
[Symbol.dispose](): void;
```

#### `FakeClock.next`

Moves the clock to the time of the next timer, and runs each
timer that is due at that time. Promise callbacks run after each
timer. A timer that starts in the call, such as a `setImmediate`
in a timer callback, runs in a later call. Returns the count of
timers that ran: 0 if no timer waits, and then the clock does
not move.

```ts
next(): Promise<number>;
```

#### `FakeClock.nextSync`

As `next`, with no wait: no promise callback runs before the call returns.

```ts
nextSync(): number;
```

#### `FakeClock.now`

The time of the clock, in milliseconds since 1970.

```ts
readonly now: number;
```

#### `FakeClock.restore`

Puts the real timers and clocks back, and drops each timer that
waits. The end of the test does this too, and then a timer that
waits fails the test.

```ts
restore(): void;
```

#### `FakeClock.runAll`

Moves the clock from timer to timer until no timer waits.

```ts
runAll(): Promise<void>;
```

#### `FakeClock.runAllSync`

As `runAll`, with no wait: no promise callback runs before the call returns.

```ts
runAllSync(): void;
```

#### `FakeClock.runPending`

Moves the clock to the time of the last timer that waits now. A
timer that starts in this call runs only if it is due by that
time. So a timer that starts itself again runs one time.

```ts
runPending(): Promise<void>;
```

#### `FakeClock.runPendingSync`

As `runPending`, with no wait: no promise callback runs before the call returns.

```ts
runPendingSync(): void;
```

#### `FakeClock.set`

Sets the time of `Date`, forward or back, and runs no timer.
`performance.now()`, `process.hrtime()`, and the timers do not
change: a timer runs after the same count of milliseconds.

```ts
set(time: number | Date): void;
```

#### `FakeClock.tick`

Moves the clock forward by `ms`. Each timer that is due runs, in
the order of its time. Promise callbacks run after each timer.
`tick(0)` runs only the `setImmediate` callbacks, and with
`runZeroSync` the timers of 0 ms.

```ts
tick(ms: number): Promise<void>;
```

#### `FakeClock.tickSync`

As `tick`, with no wait: no promise callback runs before the
call returns. A timer that a promise callback starts does not
run in this call.

```ts
tickSync(ms: number): void;
```

#### `FakeClock.timers`

The count of timers that wait.

```ts
readonly timers: number;
```

### `FakeClockOptions`

The options of `fakeClock`.

#### `FakeClockOptions.now`

The time at the start. The default is the real time.

```ts
now?: number | Date;
```

#### `FakeClockOptions.runZeroSync`

`true`: a `setTimeout` of 0 ms is due at the current time of the
clock, as in vitest, jest, and sinon, so `tick(0)` runs it. One
that a timer function starts waits 1 ms, as in those tools: a
timer that starts itself again has an end. The default is the
behavior of Node: a time of 0 is 1 ms.

```ts
runZeroSync?: boolean;
```

### `Files`

File names with their content. A nested object is a folder.

```ts
interface Files {
    [name: string]: string | Uint8Array | Files;
}
```

### `HookOptions`

The options of `beforeAll` and of `afterAll`.

#### `HookOptions.timeout`

The time limit of the hook in milliseconds. The default is the
`timeout` option of its group, or the `timeout` of the
configuration.

```ts
timeout: number;
```

### `MethodSpy`

The spy of `spyOn`. `restore()` puts the original method back
before the test ends. The spy keeps its calls.

```ts
type MethodSpy<F extends AnyFn = AnyFn> = Spy<F> & {
    restore: () => void;
};
```

### `MockImportOptions`

The options of `mockImport`.

#### `MockImportOptions.fresh`

True: each module of the project that the modules under test
import is a new instance, with its own state. A package, also a
link to a package of the workspace, is new only if it imports a
mock.

```ts
fresh?: boolean;
```

### `MockOf`

The exports that replace a module. Each one must have the type of
the real export. An object can leave out keys, also in its
objects: the code under test gets `undefined` for a key that is
not there. For a function with overloads, a function that fits
the last overload is correct too.

```ts
type MockOf<T> = {
    [K in keyof T]?: MockValue<T[K]>;
};
```

### `Pattern`

A partial shape: listed keys must match, a RegExp tests a string,
and a function is a predicate for the value at its place.

```ts
type Pattern<T> = Prim<Exclude<T, object>> | Obj<Extract<T, object>> | Predicate;
```

### `SameType`

The constraint of `assert.type`: no constraint if the types are
the same. If not, a type that names both, for the type error.

```ts
type SameType<Actual, Expected> = Equal<Actual, Expected> extends true ? unknown : {
    'the types differ': {
        actual: Actual;
        expected: Expected;
    };
};
```

### `Spy`

A function that records each call in `calls`, and then calls
`impl`. It has the type of the function that it replaces. To
change what the spy does, set `impl`: `s.impl = () => 2`. The
change stays until the code sets `impl` again. For a change of
one call only, add a function to `next`: `s.next.push(() => 3)`.
Each call takes the first function of `next`, if there is one,
and not `impl`.

```ts
type Spy<F extends AnyFn = AnyFn> = F & {
    calls: SpyCall<F>[];
    impl: Impl<F> | undefined;
    next: Impl<F>[];
};
```

### `SpyCall`

One call of a spy: its arguments, and its result. `error` is present,
and `result` is not, if the call threw. `this` is the `this` value
of the call. It is not enumerable: `assert.deepEqual` of a call
with `{ args, result }` does not see it. `args` has the types of
the parameters of the function, and then `unknown` for each
argument after them. For a spy with no type, and for a function
with overloads, `args` is `unknown[]`: test the type of an
argument before you read a property of it.

```ts
interface SpyCall<F extends AnyFn> {
    args: Args<F>;
    result?: ReturnType<F>;
    error?: unknown;
    readonly this?: unknown;
}
```

### `SpyFunction`

The type of [`spy`](#spy). Its members are in that part.

### `TestContext`

The argument of a test function.

#### `TestContext.signal`

Aborts when the test times out.

```ts
readonly signal: AbortSignal;
```

#### `TestContext.skip`

Ends the test as skipped, with the reason. For a condition
that the test knows only while it runs. A condition that is
known before is the `skip` option. A test that has a failure
at this point is a failure.

```ts
test('wraps long lines', async ({ skip }) => {
  const lines = await measure(page)
  if (lines < 3) skip('the page has no paragraph of three lines')
  assert.lessThan(width(page), 80)
})
```

```ts
skip(reason: string): never;
```

### `TestFn`

The function of a test. It can return a promise.

```ts
type TestFn = (ctx: TestContext) => void | Promise<void>;
```

### `TestOptions`

The options of `test` and of `describe`. A group gives its options to
its tests.

#### `TestOptions.fails`

The reason that the test must fail. The test passes only if an
assertion in it fails, or its function throws. A time limit, or
no assertion, is not such a failure. If the test passes, it
fails. `false` gives no reason: the test is a normal test, if
no group of it has the option.

```ts
test('parses a date with no year', { fails: 'issue #12' }, () => {
  assert.equal(parse('May 4').month, 5)
})
```

```ts
fails?: string | false;
```

#### `TestOptions.skip`

The reason to skip the test. `false` gives no reason: the test
runs, if no group of it skips its tests.

```ts
skip?: string | false;
```

#### `TestOptions.timeout`

The time limit of the test in milliseconds. The default is 5000, or
the `timeout` of the configuration.

```ts
timeout?: number;
```

## Types of the signatures

The package does not export these types. The signatures above
use them, so a reader needs them.

### `AnyFn`

A function with any arguments and any result.

```ts
type AnyFn = (...args: any[]) => any;
```

### `Args`

The arguments of a call of the function `F`: the types of its
parameters. The code under test can pass more arguments than the
function has parameters, so each value can follow them, if the
function has no rest parameter. For a spy with no type, and for a
function with overloads that have different parameters,
`unknown[]`.

```ts
type Args<F> = F extends {
    (...args: infer A): unknown;
    (...args: infer B): unknown;
} ? [A, B] extends [B, A] ? number extends B['length'] ? 0 extends 1 & B[0] ? unknown[] : B : [...B, ...unknown[]] : unknown[] : unknown[];
```

### `ArgsPattern`

The pattern of the arguments of a call: a pattern for each
parameter of the function. A call can pass more arguments than
the function has parameters, so each value can follow them, if
the function has no rest parameter.

```ts
type ArgsPattern<A extends readonly unknown[]> = number extends A['length'] ? Pattern<A> : readonly [...{
    [K in keyof A]: Pattern<A[K]>;
}, ...unknown[]] | Predicate;
```

### `Arr`

The pattern of each array type of a union. A tuple has a pattern
for each place. An array of any length has one pattern type for
its elements, as an array type: the type can then have itself in
it, as a JSON type does.

```ts
type Arr<A> = A extends readonly unknown[] ? number extends A['length'] ? PatternList<A[number]> : {
    readonly [K in keyof A]: Pattern<A[K]>;
} : never;
```

### `BrowserLaunch`

The options of the start of a browser, as `launchServer` of Playwright takes them.

```ts
type BrowserLaunch = NonNullable<Parameters<BrowserType['launchServer']>[0]>;
```

### `BrowserName`

A browser that Playwright can start.

```ts
type BrowserName = 'chromium' | 'firefox' | 'webkit';
```

### `BrowserOptions`

The options of `browser()`.

#### `BrowserOptions.launch`

Options for the start of the browser, such as `{ channel:
'chromium' }` or `{ args: [...] }`. They add to the
`browser.launch` key of the configuration. The calls of a file
with the same `launch` share one browser, and a different
`launch` starts one more.

```ts
launch?: BrowserLaunch;
```

#### `BrowserOptions.pageErrors`

`'allow'`: an error that the page does not catch does not fail
the test. The `browser.pageErrors` key of the configuration
gives this option to each call.

```ts
pageErrors?: 'allow';
```

### `Checked`

The pattern `P`, with a function that is not a predicate made a
compile error. This check does not use the type of the value, so
it works for a value of type `unknown` too. It goes into tuples,
and into objects where each key is readonly: an object literal in
the call is such an object, and a `Date` or a `Map` is not. For an
array of any length, it reads the type of the elements, and does
not go into them: such a type can be large.

```ts
type Checked<P> = P extends (...args: never[]) => unknown ? CheckedFn<P> : P extends readonly unknown[] ? number extends P['length'] ? readonly CheckedFn<P[number]>[] : {
    [K in keyof P]: Checked<P[K]>;
} : P extends object ? Same<P, Readonly<P>> extends true ? {
    [K in keyof P]: Checked<P[K]>;
} : P : P;
```

### `CheckedError`

At the top level, a RegExp or a class is not a pattern.

```ts
type CheckedError<P> = P extends RegExp | (abstract new (...args: any[]) => unknown) ? unknown : Checked<P>;
```

### `CheckedFn`

A function that is not a predicate is a compile error.

```ts
type CheckedFn<P> = P extends (...args: never[]) => unknown ? P extends Predicate ? P : Hint<'A function in a pattern must be (value: unknown) => boolean. To compare a function as a value, use any.deepEqual(fn)'> : P;
```

### `CleanupFn`

The function of `cleanup`. `limit` is a time limit in milliseconds, in
place of the default one.

```ts
type CleanupFn = (() => void | Promise<void>) & {
    limit?: number;
};
```

### `Describe`

The type of [`describe`](#describe). Its members are in that part.

### `Equal`

True if `A` and `B` are the same type.

```ts
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => (T extends B ? 1 : 2) ? true : false;
```

### `ErrorMatch`

What `assert.throws` and `assert.rejects` compare an error with: a
RegExp for the message, a class, or a `match` pattern.

```ts
type ErrorMatch = RegExp | (abstract new (...args: any[]) => unknown) | Record<string, unknown>;
```

### `GroupHook`

The type of [`beforeAll`](#beforeall). Its members are in that part.

### `Hint`

A property that cannot be called. The compile error prints this
type, so the type parameter is the text of the fix.

```ts
type Hint<S extends string> = {
    readonly [K in S]: never;
};
```

### `Impl`

The function that replaces `F`. For a spy, it is a function with
no `calls`.

```ts
type Impl<F> = F extends {
    calls: unknown[];
} & AnyFn ? (...args: Parameters<F>) => ReturnType<F> : F;
```

### `Keyed`

```ts
type Keyed<O> = [O] extends [never] ? never : {
    [K in Keys<O>]?: Pattern<Val<O, K>>;
};
```

### `Keys`

The keys of each member of a union.

```ts
type Keys<T> = T extends unknown ? keyof T : never;
```

### `Loaded`

```ts
interface Loaded {
    format?: string | null;
    source?: unknown;
}
```

### `Loader`

A function that imports a module: `() => import('../src/a.ts')`.

```ts
type Loader<M> = () => Promise<M>;
```

### `MethodKeys`

The keys of `T` whose values are functions. The type of the value
can have `undefined` in it, as an optional method has.

```ts
type MethodKeys<T> = {
    [K in keyof T]-?: NonNullable<T[K]> extends AnyFn ? K : never;
}[keyof T];
```

### `MockValue`

A value of a mock: a function with the type of the real one, or
for a function with overloads, a function that fits the last
overload. An object can leave out keys, also in its objects. The
type of the real object is a member too: for a value of that
type, the checker then does not go into its keys, which have no
end in a type such as `Window`.

```ts
type MockValue<T> = T extends AnyFn ? T | ((...args: Parameters<T>) => ReturnType<T>) : T extends object ? T | {
    [K in keyof T]?: MockValue<T[K]>;
} : T;
```

### `Obj`

The pattern of the objects of a type. An array has a pattern for
each element. For the other objects, each key is optional, and a
key of each member of a union is a key of the pattern.

```ts
type Obj<O> = Arr<Extract<O, readonly unknown[]>> | Keyed<Exclude<O, readonly unknown[]>>;
```

### `PatternList`

An interface: the checker reads it only when it needs it.

```ts
interface PatternList<E> extends ReadonlyArray<Pattern<E>> {
}
```

### `Predicate`

A function in a pattern: it tests the value at its place.

```ts
type Predicate = (value: unknown) => boolean;
```

### `Prim`

The pattern of a value that is not an object: the value, or a RegExp for
a string.

```ts
type Prim<T> = T extends string ? T | RegExp : T;
```

### `Same`

True if `A` and `B` are the same type.

```ts
type Same<A, B> = (<V>() => V extends A ? 1 : 2) extends <V>() => (V extends B ? 1 : 2) ? true : false;
```

### `Test`

The type of [`test`](#test). Its members are in that part.

### `TypeofName`

The names that `typeof` returns.

```ts
type TypeofName = 'string' | 'number' | 'bigint' | 'boolean' | 'symbol' | 'undefined' | 'object' | 'function';
```

### `Val`

The type of the key `K` in the members of a union that have it.

```ts
type Val<T, K> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;
```
