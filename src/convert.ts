// `ubq convert`: changes the test files of a different test tool to
// the API of ubq. It makes each change that is certain, and writes a
// `TODO(ubq)` comment where a person or an agent must decide.
// `ubq guide convert` (CONVERT.md) tells how to do the rest.
//
// The changes are text edits at positions of the syntax tree. An
// argument of a call keeps its text, so a rule for a call and a
// rule for a call in its arguments do not touch the same text.
import { spawnSync } from 'node:child_process'
import { existsSync, globSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { config, UsageError } from './config.ts'
import { addCasts, CAST_TODO, typeErrors } from './convert-casts.ts'
import {
  importedFiles,
  optionImports,
  patternImports,
  ownsName,
  reachedTool,
  reachesMock,
  resolveImport,
  restorePlan,
  valueImports,
} from './convert-restore.ts'
import { addEntries, inlineEntries, inlineText, type SnapshotCall, staticText } from './convert-snapshots.ts'
import type { Node } from './instrument.ts'
import { OLD_TOOL, typeTests, workersTest } from './doctor.ts'
import { gitIgnored } from './git.ts'
import { projectRoot, rel } from './project.ts'
import { type Transformer, transformer } from './transform.ts'
import { setupTransform } from './transform-setup.ts'
import {
  GLOBALS_TOOLS,
  type GlobalsTool,
  globalsTool,
  jestEnvironment,
  playwrightNotes,
  setupMigrations,
  viteDefine,
  vitestWorkers,
} from './vitest-config.ts'
import { counted } from './counted.ts'

// The source is `.ts`, and the bundle is `.js`.
export const INSTRUMENT = import.meta.url.endsWith('.ts') ? './instrument.ts' : './instrument.js'

export interface Converted {
  /** The new text of the file. */
  code: string
  /** `tap`, `tape`, `ava`, `node:test`, `vitest`, `jest`, `mocha`, `bun:test`, or `playwright`. */
  framework: string
  /** The count of rules that changed text. */
  changes: number
  /** The `TODO(ubq)` comments, with their line in `code`. */
  todos: { line: number; text: string }[]
  /** The count of `toEqual` calls that became `assert.deepEqual`. */
  toEqual: number
  /**
   * The count of matchers of `expect` outside an `expect()` call that
   * became their form in a pattern.
   */
  matchers: number
  /** True if the tool is a guess from the text of a file that imports no test tool. */
  guess?: boolean
  /**
   * The DOM that the file asks for in a comment, or `true` for a
   * file that imports Testing Library and names none. The `dom` key
   * of the configuration gives the file its DOM.
   */
  dom?: 'jsdom' | 'happy-dom' | true
  /** True if a comment of the file asks for the node environment. */
  noDom?: boolean
  /**
   * The functions of the file whose parameter for the test object
   * the command removed: the name, then the index of the parameter.
   */
  helpers?: Map<string, number>
  /**
   * The calls that pass the test object to a function of an other
   * file: the module, the name of its export, the name in this file,
   * and the index of the argument.
   */
  passed?: { module: string; name: string; local: string; index: number }[]
  /**
   * The inline snapshots of the file: the entries for its snapshot
   * file, and the count of those with no entry.
   */
  inline?: { entries: Map<string, string>; left: number }
}

/**
 * A helper function gets the test object of tap as an argument:
 * `check(t, value)`. If each use of the object in the function has
 * a form in ubq, the parameter and the argument go away.
 */
export interface Helpers {
  /** Functions of this file that get the test object from an other file: the name, then the index of the parameter. */
  given?: Map<string, number> | undefined
  /** Imported names whose function has no parameter for the test object now, and the index that it had. */
  gone?: Map<string, number> | undefined
  /**
   * False if no config of the old tool and no file of the project
   * that is not a test file makes a fake clock: see clockElsewhere.
   */
  otherClock?: (() => boolean) | undefined
  /** Imported names whose value is an object literal of an other file of the run, with its text: see optionImports. */
  options?: Map<string, string> | undefined
  /** The names of the exports of this file that a file of the run uses as a value: see valueImports. */
  valued?: Set<string> | undefined
}

type Parse = (source: string, file: string) => Node
type Children = (node: Node) => Node[]

/** What a name in the file is. */
type Role =
  | 'tap'
  | 'spyOn'
  | 'test'
  | 'describe'
  | 'hook'
  | 'expect'
  | 'assert'
  | 'vi'
  | 'mock'
  /** A function of `node:assert` with its own name: `strictEqual`. */
  | `assert.${string}`
  /** A name of `cloudflare:test`, the module of the vitest plugin for Workers. */
  | `cf.${string}`

const FRAMEWORKS: Record<string, string> = {
  tap: 'tap',
  tape: 'tape',
  ava: 'ava',
  'node:test': 'node:test',
  vitest: 'vitest',
  '@jest/globals': 'jest',
  'bun:test': 'bun:test',
  mocha: 'mocha',
  '@playwright/test': 'playwright',
}
/** The packages of the Playwright library, which a test can use with any test tool. */
const PLAYWRIGHT_LIBRARY = new Set(['playwright', 'playwright-core'])
/**
 * Types that `@playwright/test` gives from the library. A type of
 * the test tool, such as `TestInfo`, is not in the library.
 */
const LIBRARY_TYPES = new Set(
  'Page Locator FrameLocator Frame BrowserContext Browser BrowserType Request Response Route WebSocket APIRequestContext APIResponse ElementHandle JSHandle ConsoleMessage Dialog Download Worker Cookie ViewportSize Keyboard Mouse BrowserContextOptions LaunchOptions'.split(
    ' ',
  ),
)

/** The cause of a TODO for `it.each`, after the text of the TODO. */
const EACH = {
  options:
    'Here: the call has an option that the command has no rule for. test() takes { timeout: ms } as its second argument.',
  title: 'Here: the command cannot read the name of the test.',
  context:
    'Here: the function takes the test context of vitest. A test function of ubq gets { signal, skip } as its only parameter.',
  types: 'Here: some parameters have a type and some have none. Put the type of a row on the table: [...] as [A, B][].',
  rows: 'Here: the command cannot see if each row of the table is an array. If each row is an array: for (const [$name] of table). If not: for (const $name of table).',
}

/** The values of the Playwright library that `@playwright/test` also gives. */
const LIBRARY_VALUES = new Set(['chromium', 'firefox', 'webkit', 'devices', 'errors', 'request', 'selectors'])

/**
 * `expect(locator).name(expected)` of Playwright, which waits for
 * the value: the method that reads the value. `true` is for a check
 * with no expected value. `$1` is the first argument of the check.
 */
const WEB_FIRST: Record<string, [read: string, expected: true | number]> = {
  toBeVisible: ['isVisible()', true],
  toBeHidden: ['isHidden()', true],
  toBeEnabled: ['isEnabled()', true],
  toBeDisabled: ['isDisabled()', true],
  toBeChecked: ['isChecked()', true],
  toBeEditable: ['isEditable()', true],
  toHaveCount: ['count()', 0],
  toHaveValue: ['inputValue()', 0],
  toHaveText: ['textContent()', 0],
  toContainText: ['textContent()', 0],
  toHaveTitle: ['title()', 0],
  toHaveURL: ['url()', 0],
  toHaveAttribute: ['getAttribute($1)', 1],
  toBeFocused: ['evaluate(element => element === document.activeElement)', true],
}
const ASSERT_MODULES = new Set(['node:assert', 'node:assert/strict', 'assert', 'assert/strict'])
const HOOKS = new Set(['before', 'after', 'beforeEach', 'afterEach', 'beforeAll', 'afterAll'])
/** The names that a local module of a test tool can give for the tool. */
const WRAPPED = new Set(['test', 'it', 'describe', 'suite', 'expect', ...HOOKS])
const NOT_CONVERTED: Record<string, string> = {
  jasmine: 'jasmine',
  '@effect/vitest': '@effect/vitest',
}

// `$0` is argument 0 as it is. `<$0>` gets parentheses if it is not
// a simple expression. The numbers must go up.
type Rule = string | { [argc: number]: string; rest?: string }

/** The functions of `cloudflare:test` that `ubqtest/workers` has, with their names there. */
const WORKERS: Record<string, string> = {
  createExecutionContext: 'executionContext',
  waitOnExecutionContext: 'settled',
  createScheduledController: 'scheduledController',
  applyD1Migrations: 'migrate',
}

/** `expect(a).name(b)`: `$0` is `a`, `$1` is `b`. */
const MATCHERS: Record<string, Rule> = {
  toBe: 'assert.equal($0, $1)',
  toEqual: 'assert.deepEqual($0, $1)',
  toStrictEqual: 'assert.deepEqual($0, $1)',
  toBeTruthy: 'assert($0)',
  toBeFalsy: 'assert(!<$0>)',
  toBeNull: 'assert.equal($0, null)',
  toBeUndefined: 'assert.equal($0, undefined)',
  // Not `assert.notEqual`: it is a type error if the type of the
  // value has no undefined in it.
  toBeDefined: 'assert(<$0> !== undefined)',
  toBeNaN: 'assert(Number.isNaN($0))',
  toContain: 'assert.contains($0, $1)',
  toHaveLength: 'assert.equal(<$0>.length, $1)',
  toMatchObject: 'assert.match($0, $1)',
  toBeInstanceOf: 'assert(<$0> instanceof $1)',
  toBeGreaterThan: 'assert.greaterThan($0, $1)',
  toBeGreaterThanOrEqual: 'assert.greaterThanOrEqual($0, $1)',
  toBeLessThan: 'assert.lessThan($0, $1)',
  toBeLessThanOrEqual: 'assert.lessThanOrEqual($0, $1)',
  toThrow: { 1: 'assert.throws($0, Error)', 2: 'assert.throws($0, $1)' },
  toThrowError: { 1: 'assert.throws($0, Error)', 2: 'assert.throws($0, $1)' },
  toHaveBeenCalled: 'assert(<$0>.calls.length > 0)',
  toHaveBeenCalledTimes: 'assert.wasCalledTimes($0, $1)',
  toHaveBeenCalledOnce: 'assert.wasCalledTimes($0, 1)',
  toMatchSnapshot: { 1: 'assert.snapshot($0)' },
  toMatchInlineSnapshot: { 1: 'assert.snapshot($0)' },
  // The precision is the same number: a count of digits, 2 if absent.
  toBeCloseTo: { 2: 'assert.close($0, $1)', 3: 'assert.close($0, $1, $2)' },
  // The same as `key in object`. The arguments keep their order.
  // `Object()`: the value can be undefined, and expect() took that.
  // With a value: the value at the key is deeply equal to it.
  toHaveProperty: { 2: 'assert(Reflect.has(Object($0), $1))', 3: 'assert.deepEqual(Object($0)[$1], $2)' },
  toContainEqual: 'assert(<$0>.some(ITEM => isDeepEqual(ITEM, $1)))',
  toBeTypeOf: 'assert.equal(typeof <$0>, $1)',
  // jest-dom. An element that a query did not find is null.
  toBeInTheDocument: { 1: 'assert(<$0>?.isConnected)' },
  toHaveAttribute: { 2: 'assert(<$0>.hasAttribute($1))', 3: 'assert.equal(<$0>.getAttribute($1), $2)' },
  toHaveClass: { 2: 'assert(<$0>.classList.contains($1))' },
  toBeDisabled: { 1: "assert(<$0>.matches(':disabled'))" },
  toBeEnabled: { 1: "assert(!<$0>.matches(':disabled'))" },
  toBeChecked: { 1: "assert(<$0>.matches(':checked'))" },
  toHaveFocus: { 1: 'assert.equal(document.activeElement, $0)' },
}
/** Other names of jest and vitest for a matcher. */
const ALIAS: Record<string, string> = {
  toBeCalled: 'toHaveBeenCalled',
  toBeCalledTimes: 'toHaveBeenCalledTimes',
  toBeCalledWith: 'toHaveBeenCalledWith',
  lastCalledWith: 'toHaveBeenLastCalledWith',
  nthCalledWith: 'toHaveBeenNthCalledWith',
}
/** With `.not`. A matcher that is not here and makes `assert(x)` becomes `assert(!(x))`. */
const NOT_MATCHERS: Record<string, Rule> = {
  toBe: 'assert.notEqual($0, $1)',
  toEqual: 'assert(!isDeepEqual($0, $1))',
  toStrictEqual: 'assert(!isDeepEqual($0, $1))',
  toContain: 'assert.notContains($0, $1)',
  toBeNull: 'assert.notEqual($0, null)',
  // Not `assert.notEqual(a, undefined)`: it is a type error for a
  // value whose type does not have undefined.
  toBeUndefined: 'assert(<$0> !== undefined)',
  toBeDefined: 'assert.equal($0, undefined)',
  toBeTruthy: 'assert(!<$0>)',
  toBeFalsy: 'assert($0)',
  toHaveBeenCalled: 'assert.wasCalledTimes($0, 0)',
  toBeTypeOf: 'assert.notEqual(typeof <$0>, $1)',
  toHaveProperty: { 2: 'assert(!Reflect.has(Object($0), $1))', 3: 'assert(!isDeepEqual(Object($0)[$1], $2))' },
  // Not `assert(!(a instanceof B))`: for a value of the type B, it
  // narrows the value to `never`.
  toBeInstanceOf: 'assert.equal(<$0> instanceof $1, false)',
  toBeInTheDocument: { 1: 'assert(!<$0>?.isConnected)' },
  toHaveAttribute: { 2: 'assert(!<$0>.hasAttribute($1))', 3: 'assert.notEqual(<$0>.getAttribute($1), $2)' },
  toBeChecked: { 1: "assert(!<$0>.matches(':checked'))" },
  toHaveFocus: { 1: 'assert.notEqual(document.activeElement, $0)' },
  toBeGreaterThan: 'assert(!(<$0> > <$1>))',
  toBeLessThan: 'assert(!(<$0> < <$1>))',
  toBeGreaterThanOrEqual: 'assert(!(<$0> >= <$1>))',
  toBeLessThanOrEqual: 'assert(!(<$0> <= <$1>))',
  // The default of jest and vitest: 2 digits.
  toBeCloseTo: { 2: 'assert(!(Math.abs(<$0> - <$1>) < 0.005))', 3: '$9' },
}

/** The end of a callee that calls its function argument before it returns. */
const SYNC = /(^|\.)(forEach|map|filter|some|every|reduce|sort|find|throws|doesNotThrow|notThrows)$/

/** `t.name(a, b)` of tap: `$0` is `a`. A message after the last argument goes into a comment. */
const TAP: Record<string, Rule> = {}
const tap = (names: string, rule: Rule): void => {
  for (const name of names.split(' ')) TAP[name] = rule
}
tap('equal equals is strictEqual strictEquals isEqual isStrict', 'assert.equal($0, $1)')
tap(
  'not notEqual notEquals inequal isInequal notStrictEqual notStrictEquals isNot isNotEqual doesNotEqual notLooseEqual notLooseEquals',
  'assert.notEqual($0, $1)',
)
tap(
  'same strictSame deepEqual deepEquals strictDeepEqual looseEqual looseEquals deepLooseEqual equivalent isEquivalent',
  'assert.deepEqual($0, $1)',
)
tap(
  'notSame notStrictSame notDeepEqual notDeepEquals notDeeply notEquivalent isNotDeepEqual isNotDeeply isNotEquivalent isInequivalent notDeepLooseEqual',
  'assert(!isDeepEqual($0, $1))',
)
tap('ok true assert', 'assert($0)')
tap('notOk notok false assertNot', 'assert(!<$0>)')
tap('match has hasStrict matchStrict matchOnly', 'assert.match($0, $1)')
tap('throws throw', { 1: 'assert.throws($0, Error)', 2: 'assert.throws($0, $1)' })
tap('rejects', { 1: 'assert.rejects($0, Error)', 2: 'assert.rejects($0, $1)' })
tap('resolveMatch resolveMatchSnapshot', 'assert.match(await $0, $1)')
tap('pass', { 0: 'assert(true)', 1: 'assert(true)' })
tap('fail', { 0: "assert.fail('fail')", 1: 'assert.fail($0)' })
tap('error ifError ifErr iferror', 'assert(!<$0>)')
tap('matchSnapshot', 'assert.snapshot($0)')
tap('teardown after', 'cleanup($0)')
tap('testdir', { 0: 'testdir()', 1: 'testdir($0)' })

/** `t.name(a, b)` of tape: the names of tap, and `match` for a string only. */
const TAPE: Record<string, Rule> = { ...TAP, doesNotMatch: 'assert.equal(<$0>.match($1), null)' }

/** `t.name(a, b)` of ava. `t.true` is not `t.truthy`. */
const AVA: Record<string, Rule> = {
  is: 'assert.equal($0, $1)',
  not: 'assert.notEqual($0, $1)',
  deepEqual: 'assert.deepEqual($0, $1)',
  notDeepEqual: 'assert(!isDeepEqual($0, $1))',
  like: 'assert.match($0, $1)',
  assert: 'assert($0)',
  truthy: 'assert($0)',
  falsy: 'assert(!<$0>)',
  true: 'assert.equal($0, true)',
  false: 'assert.equal($0, false)',
  regex: 'assert.match($0, $1)',
  notRegex: 'assert.equal(<$0>.match($1), null)',
  pass: { 0: 'assert(true)', 1: 'assert(true)' },
  fail: { 0: "assert.fail('fail')", 1: 'assert.fail($0)' },
  snapshot: { 1: 'assert.snapshot($0)' },
  teardown: 'cleanup($0)',
}

/** Methods of `node:assert`. A string is the new name. A rule is the new call. */
const ASSERT: Record<string, Rule> = {
  strictEqual: 'assert.equal($0, $1)',
  equal: 'assert.equal($0, $1)',
  notStrictEqual: 'assert.notEqual($0, $1)',
  notEqual: 'assert.notEqual($0, $1)',
  deepStrictEqual: 'assert.deepEqual($0, $1)',
  deepEqual: 'assert.deepEqual($0, $1)',
  notDeepStrictEqual: 'assert(!isDeepEqual($0, $1))',
  notDeepEqual: 'assert(!isDeepEqual($0, $1))',
  ok: 'assert($0)',
  match: 'assert.match($0, $1)',
  throws: { 1: 'assert.throws($0, Error)', 2: 'assert.throws($0, $1)' },
  rejects: { 1: 'assert.rejects($0, Error)', 2: 'assert.rejects($0, $1)' },
  fail: { 0: "assert.fail('fail')", 1: 'assert.fail($0)' },
  ifError: 'assert(!<$0>)',
  // The assertions of the standard library of Deno.
  assertEquals: 'assert.deepEqual($0, $1)',
  assertNotEquals: 'assert(!isDeepEqual($0, $1))',
  assertStrictEquals: 'assert.equal($0, $1)',
  assertNotStrictEquals: 'assert.notEqual($0, $1)',
  assertExists: 'assert(<$0> != null)',
  assertFalse: 'assert(!<$0>)',
  assertMatch: 'assert.match($0, $1)',
  assertNotMatch: 'assert.equal(<$0>.match($1), null)',
  assertStringIncludes: 'assert.contains($0, $1)',
  assertObjectMatch: 'assert.match($0, $1)',
  assertInstanceOf: 'assert(<$0> instanceof $1)',
  assertNotInstanceOf: 'assert(!(<$0> instanceof $1))',
  assertGreater: 'assert.greaterThan($0, $1)',
  assertGreaterOrEqual: 'assert.greaterThanOrEqual($0, $1)',
  assertLess: 'assert.lessThan($0, $1)',
  assertLessOrEqual: 'assert.lessThanOrEqual($0, $1)',
  assertThrows: {
    1: 'assert.throws($0, Error)',
    2: 'assert.throws($0, $1)',
    3: 'assert.contains(assert.throws($0, $1).message, $2)',
  },
  assertRejects: { 1: 'assert.rejects($0, Error)', 2: 'assert.rejects($0, $1)' },
  assertSnapshot: { 2: 'assert.snapshot($1)' },
  // One call for each value: see assertCall.
  assertArrayIncludes: {},
  unreachable: { 0: "assert.fail('unreachable')", 1: 'assert.fail($0)' },
}
/** The modules of the standard library of Deno with assertions, and with `describe` and `it`. */
const DENO_STD = /^(https:\/\/deno\.land\/std(@[^/]+)?\/|jsr:@std\/|@std\/)(assert|testing|expect)\b/

const TODO = {
  hookArgs:
    'A hook of ubq takes one argument, the function. A beforeEach or an afterEach hook has the time limit of its test. A beforeAll or an afterAll hook has the timeout option of its group, or its own: beforeAll({ timeout: ms }, fn). Delete the other argument.',
  hookParam:
    'The function of a beforeEach or an afterEach hook of ubq gets the argument of the test function, { signal, skip }, and the function of a beforeAll or an afterAll hook gets none. ubq has no done callback, no context, and no test object: return a promise, and share a value through a variable of the file or of the group.',
  hookReturn:
    'vitest runs a function that a hook returns, after the test or the group. ubq does not. Call cleanup(fn) in the hook: in a beforeEach hook it runs fn when the test ends, and in a beforeAll hook when the group ends.',
  hookInTest:
    'This hook is in a test with no subtests, so it has no test to run for. Delete it, or put its work in the test: cleanup(fn) runs fn when the test ends.',
  matcher:
    'ubq has no expect. In a pattern, a partial object does the work of objectContaining, a RegExp does the work of stringContaining and stringMatching, and the object any of ubqtest does the work of the other matchers: any.number, any.instanceOf(URL), any.defined, any.arrayWith(a, b). A pattern is the second argument of assert.match, and of assert.matchOnly, which permits no key that the pattern does not have. assert.deepEqual compares a function as a value: change it to assert.matchOnly. An array in a pattern must have the length of the value: for some elements, any.arrayWith. For a call of a spy with arguments of a shape: assert.wasCalledWith(s, [pattern]), by the rules of assert.matchOnly. In a pattern of assert.matchOnly, any.objectWith({ ... }) is an object that can have other keys.',
  assertions:
    'Delete this call. A test with no assertion fails in ubq. If an assertion is in a callback, make the test wait for the callback: await a promise, then assert on the values that the callback got.',
  assertionsCount:
    'Delete this call. A test with no assertion fails in ubq, but ubq does not count the assertions of a test. This test expected more than one. If one of them is in a callback, the test can pass when the callback never runs. Make the test wait for the callback: await a promise, then assert on the values that the callback got. Or count the calls: make the callback a spy, and use assert.wasCalledTimes(s, n).',
  throwsText:
    'vitest and jest accept a string or an Error here. assert.throws needs an Error class, a RegExp, or a partial object. If this value is a string, make a RegExp from it. If it is an Error, use { message: error.message }.',
  workers:
    "ubq has no 'cloudflare:test'. 'ubqtest/workers' has executionContext, scheduledController, and migrate. For SELF.fetch(request), use exports.default.fetch(request), with exports from 'cloudflare:workers'. Write the test without the other names.",
  restore:
    'A spyOn spy goes back when its test ends. Remove this call, if the code after it does not need the real method: a second spyOn on a key replaces the first. To put the method back before the test ends: s.restore(), with the spy that spyOn gave, const s = spyOn(object, key). A spy of spy() has no restore.',
  restored:
    'The convert command removed a call here that put spies back. A spyOn spy goes back when its test ends, and a second spyOn on a key replaces the first. If the code after this place needs the real method, call s.restore() here for each spyOn spy: const s = spyOn(object, key). A spy of spy() has no restore.',
  end: 'ubq has no t.end. A test ends when its function ends. This call is in a callback: make the test function return a promise that the callback resolves.',
  plan: 'ubq has no t.plan. A test ends when its function ends. If an assertion of this test runs in a callback, make the test function return a promise, and resolve it after the last assertion: test(name, () => new Promise(end => { ... end() })). If not, delete this line.',
  notThrows:
    'ubq has no assertion for code that does not throw. Call the function, with await for a promise: a test fails if its code throws.',
  avaThrows:
    "The second argument is an Error class, a RegExp for the message, or a partial object: assert.throws(fn, { message: 'text', code: 'E' }). assert.throws and assert.rejects return the error: assert(error instanceof X).",
  avaContext:
    'ubq has no t.context. Keep the values in a variable of the file, and assign it in a beforeEach hook: let db: Db; beforeEach(() => { db = open() }).',
  macro: 'ubq has no macros. Give test() a function that calls the macro function, with assert of ubqtest in it.',
  testTimeout: 'Use the option of test(): test(name, { timeout: ms }, fn).',
  contextType:
    "ubq has no types of jest or vitest. The parameter of a test function has the type TestContext of 'ubqtest': { signal, skip(reason) }. It has no other key of the context of the old tool.",
  vitestContext:
    'The parameter of a test function of ubq is its context: { signal, skip(reason) }. It has no other key of the context of vitest. Use the functions of ubqtest in place of the other keys. If the code reads only signal and skip, delete this comment.',
  chai: "The command does not change the assertions of chai. Write each one with assert of 'ubqtest': expect(a).to.equal(b) is assert.equal(a, b), expect(a).to.deep.equal(b) is assert.deepEqual(a, b), expect(fn).to.throw(X) is assert.throws(fn, X). See ubq guide convert for the others. Then delete this import.",
  sinon:
    "The command does not change the calls of sinon. Write each one with spy, spyOn, and fakeClock of 'ubqtest': sinon.spy() is spy(), sinon.spy(object, 'key') is spyOn(object, 'key'), sinon.stub(object, 'key').returns(1) is spyOn(object, 'key', () => 1), sinon.useFakeTimers() is fakeClock(). See ubq guide convert for the assertions on a spy. Then delete this import.",
  mockType:
    "ubq has no types of jest or vitest. A spy has the type Spy<F> of 'ubqtest': import { type Spy } from 'ubqtest'. For an object of spies, give each key its type: { load: Spy<Service['load']> }. A function that returns the object gives the types with no annotation: const make = () => ({ load: spy(async () => user) }).",
  envFirst:
    'The imports of an ES module run before this line, also the imports below it. If a module reads this value while it loads, load that module after this line: const { name } = await import(path). If no module reads it while it loads, this line is correct.',
  duplicate:
    'A test above this one has the same name, in groups with the same names. ubq does not load a file with two tests of one name in a group. Give this test a different name, or delete it if it is a copy.',
  asyncGroup:
    'The function of describe must not be async in ubq. Await at the top level of the file, before describe().',
  eventually:
    "ubq has no expect. Read the value from the page, and wait for it: await assert.eventually(() => locator.getAttribute('class'), /active/). The options are { timeout: ms, interval: ms }. A check with a different option, or with not, has no certain form.",
  caught:
    'In ubq, a failed assertion fails the test also if a catch runs. To try assertions and get true or false: passes(() => check(value)). To test a value with no assertion: isMatch(value, pattern).',
  polled:
    "waitFor calls the function again after it throws. In ubq, a failed assertion fails the test also if other code catches its error: the first call with a failed assertion fails the test. Use await assert.eventually(() => value, pattern): it calls the function until its value matches the pattern, for 2000 ms at most. Or use no assertion in the function: if (!isMatch(value, pattern)) throw new Error('not yet').",
  accessor:
    'ubq has no spy on a getter or a setter. For a getter that gives one value: stub(object, key, value). It puts the old property back when the test ends. For other work: Object.defineProperty(object, key, { get: spy(() => value), configurable: true }), and put the old property back with cleanup(fn).',
  getter:
    'mockImport reads a getter of the mock object one time, when it loads the module. Use a plain key, and change its value in the test: stub(mock, key, value).',
  functionValue:
    'A function in the pattern of assert.match is a check: assert.match calls it with the value. toMatchObject compared the value with the function. Write any.deepEqual(fn) at that key.',
  playwrightType:
    "ubq has no types of Playwright Test. TestInfo has no equal: ubq has no test object. A type of the Playwright library, such as Page, Locator, or BrowserContext, comes from 'playwright-core'.",
  testInfo:
    'ubq has no test object. For a unique ID in place of testInfo.testId: crypto.randomUUID(). For testInfo.title, use the text of the name. For a file of the test: testdir(). Then remove the parameter.',
  fixture:
    "ubq has no fixtures. The page is: const page = await browser(), from 'ubqtest/browser'. The context is page.context(), the request is page.request, and baseURL is an export of 'ubqtest/browser'. For a fixture of the project, call a function in the test.",
  pageHook:
    "A hook of ubq gets no page. Make a function that opens the page, and call it in each test: const open = async () => { const page = await browser(); await page.goto('/'); return page }. The page closes when its test ends.",
  step: 'ubq has no steps. Put the code of the step in the test, with the name of the step in a comment. The command does that for a step that is a statement and has no return.',
  use: 'ubq has no test.use. browser(options) takes the options of a context, such as viewport and locale: const page = await browser({ locale: \'fr-FR\' }). The address of the pages is "browser": { "url": ... } in the ubq configuration.',
  configure:
    'ubq has no test.describe.configure. The tests of a file run one at a time, in their order. A time limit and a skip are options of describe(): describe(name, { timeout: ms }, fn). For retries: "retries" in "ubq" in package.json, for each test of the project.',
  skipIn:
    "This call skips the test while it runs. Use the option of test(): test(name, { skip: condition && 'the reason' }, fn).",
  failIn:
    "ubq cannot mark a test as one that must fail while it runs. Use the option of test(): test(name, { fails: condition && 'the reason' }, fn).",
  launch:
    "ubq starts the browser, and closes the page when the test ends: const page = await browser(), from 'ubqtest/browser'. Remove the launch, the new page, and the close.",
  subtests:
    'ubq has no test in a test. This is a describe() now. Move the assertions that are not in a subtest into a test(), and the setup into a beforeEach or beforeAll hook.',
  describeAwait: (code: string): string =>
    `The function of describe() must not be async: it runs when the file loads, and ubq does not wait for it. It awaits here: \`${code}\`. Do one of these: (1) await it at the top level of the file, before describe(); (2) put it in a beforeAll hook of the group, which can be async.`,
  helperTests:
    'ubq has no test in a test. This function gets the test object of tap, and makes tests with it: a test of ubq cannot make tests. Call this function at the top level of the file or in a describe(), not in a test, and remove its test parameter.',
  rootTest:
    'The assertions of this file were at the top level, in no test. They are in this test now: give it a name that says what it checks.',
  diagnostic:
    'tap showed the values of the last argument when the assertion failed. ubq has no place for them, so they are not in this call now. If a failure needs them, put them in the message.',
  planSkip:
    't.plan(0, reason) of tap skips the file. In ubq, give each test or describe of the file the option: { skip: condition && "the reason" }. Then remove this line, and the process.exit() after it: a test file must not end the process.',
  assertOption:
    'tap does not count this assertion as a failure: it has the option skip or todo. ubq has no such option for one assertion, so this assertion can fail now. For skip, use the skip option of the test, or skip(reason) of the test function. For todo, correct the code, or skip the test with the reason.',
  tapSetting:
    'ubq has no settings on a test object. The tests of a file run one at a time: for tests that must run at the same time (t.jobs), make them one test that awaits Promise.all. Remove this line.',
  tapType:
    'This type of tap is for a test object, and ubq has none. Remove the parameter of this type from each function, and its argument from each call. Then remove this import.',
  describeBody:
    'This code was in a test of tap, and ran after the tests before it. In describe(), it runs when the file loads, before each test of the file. If it changes the process or a value from outside (process.chdir, a property of process, a variable), move it into a beforeAll or beforeEach hook of the group.',
  before:
    'This file was the before script of tap, which ran it one time before all test files. This command did not change the file. Make it the pretest key of the ubq configuration, a command that runs one time before the tests: "pretest": "node <this file>". Or make it a module that each test file imports, with no tests or assertions in it. Each test file is its own process, and the files run at the same time: the module must be safe to run more than one time, also at the same time.',
  rootAssert:
    'This assertion is in no test. It runs when the file loads, and a failure is an error of the file, not of a test. If it is a check of the code under test, put it in a test().',
  message:
    'This call is not an assertion now, so it has no place for the message, and the message was not text. If it named the case, put the case in the name of a test: call test() in the loop, one test for each case.',
  failLoop:
    'assert.fail ends the test at the first wrong value. To see all of them, collect the wrong values in a list in the loop, and assert.deepEqual(wrong, []) after the loop.',
  passed:
    'ubq has no test object to pass to a function. Remove this argument, and the parameter of the function. The function imports assert from ubqtest.',
  skip: "Give the reason: { skip: 'the reason' }.",
  fails: "Give the reason: { fails: 'the reason' }.",
  context: 'ubq has no test object. Use the functions of ubqtest in place of the parameter of this test function.',
  done: 'ubq has no done callback. Make the test function async, and await a promise.',
  mock: "Use mockImport: const { f } = await mockImport(() => import('<the module under test>'), [[() => import('<the dependency>'), { fn: spy(impl) }]]). The mock gives only the exports to replace: each other export is the real one. For a mock that each test needs, call it one time at the top level of the file, with the mock object in a const: spyOn(mock, 'fn', impl) then changes it for one test. The paths are from this test file. The mock replaces the dependency in each project module of the new instance, not in a package of node_modules: if only a package imports the dependency, see \"A dependency of a dependency\" in ubq guide mock.",
  automock:
    'This call has no factory: the old tool makes each export of the module a spy that returns undefined. ubq has no automock. Write the mock object by hand, with { fn: spy() } for each export that the test reads.',
  spyMock:
    "With { spy: true }, the old tool makes each export of the module a spy that calls the real function. ubq has no automock. Write the mock object by hand, with { fn: spy(real.fn) } for each export that the test reads: const real = await import('<the dependency>').",
  spyImpl:
    'A spy gets its implementation as an argument: spy(impl), spyOn(object, key, impl). To change it later: s.impl = () => value. For a different result in each call: spy.results(a, b), or for an async function spy.results(Promise.resolve(a), Promise.reject(error)). A call after the last result throws. A call is spy.calls[i]: { args, result, error }. For one call only: s.next.push(() => value).',
  spyResults:
    'A call of a spy is s.calls[i]: { args, result, error }. s.mock.results[i].value is s.calls[i]?.result for a call that returned, and s.calls[i]?.error for a call that threw. The result of an async function is its promise: await it.',
  callOrder:
    'ubq gives a call of a spy no order number. To test the order of the calls of two spies, give each spy an implementation that adds a name to one list: spy(() => order.push("a")). Then assert on the list.',
  spyClear:
    'To forget the calls of a spy: s.calls.length = 0. A spy that a test makes has no calls from other tests: then delete this call. For each spy of the file: spy.clear().',
  spyReset:
    'To reset a spy, write 3 statements: s.calls.length = 0, s.impl = first, and s.next.length = 0. For "first", vitest 3 uses the function that the spy got when the code made it, vi.fn(first), and undefined for vi.fn(). jest always uses undefined. The convert command writes the statements for a spy that a const in a block around the call makes. For a spy that a test makes, delete this call: the spy is new in each test.',
  timers:
    'Use fakeClock: const clock = fakeClock(), then clock.tickSync(ms), or await clock.tick(ms), which also runs promise callbacks. The clock ends when its test ends.',
  each: 'Use a for loop around test(). Each name must be different: put the value or the index in the name. Use JSON.stringify for an object: %s of an object is [object Object].',
  eachGroup:
    'Use a for loop around describe(). Each name must be different: put the value or the index in the name. Use JSON.stringify for an object.',
  notThrow:
    'Call the function, then assert on its result. For a function with no result, assert on what it changed, or on the calls of a spy.',
  inline:
    'assert.snapshot takes no property matchers. Replace each part of the value that changes between runs with a fixed value, then: assert.snapshot(value), and ubq --update <file>.',
  path: "toHaveProperty('a.b') passes for one key with the name 'a.b', and for the key b of the object at the key a. Look at the value to see which one it has. For one key with a dot in its name: assert('a.b' in x). For a path of keys: assert('b' in x.a). Use assert(!(...)) for not.",
  only: 'ubq has no .only. Run one test with: ubq <file>:<line>.',
  denoTest: 'The command cannot read this call of Deno.test. Write test(name, fn), with test of ubqtest.',
  denoStep:
    'ubq has no test in a test, and no test object. Make this test a describe(), and each step a test() in it. Or make each step a block of this test, with its name in a comment.',
  arrayIncludes:
    'Use assert.contains(list, value) for each value. It compares with ===. For a value that is not a literal: assert(list.some(item => isDeepEqual(item, value))).',
  resolves: 'A test needs an assertion. Await the promise and assert on its value.',
  rejects:
    'assert.rejects gives the value that the promise rejects with: const error = await assert.rejects(promise). Then assert on it: assert.equal(error, expected). With a second argument, the value must also match it: an error class, a RegExp for the message, or a partial object.',
  require:
    "An ES module has no require. Use an import statement, await import('name'), or createRequire(import.meta.url) of node:module.",
  enum: 'Node runs TypeScript with the types removed, and it cannot run an enum. Make it an object: const Name = { A: 0, B: 1 } as const.',
  parameterProperty:
    'Node runs TypeScript with the types removed, and it cannot run a parameter property. Declare the field in the class, and assign it in the constructor.',
  tickCallback:
    'This call is in a callback that is not async. tick(), next(), runAll(), and runPending() of the clock return a promise, and a callback with await is async: the code that calls it then gets a promise. If you can, move this call and the code after it out of the callback, into the test, and return from the callback the values that this code needs. If the code must run in the callback, make the callback async only if the code under test awaits its callback.',
  testValue:
    "ubq has no test.skip and no test.only. For a function that skips a test: (name: string, fn: () => void) => test(name, { skip: 'the reason' }, fn).",
  failsValue:
    "ubq has no test.fails. For a function that runs a test that must fail: (name: string, fn: () => void) => test(name, { fails: 'the reason' }, fn). For a condition: test(name, { fails: condition && 'the reason' }, fn).",
} as const

/** The compiler of the `transform` key. Undefined if the project has no such key. Null before the first use. */
let compiler: Transformer | undefined | null = null
/** True if the compiler of the project makes CommonJS from the file. */
const commonjs = (file: string): boolean => {
  if (compiler === null)
    try {
      const key = config().transform
      compiler = key ? transformer(projectRoot(), key) : undefined
    } catch {
      // `ubq doctor` reports a configuration that is not correct.
      compiler = undefined
    }
  return compiler?.format(resolve(file)) === 'commonjs'
}

/** True if Node loads the file as an ES module for its name or for its package. */
const packageModule = (file: string): boolean => {
  if (/\.[cm][jt]s$/.test(file)) return /\.m[jt]s$/.test(file)
  for (let dir = dirname(resolve(file)); ; dir = dirname(dir)) {
    try {
      return (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { type?: string }).type === 'module'
    } catch {
      if (dir === dirname(dir)) return false
    }
  }
}

const zero = (call: string): string =>
  `A timer of 0 ms runs after 1 ms, as in Node: for a time of 0, make the clock with fakeClock({ runZeroSync: true }), which runs a setTimeout of 0 ms at the current time, as vitest and jest do. Or use ${call}, which runs each timer that waits, or a tick of 1.`
const TICK = `Use await clock.tick(ms), with the clock of fakeClock(). ${zero('await clock.runPending()')}`
const TICK_SYNC = `Use clock.tickSync(ms), with the clock of fakeClock(). It runs no promise callback: if a timer of the test starts in a promise callback, use await clock.tick(ms). ${zero('clock.runPendingSync()')}`
const NEXT =
  'Use await clock.next(), with the clock of fakeClock(). It runs each timer that is due at the time of the next one, and gives the count of timers that ran. For a count of steps, call it one time for each step.'
const NEXT_SYNC =
  'Use clock.nextSync(), with the clock of fakeClock(). It runs each timer that is due at the time of the next one, and gives the count of timers that ran. It runs no promise callback: if a timer of the test starts in a promise callback, use await clock.next(). For a count of steps, call it one time for each step.'
const RUN_ALL = 'Use await clock.runAll(), with the clock of fakeClock().'
const RUN_ALL_SYNC =
  'Use clock.runAllSync(), with the clock of fakeClock(). It runs no promise callback: if a timer of the test starts in a promise callback, use await clock.runAll().'
const RUN_PENDING = 'Use await clock.runPending(), with the clock of fakeClock().'
const RUN_PENDING_SYNC =
  'Use clock.runPendingSync(), with the clock of fakeClock(). It runs no promise callback: if a timer of the test starts in a promise callback, use await clock.runPending().'

/** The TODO text for a function that a file imports from the old test tool. */
const LEFT: Record<string, string> = {
  equal: 'Use isDeepEqual(a, b) of ubqtest.',
  onTestFailed:
    'Use onTestFailed(fn) of ubqtest. The function runs when the test ends, if the test has a failure. It gets no argument.',
  onTestFinished:
    'Use cleanup(fn). The function runs when the test ends, after the afterEach hooks. It gets no argument, and the time limit is that of the test.',
  expectTypeOf:
    'Use assert.type<Actual, Expected>(): the type check fails if the type Actual is not exactly Expected. For the type of a value: assert.type<typeof value, Expected>(). For the type of an expression that is not a name, put it in a const first: const value = make().',
  setDefaultTimeout:
    'ubq has no time limit for one file. Remove this call. Give the limit to a group or to a test: describe(name, { timeout: ms }, fn), test(name, { timeout: ms }, fn). For each test of the project: "timeout" in "ubq" in package.json.',
  setSystemTime:
    'Use clock.set(time), with the clock of fakeClock(). It sets the time of Date and runs no timer. Or give the time when you make the clock: fakeClock({ now: time }).',
}

/**
 * The property of the clock of fakeClock() for a timer function of
 * `vi` or `jest` that does the same work. A name that ends with `(`
 * is a property that is not a function: it replaces the call.
 */
const CLOCK: Record<string, string> = {
  advanceTimersByTime: 'clock.tickSync',
  advanceTimersByTimeAsync: 'clock.tick',
  advanceTimersToNextTimer: 'clock.nextSync',
  advanceTimersToNextTimerAsync: 'clock.next',
  runAllTimers: 'clock.runAllSync',
  runAllTimersAsync: 'clock.runAll',
  runOnlyPendingTimers: 'clock.runPendingSync',
  runOnlyPendingTimersAsync: 'clock.runPending',
  setSystemTime: 'clock.set',
  useRealTimers: 'clock.restore',
  getTimerCount: 'clock.timers(',
}
/**
 * True if the clock function takes the arguments as they are. The
 * clock takes no text for a date.
 */
const clockArgs = (method: string, args: Node[]): boolean => {
  const [arg] = args
  if (!arg || args.length > 1) return !arg && !/^(advanceTimersBy|setSystem)/.test(method)
  if (method === 'setSystemTime')
    return arg.type !== 'TemplateLiteral' && !(arg.type === 'Literal' && typeof arg.value === 'string')
  return method.startsWith('advanceTimersBy')
}

/** The TODO text for a function of `vi` or `jest`. */
const VI: Record<string, string> = {
  clearAllMocks: TODO.spyClear,
  resetAllMocks:
    'spy.clear() forgets the calls of each spy of the file. It does not change impl or next. vitest 3 also gives each spy the function that it got when the code made it, vi.fn(first), or undefined for vi.fn(). jest always gives undefined. The convert command writes s.impl = first for each spy that a const in a block around the call makes. For each other spy that a test changes, write s.impl = first, and s.next.length = 0 if a test adds to next.',
  useFakeTimers:
    'Use fakeClock: const clock = fakeClock(). It replaces the timers and Date until the test ends. Make it in the test that uses it, or in a beforeEach hook.',
  setSystemTime:
    'Use clock.set(time), with the clock of fakeClock(). It sets the time of Date and runs no timer. Or give the time when you make the clock: fakeClock({ now: time }).',
  advanceTimersByTime: TICK_SYNC,
  advanceTimersByTimeAsync: TICK,
  advanceTimersToNextTimer: NEXT_SYNC,
  advanceTimersToNextTimerAsync: NEXT,
  runAllTimers: RUN_ALL_SYNC,
  runAllTimersAsync: RUN_ALL,
  runOnlyPendingTimers: RUN_PENDING_SYNC,
  runOnlyPendingTimersAsync: RUN_PENDING,
  retryTimes: 'Delete this call. For retries: "retries" in "ubq" in package.json, for each test of the project.',
  useRealTimers:
    'Use clock.restore(), with the clock of fakeClock(). It ends the clock and drops each timer that waits. A test that ends with a timer that waits on its clock fails. If no clock runs at this place, delete this call: the clock of a test ends with the test, and the next test starts with the real timers.',
  stubGlobal: "Use stub(globalThis, 'name', value). It puts the old value back when the test ends.",
  stubEnv: "Use env({ NAME: 'value' }). It puts the variable back when the test ends.",
  unstubAllGlobals: 'Delete this call. stub() puts back each value when the test ends.',
  unstubAllEnvs: 'Delete this call. env() puts back each variable when the test ends.',
  waitFor:
    'Use await assert.eventually(() => value, pattern). It calls the function until its value matches the pattern, for 2000 ms at most.',
  waitUntil:
    'Use await assert.eventually(() => value, pattern). It calls the function until its value matches the pattern, for 2000 ms at most.',
  mocked:
    'vi.mocked(x) only changes the type of x. If x is a spy, use x. If x is an import that vi.mock replaced, make a spy, and give it to mockImport in place of the export.',
  hoisted:
    'ubq has no hoisting. Make these values at the top level of the file, before the code that uses them, or in the test.',
  resetModules:
    "Use mockImport(() => import('<the module>'), [], { fresh: true }) in the test. It gives a new instance of the module, and of each module of the project that it imports. A package is not new.",
  importActual:
    "A mock of mockImport gives only the exports to replace, and each other export is the real one: delete this call and its spread. For the real module in other code: await import('<the module>').",
}

/** The width of a line of a TODO comment, unless the indent is deep. */
const WIDTH = 75

/** The end of a TODO whose full text is in an earlier TODO of the file. */
const AS_ABOVE = 'The full text is at the first TODO of this file with this sentence.'

/** A `TODO(ubq)` comment, in lines of WIDTH characters at most. */
export const todoComment = (indent: string, message: string): string => {
  const width = Math.max(WIDTH, indent.length + 40)
  const lines: string[] = []
  let line = `${indent}// TODO(ubq):`
  for (const word of message.split(' ')) {
    if (line.length + 1 + word.length > width && line.length > indent.length + 3) {
      lines.push(line)
      line = `${indent}//`
    }
    line += ` ${word}`
  }
  return [...lines, line].join('\n') + '\n'
}

const SIMPLE = new Set([
  'Identifier',
  'MemberExpression',
  'CallExpression',
  'NewExpression',
  'Literal',
  'TemplateLiteral',
  'ThisExpression',
  'ArrayExpression',
  // `a?.b`: parentheses end the chain, and `(a?.b).length` throws.
  'ChainExpression',
])

const FUNCTION = new Set(['ArrowFunctionExpression', 'FunctionExpression'])
/** A node with names of its own: a name in it can hide a name of the file. */
const SCOPE = /^(Program|BlockStatement|CatchClause|For(In|Of)?Statement|.*Function.*)$/
/** The new name of a name of the file that hides a name of ubqtest. */
const RENAME: Record<string, string> = {
  test: 'testCase',
  spy: 'spyFn',
  assert: 'assertFn',
  describe: 'describeFn',
}
const LOOP = /^(For|ForIn|ForOf|While|DoWhile)Statement$/
/** The test tools that give their functions as globals. */
const GLOBAL_TOOLS = new Set<string | undefined>(['jest', 'mocha', 'vitest', 'bun:test'])
/** The names of those globals. */
const GLOBALS = [
  'it',
  'xit',
  'fit',
  'xtest',
  'xdescribe',
  'fdescribe',
  'expect',
  'jest',
  'vi',
  'fail',
  'pending',
  'before',
  'after',
  'beforeEach',
  'afterEach',
  'beforeAll',
  'afterAll',
  'context',
  'specify',
  'suite',
]

/**
 * Converts the text of one test file. Returns undefined if the file
 * uses no test tool that this command knows. Throws if the parser
 * cannot read the file.
 */
/**
 * True if a file that is an ES module reads `__dirname` or
 * `__filename`: Node gives an ES module no such names.
 */
export const moduleNames = (source: string, file: string, parse: Parse, children: Children): boolean => {
  const program = parse(source, file)
  if (commonjs(file) || !(program.body as Node[]).some(n => n.type === 'ImportDeclaration')) return false
  const reads = (node: Node, parent?: Node): boolean => {
    const name = node.type === 'Identifier' ? (node.name as string) : ''
    return (
      ((name === '__dirname' || name === '__filename') &&
        !new RegExp(`\\b(const|let|var|function)\\s+${name}\\b`).test(source) &&
        // { __dirname } has the name as its key and as its value.
        (parent?.type === 'Property' && parent.shorthand
          ? parent.key === node
          : !(
              (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed) ||
              (parent?.type === 'Property' && parent.key === node && !parent.computed)
            ))) ||
      children(node).some(child => reads(child, node))
    )
  }
  return reads(program)
}

/**
 * `(value => () => value)(make())` is what the command writes for
 * `mockReturnValue(make())`: the argument runs one time. This gives
 * `code` with a `const` above the statement in place of each such
 * call: `const value = make()`, then `() => value`. The call stays
 * where the `const` would run the argument at a different time: in
 * a function or a condition of the statement, or after a call of
 * the statement.
 */
const valueConsts = (code: string, file: string, parse: Parse, children: Children): string => {
  for (;;) {
    if (!/\b(value|error) => /.test(code)) return code
    let edit: { statement: Node; call: Node; inner: Node; name: string } | undefined
    const walk = (node: Node, path: Node[]): void => {
      if (edit) return
      const callee = node.type === 'CallExpression' ? (node.callee as Node) : undefined
      const arrow = callee
      const param = arrow?.type === 'ArrowFunctionExpression' ? (arrow.params as Node[]) : []
      const name = param.length === 1 && param[0]!.type === 'Identifier' ? String(param[0]!.name) : ''
      const at = path.findLastIndex(n => n.type === 'Program' || n.type === 'BlockStatement')
      const statement = path[at + 1] ?? node
      if (
        (name === 'value' || name === 'error') &&
        (arrow!.body as Node).type === 'ArrowFunctionExpression' &&
        (node.arguments as Node[]).length === 1 &&
        /^(ExpressionStatement|VariableDeclaration)$/.test(statement.type) &&
        !/\S/.test(code.slice(code.lastIndexOf('\n', statement.start) + 1, statement.start)) &&
        !path
          .slice(at + 1)
          .some(n => /Function|ConditionalExpression|LogicalExpression|AssignmentPattern/.test(n.type)) &&
        !runsBefore(statement, node.start)
      ) {
        edit = { statement, call: node, inner: arrow!.body as Node, name }
        return
      }
      for (const child of children(node)) walk(child, [...path, node])
    }
    /** True if a call of `node` ends before `end`. */
    const runsBefore = (node: Node, end: number): boolean =>
      node.start < end &&
      ((node.end <= end && /^(Call|New|Await|TaggedTemplate|Update|Assignment)Expression$/.test(node.type)) ||
        children(node).some(child => runsBefore(child, end)))
    walk(parse(code, file), [])
    if (!edit) return code
    const { statement, call, inner, name } = edit
    // The other calls of this form have the name only as a
    // parameter, and a TODO comment can have the word.
    const rest = (code.slice(0, call.start) + code.slice(call.end))
      .replace(/\((value|error) => (async )?\([^)]*\) => (\{ throw )?\1( \})?\)\(/g, '(')
      .replace(/\/\/.*$/gm, '')
    let own = name
    for (let n = 2; new RegExp(`(?<![\\w$.])${own}(?![\\w$])`).test(rest); n++) own = name + n
    const argument = (call.arguments as Node[])[0]!
    const indent = code.slice(code.lastIndexOf('\n', statement.start) + 1, statement.start)
    const end = code[statement.end - 1] === ';' ? ';' : ''
    code =
      code.slice(0, statement.start) +
      `const ${own} = ${code.slice(argument.start, argument.end)}${end}\n${indent}` +
      code.slice(statement.start, call.start) +
      code.slice(inner.start, inner.end).replace(new RegExp(`\\b${name}\\b(?= \\}$|$)`), own) +
      code.slice(call.end)
  }
}

export const convertSource = (
  source: string,
  file: string,
  parse: Parse,
  children: Children,
  /** D1 bindings: the file gets `await migrate(binding)` after its imports. */
  migrate: string[] = [],
  /** The starts of the statements and properties to remove: see restorePlan. */
  drop: Set<number> = new Set(),
  /** The tool of a file that imports no test tool, if the project or the command shows it. */
  globals?: GlobalsTool,
  /** The imports of the file whose value is a pattern after the conversion: see patternImports. */
  patterned: Set<string> = new Set(),
  helpers: Helpers = {},
  /** False if the module of a relative import imports no module of a list of mocks: see reachesMock. */
  reaches?: (specifier: string, mocks: string[]) => boolean,
  /** The test tool that the module of a relative import imports: see reachedTool. */
  wrapped?: (specifier: string, names: string[]) => string | undefined,
): Converted | undefined => {
  const program = parse(source, file)
  const text = (n: Node): string => source.slice(n.start, n.end)
  const edits: { start: number; end: number; text: string }[] = []
  const replace = (start: number, end: number, to: string): void => {
    if (source.slice(start, end) !== to) edits.push({ start, end, text: to })
  }
  /** Names to import from ubqtest. */
  const used = new Set<string>()
  const roles = new Map<string, Role>()
  /** The start of a statement, and the TODO texts for it. */
  const todos = new Map<number, Set<string>>()
  let changes = 0
  let toEqual = 0
  let matchers = 0
  let framework: string | undefined
  /** What the imports of the file from `@playwright/test` have, and true for an import of an other test tool. */
  let playwrightTool = false
  let playwrightOther = false
  let otherTool = false
  /** The browsers of the library that the file imports from `@playwright/test`. */
  const testLaunchers: string[] = []
  /** True if the tool is only what the text of the file suggests. */
  let guess = false
  let commonJs = false
  /** Statements of the old test tool to remove: imports and `require` calls. */
  const removed: Node[] = []

  // --- The names of the old test tool ---
  /** Names of the `test` function of tap. Its test function gets the test object. */
  const tapTests = new Set<string>()
  /** Each `t.end()` of a test that ends in a callback, and the name of the function that it becomes. */
  const endCalls = new Map<Node, string>()
  /** The functions of those tests. */
  const promised = new Set<Node>()
  /** The functions of tap tests with subtests: each is the function of a describe now. */
  const groupFunctions = new Set<Node>()
  const bind = (module: string, imported: string, local: string): void => {
    if (ASSERT_MODULES.has(module)) {
      roles.set(
        local,
        imported === 'default' || imported === '*' || imported === 'strict' ? 'assert' : `assert.${imported}`,
      )
      return
    }
    if (module === 'tap') {
      if (imported === 'test') tapTests.add(local)
      roles.set(
        local,
        imported === 'test' ? 'test' : imported === 'default' || imported === '*' || imported === 't' ? 'tap' : 'hook',
      )
      // The test object has the name `t` in almost all tap tests,
      // also in a helper function that gets it as an argument.
      roles.set('t', 'tap')
      return
    }
    if (module === 'ava' || module === 'tape') {
      // The other names of ava are types.
      if (imported === 'default' || imported === '*' || imported === 'test') {
        tapTests.add(local)
        roles.set(local, 'test')
      }
      roles.set('t', 'tap')
      return
    }
    if (DENO_STD.test(module)) {
      if (imported === 'assert') return void roles.set(local, 'assert')
      if (/^(assert[A-Z]\w*|unreachable|fail)$/.test(imported) && imported in ASSERT)
        return void roles.set(local, `assert.${imported}`)
      // equal() of the library gives true or false, as isDeepEqual
      // does. A type or a class of the library: AssertionError.
      if (imported === 'equal' || /^[A-Z]/.test(imported)) return void leftNames.set(local, imported)
    }
    // node:test, vitest, @jest/globals, bun:test
    if (imported === 'default' || imported === 'test' || imported === 'it') roles.set(local, 'test')
    else if (imported === 'describe' || imported === 'suite') roles.set(local, 'describe')
    else if (HOOKS.has(imported)) roles.set(local, 'hook')
    else if (imported === 'expect') roles.set(local, 'expect')
    else if (imported === 'vi' || imported === 'jest') roles.set(local, 'vi')
    else if (imported === 'mock') roles.set(local, 'mock')
    // bun:test has the function with no object.
    else if (imported === 'spyOn') roles.set(local, 'spyOn')
    // A function of the old tool that this command has no rule for.
    else if (/^[a-z]/.test(imported) && imported !== 'assert') leftNames.set(local, imported)
    else if (/^(vitest|@jest\/globals|bun:test)$/.test(module) && imported.startsWith('Mock'))
      toolTypes.set(local, imported)
    if (roles.has(local)) importedRoles.add(local)
  }
  /** The functions of the old test tool with no rule: the name in the file, then the name in the tool. */
  const leftNames = new Map<string, string>()
  /** Types of the old test tool that the file imports: `Mock`, `MockInstance`. */
  const toolTypes = new Map<string, string>()
  /** The `import type` statements of the old tool that stay, with a TODO. */
  const keptTypeImports: Node[] = []
  /** The names of those imports: the name in the file, then the name in the tool. */
  const keptTypes = new Map<string, string>()
  /** The count of the uses of each type of the old tool that are `Spy` now. */
  const spyTypes = new Map<string, number>()
  /** The names with a role that the file imports. Not a global of jest. */
  const importedRoles = new Set<string>()
  /** Names of `@playwright/test` that the file keeps, from `playwright-core`. */
  const libraryTypes: string[] = []
  const libraryValues: string[] = []
  /** True if a test of the file gets its page from `browser()`. */
  let usesBrowser = false
  const browserValues = new Set<'apiRequest' | 'baseURL' | 'browserName'>()
  /** The names of the browsers of the Playwright library in the file: `chromium`. */
  const launchers = new Set<string>()
  /** The imports of `cloudflare:test`, and what becomes of their names. */
  const workersImports: Node[] = []
  /** `env`: the runtime has it in `cloudflare:workers`. */
  const workersKept: string[] = []
  /** Names that `ubqtest/workers` has no function for. */
  const workersLeft: string[] = []
  /** Names to import from `ubqtest/workers`. */
  const workersUsed = new Set<string>()
  /**
   * `SELF.fetch(request)` of `cloudflare:test` is
   * `exports.default.fetch(request)` of `cloudflare:workers`
   *. Changes each `SELF.` in the file, and returns their
   * count. Undefined, with no change, if the file uses the name in
   * a different way, or has the name `exports`.
   */
  const selfCalls = (local: string): number | undefined => {
    if (/\bexports\b/.test(source)) return undefined
    const members: Node[] = []
    let others = 0
    const visit = (node: Node, parent?: Node): void => {
      if (node.type === 'ImportDeclaration') return
      if (node.type === 'Identifier' && node.name === local) {
        if (parent?.type === 'MemberExpression' && parent.object === node && !parent.computed) members.push(node)
        else others++
      }
      for (const child of children(node)) visit(child, node)
    }
    visit(program)
    if (others) return undefined
    for (const node of members) replace(node.start, node.end, 'exports.default')
    changes += members.length
    return members.length
  }
  const known = (module: string): boolean => module in FRAMEWORKS || ASSERT_MODULES.has(module) || DENO_STD.test(module)
  /** True for an import of only values with the name of a test function. */
  const wraps = (node: Node): boolean =>
    node.importKind !== 'type' &&
    (node.specifiers as Node[]).length > 0 &&
    (node.specifiers as Node[]).every(
      s =>
        s.type === 'ImportSpecifier' && s.importKind !== 'type' && WRAPPED.has((s.imported as { name: string }).name),
    )
  /** `import * as name` of a module that is not a test tool: the name, then the module. */
  const namespaces = new Map<string, string>()
  /** The other imported names of such modules. */
  const imported = new Map<string, string>()
  /** The name that such a module has for an imported name of this file. */
  const importedAs = new Map<string, string>()
  /** The type imports of tap, tape, and ava that stay, with a TODO. */
  const typeImports: Node[] = []
  /** The names of the mock objects of `mockImport`: a namespace, or the object of a vi.mock factory. */
  const mockObjects = new Set<string>()
  /** The names that are a spy of the mock object of a vi.mock factory. */
  const mockSpies = new Set<string>()
  /** A vi.mock call that becomes a mock object: the properties of the object. */
  const mockCalls = new Map<Node, Node[]>()
  /** The `vi.importActual` calls in a mock object that became the name of the real module. */
  const actualCalls = new Set<Node>()
  /** The types of `as Mock<F>` casts that the command removed. */
  const removedCasts = new Set<Node>()
  /** The places in a type where the name of a mock object is the real module. */
  const realTypes = new Set<Node>()
  /** A `vi.hoisted(fn)` call that becomes a call of `fn` in its place. */
  const hoistedCalls = new Set<Node>()
  /** True for a spy of a mock object: a name, or a key of the object. */
  const mockSpy = (node: Node): boolean =>
    node.type === 'Identifier'
      ? mockSpies.has(nameOf(node)!)
      : node.type === 'MemberExpression' && !node.computed && mockObjects.has(nameOf(node.object as Node)!)
  /** The modules that the file replaces with `vi.mock` or `jest.mock`. */
  const mocked = new Set([...source.matchAll(/\b(?:vi|jest)\.(?:mock|doMock)\(\s*(['"])([^'"\n]+)\1/g)].map(m => m[2]!))
  let other: string | undefined
  /** The imports of chai and sinon, with the module of each. */
  const byHand = new Map<Node, 'chai' | 'sinon'>()
  for (const node of program.body as Node[]) {
    if (node.type === 'ImportDeclaration') {
      const named = (node.source as { value: string }).value
      // A local module that gives names of a test tool, such as
      // `export const test = base.extend(...)` of `@playwright/test`:
      // its names are those of the tool.
      const module =
        (named.startsWith('.') &&
          wraps(node) &&
          wrapped?.(
            named,
            (node.specifiers as Node[]).map(s => (s.imported as { name: string }).name),
          )) ||
        named
      if (module === 'cloudflare:test') {
        const specifiers = node.specifiers as Node[]
        // `import * as cf from 'cloudflare:test'`: the names are not
        // known here. The import stays, with a TODO.
        if (specifiers.some(s => s.type !== 'ImportSpecifier')) {
          todos.set(node.start, new Set([TODO.workers]))
          continue
        }
        workersImports.push(node)
        let uses: number | undefined
        for (const s of specifiers) {
          const name = (s.imported as { name: string }).name
          const local = (s.local as { name: string }).name
          if (name === 'env') workersKept.push(name === local ? name : `${name} as ${local}`)
          else if (name === 'SELF' && (uses = selfCalls(local)) !== undefined) {
            if (uses) workersKept.push('exports')
          } else if (name in WORKERS) roles.set(local, `cf.${name}`)
          else workersLeft.push(text(s))
        }
        continue
      }
      if (module in NOT_CONVERTED) other = NOT_CONVERTED[module]
      if (module === 'chai' || module === 'sinon') byHand.set(node, module)
      // `import Mocha from 'mocha'` is the class that runs tests,
      // not the functions of a test file.
      const runner = module === 'mocha' && (node.specifiers as Node[]).some(s => s.type !== 'ImportSpecifier')
      if (runner) other = 'mocha'
      // An import of mocha that gives no function is for a file
      // that uses the globals. `import 'mocha'` goes away. An import
      // of types stays.
      else if (module === 'mocha' && (node.importKind === 'type' || !(node.specifiers as Node[]).length)) {
        globals = 'mocha'
        if (node.importKind !== 'type') removed.push(node)
        continue
      }
      if (PLAYWRIGHT_LIBRARY.has(module))
        for (const s of node.specifiers as Node[])
          if (/^(chromium|firefox|webkit)$/.test(String((s.imported as { name?: string } | undefined)?.name)))
            launchers.add((s.local as { name: string }).name)
      if (!known(module) || runner) {
        for (const s of node.specifiers as Node[]) {
          const local = (s.local as { name: string }).name
          ;(s.type === 'ImportNamespaceSpecifier' ? namespaces : imported).set(local, module)
          importedAs.set(local, (s.imported as { name?: string } | undefined)?.name ?? 'default')
        }
        continue
      }
      if (FRAMEWORKS[module]) framework = FRAMEWORKS[module]
      else if (DENO_STD.test(module)) framework ??= 'deno'
      if (module !== '@playwright/test') otherTool = true
      else if (node.importKind !== 'type')
        for (const s of node.specifiers as Node[]) {
          const name = (s.imported as { name?: string } | undefined)?.name
          if (name === 'test' || name === 'expect') playwrightTool = true
          else if (s.importKind !== 'type' && !LIBRARY_VALUES.has(String(name))) playwrightOther = true
        }
      // `import type { Test } from 'tap'`, for the parameter of a
      // helper: the import stays, with a TODO, while a name of it
      // is in the file.
      if (
        node.importKind === 'type' &&
        !(
          module === '@playwright/test' &&
          (node.specifiers as Node[]).every(one => LIBRARY_TYPES.has(String((one.imported as { name?: string }).name)))
        ) &&
        (node.specifiers as Node[]).some(
          one => source.split(new RegExp(`\\b${(one.local as { name: string }).name}\\b`)).length > 2,
        )
      ) {
        if (module === '@playwright/test') {
          // The types of the library come from `playwright-core`.
          // A type of the test tool stays.
          const specifiers = node.specifiers as Node[]
          const tool = specifiers.filter(one => !LIBRARY_TYPES.has(String((one.imported as { name?: string }).name)))
          todos.set(node.start, new Set([TODO.playwrightType]))
          if (tool.length < specifiers.length) {
            const [start, end] = [specifiers[0]!.start, specifiers.at(-1)!.end]
            const library = specifiers.filter(one => !tool.includes(one)).map(text)
            replace(start, end, tool.map(text).join(', '))
            edits.push({
              start: node.end,
              end: node.end,
              text: `\n${source.slice(node.start, start)}${library.join(', ')}${source.slice(end, node.end).replace('@playwright/test', 'playwright-core')}`,
            })
          }
          continue
        }
        const context = (node.specifiers as Node[]).some(
          one => (one.imported as { name?: string }).name === 'TestContext',
        )
        todos.set(
          node.start,
          new Set([/^(tap|ava|tape)$/.test(module) ? TODO.tapType : context ? TODO.contextType : TODO.mockType]),
        )
        if (/^(tap|ava|tape)$/.test(module)) typeImports.push(node)
        else {
          keptTypeImports.push(node)
          for (const one of node.specifiers as Node[])
            keptTypes.set((one.local as { name: string }).name, String((one.imported as { name?: string }).name))
        }
        continue
      }
      removed.push(node)
      if (module === '@playwright/test')
        // The other names are in the library: `Page`, `devices`.
        for (const s of node.specifiers as Node[]) {
          const name = (s.imported as { name?: string } | undefined)?.name
          const type = node.importKind === 'type' || s.importKind === 'type'
          if (type && !LIBRARY_TYPES.has(String(name))) {
            // A type of the test tool stays while the file uses it.
            if (source.split(new RegExp(`\\b${(s.local as { name: string }).name}\\b`)).length > 2)
              todos.set(node.start, new Set([TODO.playwrightType]))
          } else if (name && name !== 'test' && name !== 'expect')
            (type ? libraryTypes : libraryValues).push(text(s).replace(/^type\s+/, ''))
        }
      for (const s of node.specifiers as Node[]) {
        const local = (s.local as { name: string }).name
        const imported =
          s.type === 'ImportDefaultSpecifier'
            ? 'default'
            : s.type === 'ImportNamespaceSpecifier'
              ? '*'
              : ((s.imported as { name?: string; value?: string }).name ?? (s.imported as { value: string }).value)
        // A value of the library: the import from `playwright-core` has it.
        if (module === '@playwright/test' && LIBRARY_VALUES.has(imported)) {
          if (/^(chromium|firefox|webkit)$/.test(imported)) testLaunchers.push(local)
          continue
        }
        bind(module, imported, local)
      }
    } else if (node.type === 'VariableDeclaration') {
      // const t = require('tap'), const { test } = require('node:test')
      const decls = node.declarations as Node[]
      const init = decls[0]?.init as Node | undefined
      // ava: const test = anyTest as TestFn<Context>
      const cast = init?.type === 'TSAsExpression' ? (init.expression as { name?: string }).name : undefined
      const alias = (decls[0]?.id as { name?: string } | undefined)?.name
      if (decls.length === 1 && cast && alias && tapTests.has(cast)) {
        tapTests.add(alias)
        roles.set(alias, 'test')
        removed.push(node)
        continue
      }
      const callee = init?.callee as { name?: string } | undefined
      const arg = (init?.arguments as Node[] | undefined)?.[0] as { value?: unknown } | undefined
      if (decls.length !== 1 || init?.type !== 'CallExpression' || callee?.name !== 'require') continue
      const module = String(arg?.value)
      if (module in NOT_CONVERTED) other = NOT_CONVERTED[module]
      if (module === 'chai' || module === 'sinon') byHand.set(node, module)
      // `const Mocha = require('mocha')` is the class that runs tests.
      if (module === 'mocha' && (decls[0]!.id as Node).type !== 'ObjectPattern') {
        other = 'mocha'
        continue
      }
      if (!known(module)) continue
      if (FRAMEWORKS[module]) framework = FRAMEWORKS[module]
      commonJs = true
      removed.push(node)
      const id = decls[0]!.id as Node
      if (id.type === 'Identifier') bind(module, 'default', (id as unknown as { name: string }).name)
      else if (id.type === 'ObjectPattern')
        for (const prop of id.properties as Node[]) {
          const key = (prop.key as { name?: string } | undefined)?.name
          const value = (prop.value as { name?: string } | undefined)?.name
          if (key && value) bind(module, key, value)
        }
    }
  }
  // --- Helpers that get the test object ---
  /** The named functions of the file. Null for a name that two functions have. */
  const functions = new Map<string, Node | null>()
  /** The start of the statement of each of them. */
  const functionStart = new Map<Node, number>()
  ;(function find(node: Node, parent: Node | undefined, statement: Node): void {
    if (!parent || parent.type === 'Program' || parent.type === 'BlockStatement') statement = node
    const named =
      node.type === 'FunctionDeclaration'
        ? node
        : parent?.type === 'VariableDeclarator' && parent.init === node && FUNCTION.has(node.type)
          ? parent
          : undefined
    const name = (named?.id as { name?: string } | undefined)?.name
    if (name) {
      functions.set(name, functions.has(name) ? null : node)
      functionStart.set(node, statement.start)
    }
    for (const child of children(node)) find(child, node, statement)
  })(program, undefined, program)
  /**
   * A function that gets the test object, and the index of that
   * parameter: the parameter has a type of the old tool, or a test
   * file of the run passes the object.
   */
  const helperFns = new Map<Node, number>()
  const typeNames = new Set(
    typeImports.flatMap(node => (node.specifiers as Node[]).map(s => (s.local as { name: string }).name)),
  )
  for (const [name, fn] of functions)
    (fn?.params as Node[] | undefined)?.forEach((param, i) => {
      const type = ((param.typeAnnotation as Node | undefined)?.typeAnnotation as Node | undefined)?.typeName
      const role = roles.get((param as unknown as { name: string }).name)
      if (
        param.type === 'Identifier' &&
        // Not a name that the old tool has for a different thing.
        (!role || role === 'tap') &&
        (typeNames.has((type as { name?: string } | undefined)?.name ?? '') || helpers.given?.get(name) === i)
      ) {
        helperFns.set(fn!, i)
        roles.set((param as unknown as { name: string }).name, 'tap')
        framework ??= 'tap'
      }
    })

  // A file that imports some names of jest, vitest, or bun:test
  // can use the other names as globals.
  if (framework && framework !== 'mocha' && GLOBAL_TOOLS.has(framework)) {
    /** True if a function of the file has a parameter with the name. */
    const parameter = (node: Node, name: string): boolean =>
      ((FUNCTION.has(node.type) || node.type === 'FunctionDeclaration') &&
        (node.params as Node[]).some(p => p.type === 'Identifier' && p.name === name)) ||
      children(node).some(child => parameter(child, name))
    const free = (name: string): boolean =>
      !roles.has(name) &&
      !imported.has(name) &&
      !namespaces.has(name) &&
      new RegExp(`(?<![\\w$.])${name}\\s*[.(]`).test(source) &&
      !new RegExp(`\\b(const|let|var|function|class)\\s+${name}\\b`).test(source) &&
      !parameter(program, name)
    const globalRoles: [string, Role][] = [
      ['test', 'test'],
      ['it', 'test'],
      ['describe', 'describe'],
      ['expect', 'expect'],
      [framework === 'jest' ? 'jest' : 'vi', 'vi'],
      ...['beforeEach', 'afterEach', 'beforeAll', 'afterAll'].map((hook): [string, Role] => [hook, 'hook']),
    ]
    for (const [name, role] of globalRoles) if (free(name)) roles.set(name, role)
  }
  // A file with no test in it, and with a name that the library
  // of Playwright does not have: a config, with `defineConfig`.
  if (playwrightOther && !playwrightTool && !otherTool) return undefined
  // `chromium.launch()` in a test: `browser()` starts the browser.
  if (playwrightTool || otherTool) for (const name of testLaunchers) launchers.add(name)
  // Deno.test is a global of Deno.
  if (!framework && /(?<![\w$.])Deno\.test\b/.test(source) && !/\b(const|let|var|function)\s+Deno\b/.test(source))
    framework = 'deno'
  if (!framework) {
    // jest and mocha give their functions as globals. mocha has no
    // assertions of its own: a file can use node:assert with it.
    const expects = /\bexpect\s*\(/.test(source)
    // A file with chai or sinon is a file of mocha only if the
    // project or the command shows mocha.
    if (
      other ||
      !/(?<![\w$.])(describe|it|test)\s*\(/.test(source) ||
      (byHand.size ? globals !== 'mocha' : !expects && !removed.length)
    )
      return undefined
    framework = globals ?? (expects ? 'jest' : 'mocha')
    // A file with `require` and no import is CommonJS, and stays
    // so: it gets ubqtest with `require`. Not in a package that is
    // "type": "module": there Node loads it as an ES module.
    commonJs ||=
      /\brequire\s*\(/.test(source) &&
      !(program.body as Node[]).some(n => /^(Import|Export)/.test(n.type)) &&
      !packageModule(file)
    guess = !globals
    for (const name of ['test', 'it']) roles.set(name, 'test')
    roles.set('describe', 'describe')
    // With chai or sinon, `expect` is that of chai.
    if (!byHand.size) roles.set('expect', 'expect')
    roles.set('jest', 'vi')
    for (const hook of HOOKS) roles.set(hook, 'hook')
  }
  // The imports of chai and sinon stay in a file of mocha, each
  // with a TODO.
  if (framework === 'mocha') for (const [node, module] of byHand) todos.set(node.start, new Set([TODO[module]]))

  // `helper((run, test) => { test.each(rows)(...) })`: a parameter
  // with the name test, in a file that imports no test function, is
  // the test function that a helper gives. The file has no import
  // for it.
  const givenTest =
    roles.size > 0 &&
    !roles.has('test') &&
    !roles.has('it') &&
    (function given(node: Node): boolean {
      return (
        ((FUNCTION.has(node.type) || node.type === 'FunctionDeclaration') &&
          (node.params as Node[]).some(p => p.type === 'Identifier' && p.name === 'test')) ||
        children(node).some(given)
      )
    })(program)
  if (givenTest) roles.set('test', 'test')

  // --- Helpers ---
  const lineStart = (at: number): number => source.lastIndexOf('\n', at - 1) + 1
  const indentAt = (at: number): string => /^[ \t]*/.exec(source.slice(lineStart(at), at))![0]
  /**
   * Text that moved to a different column: each line that starts
   * from `start` to `end` moves by `by` spaces.
   */
  const shifts: { start: number; end: number; by: number }[] = []
  /** The calls that became `assert.snapshot`. */
  const snapshots: SnapshotCall[] = []
  /** The statement that has a node in it, from the path to the node. */
  const statementOf = (path: Node[]): Node => {
    for (let i = path.length - 1; i > 0; i--) {
      const parent = path[i - 1]!
      if (parent.type === 'Program' || parent.type === 'BlockStatement' || parent.type === 'SwitchCase') return path[i]!
    }
    // ubq: not measured: a statement is always inside the Program
    return path.at(-1)!
  }
  const todo = (path: Node[], message: string): void => {
    const at = statementOf(path).start
    todos.set(at, (todos.get(at) ?? new Set()).add(message))
  }
  const roleOf = (node: Node | undefined): Role | undefined =>
    node?.type === 'Identifier' && !hidden.has(node) ? roles.get((node as unknown as { name: string }).name) : undefined
  /** True for a word that cannot be the name of a variable. */
  const reservedWord = (name: string): boolean => {
    try {
      new Function(`var ${name}`)
      return false
    } catch {
      return true
    }
  }
  const nameOf = (node: Node | undefined): string | undefined =>
    node?.type === 'Identifier' ? (node as unknown as { name: string }).name : undefined
  /** The names that a pattern declares. */
  const declared = (pattern: Node | null | undefined): string[] =>
    !pattern
      ? []
      : pattern.type === 'Identifier'
        ? [nameOf(pattern)!]
        : pattern.type === 'ObjectPattern'
          ? (pattern.properties as Node[]).flatMap(p => declared((p.value ?? p.argument) as Node))
          : pattern.type === 'ArrayPattern'
            ? (pattern.elements as (Node | null)[]).flatMap(declared)
            : // `a = 1`, `...rest`
              declared((pattern.left ?? pattern.argument) as Node | undefined)
  /**
   * The places of a name of the old tool that a declaration in a
   * function or a block hides: `const expect = ...` in a test. The
   * name is not that of the old tool there.
   */
  const hidden = new Set<Node>()
  /** The test object as an argument of a call: `helper(t, value)`. */
  const passes: { arg: Node; call: Node; path: Node[] }[] = []
  {
    const local = new Map<Node, Set<string>>()
    const collect = (node: Node, scope: Node): void => {
      if (scope !== program && /^(VariableDeclarator|FunctionDeclaration|ClassDeclaration)$/.test(node.type))
        for (const name of declared(node.id as Node | null))
          if (roles.has(name)) local.set(scope, (local.get(scope) ?? new Set()).add(name))
      const inner = SCOPE.test(node.type) ? node : scope
      for (const child of children(node)) collect(child, inner)
    }
    collect(program, program)
    const mark = (node: Node, names: Set<string>): void => {
      const own = local.get(node)
      if (own) names = new Set([...names, ...own])
      if (names.has(nameOf(node)!)) hidden.add(node)
      for (const child of children(node)) mark(child, names)
    }
    if (local.size) mark(program, new Set())
  }
  /** A path of names, also with `?.` and `!`: code that can run two times. */
  const purePath = (node: Node): boolean =>
    node.type === 'ChainExpression' || node.type === 'TSNonNullExpression'
      ? purePath(node.expression as Node)
      : node.type === 'MemberExpression'
        ? !node.computed && purePath(node.object as Node)
        : node.type === 'Identifier' || node.type === 'ThisExpression'
  /** A name, or a path of names such as `a.b.c`. */
  const plainPath = (node: Node): boolean =>
    node.type === 'Identifier' ||
    node.type === 'ThisExpression' ||
    (node.type === 'MemberExpression' && !node.computed && plainPath(node.object as Node))

  /**
   * Changes a call to the text of a rule. The arguments that the
   * rule names keep their text. Returns those arguments: the walk
   * goes on in them. A message becomes the last argument of the
   * new call.
   */
  const rewrite = (node: Node, rule: string, args: Node[], message?: Node): Node[] => {
    if (rule.includes('assert.snapshot(')) {
      const inline = nameOf((node.callee as Node).property as Node) === 'toMatchInlineSnapshot'
      const text = inline ? staticText((node.arguments as Node[])[0]) : undefined
      snapshots.push({ start: node.start, inline, text: text === undefined ? undefined : inlineText(text) })
    }
    // A name for the parameter of a callback that the arguments do not use.
    // In TypeScript it has a type: the list can have the type any.
    if (rule.includes('ITEM'))
      rule = rule
        .replace('ITEM =>', /\.[cm]?tsx?$/.test(file) ? '(ITEM: unknown) =>' : 'ITEM =>')
        .replaceAll(
          'ITEM',
          ['item', 'element', 'entry', 'one'].find(name => !args.some(arg => mentions(arg, name))) ?? '_item',
        )
    const pieces: string[] = ['']
    const parts: Node[] = []
    let last = 0
    for (const m of rule.matchAll(/<\$(\d)>|\$(\d)/g)) {
      const part = args[+(m[1] ?? m[2])!]!
      const wrap = m[1] !== undefined && !SIMPLE.has(part.type)
      pieces[pieces.length - 1] += rule.slice(last, m.index) + (wrap ? '(' : '')
      pieces.push(wrap ? ')' : '')
      parts.push(part)
      last = m.index + m[0].length
    }
    pieces[pieces.length - 1] += rule.slice(last)
    changes++
    const NAMES = /\b(assert|cleanup|testdir|spy|spyOn|mockImport|isDeepEqual|isMatchOnly|isMatch)\b/g
    // ubq: not measured: each rule names a function of ubqtest
    for (const name of rule.match(NAMES) ?? []) used.add(name)
    if (!parts.length) {
      replace(node.start, node.end, pieces[0]!)
      return []
    }
    // `expect(\n  a,\n).toBe(b)` and `expect(a).toBe(\n  b,\n)` put
    // each argument on its own line.
    const indent = parts
      .map((part, i) => /\n([ \t]*)$/.exec(source.slice(i ? parts[i - 1]!.end : node.start, part.start))?.[1])
      .find(found => found !== undefined)
    const lines =
      indent !== undefined &&
      pieces[0]!.endsWith('(') &&
      pieces.at(-1) === ')' &&
      pieces.slice(1, -1).every(piece => piece === ', ')
    if (lines) {
      pieces[0] += `\n${indent}`
      for (let i = 0; i < parts.length; i++) {
        if (i) pieces[i] = `,\n${indent}`
        const by = indent.length - indentAt(parts[i]!.start).length
        if (by) shifts.push({ start: parts[i]!.start, end: parts[i]!.end, by })
      }
      pieces[parts.length] = `,\n${indentAt(node.start)})`
    }
    // A comment between the arguments stays, next to its argument.
    // The text of a string is not a comment.
    const strings: Node[] = []
    const find = (n: Node): void => {
      if (parts.includes(n)) return
      if (/^(Literal|TemplateLiteral|JSXText)$/.test(n.type)) strings.push(n)
      else children(n).forEach(find)
    }
    find(node)
    const block = (c: string): string => (c.startsWith('//') ? `/* ${c.slice(2).trim().replaceAll('*/', '* /')} */` : c)
    for (let i = 0; i <= parts.length; i++) {
      const start = i ? parts[i - 1]!.end : node.start
      let gap = source.slice(start, i < parts.length ? parts[i]!.start : node.end)
      if (!gap.includes('/')) continue
      for (const s of strings)
        if (s.start >= start && s.end <= start + gap.length)
          gap = gap.slice(0, s.start - start) + ' '.repeat(s.end - s.start) + gap.slice(s.end - start)
      // After the argument before it, on its line. Or before the
      // next argument.
      const after: string[] = []
      const before: string[] = []
      for (const m of gap.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g)) {
        const head = gap.slice(0, m.index)
        const comment = m[0].trimEnd()
        if (i && !head.includes('\n') && (comment.startsWith('//') || !head.trim() || i === parts.length))
          after.push(comment)
        else before.push(comment)
      }
      const piece = pieces[i]!
      if (lines) {
        const cut = piece.lastIndexOf('\n')
        let head = piece.slice(0, cut)
        for (const c of after) head = c.startsWith('//') ? `${head} ${c}` : ` ${c}${head}`
        for (const c of before) head += `\n${indent}${c}`
        pieces[i] = head + piece.slice(cut)
      } else if (i === parts.length) pieces[i] = [...after, ...before].map(c => ` ${block(c)}`).join('') + piece
      else pieces[i] = after.map(c => ` ${block(c)}`).join('') + piece + before.map(c => `${block(c)} `).join('')
    }
    // The message goes before the last `)`: on its own line if each
    // argument has one.
    if (message) {
      const end = pieces.at(-1)!
      const cut = lines ? end.lastIndexOf('\n') : end.length - 1
      pieces[pieces.length - 1] =
        end.slice(0, cut) + (lines ? `\n${indent}${text(message)},` : `, ${text(message)}`) + end.slice(cut)
    }
    replace(node.start, parts[0]!.start, pieces[0]!)
    for (let i = 1; i < parts.length; i++) replace(parts[i - 1]!.end, parts[i]!.start, pieces[i]!)
    replace(parts.at(-1)!.end, node.end, pieces.at(-1)!)
    return parts
  }
  /**
   * Makes the arguments of a call a list: `open` in place of the
   * code from `from` to the first of `args`, and `close` after
   * the last one. A comment before the first argument or after
   * the last one stays. `after` is the end of the code before
   * the `(` or the `,` that the arguments come after.
   */
  const listArgs = (node: Node, from: number, after: number, args: Node[], open: string, close: string): void => {
    const first = args[0]?.start ?? node.end - 1
    const last = args.at(-1)?.end ?? first
    const rest = source.slice(after, first).replace(/^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*[(,][ \t]*/, '')
    replace(from, rest.includes('/') ? first - rest.length : first, open)
    replace(source.slice(last, node.end).includes('/') ? node.end - 1 : last, node.end, close)
  }
  const pick = (rule: Rule, argc: number): string | undefined =>
    typeof rule === 'string'
      ? argc >= (rule.match(/\$\d/g)?.length ?? 0) // ubq: not measured: each rule of string form has a $ place
        ? rule
        : undefined
      : (rule[argc] ??
        rule[
          Math.max(
            ...Object.keys(rule)
              .map(Number)
              .filter(n => n <= argc),
          )
        ])

  /** Makes the function of a node async. */
  const madeAsync = new Set<Node>()
  const asyncFunction = (path: Node[]): void => {
    for (let i = path.length - 2; i >= 0; i--) {
      const fn = path[i]!
      if (!FUNCTION.has(fn.type) && fn.type !== 'FunctionDeclaration') continue
      if (!fn.async && !madeAsync.has(fn)) edits.push({ start: fn.start, end: fn.start, text: 'async ' })
      madeAsync.add(fn)
      return
    }
  }
  /** Puts `await` before a call that returns a promise, and makes the function async. */
  const awaited = (node: Node, path: Node[]): void => {
    const parent = path.at(-2)
    if (parent?.type === 'AwaitExpression' || parent?.type === 'ReturnStatement') return
    if (parent?.type === 'ArrowFunctionExpression' && parent.body === node) return
    // Other code of the test gets the promise, and awaits it later.
    if (
      /^(VariableDeclarator|AssignmentExpression|ArrayExpression|CallExpression|Property)$/.test(String(parent?.type))
    )
      return
    edits.push({ start: node.start, end: node.start, text: 'await ' })
    asyncFunction(path)
  }
  /** jest: toThrow('text') is true if the message has the text in it. ubq has a RegExp for that. */
  const messageRegExp = (arg: Node | undefined): void => {
    if (arg?.type === 'TemplateLiteral') {
      // Text with values in it: the message has that text. A RegExp
      // cannot have the values.
      const v = /\.[cm]?tsx?$/.test(file) ? '(v: unknown)' : 'v'
      replace(arg.start, arg.start, `{ message: ${v} => String(v).includes(`)
      replace(arg.end, arg.end, ') }')
      return
    }
    if (arg?.type !== 'Literal' || typeof arg.value !== 'string') return
    replace(arg.start, arg.end, `/${arg.value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/\n/g, '\\n')}/`)
  }

  /**
   * The expected error of `toThrow`. A string becomes a RegExp. An
   * Error instance becomes a pattern for its message: jest and
   * vitest compare only the message of an instance.
   */
  const expectedError = (arg: Node | undefined, path: Node[]): void => {
    messageRegExp(arg)
    if (arg?.type === 'NewExpression') {
      const [message, more] = arg.arguments as Node[]
      const plain =
        message && !more && (message.type === 'TemplateLiteral' || typeof message.value === 'string')
          ? text(message)
          : `${text(arg)}.message`
      replace(arg.start, arg.end, `{ message: ${plain} }`)
    } else if (arg?.type === 'Identifier' && /^[A-Z][A-Z0-9]*_[A-Z0-9_]*$/.test(nameOf(arg)!)) {
      // A name such as NOT_FOUND is a constant. If the file gives it
      // text, the check is for a message that has that text.
      const value = new RegExp(`\\bconst\\s+${nameOf(arg)}\\s*=\\s*(['"])((?:(?!\\1)[^\\\\\\n])*)\\1`).exec(source)?.[2]
      if (value === undefined) todo(path, TODO.throwsText)
      else replace(arg.start, arg.end, `/${value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}/`)
    } else if (arg?.type === 'Identifier' && /^[a-z]/.test(nameOf(arg)!)) {
      // A name with a small first letter is a value, not a class.
      if (new RegExp(`\\b(const|let|var)\\s+${nameOf(arg)}\\s*=\\s*new\\s`).test(source))
        replace(arg.start, arg.end, `{ message: ${nameOf(arg)}.message }`)
      // tap and tape take the same values as ubq here.
      else if (framework !== 'tap' && framework !== 'tape') todo(path, TODO.throwsText)
    }
  }

  /** The message of an assertion, as a comment at the end of the line. */
  const messageComment = (node: Node, message: Node | undefined, path: Node[]): void => {
    if (!message || message.type === 'ObjectExpression') return
    const text =
      message.type === 'TemplateLiteral' && !(message.expressions as Node[]).length
        ? (message.quasis as unknown as { value: { cooked: string } }[])[0]!.value.cooked
        : message.value
    // An expression made the message, often from the values of a loop.
    if (typeof text !== 'string') return todo(path, TODO.message)
    if (path.at(-2)?.type !== 'ExpressionStatement') return
    const end = source.indexOf('\n', node.end)
    const rest = source.slice(node.end, end < 0 ? source.length : end)
    if (/^\s*;?\s*$/.test(rest) && !text.includes('\n'))
      edits.push({ start: node.end + rest.length, end: node.end + rest.length, text: ` // ${text}` })
  }
  /**
   * The rule with the message of the assertion as its last
   * argument: each assertion of ubq takes one. `index` is the
   * place of the message in the arguments of the call.
   */
  const withMessage = (rule: string, index: number, args: Node[]): string =>
    args[index] && args[index].type !== 'ObjectExpression' && rule.endsWith(')')
      ? `${rule.slice(0, -1)}, $${index})`
      : rule
  /** A TODO for the first assertion of the file that is in no test. One is enough for a file. */
  let rootSeen = false
  /** True if the code after the imports goes into one test: a file of tap with assertions and no tests. */
  let wrapRoot = false
  /** The code that goes into that test. */
  let rootSpan: [number, number] | undefined
  /** The edit that starts that test. */
  let rootHead: { start: number; end: number; text: string } | undefined
  const rootAssert = (path: Node[]): void => {
    // An assertion in a function runs when the function runs.
    if (path.some(n => n.type === 'FunctionDeclaration')) return
    if (!rootSeen && !wrapRoot) todo(path, TODO.rootAssert)
    rootSeen = true
  }
  /** True if the node is in a loop of its function. */
  const inLoop = (path: Node[]): boolean =>
    path.findLastIndex(n => LOOP.test(n.type)) > path.findLastIndex(n => n.type.includes('Function'))

  /** Removes a statement, with its line if it is alone on the line. */
  const removeLine = (stmt: Node): void => {
    const from = lineStart(stmt.start)
    const end = source.indexOf('\n', stmt.end)
    const alone =
      !source.slice(from, stmt.start).trim() && /^\s*;?\s*$/.test(source.slice(stmt.end, end < 0 ? source.length : end))
    if (alone) replace(from, end < 0 ? source.length : end + 1, '')
    else replace(stmt.start, stmt.end, '')
    changes++
  }
  /** Removes the statement of a call: `t.end()`, `t.plan(3)`. */
  const removeStatement = (path: Node[]): boolean => {
    const stmt = path.at(-2)
    if (stmt?.type !== 'ExpressionStatement') return false
    removeLine(stmt)
    return true
  }
  /** Removes a property of an object literal, with its comma. */
  const removeProperty = (property: Node): void => {
    const after = /^\s*,/.exec(source.slice(property.end))
    const end = property.end + (after?.[0].length ?? 0)
    const lineEnd = source.indexOf('\n', end)
    if (
      !source.slice(lineStart(property.start), property.start).trim() &&
      /^[ \t]*\r?$/.test(source.slice(end, lineEnd))
    )
      replace(lineStart(property.start), lineEnd + 1, '')
    else if (after) replace(property.start, end + /^[ \t]*/.exec(source.slice(end))![0].length, '')
    else replace(source.lastIndexOf(',', property.start), property.end, '')
    changes++
  }

  /** The text from the start of the parameters of a function to their end, with the parentheses. */
  const paramSpan = (fn: Node): [number, number] | undefined => {
    const params = fn.params as Node[]
    // ubq: not measured: the callers give only a function with a parameter
    if (!params.length) return undefined
    const open = source.lastIndexOf('(', params[0]!.start)
    const body = fn.body as Node
    // `t => {}` has no parentheses.
    const head = source.slice(fn.start, params[0]!.start)
    if (open < fn.start || !head.includes('(')) return [params[0]!.start, params.at(-1)!.end]
    const close = source.lastIndexOf(
      ')',
      source.lastIndexOf(fn.type === 'ArrowFunctionExpression' ? '=>' : '{', body.start),
    )
    // ubq: not measured: the parameters in parentheses have a close
    return close > open ? [open, close + 1] : undefined
  }

  // it.runIf(condition)(name, fn) and it.skipIf(condition)(name, fn)
  // become the skip option. The reason is the text of the condition.
  const skipOption = (node: Node, path: Node[], base: string, method: string): boolean => {
    const outer = path.at(-2)
    const [condition, ...rest] = node.arguments as Node[]
    const [title, second, ...last] = (outer?.arguments ?? []) as Node[]
    // `(name, { timeout: ms }, fn)`: the option goes into the object.
    const timeout =
      second?.type === 'ObjectExpression' &&
      (second.properties as Node[]).length === 1 &&
      (second.properties as Node[]).every(
        p => p.type === 'Property' && !p.computed && nameOf(p.key as Node) === 'timeout',
      )
    const [fn, ...more] = timeout ? last : [second, ...last]
    const words = condition && text(condition)
    if (
      !/^(run|skip)If$/.test(method) ||
      outer?.type !== 'CallExpression' ||
      outer.callee !== node ||
      !words ||
      rest.length ||
      !title ||
      !fn ||
      more.length ||
      !FUNCTION.has(fn.type)
    )
      return false
    const test = /^[\w.$]+$/.test(words) ? words : `(${words})`
    const reason = words.replace(/\s+/g, ' ').replace(/[\\']/g, '\\$&')
    const skip = method === 'runIf' ? `${test} ? false : 'not ${reason}'` : `${test} ? '${reason}' : false`
    replace(node.start, node.end, base)
    edits.push(
      timeout
        ? { start: second!.start + 1, end: second!.start + 1, text: ` skip: ${skip},` }
        : { start: title.end, end: title.end, text: `, { skip: ${skip} }` },
    )
    return true
  }
  /** The names of the tables that the command put above their loops. */
  const caseNames = new Set<string>()
  /** The value of a literal, as the name of a test shows it. */
  const shown = (value: Node | undefined): string | undefined => {
    if (value?.type === 'Literal' && !value.regex && !value.bigint) return String(value.value)
    if (value?.type === 'UnaryExpression' && value.operator === '-' && (value.argument as Node).type === 'Literal')
      return `-${String((value.argument as Node).value)}`
    if (nameOf(value) === 'undefined') return 'undefined'
    return undefined
  }
  /**
   * The expression for `$key` in the name of a test of a table,
   * where `param` gets a row. A key that the test does not read
   * goes into `added`, for the pattern of the row.
   */
  const rowKey = (
    param: Node & { typeAnnotation?: Node },
    fn: Node,
    added: Set<string>,
    key: string,
    rest: string,
  ): string | undefined => {
    if (nameOf(param)) return `${nameOf(param)}.${key}${rest}`
    if (param.type !== 'ObjectPattern') return undefined
    const props = param.properties as Node[]
    // ({ key }) and ({ key: name })
    const has = props.find(p => p.type === 'Property' && !p.computed && nameOf(p.key as Node) === key)
    if (has) return nameOf(has.value as Node) && nameOf(has.value as Node) + rest
    if (param.typeAnnotation || !props.length || !props.every(p => p.type === 'Property')) return undefined
    // The name of the test reads a key that the test does not. A
    // reserved word, such as `case`, cannot be a variable, and the
    // name must not hide a value that the test reads.
    const name = [key, `${key}_`].find(one => !reservedWord(one) && !mentions(fn, one) && !declares(one))
    if (!name) return undefined
    added.add(name === key ? key : `${key}: ${name}`)
    return name + rest
  }
  /**
   * it.each`a | b` with a row of `${value}` for each test, as a loop
   * over a table of objects.
   */
  const eachTemplate = (node: Node, path: Node[], base: string): boolean => {
    const outer = path.at(-2)
    const statement = path.at(-3)
    const quasis = ((node.quasi as Node).quasis as Node[]).map(q => (q.value as { raw: string }).raw)
    const values = (node.quasi as Node).expressions as Node[]
    const [title, fn, ...more] = (outer?.arguments ?? []) as Node[]
    const heads = quasis[0]!.split('|').map(head => head.trim())
    const param = (fn?.params as (Node & { typeAnnotation?: Node })[] | undefined)?.[0]
    if (
      outer?.type !== 'CallExpression' ||
      outer.callee !== node ||
      statement?.type !== 'ExpressionStatement' ||
      statement.expression !== outer ||
      title?.type !== 'Literal' ||
      typeof title.value !== 'string' ||
      !fn ||
      !FUNCTION.has(fn.type) ||
      more.length ||
      (fn.params as Node[]).length !== 1 ||
      !/^(Identifier|ObjectPattern)$/.test(param!.type) ||
      !heads.every(head => /^[A-Za-z_$][\w$]*$/.test(head)) ||
      !values.length ||
      values.length % heads.length ||
      quasis.slice(1).some(between => !/^\s*\|?\s*$/.test(between))
    )
      return false
    const added = new Set<string>()
    const used: string[] = []
    let at = 0
    let template = ''
    let index = false
    const escaped = (s: string): string => s.replace(/[`\\]|\$\{/g, c => '\\' + c)
    for (const m of title.value.matchAll(/%[sdifjpoOc%#]|\$#|\$([A-Za-z_$][\w$]*)((?:\.\w+)*)/g)) {
      template += escaped(title.value.slice(at, m.index))
      at = m.index + m[0].length
      if (m[0] === '%%') template += '%'
      else if (m[0] === '%#' || m[0] === '$#') {
        index = true
        template += '${\uE002}'
      } else {
        const name = m[1] && heads.includes(m[1]) ? rowKey(param!, fn, added, m[1], m[2]!) : undefined
        if (!name) return false
        if (!m[2]) used.push(m[1]!)
        else index = true
        template += '${' + name + '}'
      }
    }
    template += escaped(title.value.slice(at))
    // The index is in the name if two rows can give one name.
    const rows = Array.from({ length: values.length / heads.length }, (_, r) =>
      values.slice(r * heads.length, (r + 1) * heads.length),
    )
    const names = rows.map(row => used.map(key => shown(row[heads.indexOf(key)]) ?? '\0').join('\n'))
    if (!index && (names.some(name => name.includes('\0')) || new Set(names).size < names.length)) {
      index = true
      template += ' (${\uE002})'
    }
    // The type of the parameter goes on the table.
    const type = param!.typeAnnotation
    const cast = type ? ` as ${text(type.typeAnnotation as Node)}[]` : ''
    const binding = source
      .slice(param!.start, type ? type.start : param!.end)
      .replace(/,?\s*\}$/, end => (added.size ? `, ${[...added].join(', ')} }` : end))
    const bound = binding.match(/[A-Za-z_$][\w$]*/g)!
    const read = values.map(text).join(' ')
    const free = (name: string): boolean =>
      !new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(read)
    const i = ['i', 'index', 'n', 'row'].find(name => !mentions(fn, name) && free(name) && !bound.includes(name))
    if (!bound.every(free) || (index && !i)) return false
    const indent = indentAt(statement.start)
    replace(
      node.start,
      values[0]!.start,
      `for (const ${index ? `[${i}, ${binding}]` : binding} of ${cast && index ? '(' : ''}[\n${indent}  { ${heads[0]}: `,
    )
    values.slice(1).forEach((value, k) => {
      const head = heads[(k + 1) % heads.length]
      replace(values[k]!.end, value.start, (k + 1) % heads.length ? `, ${head}: ` : ` },\n${indent}  { ${head}: `)
    })
    replace(
      values.at(-1)!.end,
      title.end,
      ` },\n${indent}]${cast}${index ? `${cast ? ')' : ''}.entries()` : ''}) ${base}(\`${template.replaceAll('\uE002', String(i))}\``,
    )
    const span = paramSpan(fn)!
    replace(span[0], span[1], '()')
    return true
  }
  /**
   * `it.each(table)(name, fn)` and `it.for(table)(name, fn)` as
   * `for (const row of table) test(name, fn)`, if the change is
   * certain. For a value of the name that is not a literal, the
   * index of the row is in the name in its place. If two rows give
   * one name, the index goes into the name too. Returns true, or
   * the cause to put in the TODO.
   */
  const eachLoop = (node: Node, path: Node[], base: string, method: string): true | string => {
    type Param = Node & { typeAnnotation?: Node; optional?: boolean }
    const outer = path.at(-2)
    const statement = path.at(-3)
    const block = path.at(-4)
    const given = (node.arguments as Node[])[0]
    const uncast = (n: Node | undefined): Node | undefined =>
      n && /^TS(As|Satisfies)Expression$/.test(n.type) ? uncast(n.expression as Node) : n
    // The value of a name is the one of its declaration: the one of
    // the nearest block around the call, or the only one.
    const declared = (name: string): Node | undefined => {
      const found: Node[] = []
      const find = (n: Node): void => {
        if (n.type === 'VariableDeclarator' && nameOf(n.id as Node) === name) found.push(n)
        children(n).forEach(find)
      }
      find(program)
      const near = path
        .toReversed()
        .flatMap(block => (Array.isArray(block.body) ? (block.body as Node[]) : []))
        .flatMap(line => (line.type === 'VariableDeclaration' ? (line.declarations as Node[]) : []))
        .find(one => found.includes(one))
      return uncast((near ?? (found.length === 1 ? found[0] : undefined))?.init as Node | undefined)
    }
    if (
      outer?.type !== 'CallExpression' ||
      outer.callee !== node ||
      statement?.type !== 'ExpressionStatement' ||
      statement.expression !== outer ||
      (node.arguments as Node[]).length !== 1 ||
      !given ||
      given.type === 'SpreadElement'
    )
      return ''
    // (name, fn), (name, fn, ms), and (name, { timeout: ms }, fn)
    const [title, second, third, ...more] = outer.arguments as Node[]
    const fnFirst = !!second && FUNCTION.has(second.type)
    const fn = fnFirst ? second : third
    const options = fnFirst ? undefined : second
    const limit = fnFirst ? third : undefined
    if (!title || !fn || !FUNCTION.has(fn.type) || more.length) return ''
    const timeoutOnly =
      options?.type === 'ObjectExpression' &&
      (options.properties as Node[]).length === 1 &&
      (options.properties as Node[]).every(
        p => p.type === 'Property' && !p.computed && nameOf(p.key as Node) === 'timeout',
      )
    if (
      (options && !timeoutOnly) ||
      (limit && !/^[\w\s+*.-]+$/.test(text(limit))) ||
      ((options || limit) && base !== 'test')
    )
      return EACH.options
    // The name: text, or a template with plain names in it.
    const holes = title.type === 'TemplateLiteral' ? (title.expressions as Node[]) : []
    const quasis = title.type === 'TemplateLiteral' ? (title.quasis as Node[]) : []
    const words =
      title.type === 'Literal' && typeof title.value === 'string'
        ? title.value
        : quasis.length && quasis.every(q => typeof (q.value as { cooked?: string }).cooked === 'string')
          ? quasis
              .map((q, k) => (q.value as { cooked: string }).cooked + (k < holes.length ? `\uE000${k}\uE001` : ''))
              .join('')
          : undefined
    if (words === undefined || holes.some(hole => !/^[\w$.]+$/.test(text(hole)))) return EACH.title
    const params = fn.params as Param[]
    // it.for gives the row with no spread, then the test context.
    const context = method === 'for' ? params[1] : undefined
    const rowParams = method === 'for' ? params.slice(0, 1) : params
    const contextOk =
      !context ||
      (base === 'test' &&
        context.type === 'ObjectPattern' &&
        !context.typeAnnotation &&
        (context.properties as Node[]).every(
          p => p.type === 'Property' && p.shorthand && /^(signal|skip)$/.test(String(nameOf(p.key as Node))),
        ))
    if (method === 'for' && (params.length > 2 || !contextOk)) return EACH.context
    if (!rowParams.length) return ''
    const [param] = rowParams as [Param]
    const table = given.type === 'Identifier' ? declared(nameOf(given)!) : uncast(given)
    // The table has its types: a cast, or the declaration of the name.
    const own = table !== given
    const rows = table?.type === 'ArrayExpression' ? (table.elements as (Node | null)[]) : undefined
    const escaped = (s: string): string => s.replace(/[`\\]|\$\{/g, c => '\\' + c)
    /** The place of the index of the row in a piece of the name. */
    const I = '${\uE002}'
    /** The text of the name. In the first form: one piece for each function of `parts`. */
    const pieces: string[] = []
    let index = false
    let cast = ''
    let binding: string
    /** Parameters with a type that the table cannot have: a `const` of the test has it. */
    let retyped: Param[] = []
    /** Keys of a row that the name reads, to add to the pattern of the row. */
    const added = new Set<string>()
    const keyName = (key: string, rest: string): string | undefined => rowKey(param, fn, added, key, rest)
    const FORMAT = /%[sdifjp%#]|\$#|\$([A-Za-z_$][\w$]*)((?:\.\w+)*)|%[oOc]/g
    const bare = (p: Param): string =>
      retyped.includes(p)
        ? `${nameOf(p)}_`
        : source.slice(p.start, p.typeAnnotation ? p.typeAnnotation.start : p.end).replace(/\??\s*$/, '')
    const withAdded = (pattern: string): string =>
      pattern.replace(/,?\s*\}$/, end => (added.size ? `, ${[...added].join(', ')} }` : end))
    const typeText = (p: Param): string =>
      p.typeAnnotation ? text(p.typeAnnotation.typeAnnotation as Node) : 'unknown'
    if (!rows) {
      // A table that the file does not show, such as `ROWS.filter(f)`
      // or an import. A function with two parameters, or with a rest
      // parameter, gets rows that are arrays. A function that takes
      // `({ a, b })` gets rows that are objects.
      const kindOf = (value: Node | undefined): 'array' | 'value' | undefined => {
        const v = uncast(value)
        return v?.type === 'ArrayExpression'
          ? 'array'
          : v && /^(ObjectExpression|Literal|TemplateLiteral)$/.test(v.type)
            ? 'value'
            : undefined
      }
      const result = (f: Node | undefined): Node | undefined => {
        if (f?.type !== 'ArrowFunctionExpression') return undefined
        const body = uncast(f.body as Node)!
        return body.type === 'BlockStatement' ? undefined : body
      }
      const rowKind = (value: Node | undefined, depth = 0): 'array' | 'value' | undefined => {
        const v = uncast(value)
        if (!v || depth > 8) return undefined
        if (v.type === 'Identifier') return rowKind(declared(nameOf(v)!), depth + 1)
        if (v.type === 'ArrayExpression') {
          const kinds = (v.elements as (Node | null)[]).map(e => kindOf(e ?? undefined))
          return kinds.includes(undefined) ? undefined : kinds.every(k => k === 'array') ? 'array' : 'value'
        }
        const callee = v.type === 'CallExpression' ? (v.callee as Node) : undefined
        if (callee?.type !== 'MemberExpression' || callee.computed) return undefined
        const on = callee.object as Node
        const call = String(nameOf(callee.property as Node))
        if (nameOf(on) === 'Object') return call === 'keys' ? 'value' : call === 'entries' ? 'array' : undefined
        if (/^(filter|slice|sort|toSorted|reverse|toReversed)$/.test(call)) return rowKind(on, depth + 1)
        const made = result((v.arguments as Node[])[0])
        if (call === 'map') return kindOf(made)
        // flatMap(x => [a, b]): each element of the result is a row.
        if (call === 'flatMap' && made?.type === 'ArrayExpression') return rowKind(made, depth + 1)
        return undefined
      }
      const kind =
        method === 'for'
          ? 'value'
          : rowParams.length > 1 || param.type === 'RestElement'
            ? 'array'
            : param.type === 'ObjectPattern'
              ? 'value'
              : rowKind(given)
      if (!kind) return EACH.rows.replaceAll('$name', text(param))
      if (rowParams.some(p => p.typeAnnotation)) return EACH.types
      const pattern = (p: Param): boolean => /^(Identifier|ObjectPattern|ArrayPattern)$/.test(p.type)
      if (
        !rowParams.every(
          p => pattern(p) || (kind === 'array' && p.type === 'RestElement' && nameOf(p.argument as Node)),
        )
      )
        return ''
      let arg = 0
      let at = 0
      for (const m of words.matchAll(FORMAT)) {
        pieces.push(escaped(words.slice(at, m.index)))
        at = m.index + m[0].length
        const spec = m[0]
        if (spec === '%%') pieces.push('%')
        else if (spec === '%#' || spec === '$#') pieces.push(I)
        else if (spec.startsWith('$')) {
          const name = kind === 'value' ? keyName(m[1]!, m[2]!) : undefined
          if (!name) return ''
          pieces.push('${' + name + '}')
        } else {
          if (spec === '%c') return ''
          const name = nameOf(kind === 'array' ? rowParams[arg++] : arg++ ? undefined : param)
          pieces.push(!name ? I : /%[jpoO]/.test(spec) ? '${JSON.stringify(' + name + ')}' : '${' + name + '}')
        }
      }
      pieces.push(escaped(words.slice(at)))
      // A name with no value of the row in it: the index makes it
      // different for each row.
      if (!pieces.some(piece => piece.startsWith('${'))) pieces.push(` (${I})`)
      binding = kind === 'array' ? `[${rowParams.map(text).join(', ')}]` : withAdded(text(param))
    } else {
      if (!rows.length || rows.some(row => !row || row.type === 'SpreadElement')) return ''
      /** The JSON text of a value that is literals, arrays, and objects. */
      const json = (value: Node | null | undefined, top = true): string | undefined => {
        if (value?.type === 'Literal') return value.bigint ? undefined : JSON.stringify(value.value)
        if (value?.type === 'ArrayExpression') {
          const items = (value.elements as (Node | null)[]).map(e =>
            nameOf(e ?? undefined) === 'undefined' ? 'null' : json(e, false),
          )
          return items.includes(undefined) ? undefined : `[${items.join(',')}]`
        }
        if (value?.type === 'ObjectExpression') {
          const items: string[] = []
          for (const p of value.properties as Node[]) {
            const key =
              p.type === 'Property' && !p.computed ? (nameOf(p.key as Node) ?? (p.key as Node).value) : undefined
            if (typeof key !== 'string') return undefined
            if (nameOf(p.value as Node) === 'undefined') continue
            const item = json(p.value as Node, false)
            if (item === undefined) return undefined
            items.push(`${JSON.stringify(key)}:${item}`)
          }
          return `{${items.join(',')}}`
        }
        return top ? shown(value ?? undefined) : undefined
      }
      const plain = (value: Node | null): boolean =>
        value?.type === 'Literal' ||
        (value?.type === 'UnaryExpression' && (value.argument as Node).type === 'Literal') ||
        nameOf(value as Node | undefined) === 'undefined'
      // it.each gives the values of a row as arguments if each row
      // is an array. If not, and for it.for, the row is the argument.
      const arrays = rows.every(row => row!.type === 'ArrayExpression')
      const spread = arrays && method === 'each'
      const objects = rows.every(row => row!.type === 'ObjectExpression')
      if (!spread && rowParams.length > 1) return ''
      const list = !spread && param.type === 'ArrayPattern' ? (param.elements as (Param | null)[]) : undefined
      /** The parameter for each value that the name reads by its place. */
      const slots: (Param | null | undefined)[] = spread ? rowParams : arrays ? (list ?? []) : [param]
      const valueAt = (row: Node, n: number): Node | undefined => (arrays ? (row.elements as Node[])[n] : row)
      // The types of the parameters go on the table.
      const typed = rowParams.filter(p => p.typeAnnotation)
      // A parameter with no type that the test does not read is
      // unknown there. If the test reads one, the table cannot have
      // the types: each parameter with a type becomes a const of the
      // test, with its type.
      if (
        !own &&
        typed.length &&
        rowParams.some(p => !p.typeAnnotation && (!nameOf(p) || mentions(fn.body as Node, nameOf(p)!)))
      ) {
        const body = fn.body as Node
        if (
          !spread ||
          body.type !== 'BlockStatement' ||
          !(body.body as unknown as Node[]).length ||
          typed.some(
            p => p.type !== 'Identifier' || p.optional || mentions(fn, `${nameOf(p)}_`) || declares(`${nameOf(p)}_`),
          )
        )
          return EACH.types
        retyped = typed
      }
      const onTable = retyped.length ? [] : typed
      if (
        spread
          ? !rowParams.every(
              p =>
                nameOf(p) ||
                (/^(ObjectPattern|ArrayPattern)$/.test(p.type) && !onTable.length) ||
                (p.type === 'RestElement' && nameOf(p.argument as Node) && !p.typeAnnotation && !onTable.length) ||
                // (a, b = 1): a default is the same in a pattern.
                (p.type === 'AssignmentPattern' &&
                  nameOf(p.left as Node) &&
                  !(p.left as Param).typeAnnotation &&
                  !onTable.length),
            )
          : !/^(Identifier|ObjectPattern)$/.test(param.type) && !(method === 'for' && param.type === 'ArrayPattern')
      )
        return typed.length ? EACH.types : ''
      const parts: ((row: Node, index: number) => string | undefined)[] = []
      let arg = 0
      let at = 0
      for (const m of words.matchAll(FORMAT)) {
        const literal = words.slice(at, m.index)
        pieces.push(escaped(literal))
        parts.push(() => literal)
        at = m.index + m[0].length
        const spec = m[0]
        if (spec === '%%') {
          pieces.push('%')
          parts.push(() => '%')
        } else if (spec === '%#' || spec === '$#') {
          index = true
          pieces.push(I)
          parts.push((_, i) => String(i))
        } else if (spec.startsWith('$')) {
          if (!objects) {
            // A row that is not an object has no keys. For a value
            // that the command cannot read, the index is in the name.
            if (spread || rows.every(plain)) {
              pieces.push(spec.replace('$', '\\$'))
              parts.push(() => spec)
            } else {
              index = true
              pieces.push(I)
              parts.push((_, i) => String(i))
            }
            continue
          }
          const key = m[1]!
          const name = keyName(key, m[2]!)
          if (!name) return ''
          pieces.push('${' + name + '}')
          parts.push(row =>
            m[2]
              ? undefined
              : shown(
                  (row.properties as Node[]).find(
                    p =>
                      p.type === 'Property' && !p.computed && (nameOf(p.key as Node) ?? (p.key as Node).value) === key,
                  )?.value as Node | undefined,
                ),
          )
        } else {
          if (spec === '%c') return ''
          const n = arg++
          const target = slots[n]
          // A value with no name in the test: the index is in its place.
          if (!nameOf(target ?? undefined)) {
            index = true
            pieces.push(I)
            parts.push((_, i) => String(i))
            continue
          }
          // %j, %o, and %p show a value as JSON shows it.
          const asJson = /%[jpoO]/.test(spec)
          const name = bare(target!)
          pieces.push(asJson ? '${JSON.stringify(' + name + ')}' : '${' + name + '}')
          parts.push(row => (asJson ? json(valueAt(row, n)) : shown(valueAt(row, n))))
        }
      }
      const tail = words.slice(at)
      pieces.push(escaped(tail))
      parts.push(() => tail)
      const names = rows.map((row, i) => parts.map(part => part(row!, i)))
      // A value that is not a literal: the command does not know its
      // text, and the index is in the name in its place.
      parts.forEach((_, at) => {
        if (names.every(list => list[at] !== undefined)) return
        index = true
        pieces[at] = I
        names.forEach((list, i) => (list[at] = String(i)))
      })
      const joined = names.map(list => list.join(''))
      if (new Set(joined).size < joined.length) {
        index = true
        pieces.push(` (${I})`)
      }
      const optional = (p: Param): boolean => !!p.optional
      // A row of plain values with no types: `as const` keeps the
      // place of each value, as the table of jest and vitest does.
      // If not, each name of the loop has the type of each value.
      // A rest parameter is an array that the test can change.
      const places =
        arrays &&
        (spread || !!list) &&
        /\.[cm]?tsx?$/.test(file) &&
        !rowParams.some(p => p.type === 'RestElement') &&
        // A row with no value for a parameter with a default is not
        // a tuple with that place.
        rows.every(row => (row!.elements as Node[]).length >= rowParams.length)
      const tuples = places && rows.every(row => (row!.elements as (Node | null)[]).every(plain))
      // Rows with other values: `satisfies` makes each row a tuple, so
      // each name of the loop has the type of its place.
      const width = (rows[0]!.elements as (Node | null)[] | undefined)?.length
      const same =
        places &&
        width! > 1 &&
        rows.every(
          row =>
            (row!.elements as (Node | null)[]).length === width &&
            (row!.elements as (Node | null)[]).every(value => value && value.type !== 'SpreadElement'),
        )
      // `it.each<[Row, number]>(rows)`: the type of a row.
      const [row, ...moreTypes] = (node.typeArguments as { params: Node[] } | undefined)?.params ?? []
      const rowType =
        row && !moreTypes.length && !typed.length
          ? /^TS(TupleType|TypeReference|TypeLiteral|ArrayType|\w+Keyword)$/.test(row.type)
            ? text(row)
            : `(${text(row)})`
          : undefined
      const plainCast = own
        ? ''
        : !onTable.length
          ? tuples
            ? ' as const'
            : same
              ? ` satisfies [${Array.from({ length: width! }, () => 'unknown').join(', ')}][]`
              : ''
          : ` as ${
              spread
                ? `[${rowParams.map(p => typeText(p) + (optional(p) ? '?' : '')).join(', ')}]`
                : optional(param)
                  ? `(${typeText(param)} | undefined)`
                  : typeText(param)
            }[]`
      cast = rowType ? ` as ${rowType}[]` : plainCast
      binding = spread ? `[${rowParams.map(bare).join(', ')}]` : withAdded(bare(param))
    }
    // The table cannot read a name of the loop: `for (const a of [a])`
    // throws. Such a table goes above the loop, with a name. The
    // index must not hide a name of the test.
    const names = (n: Node, to: Set<string>, own: string[] = []): Set<string> => {
      // A parameter of a function of the table is not a name of the loop.
      if (FUNCTION.has(n.type))
        own = [...own, ...(n.params as Node[]).flatMap(p => [...text(p).matchAll(/[A-Za-z_$][\w$]*/g)].map(m => m[0]))]
      if (n.type === 'Identifier' && !own.includes(nameOf(n)!)) to.add(nameOf(n)!)
      for (const child of children(n))
        if (
          !((n.type === 'Property' || n.type === 'MemberExpression') && !n.computed && child === (n.key ?? n.property))
        )
          names(child, to, own)
      return to
    }
    const read = names(given, new Set())
    const inTitle = new Set<string>()
    for (const hole of holes) names(hole, inTitle)
    const bound = binding.match(/[A-Za-z_$][\w$]*/g)!
    if (bound.some(name => inTitle.has(name))) return EACH.title
    index ||= pieces.some(piece => piece.includes(I))
    const i = ['i', 'index', 'n', 'row'].find(
      name => !mentions(fn, name) && !read.has(name) && !inTitle.has(name) && !bound.includes(name),
    )
    if (index && !i) return ''
    const template = pieces
      .join('')
      .replaceAll('\uE002', String(i))
      .replace(/\uE000(\d+)\uE001/g, (_, k: string) => '${' + text(holes[Number(k)]!) + '}')
    const row = index ? `[${i}, ${binding}]` : binding
    const entries = index ? '.entries()' : ''
    const semi = /;[ \t]*$/m.test(source) ? ';' : ''
    const call = `${base}(\`${template}\`${limit ? `, { timeout: ${text(limit)} }` : ''}`
    if (bound.some(name => read.has(name))) {
      if (
        !block ||
        !/^(Program|BlockStatement)$/.test(block.type) ||
        source.slice(lineStart(statement.start), statement.start).trim()
      )
        return ''
      let name = 'cases'
      for (let n = 2; caseNames.has(name) || mentions(program, name); n++) name = `cases${n}`
      caseNames.add(name)
      replace(node.start, given.start, `const ${name} = `)
      replace(
        given.end,
        title.end,
        `${cast}${semi}\n${indentAt(statement.start)}for (const ${row} of ${name}${entries}) ${call}`,
      )
    } else {
      const wrap = index && (cast || !/^(Identifier|ArrayExpression|CallExpression|MemberExpression)$/.test(given.type))
      replace(node.start, given.start, `for (const ${row} of ${wrap ? '(' : ''}`)
      replace(given.end, title.end, `${cast}${wrap ? ')' : ''}${entries}) ${call}`)
    }
    if (limit) replace(fn.end, limit.end, '')
    const span = paramSpan(fn)!
    replace(span[0], span[1], context ? `(${text(context)})` : '()')
    if (retyped.length) {
      const first = ((fn.body as Node).body as unknown as Node[])[0]!
      const alone = !source.slice(lineStart(first.start), first.start).trim()
      const lines = retyped.map(p => `const ${nameOf(p)} = ${nameOf(p)}_ as ${typeText(p)}${semi}`)
      edits.push(
        alone
          ? {
              start: lineStart(first.start),
              end: lineStart(first.start),
              text: lines.map(line => `${indentAt(first.start)}${line}\n`).join(''),
            }
          : { start: first.start, end: first.start, text: lines.map(line => `${line.replace(/;$/, '')}; `).join('') },
      )
    }
    return true
  }

  /** True if `name` is in the text of a node, as a word. */
  const mentions = (node: Node, name: string): boolean =>
    new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(text(node))

  /** `vi.restoreAllMocks()`, `mock.restoreAll()`. */
  const restoresAll = (node: Node | undefined): boolean => {
    const callee = node?.type === 'CallExpression' ? (node.callee as Node) : undefined
    if (callee?.type !== 'MemberExpression') return false
    const owner = roleOf(callee.object as Node)
    const method = nameOf(callee.property as Node)
    return (owner === 'vi' && method === 'restoreAllMocks') || (owner === 'mock' && method === 'restoreAll')
  }
  /**
   * `vi.useRealTimers()`, `vi.unstubAllGlobals()`, `vi.unstubAllEnvs()`:
   * the clock of fakeClock(), and each value of stub() and env(),
   * end when the test ends. With `clock`, the name `clock` is a
   * clock at the call: `vi.useRealTimers()` is `clock.restore()`
   * there, which also drops each timer that waits.
   */
  const realTimers = (node: Node, clock: boolean): boolean => {
    const callee = node.type === 'CallExpression' ? (node.callee as Node) : undefined
    const name = callee?.type === 'MemberExpression' ? String(nameOf(callee.property as Node)) : ''
    return (
      callee?.type === 'MemberExpression' &&
      roleOf(callee.object as Node) === 'vi' &&
      (name === 'useRealTimers' ? !clock : /^unstubAll(Globals|Envs)$/.test(name))
    )
  }
  /**
   * `vi.useRealTimers()` as the first statement of a test, for a
   * clock that an earlier test left. In ubq no clock runs there: the
   * clock of a test ends with the test, each `vi.useFakeTimers()`
   * of the file becomes the clock of a test or of a hook, and no
   * other file of the project makes one.
   */
  const noClockBefore = (node: Node, path: Node[]): boolean => {
    const [outer, fn, block, statement] = path.slice(-5)
    if (
      nameOf((node.callee as Node).property as Node) !== 'useRealTimers' ||
      outer?.type !== 'CallExpression' ||
      !fn ||
      !FUNCTION.has(fn.type) ||
      block?.type !== 'BlockStatement' ||
      (block.body as unknown as Node[])[0] !== statement
    )
      return false
    let base = outer.callee as Node
    while (base.type === 'MemberExpression') base = base.object as Node
    return (
      roleOf(base) === 'test' &&
      (source.match(/\buseFakeTimers\s*\(/g) ?? []).length === clockCalls.size &&
      helpers.otherClock?.() === false
    )
  }
  /** A function that does nothing but put spies and the timers back. */
  const restoresOnly = (fn: Node | undefined, clock: boolean): boolean => {
    if (!fn || !FUNCTION.has(fn.type)) return false
    const body = fn.body as Node
    if (body.type !== 'BlockStatement') return restoresAll(body) || realTimers(body, clock)
    const statements = body.body as unknown as Node[]
    return (
      statements.length > 0 &&
      statements.every(
        statement =>
          statement.type === 'ExpressionStatement' &&
          (restoresAll(statement.expression as Node) ||
            realTimers(statement.expression as Node, clock) ||
            (GLOBAL_TOOLS.has(framework) && /^[\w.]+\.mockRestore\(\);?$/.test(text(statement)))),
      )
    )
  }
  /** `() => restore()`: gives the name `restore`. */
  const restoreCall = (fn: Node | undefined): string | undefined => {
    if (!fn || !FUNCTION.has(fn.type)) return undefined
    let body = fn.body as Node
    if (body.type === 'BlockStatement') {
      const statements = body.body as unknown as Node[]
      if (statements.length !== 1 || statements[0]!.type !== 'ExpressionStatement') return undefined
      body = statements[0]!.expression as Node
    }
    const name =
      body.type === 'CallExpression' && !(body.arguments as Node[]).length ? nameOf(body.callee as Node) : undefined
    return name && /restore/i.test(name) ? name : undefined
  }
  /** True if the statement of a call is the last one of a function. */
  const lastInFunction = (path: Node[]): boolean => {
    const [fn, block, statement] = path.slice(-4)
    return (
      !!fn &&
      FUNCTION.has(fn.type) &&
      block?.type === 'BlockStatement' &&
      // Each statement after it is also a call that puts a spy back.
      (block.body as unknown as Node[])
        .slice((block.body as unknown as Node[]).indexOf(statement!) + 1)
        .every(next => /^\w+\.mockRestore\(\);?$/.test(text(next)))
    )
  }
  // A file with an import is an ES module, on each runtime, and a
  // file that gets its first import from this command is one too.
  // With the `transform` key, the compiler of the project can make
  // CommonJS from it, which has `require` and `__dirname`.
  /** True for a file of TypeScript: the code can have types. */
  const typescript = /\.[cm]?tsx?$/.test(file)
  const esm = !commonjs(file) && (!commonJs || (program.body as Node[]).some(n => n.type === 'ImportDeclaration'))
  const META = new Map([
    ['__dirname', 'import.meta.dirname'],
    ['__filename', 'import.meta.filename'],
  ])
  /**
   * True if the file makes its own value with this name. `const a:
   * any = 1` has the type `any`, and assigns to no `any`.
   */
  const declares = (name: string): boolean =>
    new RegExp(`\\b(const|let|var|function)\\s+${name}\\b|(?<!:\\s*)\\b${name}\\s*=[^=]`).test(source)
  /** The hook of ubq for a hook of an other tool: `before` of node:test and mocha is `beforeAll`. */
  const hookName = (name: string): string => (/(Each|All)$/.test(name) ? name : `${name}All`)
  /**
   * A call of a hook becomes a call of the hook of ubq with that
   * work. `callee` is the text to replace. A TODO for each form that
   * ubq does not have: a second argument, a function with a
   * parameter, and a function that returns its teardown.
   */
  const hookCall = (path: Node[], callee: Node, args: Node[], name = nameOf(callee)!): void => {
    const to = hookName(name)
    replace(callee.start, callee.end, to)
    used.add(to)
    changes++
    const fn = args[0]
    const limit = args[1]
    // beforeAll(fn, ms) becomes beforeAll({ timeout: ms }, fn).
    if (
      to.endsWith('All') &&
      fn &&
      limit &&
      args.length === 2 &&
      FUNCTION.has(fn.type) &&
      /^[\w\s+*.-]+$/.test(text(limit))
    ) {
      edits.push({ start: fn.start, end: fn.start, text: `{ timeout: ${text(limit)} }, ` })
      replace(fn.end, limit.end, '')
    } else if (args.length > 1) todo(path, TODO.hookArgs)
    if (!fn || !FUNCTION.has(fn.type)) return
    if ((fn.params as Node[]).length) todo(path, TODO.hookParam)
    // `return () => close()`, and `() => () => close()`.
    const body = fn.body as Node
    const returned = (n: Node): Node[] =>
      n.type === 'ReturnStatement'
        ? [n.argument as Node]
        : FUNCTION.has(n.type) || n.type === 'FunctionDeclaration'
          ? []
          : children(n).flatMap(returned)
    const results = body.type === 'BlockStatement' ? children(body).flatMap(returned) : [body]
    if (framework === 'vitest' && results.some(r => r && FUNCTION.has(r.type))) todo(path, TODO.hookReturn)
  }
  const inHook = (path: Node[]): boolean =>
    path.some(n => n.type === 'CallExpression' && roleOf(n.callee as Node) === 'hook')

  /**
   * The function of ubq for a call that makes a spy: `vi.fn()`,
   * `vi.spyOn()`, `mock.method()` of node:test, and `mock()` and
   * `spyOn()` of bun:test.
   */
  const makes = (node: Node): 'spy' | 'spyOn' | undefined => {
    const callee = node.type === 'CallExpression' ? (node.callee as Node) : undefined
    if (!callee) return undefined
    if (roleOf(callee) === 'spyOn') return 'spyOn'
    if (roleOf(callee) === 'mock') return 'spy'
    if (callee.type !== 'MemberExpression' || callee.computed) return undefined
    const owner = roleOf(callee.object as Node)
    const maker = nameOf(callee.property as Node)
    if (owner !== 'vi' && owner !== 'mock') return undefined
    return maker === 'fn' ? 'spy' : maker === 'spyOn' || (owner === 'mock' && maker === 'method') ? 'spyOn' : undefined
  }
  /** `vi.spyOn(object, 'key', 'get')`: a spy on a getter or a setter. */
  const accessorSpy = (node: Node): boolean => {
    const access = makes(node) === 'spyOn' ? (node.arguments as Node[])[2] : undefined
    return access?.type === 'Literal' && (access.value === 'get' || access.value === 'set')
  }
  /**
   * The TODO text for `vi.spyOn(ns, 'k')`, where `ns` is `import *
   * as ns`. The exports of a module cannot change, so the spy of
   * ubq cannot replace one.
   */
  /**
   * The names whose each declaration in the file has the value
   * `await import('module')`, and the module.
   */
  let loaded: Map<string, string | undefined> | undefined
  const loadedModules = (): Map<string, string | undefined> => {
    if (loaded) return loaded
    const found = new Map<string, string | undefined>()
    const find = (node: Node): void => {
      const name = node.type === 'VariableDeclarator' ? nameOf(node.id as Node) : undefined
      if (name !== undefined) {
        const init = node.init as Node | null
        const call = init?.type === 'AwaitExpression' ? (init.argument as Node) : undefined
        const module = call?.type === 'ImportExpression' ? (call.source as Node).value : undefined
        found.set(
          name,
          typeof module === 'string' && found.get(name) === (found.has(name) ? module : undefined) ? module : undefined,
        )
      }
      children(node).forEach(find)
    }
    find(program)
    return (loaded = found)
  }
  const namespaceSpy = (node: Node): string | undefined => {
    if (makes(node) !== 'spyOn') return undefined
    const [object, key] = node.arguments as Node[]
    const name = nameOf(object)
    const module = namespaces.get(name!) ?? (name === undefined ? undefined : loadedModules().get(name))
    if (!module || mockObjects.has(name!)) return undefined
    const k = key?.type === 'Literal' && typeof key.value === 'string' ? key.value : 'name'
    return `spyOn cannot replace an export of a module: ${name} is the module '${module}', and the code under test has its own import of it. Use mockImport: const subject = await mockImport(() => import('<the module under test>'), [[() => import('${module}'), { ${k}: spy(impl) }]]). The other exports of the module are the real ones. Then call the code of subject, not of the import at the top of the file, and assert on the spy.`
  }
  /**
   * The TODO text for a spy assertion on a name that is an import
   * of the project, where the file replaces that module: the name
   * is the real export, not a spy.
   */
  const realImport = (subject: Node): string | undefined => {
    const name = nameOf(subject)
    const module = name === undefined ? undefined : imported.get(name)
    const real =
      module !== undefined
        ? mocked.has(module) || [...namespaces.values()].includes(module)
        : subject.type === 'MemberExpression' &&
          !subject.computed &&
          namespaces.has(nameOf(subject.object as Node)!) &&
          !mockObjects.has(nameOf(subject.object as Node)!)
    return real
      ? `${text(subject)} is the real export of its module, not a spy. Make a spy, give it to mockImport in place of the export, and assert on that spy.`
      : undefined
  }
  /** True if the file has a value with the name `any`: the import of ubqtest would hide it. */
  const ownAny = declares('any')
  /** The calls whose arguments become a pattern of `assert.match` or `isMatch`. */
  const patterns = new Set<Node>()
  /** The ones that become `assert.matchOnly` or `isMatchOnly`. */
  const onlyPatterns = new Set<Node>()
  /** `expect.name(...)`: the name and the arguments. */
  const matcherOf = (node: Node | null): { name: string; args: Node[] } | undefined => {
    const callee = node?.type === 'CallExpression' ? (node.callee as Node) : undefined
    if (callee?.type !== 'MemberExpression' || callee.computed || roleOf(callee.object as Node) !== 'expect')
      return undefined
    // A property that is not computed has a name.
    return { name: nameOf(callee.property as Node)!, args: node!.arguments as Node[] }
  }
  /**
   * The names whose value is a pattern with a matcher of `expect`
   * in it, and the code that reads each one: the file for a
   * constant at the top level, the function of a test for a name
   * of a table of `each`.
   */
  const constants = new Map<string, Node[]>()
  /** True if the node has a matcher of `expect` in it, or the name of such a constant. */
  /** `expect.not.name(...)`: the name and the arguments. */
  const notMatcherOf = (node: Node | null): { name: string; args: Node[] } | undefined => {
    const callee = node?.type === 'CallExpression' ? (node.callee as Node) : undefined
    const object = callee?.type === 'MemberExpression' && !callee.computed ? (callee.object as Node) : undefined
    if (
      object?.type !== 'MemberExpression' ||
      nameOf(object.property as Node) !== 'not' ||
      roleOf(object.object as Node) !== 'expect'
    )
      return undefined
    return { name: nameOf(callee!.property as Node)!, args: node!.arguments as Node[] }
  }
  const hasMatcher = (node: Node): boolean =>
    !!matcherOf(node) ||
    !!notMatcherOf(node) ||
    !!constants.get(nameOf(node)!)?.some(scope => scope.start <= node.start && node.end <= scope.end) ||
    children(node).some(hasMatcher)
  /**
   * True if a pattern does the same check as this expected value
   * of an exact comparison. A pattern permits keys that it does not
   * have, so an object is only in `objectContaining`, and each of
   * its values is a plain value or a matcher.
   */
  const exactPattern = (node: Node | null): boolean => {
    if (!node) return false
    const matcher = matcherOf(node)
    if (matcher) {
      const [first, more] = matcher.args
      if (matcher.name === 'anything') return !ownAny && !first
      if (!first || more) return false
      if (matcher.name === 'any') return !ownAny && /^(Identifier|MemberExpression)$/.test(first.type)
      if (matcher.name === 'arrayContaining')
        return (
          !ownAny &&
          first.type === 'ArrayExpression' &&
          (first.elements as (Node | null)[]).every(e => e?.type !== 'SpreadElement' && exactPattern(e))
        )
      if (matcher.name === 'stringMatching') return !!first.regex || (!usesExpect(first) && !declares('RegExp'))
      if (matcher.name === 'stringContaining') return first.type === 'Literal' && typeof first.value === 'string'
      return (
        matcher.name === 'objectContaining' &&
        first.type === 'ObjectExpression' &&
        (first.properties as Node[]).every(p => p.type === 'Property' && !p.computed && exactPattern(p.value as Node))
      )
    }
    if (node.type === 'ArrayExpression') return (node.elements as (Node | null)[]).every(exactPattern)
    if (node.type === 'UnaryExpression') return (node.argument as Node).type === 'Literal'
    return node.type === 'TemplateLiteral' || (node.type === 'Literal' && !node.regex) || nameOf(node) === 'undefined'
  }
  /** `new RegExp(...)`. */
  const newRegExp = (node: Node): boolean =>
    node.type === 'NewExpression' && nameOf(node.callee as Node) === 'RegExp' && !declares('RegExp')
  /**
   * The value of a name, if the file has one declaration of the
   * name, and it is a `const`. If not, the node.
   */
  const constantOf = (node: Node): Node => {
    const name = nameOf(node)
    if (!name || !/^\w+$/.test(name)) return node
    if (source.match(new RegExp(`\\b(const|let|var|function|class)\\s+${name}\\b`, 'g'))?.length !== 1) return node
    let found: Node | undefined
    const find = (n: Node, constant: boolean): void => {
      if (n.type === 'VariableDeclarator' && nameOf(n.id as Node) === name && constant) found = n.init as Node
      else if (!found)
        for (const child of children(n)) find(child, n.type === 'VariableDeclaration' && n.kind === 'const')
    }
    find(program, false)
    return found ?? node
  }
  /** True if the node has the name of `expect` in it. */
  const usesExpect = (node: Node): boolean => roleOf(node) === 'expect' || children(node).some(usesExpect)
  /**
   * True if a pattern of `assert.matchOnly` does the check of this
   * expected value of an exact comparison: each matcher in it has
   * a form in a pattern, and is a value of an object literal or an
   * element of an array literal. `objectContaining` of an object
   * literal, or of a value with no matcher, is `any.objectWith`.
   */
  const onlyPattern = (node: Node | null): boolean => {
    if (!node) return false
    const matcher = matcherOf(node)
    if (matcher?.name === 'objectContaining' && matcher.args.length === 1) {
      const [value] = matcher.args as [Node]
      if (ownAny || value.type === 'SpreadElement') return false
      return value.type === 'ObjectExpression' ? onlyPattern(value) : !usesExpect(value)
    }
    // An element of any.arrayWith is partial, and any.objectWith in
    // it compares each value of its keys exactly. A function with
    // isMatchOnly does that for the keys of a whole object.
    // An element with no matcher, such as a name, is a value that
    // the same function compares. So is each element of an array
    // that is not a literal.
    if (matcher?.name === 'arrayContaining' && matcher.args.length === 1 && matcher.args[0]!.type === 'ArrayExpression')
      return (
        !ownAny &&
        (matcher.args[0]!.elements as (Node | null)[]).every(
          e =>
            exactPattern(e) ||
            ((matcherOf(e)?.name === 'objectContaining' || e?.type === 'ObjectExpression') && onlyPattern(e)) ||
            (!!e && e.type !== 'SpreadElement' && !usesExpect(e)),
        )
      )
    if (matcher?.name === 'arrayContaining' && matcher.args.length === 1)
      return !ownAny && matcher.args[0]!.type !== 'SpreadElement' && !usesExpect(matcher.args[0]!)
    // A function tests for text that is not a literal.
    if (
      matcher?.name === 'stringContaining' &&
      matcher.args.length === 1 &&
      matcher.args[0]!.type !== 'SpreadElement' &&
      !usesExpect(matcher.args[0]!)
    )
      return true
    if (matcher) return matcher.name !== 'objectContaining' && exactPattern(node)
    // A function in a pattern does the work of expect.not.
    const not = notMatcherOf(node)
    if (not) {
      const [value, more] = not.args
      if (!value || more || value.type === 'SpreadElement') return false
      if (not.name === 'stringContaining') return !usesExpect(value)
      return (
        not.name === 'objectContaining' &&
        !ownAny &&
        (value.type === 'ObjectExpression' ? onlyPattern(value) : !usesExpect(value))
      )
    }
    // `...(c ? { id: expect.any(String) } : {})`: the keys of one of
    // two objects. `...(c && { ... })`: the keys of an object, or none.
    const spread = (value: Node): boolean =>
      value.type === 'ConditionalExpression'
        ? !usesExpect(value.test as Node) && spread(value.consequent as Node) && spread(value.alternate as Node)
        : value.type === 'LogicalExpression' && value.operator === '&&'
          ? !usesExpect(value.left as Node) && spread(value.right as Node)
          : value.type === 'ObjectExpression' && onlyPattern(value)
    if (node.type === 'ObjectExpression')
      return (node.properties as Node[]).every(p =>
        p.type === 'Property'
          ? !usesExpect(p.key as Node) && onlyPattern(p.value as Node)
          : !usesExpect(p) || spread(p.argument as Node),
      )
    if (node.type === 'ArrayExpression')
      return (node.elements as (Node | null)[]).every(e =>
        e?.type === 'SpreadElement' ? !usesExpect(e) : onlyPattern(e),
      )
    if (/^TS(As|Satisfies|NonNull)Expression$/.test(node.type)) return onlyPattern(node.expression as Node)
    // `c ? { a: 1 } : expect.any(Object)`: one of two patterns.
    if (node.type === 'ConditionalExpression')
      return (
        !usesExpect(node.test as Node) && onlyPattern(node.consequent as Node) && onlyPattern(node.alternate as Node)
      )
    // makeExpected({ id: expect.any(String) }): a function that
    // gives a pattern puts the matchers of its arguments in it.
    if (
      node.type === 'CallExpression' &&
      constants.get(nameOf(node.callee as Node)!)?.some(scope => scope.start <= node.start && node.end <= scope.end)
    )
      // A matcher that is an argument itself has no pattern form there.
      return (node.arguments as Node[]).every(
        arg => !usesExpect(arg) || (/^(ObjectExpression|ArrayExpression)$/.test(arg.type) && onlyPattern(arg)),
      )
    return !usesExpect(node)
  }
  /**
   * The kind of pattern that does the check of the arguments of a
   * spy check, or of an expected value, with a matcher in it:
   * `match`, or `matchOnly` if the value has an object literal.
   * Undefined if no pattern does the same check.
   */
  const patternArgs = (node: Node, args: Node[]): 'match' | 'matchOnly' | undefined => {
    if (!args.some(hasMatcher)) return undefined
    const found = args.every(exactPattern) ? 'match' : args.every(onlyPattern) ? 'matchOnly' : undefined
    if (found) patterns.add(node)
    if (found === 'matchOnly') {
      onlyPatterns.add(node)
      // A function or a RegExp in the expected value is a value.
      const parts = args.map(arg => valueParts(arg))
      if (parts.every(Boolean)) wrapValues(parts.flat() as Node[])
    }
    return found
  }
  /**
   * True if an argument of a spy check can not be a function or a
   * RegExp, at each depth. assert.wasCalledWith calls a function in
   * its pattern, and tests a string with a RegExp. jest compares the
   * two as values.
   */
  const safeArg = (node: Node | null): boolean => {
    if (!node) return false
    const matcher = matcherOf(node) ?? notMatcherOf(node)
    if (matcher) {
      if (!onlyPattern(node)) return false
      // The class of expect.any is not in the pattern, and the RegExp
      // of stringMatching tests a string in jest too.
      if (matcher.name === 'any' || (matcher.name === 'stringMatching' && matcher.args[0]!.regex)) return true
      return matcher.args.every(safeArg)
    }
    if (node.type === 'Literal') return !node.regex
    // Each of these gives text, a number, a bigint, or a boolean.
    if (/^(TemplateLiteral|UnaryExpression|BinaryExpression)$/.test(node.type)) return true
    if (/^TS(As|Satisfies|NonNull)Expression$/.test(node.type)) return safeArg(node.expression as Node)
    if (node.type === 'ArrayExpression')
      return (node.elements as (Node | null)[]).every(e => e?.type !== 'SpreadElement' && safeArg(e))
    if (node.type === 'ObjectExpression')
      return (node.properties as Node[]).every(
        p => p.type === 'Property' && p.kind === 'init' && !p.computed && !p.method && safeArg(p.value as Node),
      )
    return nameOf(node) === 'undefined'
  }
  /**
   * The parts of an argument of a spy check to put in
   * `any.deepEqual(...)`, so that `assert.wasCalledWith` compares
   * them as values: each part that `safeArg` does not accept, and
   * that has no matcher. Undefined if a part that is not safe has a
   * matcher.
   */
  const shorthands = new WeakSet<Node>()
  const valueParts = (node: Node, literal = false): Node[] | undefined => {
    if (safeArg(node)) return []
    const matcher = matcherOf(node) ?? notMatcherOf(node)
    if (matcher) {
      // The argument of objectContaining and arrayContaining stays a
      // literal: only the parts in it can change.
      const ok = onlyPattern(node) && /^(object|array)Containing$/.test(matcher.name) && matcher.args.length === 1
      return ok ? valueParts(matcher.args[0]!, true) : undefined
    }
    const parts =
      node.type === 'ArrayExpression' && (node.elements as (Node | null)[]).every(e => e && e.type !== 'SpreadElement')
        ? (node.elements as Node[]).map(e => valueParts(e))
        : node.type === 'ObjectExpression' &&
            (node.properties as Node[]).every(
              p => p.type === 'Property' && p.kind === 'init' && !p.computed && !p.method,
            )
          ? (node.properties as Node[]).map(p => {
              const found = valueParts(p.value as Node)
              if (p.shorthand && found?.length) shorthands.add(p.value as Node)
              return found
            })
          : undefined
    if (parts) return parts.every(Boolean) ? (parts.flat() as Node[]) : undefined
    return literal || hasMatcher(node) ? undefined : [node]
  }
  /** The names that the file gives to a function or to a spy. */
  let functionNames: Set<string> | undefined
  /**
   * True if a value in the pattern of `toMatchObject` is a function:
   * a function, or a name that the file gives to a function or to a
   * spy. `assert.match` calls such a function with the value.
   */
  const functionValue = (node: Node): boolean => {
    functionNames ??= new Set(
      [
        ...source.matchAll(
          /\bfunction\s+([\w$]+)|\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s+)?(?:function\b|\([^()]*\)\s*=>|[\w$]+\s*=>|(?:vi|jest)\.fn\()/g,
        ),
      ].map(m => (m[1] ?? m[2])!),
    )
    if (node.type === 'ObjectExpression')
      return (node.properties as Node[]).some(p => p.type === 'Property' && functionValue(p.value as Node))
    if (node.type === 'ArrayExpression') return (node.elements as (Node | null)[]).some(e => !!e && functionValue(e))
    return FUNCTION.has(node.type) || (node.type === 'Identifier' && functionNames.has(String(node.name)))
  }
  /** The `expect(...)` checks that stay as they are, with a TODO. */
  const keptExpects = new WeakSet<Node>()
  /** Puts each part in `any.deepEqual(...)`: see valueParts. */
  const deepEquals = new WeakSet<Node>()
  const wrapValues = (parts: Node[]): void => {
    for (const part of parts) {
      if (deepEquals.has(part)) continue
      deepEquals.add(part)
      // `{ a }` is `{ a: any.deepEqual(a) }`.
      replace(part.start, part.start, (shorthands.has(part) ? `${nameOf(part)}: ` : '') + 'any.deepEqual(')
      replace(part.end, part.end, ')')
    }
    if (parts.length) used.add('any')
  }
  /** True for a call on `expect(value)`: `expect(value).toBe(1)`. */
  const expectCall = (node: Node): boolean => {
    let callee = node.callee as Node
    let calls = 0
    while (callee.type === 'MemberExpression' || callee.type === 'CallExpression') {
      if (callee.type === 'CallExpression') calls++
      callee = (callee.type === 'MemberExpression' ? callee.object : callee.callee) as Node
    }
    return calls > 0 && roleOf(callee) === 'expect'
  }
  /** True if `node` has a call of `expect()` or of `assert` of the old tool. */
  const hasAssertion = (node: Node): boolean => {
    if (node.type === 'CallExpression') {
      let callee = node.callee as Node
      while (callee.type === 'MemberExpression') callee = callee.object as Node
      if (expectCall(node) || roleOf(callee) === 'assert') return true
    }
    return children(node).some(hasAssertion)
  }
  /** The names with a use in an `expect()` call, or in a call on one. */
  let checked: Set<string> | undefined
  /**
   * True if the file shows the comparison that gets the value of a
   * matcher: the matcher is in an `expect()` call or in a table of
   * `each`, or it is in the value of a name that such a call uses.
   */
  const seenUse = (path: Node[]): boolean => {
    if (!checked) {
      checked = new Set()
      const find = (node: Node, inExpect: boolean): void => {
        if (inExpect && node.type === 'Identifier') checked!.add(nameOf(node)!)
        for (const child of children(node))
          find(child, inExpect || (node.type === 'CallExpression' && expectCall(node)))
      }
      find(program, false)
    }
    return path.some(
      (n, i) =>
        (n.type === 'CallExpression' &&
          (expectCall(n) || nameOf(((n.callee as Node).property ?? n.callee) as Node) === 'each')) ||
        // The matcher is in the value of the name, not in an
        // argument of a call that makes the value.
        (n.type === 'VariableDeclarator' &&
          checked!.has(nameOf(n.id as Node)!) &&
          !path
            .slice(i + 1, -1)
            .some(inner => inner.type === 'CallExpression' && !matcherOf(inner) && !notMatcherOf(inner))),
    )
  }
  /** The function that gives true or false for a kind of pattern. */
  const IS = { match: 'isMatch', matchOnly: 'isMatchOnly' } as const

  /**
   * True if a matcher of `expect` in the arguments of a call is in
   * a pattern: the call becomes `assert.match`, `assert.throws`, or
   * `assert.rejects`, where a RegExp tests a string.
   */
  const inPattern = (path: Node[]): boolean => {
    for (let i = path.length - 2; i >= 0; i--) {
      if (patterns.has(path[i]!)) return true
      const callee = path[i]!.type === 'CallExpression' ? (path[i]!.callee as Node) : undefined
      if (callee?.type !== 'MemberExpression') continue
      let base = callee.object as Node
      while (base.type === 'MemberExpression' && /^(not|resolves|rejects)$/.test(String(nameOf(base.property as Node))))
        base = base.object as Node
      if (base.type === 'CallExpression' && roleOf(base.callee as Node) === 'expect')
        return /^(toMatchObject|toThrow|toThrowError)$/.test(String(nameOf(callee.property as Node)))
    }
    return false
  }

  // `const ATTR = { time: expect.any(Number) }` at the top level
  // becomes a pattern if it has a use, and each use of the name is
  // in an argument of a call that becomes a pattern.
  const USES = /^(toEqual|toStrictEqual|toMatchObject|toContainEqual|toHaveBeenCalledWith|toHaveBeenLastCalledWith)$/
  /**
   * True if `scope` has a use of the name in such an argument, and
   * each use in an `expect()` call is in one. A use outside an
   * `expect()` call gives the value to code that the command does
   * not see.
   */
  const patternUses = (name: string, scope: Node, declared: Node): boolean => {
    let fine = true
    let compared = false
    const find = (node: Node, pattern: boolean, inExpect: boolean): void => {
      if (node === declared) return
      if (nameOf(node) === name) {
        fine &&= pattern || !inExpect
        compared ||= pattern
      }
      const callee = node.type === 'CallExpression' ? (node.callee as Node) : undefined
      let base = callee?.type === 'MemberExpression' ? (callee.object as Node) : undefined
      if (base?.type === 'MemberExpression' && nameOf(base.property as Node) === 'not') base = base.object as Node
      const call =
        base?.type === 'CallExpression' &&
        roleOf(base.callee as Node) === 'expect' &&
        USES.test(String(nameOf(callee!.property as Node))) &&
        // The argument of toMatchObject is a pattern in each form.
        (nameOf(callee!.property as Node) === 'toMatchObject' || (node.arguments as Node[]).every(onlyPattern))
      const within = inExpect || (!!callee && expectCall(node))
      for (const child of children(node)) find(child, pattern || (call && child !== callee), within)
    }
    find(scope, false, false)
    return fine && compared
  }
  /**
   * The values that a function with a matcher returns. A matcher
   * that is not in one of them is in a value that the function
   * builds its result from: the function then has no `expect()`
   * call. Undefined for each other function.
   */
  const returned = (fn: Node): Node[] | undefined => {
    const body = fn.body as Node
    if (body.type !== 'BlockStatement') return hasMatcher(body) ? [body] : undefined
    const values: Node[] = []
    let outside = false
    const find = (node: Node): void => {
      if (node.type === 'ReturnStatement') {
        if (node.argument) values.push(node.argument as Node)
      } else if (FUNCTION.has(node.type) || node.type === 'FunctionDeclaration' || matcherOf(node)) {
        outside ||= hasMatcher(node)
      } else children(node).forEach(find)
    }
    children(body).forEach(find)
    const checks = (node: Node): boolean =>
      (node.type === 'CallExpression' && expectCall(node)) || children(node).some(checks)
    return (outside ? !checks(body) : values.some(hasMatcher)) ? values : undefined
  }
  // `const ATTR = { time: expect.any(Number) }` and `const span = id
  // => expect.objectContaining({ id })` become a pattern, and a
  // function that gives one. The name must have one declaration in
  // its block, and a use.
  const findPatterns = (node: Node, scope: Node, constant = false): void => {
    const within = node.type === 'BlockStatement' ? node : scope
    const [name, value, at] =
      node.type === 'VariableDeclarator' && constant
        ? [nameOf(node.id as Node), node.init as Node | null, node.id as Node]
        : node.type === 'FunctionDeclaration'
          ? [nameOf(node.id as Node), node, node.id as Node]
          : []
    const isFunction = !!value && (FUNCTION.has(value.type) || value === node)
    const values = isFunction ? returned(value!) : value && hasMatcher(value) ? [value] : undefined
    if (
      !ownAny &&
      name &&
      /^\w+$/.test(name) &&
      values?.every(onlyPattern) &&
      text(scope).match(new RegExp(`\\b(const|let|var|function|class)\\s+${name}\\b`, 'g'))?.length === 1
    ) {
      // A use can have a matcher in an argument of a call of the
      // name: the check of the uses reads the name as a pattern.
      const before = constants.get(name) ?? []
      constants.set(name, [...before, scope])
      if (patternUses(name, scope, at!)) {
        patterns.add(node)
        onlyPatterns.add(node)
      } else constants.set(name, before)
    }
    for (const child of children(node))
      findPatterns(child, within, node.type === 'VariableDeclaration' && node.kind === 'const')
  }
  findPatterns(program, program)
  for (const name of patterned) constants.set(name, [program])
  // A row of a table of `each` with a matcher: the name of its place
  // is a pattern in the function, if each use of the name is in an
  // argument of a call that becomes a pattern.
  const eachPatterns = (outer: Node): void => {
    const inner = outer.callee as Node | undefined
    const callee = inner?.type === 'CallExpression' ? (inner.callee as Node) : undefined
    const table = (inner?.arguments as Node[] | undefined)?.[0]
    const fn = (outer.arguments as Node[] | undefined)?.[1]
    if (
      outer.type === 'CallExpression' &&
      callee?.type === 'MemberExpression' &&
      nameOf(callee.property as Node) === 'each' &&
      table?.type === 'ArrayExpression' &&
      fn &&
      FUNCTION.has(fn.type) &&
      !ownAny
    ) {
      const rows = (table.elements as (Node | null)[]).filter(row => row?.type === 'ArrayExpression') as Node[]
      const value = (row: Node, at: number): Node | null | undefined => (row.elements as (Node | null)[])[at]
      const names = (fn.params as Node[]).map(nameOf)
      const places = names.map((_, at) => rows.some(row => value(row, at) && hasMatcher(value(row, at)!)))
      if (
        rows.length === (table.elements as Node[]).length &&
        places.includes(true) &&
        // Each matcher of the table is in a place with a name.
        !rows.some(row => (row.elements as (Node | null)[]).some((v, at) => v && hasMatcher(v) && !places[at])) &&
        places.every(
          (is, at) =>
            !is ||
            (names[at] !== undefined &&
              /^\w+$/.test(names[at]) &&
              rows.every(row => !value(row, at) || onlyPattern(value(row, at)!)) &&
              !new RegExp(`\\b(const|let|var|function|class)\\s+${names[at]}\\b`).test(text(fn.body as Node)) &&
              patternUses(names[at], fn.body as Node, fn)),
        )
      ) {
        places.forEach((is, at) => {
          if (is) constants.set(names[at]!, [...(constants.get(names[at]!) ?? []), fn.body as Node])
        })
        for (const row of rows.filter(row => hasMatcher(row))) {
          patterns.add(row)
          onlyPatterns.add(row)
        }
      }
    }
    children(outer).forEach(eachPatterns)
  }
  eachPatterns(program)

  /**
   * `vi.spyOn(o, 'k').mockImplementation(f)` becomes
   * `spyOn(o, 'k', f)`. `vi.fn().mockReturnValue(v)` becomes
   * `spy(() => v)`. Returns the nodes to walk next.
   */
  /**
   * The text before and after the one argument of a call such as
   * `mockReturnValue(v)` that makes the argument an implementation.
   */
  const implOf = (node: Node, method: string): [string, string] | undefined => {
    const value = (node.arguments as Node[])[0]
    const wrap = (
      {
        mockImplementation: ['', ''],
        mockReturnValue: ['() => ', ''],
        mockResolvedValue: ['async () => ', ''],
        mockRejectedValue: ['async () => { throw ', ' }'],
      } as Record<string, [string, string]>
    )[method.replace(/Once$/, '')]
    if (!wrap || !value || (node.arguments as Node[]).length !== 1) return undefined
    // The old spy keeps the value of the argument. Code that makes
    // a value or has an effect must run one time, at this place.
    // A new error, and a promise of Promise.resolve and
    // Promise.reject, are the same in each call.
    const plain = (n: Node): boolean =>
      n.type === 'NewExpression'
        ? String(nameOf(n.callee as Node)).endsWith('Error')
        : n.type === 'CallExpression' && /^Promise\.(resolve|reject)$/.test(text(n.callee as Node))
    const runs = (n: Node): boolean =>
      plain(n)
        ? (n.arguments as Node[]).some(runs)
        : /^(Call|New|TaggedTemplate|Await|Yield|Assignment|Update)Expression$/.test(n.type) ||
          (!FUNCTION.has(n.type) && children(n).some(runs))
    if (!method.startsWith('mockImplementation') && runs(value)) {
      const name = wrap[1] ? 'error' : 'value'
      return [`(${name} => ${wrap[0]}${name}${wrap[1]})(`, ')']
    }
    // `() => {}` with an object in it is a block, also for `{} as T`.
    return !method.startsWith('mockImplementation') && source[value.start] === '{' && !wrap[1]
      ? [wrap[0] + '(', ')']
      : wrap
  }
  /**
   * `s.mockReturnValueOnce(a).mockReturnValue(b)` as a statement:
   * the calls from the first one, with the spy. `Once` calls add to
   * `next` of the spy, and each other call sets `impl`.
   */
  const implChain = (node: Node): { root: Node; links: Node[] } | undefined => {
    const links: Node[] = []
    let root = node
    for (;;) {
      const callee = root.callee as Node | undefined
      const method =
        callee?.type === 'MemberExpression' && !callee.computed ? nameOf(callee.property as Node) : undefined
      if (root.type !== 'CallExpression' || !method || !implOf(root, method)) break
      links.unshift(root)
      root = callee!.object as Node
    }
    return links.length ? { root, links } : undefined
  }
  const methodOf = (call: Node): string => nameOf((call.callee as Node).property as Node)!
  /**
   * The names that the file declares one time, as a spy with no
   * implementation: `const s = vi.fn()`.
   */
  let plain: Set<string> | undefined
  const plainSpies = (): Set<string> => {
    if (plain) return plain
    const count = new Map<string, boolean>()
    const find = (node: Node): void => {
      const name = node.type === 'VariableDeclarator' ? nameOf(node.id as Node) : undefined
      const init = node.init as Node | undefined
      if (name !== undefined)
        count.set(
          name,
          !count.has(name) &&
            init?.type === 'CallExpression' &&
            makes(init) === 'spy' &&
            !(init.arguments as Node[]).length,
        )
      children(node).forEach(find)
    }
    find(program)
    return (plain = new Set([...count].filter(([, is]) => is).map(([name]) => name)))
  }
  /**
   * The names that are a spy in each declaration of the file:
   * `const s = vi.fn()`, also with a cast or an implementation.
   */
  let spies: Set<string> | undefined
  const fileSpy = (node: Node): boolean => {
    if (!spies) {
      const all = new Map<string, boolean>()
      const find = (node: Node): void => {
        const name = node.type === 'VariableDeclarator' ? nameOf(node.id as Node) : undefined
        let init = node.init as Node | undefined
        while (init?.type === 'TSAsExpression') init = init.expression as Node
        if (init?.type === 'CallExpression') init = implChain(init)?.root ?? init
        if (name !== undefined) all.set(name, all.get(name) !== false && !!init && makes(init) === 'spy')
        children(node).forEach(find)
      }
      find(program)
      spies = new Set([...all].filter(([, is]) => is).map(([name]) => name))
    }
    return node.type === 'Identifier' && spies.has(nameOf(node)!)
  }
  /**
   * True if the name is a `spyOn` spy of ubq: a `const` of a block
   * around the code, with a `vi.spyOn()` call that the command
   * changes.
   */
  const methodSpy = (name: string | undefined, path: Node[]): boolean => {
    const one = path
      .toReversed()
      .flatMap(block => (Array.isArray(block.body) ? (block.body as Node[]) : []))
      .filter(line => line.type === 'VariableDeclaration' && line.kind === 'const')
      .flatMap(line => line.declarations as Node[])
      .find(one => nameOf(one.id as Node) === name)
    let init = one?.init as Node | undefined
    if (init?.type === 'CallExpression') init = implChain(init)?.root ?? init
    return !!init && makes(init) === 'spyOn' && !namespaceSpy(init) && !accessorSpy(init)
  }
  /** The names of a node: each identifier in it. */
  const namesIn = (node: Node): string[] =>
    node.type === 'Identifier' ? [nameOf(node)!] : children(node).flatMap(namesIn)
  /**
   * The text of the implementation that `mockReset` gives to a spy
   * with this name: `undefined` for a spy with no implementation,
   * the only declaration of the name in the file, or a `const` of
   * a block around the code. For a `const s = vi.fn(impl)` of a
   * block around the code, vitest gives `impl`, and jest gives none.
   * Undefined if the command cannot see the first implementation.
   * The lines of the text have the indent `indent`.
   */
  const resetImpl = (name: string | undefined, path: Node[], indent: string): string | undefined => {
    if (name === undefined) return undefined
    const block = path.findLastIndex(
      block =>
        Array.isArray(block.body) &&
        (block.body as Node[]).some(
          line =>
            line.type === 'VariableDeclaration' &&
            (line.declarations as Node[]).some(one => nameOf(one.id as Node) === name),
        ),
    )
    const near = (path[block]?.body as Node[] | undefined)?.find(
      line =>
        line.type === 'VariableDeclaration' &&
        (line.declarations as Node[]).some(one => nameOf(one.id as Node) === name),
    )
    let init = (near?.declarations as Node[] | undefined)?.find(one => nameOf(one.id as Node) === name)?.init as
      | Node
      | undefined
    const first = framework === 'vitest' || framework === 'jest'
    // `vi.fn(impl).mockReturnValue(v)`, `vi.fn() as Mock`: the reset
    // drops each implementation that a later call gave.
    while (first && init?.type === 'TSAsExpression') init = init.expression as Node
    if (first && init?.type === 'CallExpression') init = implChain(init)?.root ?? init
    const given = init?.type === 'CallExpression' && makes(init) === 'spy' ? (init.arguments as Node[]) : undefined
    if (near?.kind === 'const' && given) {
      if (!given.length || framework === 'jest') return 'undefined'
      // A name of the implementation must be the same variable at
      // the reset: no function or block between them declares it.
      // A name of the old tool has no meaning in the new text.
      const [impl] = given
      const inner = new Set(
        path
          .slice(block + 1)
          .flatMap(n => [
            ...((n.params as Node[] | undefined) ?? []).flatMap(namesIn),
            ...(Array.isArray(n.body) ? (n.body as Node[]) : [])
              .filter(line => /^(Variable|Function|Class)Declaration$/.test(line.type))
              .flatMap(line =>
                ((line.declarations as Node[] | undefined) ?? [line]).flatMap(one => namesIn(one.id as Node)),
              ),
          ]),
      )
      if (
        framework === 'vitest' &&
        given.length === 1 &&
        impl!.type !== 'SpreadElement' &&
        !namesIn(impl!).some(n => inner.has(n) || roles.has(n))
      )
        return text(impl!).replaceAll(`\n${indentAt(near.start)}`, `\n${indent}`)
      return undefined
    }
    return plainSpies().has(name) ? 'undefined' : undefined
  }
  /**
   * The time limit of `vi.waitUntil(fn, limit)`: a number, or the
   * `timeout` of an object. False for each other form.
   */
  const untilLimit = (node: Node): Node | undefined | false => {
    const options = (node.arguments as Node[])[1]
    let ms = options
    if (options?.type === 'ObjectExpression') {
      const properties = options.properties as Node[]
      if (properties.some(p => p.type !== 'Property' || p.computed)) return false
      ms = properties.find(p => nameOf(p.key as Node) === 'timeout')?.value as Node | undefined
    }
    return !ms || (ms.type === 'Literal' && typeof ms.value === 'number') ? ms : false
  }
  /** The options of `assert.eventually` for a limit above its 2000 ms. */
  const untilOptions = (node: Node): string => {
    const ms = untilLimit(node)
    return ms && (ms.value as number) > 2000 ? `, { timeout: ${text(ms)} }` : ''
  }
  /**
   * True for `await vi.waitUntil(fn)` as a statement, with no time
   * limit or a number, in a file with no fake timers:
   * `assert.eventually` then waits for the same thing. With fake
   * timers, vitest moves the clock at each call of `fn`.
   */
  const untilTruthy = (node: Node, path: Node[]): boolean => {
    const [fn, , ...rest] = node.arguments as Node[]
    return (
      !!fn &&
      !rest.length &&
      FUNCTION.has(fn.type) &&
      !(fn.params as Node[]).length &&
      untilLimit(node) !== false &&
      path.at(-2)?.type === 'AwaitExpression' &&
      path.at(-3)?.type === 'ExpressionStatement' &&
      !/useFakeTimers/.test(source)
    )
  }
  /**
   * `await vi.waitFor(() => expect(a).toHaveLength(1))`, with the
   * limits of `untilTruthy`: the value that the function of
   * `assert.eventually` gives, as the text after the subject, and
   * the pattern. Undefined for each other check.
   */
  const untilCheck = (node: Node, path: Node[]): { subject: Node; value: string; pattern: string } | undefined => {
    if (!untilTruthy(node, path)) return undefined
    const fn = (node.arguments as Node[])[0]!
    let check = fn.body as Node
    if (check.type === 'BlockStatement') {
      const lines = check.body as Node[]
      if (lines.length !== 1 || lines[0]!.type !== 'ExpressionStatement') return undefined
      check = lines[0]!.expression as Node
    }
    const callee = check.type === 'CallExpression' ? (check.callee as Node) : undefined
    const base = callee?.type === 'MemberExpression' && !callee.computed ? (callee.object as Node) : undefined
    if (base?.type !== 'CallExpression' || roleOf(base.callee as Node) !== 'expect') return undefined
    const [subject, more] = base.arguments as Node[]
    const [target, extra] = check.arguments as Node[]
    if (!subject || more || extra || !SIMPLE.has(subject.type) || realImport(subject)) return undefined
    // A number, text, or a path of names: the pattern has no call.
    const plain = !!target && ((target.type === 'Literal' && !target.regex) || plainPath(target))
    const method = nameOf(callee!.property as Node)
    // The parameter of a function in a pattern has the type unknown,
    // so a comparison is in the value, and the pattern is true.
    if (method === 'toHaveBeenCalled' && !target) return { subject, value: '.calls.length > 0', pattern: 'true' }
    if (!plain) return undefined
    const pattern = text(target)
    if (method === 'toHaveLength') return { subject, value: '.length', pattern }
    if (method === 'toHaveBeenCalledTimes') return { subject, value: '.calls.length', pattern }
    if (method === 'toBe' && target.type === 'Literal') return { subject, value: '', pattern }
    if (method === 'toBeGreaterThan') return { subject, value: ` > ${pattern}`, pattern: 'true' }
    // Text has the text in it, and a list has the element.
    if (method === 'toContain' && typeof target.value === 'string')
      return { subject, value: `.includes(${pattern})`, pattern: 'true' }
    return undefined
  }
  const spyChain = (node: Node, made: Node, method: string): Node[] | undefined => {
    const value = (node.arguments as Node[])[0]!
    const wrap = implOf(node, method)
    if (!wrap || made.type !== 'CallExpression' || method.endsWith('Once')) return undefined
    const callee = made.callee as Node
    const inner = made.arguments as Node[]
    const name = makes(made)
    if (!name || inner.length !== (name === 'spy' ? 0 : 2)) return undefined
    let [before, after] = wrap
    // `vi.fn<F>()` keeps its type. With no type, the old spy took
    // any arguments, and so does the new one.
    const types = made.typeArguments as Node | undefined
    const empty = /^(async\s*)?(function\b[\s\w*]*)?\(\s*\)/.exec(text(value))
    if (name === 'spy' && typescript && !types)
      if (method.startsWith('mockImplementation')) {
        if (empty) replace(value.start + empty[0].length - 1, value.start + empty[0].length - 1, '..._args: any[]')
      } else before = before.replace('()', '(..._args: any[])')
    // `vi\n  .spyOn(o, 'k')\n  .mockImplementation(f)`: f moves to the line of `vi`.
    if (lineStart(value.start) !== lineStart(callee.start))
      shifts.push({
        start: value.start,
        end: value.end,
        by: indentAt(callee.start).length - indentAt(value.start).length,
      })
    replace(callee.start, callee.end, name)
    replace(inner.at(-1)?.end ?? types?.end ?? callee.end, value.start, (inner.length ? ', ' : '(') + before)
    replace(value.end, node.end, after + ')')
    used.add(name)
    changes++
    return [...inner, value]
  }

  /**
   * `s.mock.calls.length` becomes `s.calls.length`, and
   * `s.mock.calls[0][1]` becomes `s.calls[0].args[1]`. `path` ends
   * at the node of `s.mock`.
   */
  const spyCalls = (node: Node, path: Node[]): boolean => {
    const calls = path.at(-2)!
    const use = path.at(-3)
    if (nameOf(calls.property as Node) !== 'calls' || use?.type !== 'MemberExpression' || use.object !== calls)
      return false
    if (!use.computed) {
      if (nameOf(use.property as Node) !== 'length') return false
    } else {
      // `s.mock.calls[0]!` has one more node around it.
      const outer = path.at(-4)?.type === 'TSNonNullExpression' ? path.at(-4)! : use
      const next = path.at(outer === use ? -4 : -5)
      const optional = next?.type === 'MemberExpression' && next.object === outer && next.optional
      // An index of `calls` can be undefined for the type check.
      const sure = typescript && outer === use ? '!' : ''
      edits.push({ start: outer.end, end: outer.end, text: optional ? '?.args' : `${sure}.args` })
    }
    // From the name `mock`: the object can end with a `)`.
    replace((node.property as Node).start, calls.end, 'calls')
    changes++
    return true
  }

  // --- The rules ---
  /** Each node of a function body that is not in a function in it. */
  const ownNodes = (body: Node): Node[] => {
    const found: Node[] = []
    const walk = (n: Node): void => {
      found.push(n)
      if (!FUNCTION.has(n.type) && n.type !== 'FunctionDeclaration') for (const child of children(n)) walk(child)
    }
    for (const child of children(body)) walk(child)
    return found
  }
  /**
   * Playwright: `test.skip(condition, 'reason')` as a statement. In a
   * test, it is `if (condition) skip('reason')` with the `skip` of the
   * test. Out of a test, a hook does that for each test.
   */
  const skipCall = (n: Node): boolean => {
    const callee = n.type === 'CallExpression' ? (n.callee as Node) : undefined
    const args = (n.arguments ?? []) as Node[]
    return (
      callee?.type === 'MemberExpression' &&
      roleOf(callee.object as Node) === 'test' &&
      /^(skip|fixme)$/.test(String(nameOf(callee.property as Node))) &&
      !callee.computed &&
      args.length === 2 &&
      // A text is the name of a test: test.skip('name', fn).
      typeof args[0]!.value !== 'string' &&
      args[0]!.type !== 'TemplateLiteral' &&
      !args.some(a => a.type === 'SpreadElement' || FUNCTION.has(a.type))
    )
  }
  /** True if the test function has such a statement, and gets `skip`. */
  const wantsSkip = (fn: Node): boolean =>
    !declares('skip') &&
    ownNodes(fn.body as Node).some(n => n.type === 'ExpressionStatement' && skipCall(n.expression as Node))
  /**
   * True if the file has its own value with the name `browser`,
   * which hides the import. A comment, text, and the key of an
   * object do not.
   */
  let ownBrowser: boolean | undefined
  const hidesBrowser = (): boolean => {
    /** A function with the `browser` fixture: the name is its own. */
    const fixture = (n: Node): boolean =>
      FUNCTION.has(n.type) &&
      (n.params as Node[])[0]?.type === 'ObjectPattern' &&
      ((n.params as Node[])[0]!.properties as Node[]).some(
        p => p.type === 'Property' && nameOf(p.key as Node) === 'browser',
      )
    const find = (n: Node, parent?: Node): boolean =>
      !fixture(n) &&
      ((nameOf(n) === 'browser' &&
        n.type === 'Identifier' &&
        !(parent?.type === 'MemberExpression' && parent.property === n && !parent.computed) &&
        !(parent?.type === 'Property' && parent.key === n && !parent.computed && !parent.shorthand)) ||
        children(n).some(child => find(child, n)))
    return (ownBrowser ??= find(program))
  }
  /** The test functions whose parameters the command made again. */
  const fixed = new Set<Node>()
  /** The test calls that got an options object from a statement of the test. */
  const optioned = new Set<Node>()
  /**
   * Playwright: test(name, async ({ page }) => {}). The page is a
   * call of `browser()` now, at the start of the test. The context
   * and the request come from the page. With no page and no
   * context, the request is a call of `apiRequest()`. `baseURL`
   * and `browserName` are imports.
   */
  const pageFixtures = (call: Node, fn: Node, path: Node[]): void => {
    const body = fn.body as Node
    const first = (fn.params as Node[])[0]!
    const names =
      first.type === 'ObjectPattern' && (fn.params as Node[]).length === 1
        ? (first.properties as Node[]).map(p =>
            p.type === 'Property' && !p.computed ? [nameOf(p.key as Node), nameOf(p.value as Node)] : [],
          )
        : undefined
    const local = (key: string): string | undefined => names?.find(([k]) => k === key)?.[1]
    if ((fn.params as Node[]).length > 1) todo(path, TODO.testInfo)
    /** The test has the request and no page: it needs no browser. */
    const alone = !!local('request') && !local('page') && !local('context')
    if (
      !names ||
      body.type !== 'BlockStatement' ||
      names.some(([key, value]) => !value || !/^(page|context|request|baseURL|browserName)$/.test(key!)) ||
      // A name of the file hides the import.
      (!alone && names.some(([key]) => key !== 'baseURL' && key !== 'browserName') && hidesBrowser()) ||
      (['baseURL', 'browserName'] as const).some(key => local(key) && declares(key)) ||
      (alone && declares('apiRequest'))
    )
      return todo(path, TODO.fixture)
    const lines: string[] = []
    if (local('page')) lines.push(`const ${local('page')} = await browser()`)
    // With no page of the test, the first of these opens one. A
    // context has the same request object as its page.
    const page = local('page') ?? '(await browser())'
    if (local('context')) lines.push(`const ${local('context')} = ${page}.context()`)
    if (alone) {
      browserValues.add('apiRequest')
      lines.push(`const ${local('request')} = await apiRequest()`)
    } else if (local('request')) lines.push(`const ${local('request')} = ${local('page') ?? local('context')}.request`)
    for (const key of ['baseURL', 'browserName'] as const) {
      if (!local(key)) continue
      browserValues.add(key)
      if (local(key) !== key) lines.push(`const ${local(key)} = ${key}`)
    }
    const opens = lines.some(line => line.includes('browser()'))
    const waits = opens || alone
    const inner = body.body as Node[]
    const indent = inner.length ? indentAt(inner[0]!.start) : `${indentAt(call.start)}  `
    // The form of the statements of the file.
    const end = /;\s*$/m.test(source) ? ';' : ''
    if (opens) usesBrowser = true
    if (lines.length) {
      edits.push({
        start: body.start + 1,
        end: body.start + 1,
        text:
          lines.map(line => `\n${indent}${line}${end}`).join('') + (inner.length ? '' : `\n${indentAt(call.start)}`),
      })
      if (waits && !fn.async && !madeAsync.has(fn)) {
        edits.push({ start: fn.start, end: fn.start, text: 'async ' })
        madeAsync.add(fn)
      }
    }
    const span = paramSpan(fn)!
    replace(span[0], span[1], wantsSkip(fn) ? '({ skip })' : '()')
    fixed.add(fn)
    changes++
  }

  /** A test or a group: `it(...)`, `test(...)`, `t.test(...)`, `describe(...)`. */
  const definition = (call: Node, path: Node[], kind: 'test' | 'describe', fromTap: boolean): void => {
    const args = call.arguments as Node[]
    const callee = call.callee as Node
    const fn = args.find(a => FUNCTION.has(a.type))
    let name: 'test' | 'describe' = kind
    if (kind === 'describe' && fn?.async && !fromTap) todo(path, TODO.asyncGroup)
    // ava: test(name, macro, value)
    if (!fn && framework === 'ava' && args.length > 1) todo(path, TODO.macro)
    if (fn) {
      const param = nameOf((fn.params as Node[])[0])
      const body = fn.body as Node
      if (fromTap && param) {
        roles.set(param, 'tap')
        const direct = body.type === 'BlockStatement' ? (body.body as Node[]) : []
        const isSub = (s: Node): boolean => {
          let e = s.type === 'ExpressionStatement' ? (s.expression as Node) : undefined
          if (e?.type === 'AwaitExpression') e = e.argument as Node
          const c = e?.type === 'CallExpression' ? (e.callee as Node) : undefined
          return (
            c?.type === 'MemberExpression' &&
            nameOf(c.object as Node) === param &&
            nameOf(c.property as Node) === 'test'
          )
        }
        // `for (const c of cases) t.test(c, ...)`: subtests in a loop.
        const subLoop = (s: Node): boolean => LOOP.test(s.type) && text(s).includes(`${param}.test(`)
        /** True if the code awaits, and not in a function that is in it. */
        const awaits = (n: Node): boolean =>
          n.type === 'AwaitExpression' ||
          children(n).some(c => !FUNCTION.has(c.type) && c.type !== 'FunctionDeclaration' && awaits(c))
        if (direct.some(s => isSub(s) || subLoop(s))) {
          name = 'describe'
          groupFunctions.add(fn)
          // Not the end or the plan of the parent: they go away.
          const rest = direct.filter(s => !isSub(s) && !subLoop(s) && !/^\s*\w+\.(end|plan)\(/.test(text(s)))
          // The rest of the body must be in a test.
          const own = rest.filter(s => mentions(s, param))
          // Also the loop itself: `for await (...) t.test(...)`.
          const waits = rest.some(awaits) || direct.some(s => s.type === 'ForOfStatement' && s.await === true)
          if (own.length) todo(path, TODO.subtests)
          // Code that does work, and that tap ran when the test ran.
          else if (rest.some(s => s.type === 'ExpressionStatement')) todo(path, TODO.describeBody)
          // The function of a describe is not async. With an await
          // in it, the function stays as it is until the TODO is done.
          if (waits) {
            // The first await, as the text of the TODO names it.
            const first = (n: Node): Node | undefined => {
              if (n.type === 'AwaitExpression' || (n.type === 'ForOfStatement' && n.await === true)) return n
              for (const c of children(n))
                if (!FUNCTION.has(c.type) && c.type !== 'FunctionDeclaration') {
                  const found = first(c)
                  if (found) return found
                }
            }
            const at = direct
              .filter(s => rest.includes(s) || (s.type === 'ForOfStatement' && s.await === true))
              .map(first)
              .find(n => n)!
            const code = source
              .slice(at.start, at.type === 'AwaitExpression' ? at.end : (at.body as Node).start)
              .replace(/\s+/g, ' ')
              .trim()
            todo(path, TODO.describeAwait(code.length > 60 ? code.slice(0, 57) + '...' : code))
          } else if (fn.async) {
            replace(fn.start, fn.start + 'async'.length + (source[fn.start + 5] === ' ' ? 1 : 0), '')
            // `await t.test(...)`: test() gives no promise.
            for (const s of direct) {
              const e = s.type === 'ExpressionStatement' ? (s.expression as Node) : undefined
              if (isSub(s) && e?.type === 'AwaitExpression') replace(e.start, (e.argument as Node).start, '')
            }
          }
        }
        // A test that ends in a callback returns a promise, and the
        // callback resolves it.
        const ends: Node[] = []
        let callback = false
        const find = (n: Node, depth: number): void => {
          const inner = FUNCTION.has(n.type) || n.type === 'FunctionDeclaration'
          // A parameter with the same name is a different test object.
          if (inner && (n.params as Node[]).some(p => nameOf(p) === param)) return
          const c = n.type === 'CallExpression' ? (n.callee as Node) : undefined
          if (
            c?.type === 'MemberExpression' &&
            nameOf(c.object as Node) === param &&
            nameOf(c.property as Node) === 'end' &&
            !(n.arguments as Node[]).length
          ) {
            ends.push(n)
            callback ||= depth > 0
          }
          for (const child of children(n)) find(child, depth + (inner ? 1 : 0))
        }
        find(body, 0)
        const span = paramSpan(fn)
        if (callback && name === 'test' && !fn.async && body.type === 'BlockStatement' && !mentions(body, 'this')) {
          const end = ['end', 'done', 'ended'].find(n => !mentions(program, n)) ?? 'endTest'
          for (const one of ends) endCalls.set(one, end)
          promised.add(fn)
          replace(fn.start, body.start, `() => new Promise${/\.[cm]?tsx?$/.test(file) ? '<void>' : ''}(${end} => `)
          edits.push({ start: body.end, end: body.end, text: ')' })
          changes++
        } else if (span) replace(span[0], span[1], '()')
      } else if (framework === 'playwright' && kind === 'test' && (fn.params as Node[]).length) {
        pageFixtures(call, fn, path)
      } else if (param && kind === 'test') {
        // The test object of node:test, or the done callback of jest.
        if (mentions(body, param))
          todo(
            path,
            framework === 'node:test' || framework === 'bun:test'
              ? TODO.context
              : framework === 'vitest'
                ? TODO.vitestContext
                : TODO.done,
          )
        else {
          const span = paramSpan(fn)
          if (span) replace(span[0], span[1], '()')
        }
      }
      // jest: it(name, fn, timeout)
      const after = args[args.indexOf(fn) + 1]
      if (after && args.indexOf(fn) === 1) {
        edits.push({ start: fn.start, end: fn.start, text: `{ timeout: ${text(after)} }, ` })
        replace(fn.end, after.end, '')
      }
    }
    for (const option of args.filter(a => a.type === 'ObjectExpression'))
      for (const prop of option.properties as Node[]) {
        const key = nameOf(prop.key as Node)
        const value = prop.value as Node | undefined
        if (
          key === 'skip' &&
          !(value?.type === 'Literal' && typeof value.value === 'string') &&
          value?.type !== 'TemplateLiteral'
        )
          todo(path, TODO.skip)
        if (key === 'only') todo(path, TODO.only)
        if (key === 'todo') todo(path, TODO.skip)
        // tap has options that ubq does not have: bail, jobs, buffered.
        if (fromTap && key && !/^(skip|only|todo|timeout)$/.test(key))
          todo(path, `ubq has the options skip, fails, and timeout. Remove "${key}" from the options of this test.`)
      }
    used.add(name)
    if (text(callee) !== name) changes++
    replace(callee.start, callee.end, name)
  }

  /**
   * `Deno.test(name, fn)`, `Deno.test(name, options, fn)`,
   * `Deno.test({ name, fn })`, `Deno.test(options, fn)`, and
   * `Deno.test(function name() {})` become `test(name, fn)`. The
   * option `ignore` becomes `skip`. ubq has no check for open
   * resources, so the `sanitize` options go.
   */
  const denoTest = (node: Node, path: Node[]): Node[] | undefined => {
    const args = node.arguments as Node[]
    const mode = /\.(only|ignore)$/.exec(text(node.callee as Node))?.[1]
    const options = args.find(a => a.type === 'ObjectExpression')
    const props = (options?.properties ?? []) as Node[]
    const prop = (key: string): Node | undefined =>
      props.find(p => p.type === 'Property' && !p.computed && nameOf(p.key as Node) === key)
    const title = args[0] !== options && !FUNCTION.has(args[0]!.type) ? args[0] : undefined
    const fn = args.find(a => FUNCTION.has(a.type)) ?? (prop('fn')?.value as Node | undefined)
    const name = title
      ? text(title)
      : prop('name')
        ? text(prop('name')!.value as Node)
        : nameOf(fn?.id as Node | undefined) && `'${nameOf(fn!.id as Node)}'`
    if (!fn || !FUNCTION.has(fn.type) || !name || props.some(p => p.type !== 'Property' || p.computed)) {
      todo(path, TODO.denoTest)
      return undefined
    }
    const out: string[] = mode === 'ignore' ? ["skip: 'ignore'"] : []
    if (mode === 'only') todo(path, TODO.only)
    for (const p of props) {
      const key = nameOf(p.key as Node) ?? String((p.key as Node).value)
      const value = p.value as Node
      const off = value.type === 'Literal' && value.value === false
      if (key === 'name' || key === 'fn' || /^sanitize(Ops|Resources|Exit)$/.test(key)) continue
      if (key === 'only') {
        if (!off) todo(path, TODO.only)
      } else if (key === 'ignore') {
        const words = text(value)
        const reason = words.replace(/\s+/g, ' ').replace(/[\\']/g, '\\$&')
        if (value.type === 'Literal' && value.value === true) out.push("skip: 'ignore'")
        else if (!off) out.push(`skip: ${/^[\w.$]+$/.test(words) ? words : `(${words})`} ? '${reason}' : false`)
      } else
        todo(path, `ubq has no "${key}" option of a test. Remove it, or give the test what it needs in an other way.`)
    }
    // { fn() {} }: the method becomes an arrow function.
    const method = !!prop('fn')?.method
    replace(
      node.start,
      fn.start,
      `test(${name}, ${out.length ? `{ ${out.join(', ')} }, ` : ''}${method && fn.async ? 'async ' : ''}`,
    )
    if (method) edits.push({ start: (fn.body as Node).start, end: (fn.body as Node).start, text: '=> ' })
    replace(fn.end, node.end, ')')
    used.add('test')
    changes++
    // The test object of Deno: only assertSnapshot(t, value) needs it.
    const param = (fn.params as Node[])[0]
    if (param) {
      const body = text(fn.body as Node)
      const word = nameOf(param)?.replace(/\$/g, '\\$')
      const count = (pattern: string): number => body.match(new RegExp(pattern, 'g'))?.length ?? 0
      if (word && count(`(?<![\\w$.])${word}(?![\\w$])`) === count(`\\bassertSnapshot\\(\\s*${word}\\s*,`)) {
        const span = paramSpan(fn)!
        replace(span[0], span[1], '()')
      } else todo(path, /\.step\(/.test(body) ? TODO.denoStep : TODO.context)
    }
    return [fn]
  }

  /**
   * True if the innermost function of the path is the function of a
   * test, also of `it.each(table)`, or of a `beforeEach` hook, and
   * not of a group.
   */
  const inTestFunction = (path: Node[]): boolean => {
    const at = path.findLastIndex(n => FUNCTION.has(n.type) || n.type === 'FunctionDeclaration')
    const fn = path[at]
    const owner = path[at - 1]
    if (!fn || groupFunctions.has(fn) || owner?.type !== 'CallExpression') return false
    const callee = owner.callee as Node
    let root = callee
    while (root.type === 'MemberExpression' || root.type === 'CallExpression')
      root = (root.type === 'CallExpression' ? root.callee : root.object) as Node
    return (
      roleOf(root) === 'test' ||
      (framework === 'deno' && /^Deno\.test\b/.test(text(callee))) ||
      (roleOf(callee) === 'hook' && nameOf(callee) === 'beforeEach') ||
      tapTests.has(nameOf(callee) ?? '') ||
      (roleOf(root) === 'tap' && nameOf((callee as { property?: Node }).property) === 'test')
    )
  }

  /**
   * The text of a type: `<T>` gives T, and a name or a chain of names
   * gives `typeof name`. Undefined for other forms.
   */
  const typeText = (call: Node): string | undefined => {
    const types = (call.typeArguments as { params: Node[] } | undefined)?.params ?? []
    const args = call.arguments as Node[]
    if (types.length === 1 && !args.length) return text(types[0]!)
    const entity = (n: Node): boolean =>
      n.type === 'Identifier' || (n.type === 'MemberExpression' && !n.computed && entity(n.object as Node))
    if (!types.length && args.length === 1 && entity(args[0]!)) return `typeof ${text(args[0]!)}`
  }

  /**
   * `assert.type<A, E>()` for `expectTypeOf(a).toEqualTypeOf<E>()`.
   * Undefined for other forms: they keep the TODO.
   */
  const typeAssertion = (node: Node): string | undefined => {
    if (node.type !== 'CallExpression') return undefined
    const callee = node.callee as Node
    const check = callee.type === 'MemberExpression' && !callee.computed ? nameOf(callee.property as Node) : undefined
    if (check !== 'toEqualTypeOf' && check !== 'toBeAny') return undefined
    const inner = callee.object as Node
    if (inner.type !== 'CallExpression' || leftNames.get(nameOf(inner.callee as Node)!) !== 'expectTypeOf')
      return undefined
    const actual = typeText(inner)
    // expectTypeOf(value).toBeAny()
    const expected = check === 'toBeAny' ? ((node.arguments as Node[]).length ? undefined : 'any') : typeText(node)
    return actual && expected && `assert.type<${actual}, ${expected}>()`
  }

  const walk = (node: Node, path: Node[]): void => {
    if (drop.has(node.start)) {
      if (node.type === 'Property') return removeProperty(node)
      if (node.type === 'ExpressionStatement' || node.type === 'VariableDeclaration') return removeLine(node)
    }
    path = [...path, node]
    let next: Node[] | undefined
    const parent = path.at(-2)
    /** True if the name is a value, and not the name of a key or of a property. */
    const reference =
      node.type === 'Identifier' &&
      !(parent?.type === 'MemberExpression' && parent.property === node && !parent.computed) &&
      !(parent?.key === node && !parent.computed && !parent.shorthand)
    if (esm && reference && nameOf(node) === 'require' && !declares('require')) todo(path, TODO.require)
    if (node.type === 'TryStatement' && node.handler && hasAssertion(node.block as Node)) todo(path, TODO.caught)
    // `waitFor(() => expect(...))` of Testing Library.
    const waits = node.type === 'CallExpression' ? nameOf(node.callee as Node) : undefined
    if (
      waits !== undefined &&
      (importedAs.get(waits) ?? waits) === 'waitFor' &&
      imported.get(waits)?.startsWith('@testing-library/') &&
      (node.arguments as Node[]).some(hasAssertion)
    )
      todo(path, TODO.polled)
    if (realTypes.has(node)) {
      replace(node.start, node.end, `${nameOf(node)!}Real`)
      changes++
    }
    // `RuleTester.afterAll = afterAll`: the hook of ubq.
    if (
      reference &&
      importedRoles.has(nameOf(node)!) &&
      roleOf(node) === 'hook' &&
      !(parent?.type === 'CallExpression' && parent.callee === node) &&
      !path.some(n => n.type === 'ImportDeclaration' || removed.includes(n))
    ) {
      replace(node.start, node.end, hookName(nameOf(node)!))
      used.add(hookName(nameOf(node)!))
      changes++
    }
    // `return it`, `const run = cond ? it : it.skip`: the test
    // function as a value, in a helper file.
    if (reference && importedRoles.has(nameOf(node)!) && /^(test|describe)$/.test(roleOf(node)!)) {
      let top = node
      let at = path.length - 2
      while (path[at]?.type === 'MemberExpression' && path[at]!.object === top) top = path[at--]!
      const user = path[at]
      const called =
        (user?.type === 'CallExpression' && user.callee === top) ||
        (user?.type === 'TaggedTemplateExpression' && user.tag === top)
      const hidden =
        path.some(n => n.type === 'ImportDeclaration' || removed.includes(n)) ||
        path.some(
          n =>
            (FUNCTION.has(n.type) || n.type === 'FunctionDeclaration') &&
            (n.params as Node[]).some(p => declared(p).includes(nameOf(node)!)),
        )
      if (!called && !hidden) {
        const role = roleOf(node) as 'test' | 'describe'
        replace(node.start, node.end, role)
        used.add(role)
        if (nameOf(node) !== role) changes++
        if (top !== node) {
          const method = nameOf((top as Node & { property: Node }).property)
          todo(path, method && /^fail(s|ing)?$/.test(method) ? TODO.failsValue : TODO.testValue)
        }
      }
    }
    const typeCheck = typeAssertion(node)
    if (typeCheck) {
      replace(node.start, node.end, typeCheck)
      used.add('assert')
      changes++
      return
    }
    if (reference && leftNames.has(nameOf(node)!) && !path.some(n => removed.includes(n))) {
      const name = leftNames.get(nameOf(node)!)!
      const [fn, ...rest] = (
        parent?.type === 'CallExpression' && parent.callee === node ? parent.arguments : []
      ) as Node[]
      // onTestFinished(fn): the function runs when the test ends,
      // after the afterEach hooks, as a cleanup function does.
      if (
        name === 'onTestFinished' &&
        fn &&
        !rest.length &&
        !(FUNCTION.has(fn.type) && (fn.params as Node[]).length) &&
        !declares('cleanup')
      ) {
        replace(node.start, node.end, 'cleanup')
        used.add('cleanup')
        changes++
      } else if (
        name === 'onTestFailed' &&
        nameOf(node) === name &&
        fn &&
        !rest.length &&
        !(FUNCTION.has(fn.type) && (fn.params as Node[]).length)
      ) {
        // ubq has a function with this name, and it gets no argument.
        used.add('onTestFailed')
        changes++
      } else todo(path, LEFT[name] ?? `ubq has no ${name}.`)
    }
    const oldType = node.type === 'TSTypeReference' ? (nameOf(node.typeName as Node) ?? '') : ''
    if ((toolTypes.has(oldType) || keptTypes.has(oldType)) && !removedCasts.has(node)) {
      // `Mock`, `Mock<any>`, and `Mock<F>` with the type of a
      // function: the type `Spy` of ubqtest.
      const name = oldType
      const typed = (node.typeArguments as { params: Node[] } | undefined)?.params ?? []
      if (
        /^Mock(Instance|edFunction)?$/.test(toolTypes.get(name) ?? keptTypes.get(name)!) &&
        typed.length < 2 &&
        !/^TS(Tuple|Array)Type$/.test(typed[0]?.type ?? '') &&
        !/\bSpy\b/.test(source)
      ) {
        replace((node.typeName as Node).start, (node.typeName as Node).end, 'Spy')
        if (typed[0]?.type === 'TSAnyKeyword') replace((node.typeName as Node).end, node.end, '')
        spyTypes.set(name, (spyTypes.get(name) ?? 0) + 1)
        used.add('type Spy')
        changes++
        // The import of the name has the TODO of a kept type.
      } else if (toolTypes.has(name)) todo(path, TODO.mockType)
    }
    // ReturnType<typeof vi.fn>, ReturnType<typeof vi.spyOn>
    if (
      node.type === 'TSTypeReference' &&
      /^ReturnType<typeof \w+\.(fn|spyOn)>$/.test(text(node)) &&
      roleOf((((node.typeArguments as { params: Node[] }).params[0] as Node).exprName as Node).left as Node) === 'vi' &&
      !/\bSpy\b/.test(source)
    ) {
      replace(node.start, node.end, 'Spy')
      used.add('type Spy')
      changes++
      return
    }
    // chromium.launch() of the Playwright library, with any test tool.
    if (node.type === 'CallExpression') {
      const callee = node.callee as Node
      if (
        callee.type === 'MemberExpression' &&
        nameOf(callee.property as Node) === 'launch' &&
        launchers.has(nameOf(callee.object as Node)!)
      )
        todo(path, TODO.launch)
    }
    // jest.Mocked<Service>, vi.Mock: a type of the old tool.
    if (node.type === 'TSQualifiedName' && roleOf(node.left as Node) === 'vi') todo(path, TODO.mockType)
    // process.env.NAME = 'text' in a test: env() puts the old value
    // back when the test ends.
    if (node.type === 'ExpressionStatement' && inTestFunction(path)) {
      const e = node.expression as Node
      const target = (e.type === 'UnaryExpression' && e.operator === 'delete' ? e.argument : e.left) as Node | undefined
      const value = e.type === 'AssignmentExpression' && e.operator === '=' ? (e.right as Node) : undefined
      const key = target?.type === 'MemberExpression' ? (target.property as Node) : undefined
      // process.env.NAME, process.env['NAME']
      const name =
        !key || text(target!.object as Node) !== 'process.env'
          ? undefined
          : !target!.computed
            ? nameOf(key)
            : key.type === 'Literal' && /^[A-Za-z_$][\w$]*$/.test(String(key.value))
              ? String(key.value)
              : undefined
      const plain =
        e.type === 'UnaryExpression'
          ? 'undefined'
          : (value?.type === 'Literal' && typeof value.value === 'string') ||
              (value?.type === 'TemplateLiteral' && !(value.expressions as Node[]).length)
            ? text(value)
            : undefined
      if (name && plain) {
        // The call has no type error: a comment that expects one goes.
        const above = lineStart(lineStart(node.start) - 1)
        if (/^\s*\/\/ *@ts-expect-error.*\n$/.test(source.slice(above, lineStart(node.start))))
          replace(above, lineStart(node.start), '')
        replace(e.start, e.end, `env({ ${name}: ${plain} })`)
        used.add('env')
        changes++
        return
      }
    }
    // t.jobs = 64
    if (node.type === 'AssignmentExpression') {
      const left = node.left as Node
      if (left.type === 'MemberExpression' && roleOf(left.object as Node) === 'tap') todo(path, TODO.tapSetting)
    }
    if (!compiler && node.type === 'TSEnumDeclaration' && !node.declare) todo(path, TODO.enum)
    if (!compiler && node.type === 'TSParameterProperty') todo(path, TODO.parameterProperty)
    const meta = esm && META.get(nameOf(node) ?? '')
    if (meta && !declares(nameOf(node)!)) {
      // { __dirname } has the name as its key and as its value.
      if (parent?.type === 'Property' && parent.shorthand) {
        if (parent.key === node) replace(node.start, node.end, `${nameOf(node)}: ${meta}`)
        changes++
      } else if (
        !(
          (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed) ||
          (parent?.type === 'Property' && parent.key === node && !parent.computed)
        )
      ) {
        replace(node.start, node.end, meta)
        changes++
      }
    }
    if (node.type === 'CallExpression') next = call(node, path)
    else if (node.type === 'MemberExpression') {
      // spy.mock.calls of jest and vitest
      const read =
        nameOf(node.property as Node) === 'mock' && parent?.type === 'MemberExpression' && parent.object === node
          ? (nameOf(parent.property as Node) ?? '')
          : ''
      if (/^(calls|results|lastCall)$/.test(read)) {
        if (spyCalls(node, path)) {
          // An index or the length of the calls.
        } else if (read === 'results') todo(path, TODO.spyResults)
        else {
          // The list of the arguments of each call, and the last one.
          replace(
            (node.property as Node).start,
            parent!.end,
            read === 'calls' ? 'calls.map(call => call.args)' : 'calls.at(-1)?.args',
          )
          changes++
        }
      } else if (/^(instances|contexts)$/.test(read)) {
        // Each call of a spy has its `this` value.
        replace((node.property as Node).start, parent!.end, 'calls.map(call => call.this)')
        changes++
      } else if (read === 'settledResults') todo(path, TODO.spyResults)
      else if (read === 'invocationCallOrder') todo(path, TODO.callOrder)
      // mock.timers.enable() of node:test
      else if (roleOf(node.object as Node) === 'mock' && nameOf(node.property as Node) === 'timers')
        todo(path, TODO.timers)
    } else if (node.type === 'TaggedTemplateExpression') {
      // it.each`a | b`
      const tag = node.tag as Node
      const owner = tag.type === 'MemberExpression' ? roleOf(tag.object as Node) : undefined
      if ((owner === 'test' || owner === 'describe') && nameOf(tag.property as Node) === 'each') {
        if (eachTemplate(node, path, owner)) changes++
        else todo(path, owner === 'describe' ? TODO.eachGroup : TODO.each)
        used.add(owner)
      }
    } else if (node.type === 'Identifier' && roleOf(node) === 'tap') {
      // helper(t, value)
      const parent = path.at(-2)
      if (parent?.type === 'CallExpression' && (parent.arguments as Node[]).includes(node))
        passes.push({ arg: node, call: parent, path })
      else if (
        parent?.type === 'MemberExpression' &&
        parent.object === node &&
        nameOf(parent.property as Node) === 'context'
      )
        todo(path, TODO.avaContext)
    }
    for (const child of next ?? children(node)) walk(child, path)
  }

  /** Changes a call. Returns the nodes to walk next, or undefined for all children. */
  const call = (node: Node, path: Node[]): Node[] | undefined => {
    const callee = node.callee as Node
    const args = node.arguments as Node[]
    const role = roleOf(callee)
    // fail('text') is a global of jest.
    if (framework === 'jest' && nameOf(callee) === 'fail' && !declares('fail') && args.length < 2)
      return rewrite(node, args.length ? 'assert.fail($0)' : "assert.fail('fail')", args)
    if (role === 'test' || role === 'describe') {
      definition(node, path, role, tapTests.has(nameOf(callee)!))
      return args
    }
    if (framework === 'deno' && /^Deno\.test(\.(only|ignore))?$/.test(text(callee))) return denoTest(node, path)
    // spyOn(object, key) and mock(fn) of bun:test
    if (role === 'spyOn') {
      const real = namespaceSpy(node)
      if (real) todo(path, real)
      else if (accessorSpy(node)) todo(path, TODO.accessor)
      else {
        replace(callee.start, callee.end, 'spyOn')
        used.add('spyOn')
        changes++
      }
      return undefined
    }
    if (role === 'mock') {
      replace(callee.start, callee.end, 'spy')
      used.add('spy')
      changes++
      return undefined
    }
    if (role === 'hook') {
      if (restoresOnly(args[0], hasClock(path)) && removeStatement(path)) return []
      const restore = restoreCall(args[0])
      if (restore)
        todo(
          path,
          `If this only puts spies back, delete it, each assignment to ${restore}, and each call of ${restore}() or of the function that was assigned. Then remove that function from the helper that gives it. A spyOn spy goes back when its test ends, and a second spyOn on a key replaces the first.`,
        )
      hookCall(path, callee, args)
      return undefined
    }
    if (role === 'assert') {
      // `import * as check from 'node:assert'`: the name goes away
      // with the import.
      replace(callee.start, callee.end, 'assert')
      used.add('assert')
      return undefined
    }
    if (role?.startsWith('assert.')) return assertCall(node, path, role.slice('assert.'.length))
    if (role?.startsWith('cf.')) {
      const name = role.slice('cf.'.length)
      const to = WORKERS[name]!
      const first = args[0]
      if (name === 'waitOnExecutionContext' && first) {
        // waitOnExecutionContext(ctx) becomes ctx.settled()
        const wrap = !SIMPLE.has(first.type)
        replace(node.start, first.start, wrap ? '(' : '')
        replace(first.end, node.end, `${wrap ? ')' : ''}.settled()`)
      } else if (name === 'applyD1Migrations') {
        // applyD1Migrations(env.DB, env.TEST_MIGRATIONS) becomes migrate('DB')
        const binding =
          first?.type === 'MemberExpression' && !first.computed ? nameOf(first.property as Node) : undefined
        if (!binding) {
          todo(
            path,
            "Use migrate('DB') of 'ubqtest/workers', with the name of the D1 binding. It applies the files of migrations_dir in the wrangler config.",
          )
          return undefined
        }
        replace(node.start, node.end, `migrate('${binding}')`)
        workersUsed.add(to)
        changes++
        return []
      } else if (name === 'waitOnExecutionContext') {
        todo(path, 'Use the settled() method of the context: await ctx.settled().')
        return undefined
      } else replace(callee.start, callee.end, to)
      if (name !== 'waitOnExecutionContext') workersUsed.add(to)
      changes++
      return args
    }
    if (callee.type !== 'MemberExpression' || callee.computed) return undefined
    const object = callee.object as Node
    const named = nameOf(callee.property as Node)
    if (!named) return undefined
    const method = ALIAS[named] ?? named
    // expect.not.stringContaining('text') is a matcher of expect too.
    const negated =
      object.type === 'MemberExpression' &&
      nameOf(object.property as Node) === 'not' &&
      roleOf(object.object as Node) === 'expect'
    // ava: test.serial.only(name, fn), test.after.always(fn)
    const first = object.type === 'MemberExpression' ? (object.object as Node) : object
    const ofTap = roleOf(first) === 'test' && tapTests.has(nameOf(first)!)
    const middle = first === object ? undefined : nameOf(object.property as Node)
    if (ofTap && (HOOKS.has(method) || (middle && HOOKS.has(middle)))) {
      hookCall(path, callee, args, HOOKS.has(method) ? method : middle!)
      return undefined
    }
    if (ofTap && !middle && method === 'serial') {
      definition(node, path, 'test', true)
      return args
    }
    const owner = negated ? 'expect' : ofTap && middle === 'serial' ? 'test' : roleOf(object)
    // The test object of a test with a modifier: test.only(name, t => {})
    if (ofTap) {
      const fn = args.find(a => FUNCTION.has(a.type))
      const param = nameOf((fn?.params as Node[] | undefined)?.[0])
      const span = param && paramSpan(fn!)
      if (param) roles.set(param, 'tap')
      if (span) replace(span[0], span[1], '()')
    }

    if (framework === 'playwright') {
      // test.describe(name, fn), test.describe.serial(name, fn)
      const group = (n: Node): boolean =>
        n.type === 'MemberExpression' &&
        roleOf(n.object as Node) === 'test' &&
        nameOf(n.property as Node) === 'describe'
      if (group(callee) || (group(object) && (method === 'serial' || method === 'parallel'))) {
        definition(node, path, 'describe', false)
        return args
      }
      // test.describe.configure({ mode: 'serial' }): the tests of a
      // file of ubq run one at a time, in their order.
      if (group(object) && method === 'configure') {
        const props = args.length === 1 && args[0]!.type === 'ObjectExpression' ? (args[0]!.properties as Node[]) : []
        const serial =
          props.length === 1 &&
          props[0]!.type === 'Property' &&
          nameOf(props[0]!.key as Node) === 'mode' &&
          (props[0]!.value as Node).value === 'serial'
        if (serial && removeStatement(path)) {
          changes++
          return []
        }
        todo(path, TODO.configure)
        return undefined
      }
      const name =
        (args[0]?.type === 'Literal' && typeof args[0].value === 'string') || args[0]?.type === 'TemplateLiteral'
      const parent = path.at(-2)
      const statement = parent?.type === 'ExpressionStatement' ? parent : undefined
      if (owner === 'test' && statement && skipCall(node) && !declares('skip')) {
        const at = path.findLastIndex(n => FUNCTION.has(n.type) || n.type === 'FunctionDeclaration')
        const fn = at < 0 ? undefined : path[at]!
        const outer = fn && path[at - 1]
        const call = outer?.type === 'CallExpression' ? (outer.callee as Node) : undefined
        const condition = text(args[0]!)
        const reason = text(args[1]!)
        // The function of a test: test(name, fn), test.only(name, fn).
        const ofTest =
          call &&
          (roleOf(call) === 'test' || (call.type === 'MemberExpression' && roleOf(call.object as Node) === 'test')) &&
          !group(call) &&
          !HOOKS.has(String(nameOf(call.property as Node | undefined)))
        const empty = fn && /\(\s*\)/.exec(source.slice(fn.start, (fn.body as Node).start))
        if (fn && ofTest && (fixed.has(fn) || (!(fn.params as Node[]).length && empty))) {
          if (!fixed.has(fn)) {
            replace(fn.start + empty!.index, fn.start + empty!.index + empty![0].length, '({ skip })')
            fixed.add(fn)
          }
          replace(node.start, node.end, `if (${condition}) skip(${reason})`)
          changes++
          return []
        }
        // At the top of the file, or of a group: for each test there.
        const top = path.at(-3)
        const block = top?.type === 'BlockStatement' ? path.at(-5) : undefined
        if (top?.type === 'Program' || (block?.type === 'CallExpression' && group(block.callee as Node))) {
          const indent = indentAt(statement.start)
          // The form of the statements of the file.
          const end = /;\s*$/m.test(source) ? ';' : ''
          replace(
            node.start,
            node.end,
            `beforeEach(({ skip }) => {\n${indent}  if (${condition}) skip(${reason})${end}\n${indent}})`,
          )
          used.add('beforeEach')
          changes++
          return []
        }
      }
      const stepFn = method === 'step' && owner === 'test' && args.length === 2 ? args[1]! : undefined
      const awaited = parent?.type === 'AwaitExpression' ? path.at(-3) : undefined
      const whole = awaited?.type === 'ExpressionStatement' ? awaited : !stepFn?.async ? statement : undefined
      // A step that is a statement: its code, in a block, with the
      // name in a comment.
      if (
        stepFn &&
        whole &&
        name &&
        FUNCTION.has(stepFn.type) &&
        !(stepFn.params as Node[]).length &&
        (stepFn.body as Node).type === 'BlockStatement' &&
        !/[\n\r]/.test(text(args[0]!)) &&
        !ownNodes(stepFn.body as Node).some(n => n.type === 'ReturnStatement' || n.type === 'ThisExpression')
      ) {
        const body = stepFn.body as Node
        const title = args[0]!.type === 'Literal' ? String(args[0]!.value) : text(args[0]!)
        replace(whole.start, body.start, `// ${title}\n${indentAt(whole.start)}`)
        replace(body.end, whole.end, '')
        changes++
        return body.body as Node[]
      }
      // A step whose value the code reads: a call of its function.
      if (
        stepFn &&
        name &&
        (stepFn.type === 'Identifier' ||
          (FUNCTION.has(stepFn.type) &&
            !(stepFn.params as Node[]).length &&
            !ownNodes(stepFn.body as Node).some(n => n.type === 'ThisExpression')))
      ) {
        const wrap = stepFn.type !== 'Identifier'
        // A statement must not start with a parenthesis.
        replace(node.start, stepFn.start, wrap ? (parent?.type === 'ExpressionStatement' ? 'void (' : '(') : '')
        replace(stepFn.end, node.end, wrap ? ')()' : '()')
        changes++
        return [stepFn]
      }
      // test.beforeAll(() => {}): a hook with no fixture.
      const hookFn = args.length === 1 && FUNCTION.has(args[0]!.type) ? args[0]! : undefined
      if (owner === 'test' && HOOKS.has(method) && hookFn && !(hookFn.params as Node[]).length && !declares(method)) {
        replace(callee.start, callee.end, method)
        used.add(method)
        changes++
        return args
      }
      // test.fail(true, 'reason') as a statement of a test with a
      // name and a function: the option of the test.
      const failed = path.at(-5)
      const failArgs = failed?.type === 'CallExpression' ? (failed.arguments as Node[]) : []
      if (
        owner === 'test' &&
        method === 'fail' &&
        statement &&
        args.length === 2 &&
        args[0]!.type === 'Literal' &&
        args[0]!.value === true &&
        args[1]!.type === 'Literal' &&
        typeof args[1]!.value === 'string' &&
        args[1]!.value &&
        roleOf(failed!.callee as Node) === 'test' &&
        failArgs.length === 2 &&
        failArgs[1] === path.at(-4) &&
        path.at(-3)?.type === 'BlockStatement' &&
        !optioned.has(failed!) &&
        removeStatement(path)
      ) {
        optioned.add(failed!)
        edits.push({ start: failArgs[0]!.end, end: failArgs[0]!.end, text: `, { fails: ${text(args[1]!)} }` })
        changes++
        return []
      }
      // test.setTimeout(60_000) as a statement of such a test: the
      // time limit of the test.
      if (
        owner === 'test' &&
        method === 'setTimeout' &&
        statement &&
        args.length === 1 &&
        args[0]!.type === 'Literal' &&
        typeof args[0]!.value === 'number' &&
        args[0]!.value > 0 &&
        failed?.type === 'CallExpression' &&
        roleOf(failed.callee as Node) === 'test' &&
        failArgs.length === 2 &&
        failArgs[1] === path.at(-4) &&
        path.at(-3)?.type === 'BlockStatement' &&
        !optioned.has(failed) &&
        removeStatement(path)
      ) {
        optioned.add(failed)
        edits.push({ start: failArgs[0]!.end, end: failArgs[0]!.end, text: `, { timeout: ${text(args[0]!)} }` })
        changes++
        return []
      }
      const hint =
        owner !== 'test'
          ? undefined
          : HOOKS.has(method)
            ? TODO.pageHook
            : method === 'step'
              ? TODO.step
              : method === 'use'
                ? TODO.use
                : method === 'setTimeout' || method === 'slow'
                  ? TODO.testTimeout
                  : (method === 'skip' || method === 'fixme') && !name
                    ? TODO.skipIn
                    : method === 'fail' && !name
                      ? TODO.failIn
                      : undefined
      if (hint) {
        todo(path, hint)
        return undefined
      }
    }
    if (owner === 'tap') return tapCall(node, path, method)
    if (owner === 'assert') return assertCall(node, path, method)
    if (owner === 'test' || owner === 'describe') {
      // it.skip, describe.only, test.todo, test.each
      const base = owner
      // it.for and describe.for are of vitest.
      const loop = method === 'each' || (method === 'for' && framework === 'vitest')
      let cause: true | string = ''
      const fn = args.find(a => FUNCTION.has(a.type))
      if (
        framework === 'playwright' &&
        owner === 'test' &&
        fn &&
        (fn.params as Node[]).length &&
        /^(skip|fixme|fail|only)$/.test(method)
      )
        pageFixtures(node, fn, path)
      if ((method === 'skip' || (method === 'fixme' && framework === 'playwright')) && args[0]) {
        replace(callee.start, callee.end, base)
        edits.push({ start: args[0].end, end: args[0].end, text: ", { skip: 'TODO(ubq): the reason' }" })
        todo(path, TODO.skip)
      } else if (
        base === 'test' &&
        (method === 'fails' || method === 'failing' || (method === 'fail' && framework === 'playwright')) &&
        args[0]
      ) {
        replace(callee.start, callee.end, base)
        edits.push({ start: args[0].end, end: args[0].end, text: ", { fails: 'TODO(ubq): the reason' }" })
        todo(path, TODO.fails)
      } else if (method === 'only') {
        replace(callee.start, callee.end, base)
        todo(path, TODO.only)
      } else if (method === 'todo' && args.length === 1) {
        replace(callee.start, callee.end, base)
        edits.push({ start: args[0]!.end, end: args[0]!.end, text: ", { skip: 'todo' }, () => {}" })
      } else if (loop && (cause = eachLoop(node, path, base, method)) === true) {
        used.add(base)
        changes++
        // The table can have a matcher of a pattern in it.
        return args
      } else if (skipOption(node, path, base, method)) {
        used.add(base)
        changes++
        return []
      } else {
        todo(
          path,
          loop
            ? `${base === 'describe' ? TODO.eachGroup : TODO.each}${cause ? ` ${cause}` : ''}`
            : method === 'runIf' || method === 'skipIf'
              ? `Use an option of ${base}(): { skip: ${method === 'runIf' ? '!' : ''}condition && 'the reason' }.`
              : `ubq has no ${base}.${method}.`,
        )
        // The name stays in the code, and the change of the TODO uses
        // it. Not for test.extend: ubq has no form with that name.
        if (method !== 'extend') used.add(base)
        return undefined
      }
      used.add(base)
      changes++
      return args
    }
    if (owner === 'expect') {
      // The old check still runs, and a value of `any` is no matcher
      // for it.
      if (path.some(n => keptExpects.has(n))) return undefined
      // expect.any(Number), expect.stringContaining('text')
      const first = args[0]
      // A matcher outside an expect() call is a value for a pattern
      // of code that the command does not see. It gets the form
      // that is correct in assert.match and in assert.matchOnly.
      const free = !inPattern(path) && !seenUse(path)
      const pattern = free || inPattern(path)
      if (method === 'fail' && args.length < 2) {
        used.add('assert')
        return rewrite(node, args.length ? 'assert.fail($0)' : "assert.fail('fail')", args)
      }
      // A RegExp does the work of stringMatching with a RegExp.
      if (method === 'stringMatching' && args.length === 1 && first!.regex && !negated && pattern) {
        replace(node.start, first!.start, '')
        replace(first!.end, node.end, '')
        changes++
        if (free) matchers++
        return []
      }
      // The expected value of assert.throws is not a pattern at
      // its top level: a function there is a class.
      // An element of arrayContaining has that call above it.
      const above = path.at(-2)!
      const inside =
        free ||
        ((above.type !== 'CallExpression' || patterns.has(above) || matcherOf(above)?.name === 'arrayContaining') &&
          inPattern(path))
      // Text that is not a literal: a function tests for it.
      if (
        method === 'stringContaining' &&
        args.length === 1 &&
        !negated &&
        inside &&
        first!.type !== 'SpreadElement' &&
        !(first!.type === 'Literal' && typeof first!.value === 'string') &&
        !usesExpect(first!)
      ) {
        replace(node.start, first!.start, "(value: unknown) => typeof value === 'string' && value.includes(")
        replace(first!.end, node.end, ')')
        changes++
        if (free) matchers++
        return [first!]
      }
      // A function in a pattern is a predicate: it does the work
      // of expect.not.
      if (negated && inside && onlyPattern(node)) {
        if (method === 'stringContaining') {
          replace(node.start, first!.start, "(value: unknown) => !(typeof value === 'string' && value.includes(")
          replace(first!.end, node.end, '))')
        } else {
          replace(node.start, first!.start, '(value: unknown) => !isMatch(value, any.objectWith(')
          replace(first!.end, node.end, '))')
          used.add('isMatch')
          used.add('any')
        }
        changes++
        if (free) matchers++
        return [first!]
      }
      // Each string contains the empty string.
      if (
        method === 'stringContaining' &&
        args.length === 1 &&
        first?.type === 'Literal' &&
        first.value === '' &&
        !negated &&
        !ownAny &&
        pattern
      ) {
        replace(node.start, node.end, 'any.string')
        used.add('any')
        changes++
        if (free) matchers++
        return []
      }
      if (
        method === 'stringContaining' &&
        args.length === 1 &&
        first?.type === 'Literal' &&
        typeof first.value === 'string' &&
        first.value &&
        !negated &&
        pattern
      ) {
        replace(node.start, first.start, '')
        messageRegExp(first)
        replace(first.end, node.end, '')
        changes++
        if (free) matchers++
        return []
      }
      // `new RegExp(value)` is the RegExp of stringMatching for text
      // and for a RegExp.
      if (method === 'stringMatching' && args.length === 1 && !negated && exactPattern(node) && pattern) {
        replace(node.start, first!.start, 'new RegExp(')
        changes++
        if (free) matchers++
        return [first!]
      }
      // In a pattern with no other keys, any.objectWith permits them.
      if (
        method === 'objectContaining' &&
        !negated &&
        first &&
        first.type !== 'SpreadElement' &&
        args.length === 1 &&
        ((free && !ownAny) ||
          (onlyPatterns.has(path.findLast(n => patterns.has(n))!) &&
            // An element of any.arrayWith is partial.
            !path
              .slice(
                path.findLastIndex(n => patterns.has(n)),
                -1,
              )
              .some(n => matcherOf(n)?.name === 'arrayContaining')))
      ) {
        replace(node.start, first.start, 'any.objectWith(')
        used.add('any')
        changes++
        if (free) matchers++
        return [first]
      }
      // A partial object does the work of objectContaining.
      if (method === 'objectContaining' && !negated && exactPattern(node) && inPattern(path)) {
        replace(node.start, first!.start, '')
        replace(first!.end, node.end, '')
        changes++
        return [first!]
      }
      // A value that a partial object does not compare in the same
      // way: any.objectWith compares each value of its keys exactly.
      if (
        method === 'objectContaining' &&
        !negated &&
        !ownAny &&
        first &&
        first.type !== 'SpreadElement' &&
        args.length === 1 &&
        inPattern(path)
      ) {
        replace(node.start, first.start, 'any.objectWith(')
        used.add('any')
        changes++
        return [first]
      }
      // In a pattern, a function is a predicate for the value.
      const kind = first && args.length === 1 && /^(Identifier|MemberExpression)$/.test(first.type) ? text(first) : ''
      const check =
        method === 'anything' && !args.length
          ? 'any.defined'
          : method !== 'any' || !kind
            ? undefined
            : /^(Number|String|Boolean|Function|BigInt|Symbol|Object)$/.test(kind)
              ? `any.${kind.toLowerCase()}`
              : kind === 'Array'
                ? 'any.array'
                : `any.instanceOf(${kind})`
      // expect.arrayContaining(list), with a list that is not a
      // literal: a function compares each element.
      if (
        method === 'arrayContaining' &&
        !negated &&
        !ownAny &&
        args.length === 1 &&
        first!.type !== 'ArrayExpression' &&
        first!.type !== 'SpreadElement' &&
        !usesExpect(first!) &&
        pattern
      ) {
        const simple = /^(Identifier|MemberExpression|CallExpression)$/.test(first!.type)
        replace(node.start, first!.start, simple ? 'any.arrayWith(...' : 'any.arrayWith(...(')
        replace(first!.end, node.end, `${simple ? '' : ')'}.map(item => (value: unknown) => isMatchOnly(value, item)))`)
        used.add('any')
        used.add('isMatchOnly')
        changes++
        if (free) matchers++
        return [first!]
      }
      // expect.arrayContaining([a, b]) is any.arrayWith(a, b).
      if (
        method === 'arrayContaining' &&
        !negated &&
        !ownAny &&
        first?.type === 'ArrayExpression' &&
        (free ? !(first.elements as (Node | null)[]).some(e => !e || e.type === 'SpreadElement') : onlyPattern(node)) &&
        pattern
      ) {
        const elements = first!.elements as Node[]
        // An object is partial as an element of any.arrayWith. A
        // function compares the keys of a whole object.
        const whole = (e: Node): boolean =>
          e.type === 'ObjectExpression' || (!matcherOf(e) && !exactPattern(e) && !usesExpect(e))
        const open = '(item: unknown) => isMatchOnly(item, '
        if (elements.some(whole)) used.add('isMatchOnly')
        // The function is around each other insert at the element.
        for (const e of elements.slice(1)) if (whole(e)) edits.unshift({ start: e.start, end: e.start, text: open })
        for (const e of elements.slice(0, -1)) if (whole(e)) edits.push({ start: e.end, end: e.end, text: ')' })
        if (elements.length) {
          replace(node.start, elements[0]!.start, `any.arrayWith(${whole(elements[0]!) ? open : ''}`)
          replace(elements.at(-1)!.end, node.end, whole(elements.at(-1)!) ? '))' : ')')
        } else replace(node.start, node.end, 'any.array')
        used.add('any')
        changes++
        if (free) matchers++
        return elements
      }
      if (check && !ownAny && !negated && inside) {
        replace(node.start, node.end, check)
        used.add('any')
        changes++
        if (free) matchers++
        return []
      }
      const count = method === 'assertions' && first?.type === 'Literal' ? Number(first.value) : 1
      todo(
        path,
        method === 'assertions' || method === 'hasAssertions'
          ? count > 1
            ? TODO.assertionsCount
            : TODO.assertions
          : TODO.matcher,
      )
      return undefined
    }
    if (owner === 'vi' || owner === 'mock') {
      if (method === 'fn') {
        // `const s = vi.fn() as T` hides the type of the spy, and
        // then `s.calls` is a type error.
        let outer = node
        let i = path.length - 2
        while (path[i]?.type === 'TSAsExpression') outer = path[i--]!
        // The function type of `as Mock<F>` is the type of the spy.
        const cast = outer.typeAnnotation as Node | undefined
        const typed = (cast?.typeArguments as { params: Node[] } | undefined)?.params ?? []
        const known =
          cast?.type === 'TSTypeReference' &&
          toolTypes.has(nameOf(cast.typeName as Node)!) &&
          typed.length === 1 &&
          !node.typeArguments
        // `vi.fn() as unknown as typeof fetch`: the function type is
        // the type of the spy.
        const fnType =
          !node.typeArguments &&
          i === path.length - 4 &&
          (path[i + 2]!.typeAnnotation as Node).type === 'TSUnknownKeyword' &&
          (cast?.type === 'TSTypeQuery' || cast?.type === 'TSFunctionType')
        if (outer !== node && path[i]?.type === 'VariableDeclarator') {
          replace(node.end, outer.end, '')
          if (cast) removedCasts.add(cast)
        }
        replace(callee.start, callee.end, known ? `spy<${text(typed[0]!)}>` : fnType ? `spy<${text(cast)}>` : 'spy')
        used.add('spy')
        changes++
      } else if (mockCalls.has(node)) {
        return mockCalls.get(node)
      } else if (actualCalls.has(node)) {
        return []
      } else if (method === 'clearAllMocks' && !args.length && !declares('spy')) {
        replace(node.start, node.end, 'spy.clear()')
        used.add('spy')
        changes++
      } else if (
        method === 'resetAllMocks' &&
        !args.length &&
        !declares('spy') &&
        (framework === 'vitest' || framework === 'jest') &&
        (path.at(-2)!.type === 'ExpressionStatement' || path.at(-2)!.body === node)
      ) {
        // The spies that a block around the call declares, and that
        // exist when the call runs.
        const seen = new Map<string, string>()
        const arrow = path.at(-2)!.type !== 'ExpressionStatement'
        const indent = indentAt(node.start) + (arrow ? '  ' : '')
        path.forEach((block, i) => {
          const later = path.slice(i + 1).some(n => FUNCTION.has(n.type) || n.type === 'FunctionDeclaration')
          for (const line of Array.isArray(block.body) ? (block.body as Node[]) : [])
            if (line.type === 'VariableDeclaration' && (later || line.start < node.start))
              for (const one of line.declarations as Node[]) {
                const impl = resetImpl(nameOf(one.id as Node), path, indent)
                if (impl) seen.set(nameOf(one.id as Node)!, impl)
              }
        })
        // Each other spy of the file keeps its implementation.
        let others = -seen.size
        const count = (n: Node): void => {
          const made = makes(n)
          const callee = n.type === 'CallExpression' ? (n.callee as Node) : undefined
          if (made === 'spy') others++
          else if (
            made ||
            (roleOf(callee?.object as Node | undefined) === 'vi' &&
              /^(mock|doMock)$/.test(String(nameOf(callee!.property as Node))))
          )
            others = Infinity
          children(n).forEach(count)
        }
        count(program)
        if (others) todo(path, VI[method]!)
        const lines = [
          'spy.clear()',
          ...[...seen].flatMap(([name, impl]) => [
            `${name}.impl = ${impl}`,
            ...(/Once\(/.test(source) ? [`${name}.next.length = 0`] : []),
          ]),
        ].join(`\n${indent}`)
        replace(node.start, node.end, arrow ? `{\n${indent}${lines}\n${indentAt(node.start)}}` : lines)
        used.add('spy')
        changes++
      } else if (method === 'waitFor' && untilCheck(node, path)) {
        const { subject, value, pattern } = untilCheck(node, path)!
        replace(node.start, subject.start, 'assert.eventually(() => ')
        replace(subject.end, node.end, `${value}, ${pattern}${untilOptions(node)})`)
        used.add('assert')
        changes++
        return [subject]
      } else if (method === 'waitUntil' && untilTruthy(node, path)) {
        replace(callee.start, callee.end, 'assert.eventually')
        replace(args[0]!.end, node.end, `, value => !!value${untilOptions(node)})`)
        used.add('assert')
        changes++
        return [args[0]!]
      } else if (hoistedCalls.has(node)) {
        replace(node.start, args[0]!.start, '(')
        replace(args[0]!.end, node.end, ')()')
        changes++
      } else if (method === 'mocked' && args.length === 1 && (mockSpy(args[0]!) || fileSpy(args[0]!))) {
        replace(node.start, args[0]!.start, '')
        replace(args[0]!.end, node.end, '')
        changes++
      } else if (method === 'spyOn' || (owner === 'mock' && method === 'method')) {
        const real = namespaceSpy(node)
        if (real || accessorSpy(node)) {
          todo(path, real ?? TODO.accessor)
          return undefined
        }
        replace(callee.start, callee.end, 'spyOn')
        used.add('spyOn')
        changes++
      } else if (method === 'stubGlobal' && args.length === 2 && args[0]!.type !== 'SpreadElement') {
        replace(callee.start, args[0]!.start, 'stub(globalThis, ')
        used.add('stub')
        changes++
      } else if (method === 'stubEnv' && args.length === 2 && args[0]!.type !== 'SpreadElement') {
        const [name, value] = args as [Node, Node]
        const plain = name.type === 'Literal' && /^[A-Za-z_$][\w$]*$/.test(String(name.value))
        replace(callee.start, name.start, plain ? 'env({ ' : 'env({ [')
        if (plain) replace(name.start, name.end, String(name.value))
        replace(name.end, value.start, plain ? ': ' : ']: ')
        replace(value.end, node.end, ' })')
        used.add('env')
        changes++
      } else if (restoresAll(node)) {
        // ubq does this when each test ends. `s.restore()` does it
        // before for one spy, and no call does it for each spy.
        if (!removeStatement(path)) todo(path, TODO.restore)
        else if (!(inHook(path) || lastInFunction(path))) todo(path, TODO.restored)
        return []
      } else if (
        realTimers(node, hasClock(path)) &&
        (inHook(path) || lastInFunction(path) || noClockBefore(node, path)) &&
        removeStatement(path)
      ) {
        // ubq does this when each test ends.
        return []
      } else if (clockCalls.has(node)) {
        replace(
          node.start,
          node.end,
          `${clockCalls.get(node) ? '' : 'const '}clock = fakeClock(${zeroClocks.has(node) ? '{ runZeroSync: true }' : ''})`,
        )
        used.add('fakeClock')
        changes++
        return []
      } else if (
        CLOCK[method] &&
        hasClock(path) &&
        clockArgs(method, args) &&
        // The call gives `vi`, and a clock function does not give
        // the clock: a call on the result has no direct form.
        path.at(-2)?.object !== node &&
        // In Bun, it runs one timer, and not each one of that time.
        !(framework === 'bun:test' && method.startsWith('advanceTimersToNext'))
      ) {
        replace(callee.start, CLOCK[method].endsWith('(') ? node.end : callee.end, CLOCK[method].replace(/\($/, ''))
        changes++
      } else {
        // The function of the call, if it is a callback of other
        // code than the test tool: the code under test calls it.
        const at = path.findLastIndex(n => FUNCTION.has(n.type) || n.type === 'FunctionDeclaration')
        const fn = path[at]
        const outer = at > 0 ? path[at - 1]! : undefined
        let base = outer?.type === 'CallExpression' ? (outer.callee as Node) : undefined
        while (base?.type === 'MemberExpression' || base?.type === 'CallExpression')
          base = (base.type === 'MemberExpression' ? base.object : base.callee) as Node
        const callback =
          /^(advanceTimers|runAllTimers|runOnlyPendingTimers).*Async$/.test(method) &&
          !!fn &&
          !fn.async &&
          !!base &&
          (outer!.arguments as Node[]).includes(fn) &&
          !/^(test|describe|hook)$/.test(roleOf(base) ?? '')
        todo(
          path,
          ((method === 'waitFor' && args.some(hasAssertion) ? TODO.polled : VI[method]) ??
            (/mock|Mock|module/.test(method)
              ? TODO.mock +
                (method !== 'mock'
                  ? ''
                  : args.length === 1
                    ? ` ${TODO.automock}`
                    : args[1]!.type === 'ObjectExpression' &&
                        (args[1]!.properties as Node[]).some(p => nameOf(p.key as Node) === 'spy')
                      ? ` ${TODO.spyMock}`
                      : '')
              : /[Tt]imer|Time/.test(method)
                ? TODO.timers
                : `ubq has no ${nameOf(object)}.${method}.`)) + (callback ? ` ${TODO.tickCallback}` : ''),
        )
      }
      return undefined
    }
    // `s.getMockImplementation()` is `s.impl`.
    if (method === 'getMockImplementation' && !args.length && /^(vitest|jest|bun:test)$/.test(String(framework))) {
      replace((callee.property as Node).start, node.end, 'impl')
      changes++
      return [object]
    }
    if (/^mock(Implementation|ReturnValue|ResolvedValue|RejectedValue|Reset|Clear|Restore)(Once)?$/.test(method)) {
      // `vi.spyOn(o, 'k', 'get').mockReturnValue(v)` as a statement:
      // the property has the value.
      if (accessorSpy(object)) {
        const [owner, key] = object.arguments as [Node, Node]
        if (method !== 'mockReturnValue' || args.length !== 1 || path.at(-2)?.type !== 'ExpressionStatement')
          return undefined
        replace(node.start, owner.start, 'stub(')
        replace(key.end, args[0]!.start, ', ')
        replace(args[0]!.end, node.end, ')')
        used.add('stub')
        changes++
        return [owner, key, args[0]!]
      }
      // The walk gives the TODO to the `spyOn` call of a namespace.
      const real = namespaceSpy(object)
      const found = real ? undefined : spyChain(node, object, method)
      if (found || real) return found
      // `s.mockClear()` and `s.mockReturnValue(v)` as a statement,
      // on a name or on a key.
      // `vi.mocked(s)` and `(s as Mock)`, for a spy of a mock object,
      // and for a name that the file makes as a spy.
      const uncast = (object: Node): Node => {
        const inner =
          object.type === 'TSAsExpression'
            ? (object.expression as Node)
            : object.type === 'CallExpression' && nameOf((object.callee as Node).property as Node) === 'mocked'
              ? (object.arguments as Node[])[0]
              : undefined
        return inner && (mockSpy(inner) || fileSpy(inner)) ? inner : object
      }
      const named = (spied: Node): boolean => {
        let base = spied
        while (base.type === 'MemberExpression' && !base.computed) base = base.object as Node
        return base.type === 'Identifier' && !realImport(spied)
      }
      // `const s = vi.fn().mockReturnValueOnce(a)`: the spy, then a
      // statement for each call, with the name.
      const declarator = path.at(-2)!
      const made = implChain(node)
      const name = declarator.type === 'VariableDeclarator' && declarator.init === node && nameOf(declarator.id as Node)
      if (
        name &&
        made &&
        made.root.type === 'CallExpression' &&
        makes(made.root) === 'spy' &&
        made.links.some(link => methodOf(link).endsWith('Once')) &&
        (path.at(-3)!.declarations as Node[]).length === 1 &&
        Array.isArray(path.at(-4)?.body)
      ) {
        let from = made.root.end
        let close = ''
        for (const link of made.links) {
          const value = (link.arguments as Node[])[0]!
          const [before, after] = implOf(link, methodOf(link))!
          const push = methodOf(link).endsWith('Once')
          replace(
            from,
            value.start,
            `${close}\n${indentAt(node.start)}${name}${push ? '.next.push(' : '.impl = '}${before}`,
          )
          from = value.end
          close = after + (push ? ')' : '')
        }
        replace(from, node.end, close)
        changes++
        return [made.root, ...made.links.map(link => (link.arguments as Node[])[0]!)]
      }
      if (path.at(-2)?.type === 'ExpressionStatement') {
        const spied = uncast(object)
        const clear = method === 'mockClear' && !args.length
        // `s.mockReset()` of a spy whose first implementation is
        // known.
        const reset =
          method === 'mockReset' && !args.length ? resetImpl(nameOf(spied), path, indentAt(node.start)) : undefined
        if ((clear || reset) && named(spied)) {
          // From the start of the call: a cast has a `(` before it.
          if (spied !== object) replace(node.start, spied.start, '')
          const more = (property: string): string => `\n${indentAt(node.start)}${nameOf(spied)!}.${property}`
          replace(
            spied.end,
            node.end,
            '.calls.length = 0' +
              (reset ? more(`impl = ${reset}`) + (/Once\(/.test(source) ? more('next.length = 0') : '') : ''),
          )
          changes++
          return [spied]
        }
        // The chain of calls that give an implementation. The spy
        // is a name, or for `Once` calls only, a new `spyOn` spy.
        const chain = implChain(node)
        const root = chain && uncast(chain.root)
        const once = !!chain?.links.every(link => methodOf(link).endsWith('Once'))
        const made = root?.type === 'CallExpression' && makes(root) === 'spyOn' && !namespaceSpy(root)
        if (chain && root && (named(root) || (once && made))) {
          if (root !== chain.root) replace(node.start, root.start, '')
          let from = root.end
          let close = ''
          chain.links.forEach((link, i) => {
            const value = (link.arguments as Node[])[0]!
            const [before, after] = implOf(link, methodOf(link))!
            const push = methodOf(link).endsWith('Once')
            const start = once
              ? i
                ? ', '
                : '.next.push('
              : `${i ? `\n${indentAt(node.start)}${text(root)}` : ''}${push ? '.next.push(' : '.impl = '}`
            replace(from, value.start, close + start + before)
            from = value.end
            close = after + (push && !once ? ')' : '')
          })
          replace(from, node.end, close + (once ? ')' : ''))
          changes++
          return [root, ...chain.links.map(link => (link.arguments as Node[])[0]!)]
        }
      }
      if (method !== 'mockRestore') {
        todo(path, method === 'mockClear' ? TODO.spyClear : method === 'mockReset' ? TODO.spyReset : TODO.spyImpl)
        return undefined
      }
      // `{ restore: () => spy.mockRestore() }`: a helper gives the
      // function to its callers, and they can call it in a test.
      const fn = path.findLastIndex(n => FUNCTION.has(n.type))
      const key = fn > 0 && path[fn - 1]!.type === 'Property' ? text(path[fn - 1]!.key as Node) : undefined
      // The function works as it is with `restore()` of a `spyOn` spy.
      if (key && methodSpy(nameOf(object), path)) {
        replace((callee.property as Node).start, (callee.property as Node).end, 'restore')
        changes++
        return []
      }
      if (key) {
        todo(
          path,
          `${TODO.restore} The callers of the helper get this function as "${key}". In the test files, remove each call and each assignment of it, and each hook that only calls it. Then remove this function.`,
        )
        return undefined
      }
      // The code after the call can need the real method.
      const early = !inHook(path) && !(path.at(-2)!.type === 'ExpressionStatement' && lastInFunction(path))
      if (early && methodSpy(nameOf(object), path)) {
        replace((callee.property as Node).start, (callee.property as Node).end, 'restore')
        changes++
        return []
      }
      if (removeStatement(path)) {
        if (early) todo(path, TODO.restored)
        // `const s = vi.spyOn(o, 'f')` in a block with no other use
        // of `s`: the statement keeps only the call.
        const name = nameOf(object)
        const count = (n: Node, parent?: Node): number =>
          (nameOf(n) === name &&
          !(parent?.type === 'MemberExpression' && parent.property === n && !parent.computed) &&
          !(parent?.type === 'Property' && parent.key === n && !parent.computed && !parent.shorthand)
            ? 1
            : 0) + children(n).reduce((sum, child) => sum + count(child, n), 0)
        const block = name === undefined ? undefined : path.findLast(n => n.type === 'BlockStatement')
        const line = (block?.body as Node[] | undefined)?.find(
          n =>
            n.type === 'VariableDeclaration' &&
            (n.declarations as Node[]).length === 1 &&
            nameOf((n.declarations as Node[])[0]!.id as Node) === name,
        )
        const init = (line?.declarations as Node[] | undefined)?.[0]!.init as Node | undefined
        if (init?.type === 'CallExpression' && count(block!) === 2) replace(line!.start, init.start, '')
        return []
      }
      todo(path, TODO.restore)
      return undefined
    }

    // expect(a).not.toBe(b), expect(p).rejects.toThrow(E)
    let not = false
    let promise: 'resolves' | 'rejects' | undefined
    let base = object
    for (;;) {
      const flag = base.type === 'MemberExpression' ? nameOf(base.property as Node) : undefined
      if (flag === 'not') not = true
      else if (flag === 'resolves' || flag === 'rejects') promise = flag
      else break
      base = base.object as Node
    }
    // expect.soft(value), expect.poll(fn) of Playwright
    const from = base.type === 'CallExpression' ? (base.callee as Node) : undefined
    const form =
      framework === 'playwright' && from?.type === 'MemberExpression' && roleOf(from.object as Node) === 'expect'
        ? nameOf(from.property as Node)
        : undefined
    // `{ timeout: 10000 }` is the option of assert.eventually, and
    // `{ intervals: [5000] }` of expect.poll is its `interval`: the
    // text to add as its third argument, or undefined for other
    // options. A check of Playwright with no time limit waits 5000
    // ms. The options of expect.poll can be a constant of the file,
    // or of a file of the run that the file imports it from, or a
    // name.
    const timeoutOf = (options: Node | undefined, poll = false): string | undefined => {
      const shared = poll && options ? helpers.options?.get(nameOf(options)!) : undefined
      const value = shared
        ? ((parse(`(${shared})`, file).body as unknown as Node[])[0]!.expression as Node)
        : options && poll
          ? constantOf(options)
          : options
      // A name with a value that the command cannot read, such as
      // an import from a package: the first interval of its list.
      if (poll && value?.type === 'Identifier')
        return `, { timeout: ${value.name}.timeout, interval: ${value.name}.intervals[0] }`
      if (value && value.type !== 'ObjectExpression') return undefined
      const out: Record<string, string> = { timeout: '5000' }
      for (const p of (value?.properties ?? []) as Node[]) {
        const key = p.type === 'Property' && !p.computed ? nameOf(p.key as Node) : undefined
        let n = p.value as Node
        if (poll && key === 'intervals' && n.type === 'ArrayExpression' && (n.elements as Node[]).length === 1)
          n = (n.elements as Node[])[0]!
        else if (key !== 'timeout' || (!poll && (value!.properties as Node[]).length !== 1)) return undefined
        // A name of a constant of the file stays a name.
        const number = shared ? n : constantOf(n)
        if (number.type !== 'Literal' || typeof number.value !== 'number' || !(number.value > 0)) return undefined
        out[key === 'timeout' ? key : 'interval'] = shared ? String(number.raw) : text(n)
      }
      return `, { ${Object.entries(out)
        .map(([key, ms]) => `${key}: ${ms}`)
        .join(', ')} }`
    }
    if (form === 'poll') {
      const [fn, more] = base.arguments as Node[]
      const timed = timeoutOf(more, true)
      const want = args[0]
      const value = want?.type === 'Literal' || want?.type === 'TemplateLiteral'
      // A pattern of assert.eventually that is an object is partial,
      // as the pattern of toMatchObject is. For toBe and toEqual,
      // only a plain value has the same check.
      // A matcher that is the whole expected value of toEqual is
      // the same check in a pattern.
      const partial =
        !not &&
        ((method === 'toMatchObject' && want?.type === 'ObjectExpression') ||
          (/^(toEqual|toStrictEqual)$/.test(method) && !!want && !!matcherOf(want) && exactPattern(want)))
      const plain = !not && value && /^(toBe|toEqual|toStrictEqual)$/.test(method)
      // A function tests the value for the other checks. Its
      // parameter has a name that the expected value does not read.
      const param = ['value', 'actual', 'polled'].find(name => !want || !mentions(want, name))
      const one = args.length === 1 && !!want && want.type !== 'SpreadElement' && !usesExpect(want)
      const test =
        !param || partial || plain
          ? undefined
          : method === 'toBeDefined' && !not && !args.length
            ? `${param} !== undefined`
            : method === 'toBe' && not && value
              ? `${param} !== ${text(want!)}`
              : method === 'toBe' && one
                ? `${not ? '!' : ''}Object.is(${param}, ${text(want)})`
                : method === 'toHaveLength' && !not && one && typeof want.value === 'number'
                  ? `${param}.length === ${text(want)}`
                  : one && /^(toEqual|toStrictEqual)$/.test(method)
                    ? `${not ? '!' : ''}isDeepEqual(${param}, ${text(want)})`
                    : one && method === 'toContain'
                      ? `${not ? '!' : ''}${param}.includes(${text(want)})`
                      : undefined
      if (promise || !fn || timed === undefined || !(test || (args.length === 1 && (partial || plain)))) {
        todo(path, TODO.eventually)
        return [...(base.arguments as Node[]), ...args]
      }
      replace(node.start, fn.start, 'assert.eventually(')
      if (test) {
        replace(fn.end, node.end, `, ${param} => ${test}${timed})`)
        if (test.includes('isDeepEqual(')) used.add('isDeepEqual')
      } else {
        replace(fn.end, want!.start, ', ')
        replace(want!.end, node.end, `${timed})`)
        if (partial) patterns.add(node)
      }
      used.add('assert')
      changes++
      awaited(node, path)
      return test ? [fn] : [fn, want!]
    }
    if (base.type !== 'CallExpression' || (roleOf(from) !== 'expect' && form !== 'soft')) return undefined
    const subject = (base.arguments as Node[])[0]
    if (!subject) {
      todo(path, 'expect() has no value. Write an assertion with assert.')
      return undefined
    }
    // expect(value, 'message'), and expect(value, { message: 'text' })
    // of Playwright: each assertion of ubq takes the message as its
    // last argument.
    const note = (base.arguments as Node[])[1]
    const message =
      note?.type === 'ObjectExpression'
        ? ((note.properties as Node[]).find(p => nameOf(p.key as Node) === 'message')?.value as Node | undefined)
        : note
    /** The end of an assertion, with the message. */
    const said = (end: string): string => (message ? `${end.slice(0, -1)}, ${text(message)})` : end)
    // expect(() => f(x)).not.toThrow() becomes f(x), and
    // expect(f).not.toThrow() becomes f(), if the test has a
    // different assertion. A test with no assertion fails.
    // toThrowError is an other name of toThrow.
    const throws = method === 'toThrow' || method === 'toThrowError'
    if (throws && not && !promise && !args.length && path.at(-2)?.type === 'ExpressionStatement') {
      const body = subject.body as Node | undefined
      const code =
        subject.type === 'ArrowFunctionExpression' && !subject.async && !(subject.params as Node[]).length
          ? body!.type !== 'BlockStatement' && body!.type !== 'ObjectExpression'
            ? body
            : undefined
          : plainPath(subject)
            ? subject
            : undefined
      const test = path.findLast(n => {
        let base = n.type === 'CallExpression' ? (n.callee as Node) : undefined
        while (base?.type === 'MemberExpression' || base?.type === 'CallExpression')
          base = (base.type === 'MemberExpression' ? base.object : base.callee) as Node
        return roleOf(base) === 'test'
      })
      // +1 for each expect() call, -1 for each not.toThrow().
      const others = (n: Node): number =>
        (n.type === 'CallExpression' && roleOf(n.callee as Node) === 'expect' ? 1 : 0) -
        (n.type === 'MemberExpression' &&
        /^toThrow(Error)?$/.test(String(nameOf(n.property as Node))) &&
        (n.object as Node).type === 'MemberExpression' &&
        nameOf((n.object as Node).property as Node) === 'not'
          ? 1
          : 0) +
        children(n).reduce((sum, child) => sum + others(child), 0)
      if (code && test && others(test) > 0) {
        replace(node.start, code.start, '')
        replace(code.end, node.end, code === subject ? '()' : '')
        messageComment(node, message, path)
        changes++
        return [code]
      }
    }
    const all = [subject, ...args]
    const fail = (): undefined => {
      keptExpects.add(node)
      todo(
        path,
        throws && not && !promise
          ? TODO.notThrow
          : method === 'toMatchInlineSnapshot'
            ? TODO.inline
            : method === 'toHaveProperty'
              ? TODO.path
              : framework === 'playwright' && (!(method in MATCHERS) || method === 'toHaveClass')
                ? TODO.eventually
                : `ubq has no ${not ? 'not.' : ''}${promise ? promise + '.' : ''}${method}. Write an assertion with assert, assert.equal, assert.deepEqual, or assert.match.`,
      )
      return undefined
    }
    // await expect(locator).toHaveText('x') of Playwright waits for
    // the value: assert.eventually reads it again and again.
    const web = framework === 'playwright' ? WEB_FIRST[method] : undefined
    if (web) {
      const [read, expected] = web
      const want = expected === true ? undefined : args[expected]
      // An argument after the expected value has options, such as a
      // time limit.
      const options = args[expected === true ? 0 : expected + 1]
      const literal = want?.type === 'Literal' && typeof want.value === 'string'
      const timed = timeoutOf(options)
      if (
        promise ||
        timed === undefined ||
        (expected !== true && (!want || not)) ||
        // Playwright reads a path from the base URL.
        (method === 'toHaveURL' && literal && !/^\w+:/.test(want!.value as string)) ||
        (method === 'toContainText' && !literal)
      ) {
        todo(path, TODO.eventually)
        return undefined
      }
      const wrap = !SIMPLE.has(subject.type)
      const close = wrap ? ')' : ''
      replace(node.start, subject.start, `assert.eventually(() => ${wrap ? '(' : ''}`)
      if (!want) replace(subject.end, node.end, said(`${close}.${read}, ${!not}${timed})`))
      else if (expected === 1) {
        replace(subject.end, args[0]!.start, `${close}.getAttribute(`)
        replace(args[0]!.end, want.start, '), ')
        replace(want.end, node.end, said(`${timed})`))
      } else {
        const list = method === 'toHaveText' && want.type === 'ArrayExpression'
        replace(subject.end, want.start, `${close}.${list ? 'allTextContents()' : read}, `)
        // The text is a part of the text of the element.
        if (method === 'toContainText') messageRegExp(want)
        replace(want.end, node.end, said(`${timed})`))
      }
      used.add('assert')
      changes++
      awaited(node, path)
      return [subject, ...args.slice(0, expected === true ? 0 : expected + 1)]
    }
    // expect(list).toEqual(expect.arrayContaining(['a', 'b'])) is one
    // assert.contains for each element. The list must give the same
    // value each time that the code reads it.
    const contained = args[0]
    const sample = (contained?.arguments as Node[] | undefined)?.[0]
    if (
      (method === 'toEqual' || method === 'toStrictEqual') &&
      !not &&
      !promise &&
      args.length === 1 &&
      contained!.type === 'CallExpression' &&
      (contained!.callee as Node).type === 'MemberExpression' &&
      roleOf((contained!.callee as Node).object as Node) === 'expect' &&
      nameOf((contained!.callee as Node).property as Node) === 'arrayContaining' &&
      sample?.type === 'ArrayExpression' &&
      (sample.elements as (Node | null)[]).length &&
      (sample.elements as (Node | null)[]).every(e => e?.type === 'Literal' && !(e as { regex?: unknown }).regex) &&
      plainPath(subject) &&
      (statementOf(path) as { expression?: Node }).expression === node
    ) {
      changes++
      used.add('assert')
      replace(
        node.start,
        node.end,
        (sample.elements as Node[])
          .map(e => said(`assert.contains(${text(subject)}, ${text(e)})`))
          .join(`\n${indentAt(node.start)}`),
      )
      return []
    }
    // expect(a).toEqual(expect.objectContaining({ id: 1 })) is a
    // pattern. So is { id: 1, time: expect.any(Number) }, with no
    // other keys.
    /** The rule for the value of the promise of `resolves`. */
    const awaitValue = (rule: string): string => {
      asyncFunction(path)
      // `await expect(p).resolves.toBe(1)`: the new call gives no promise.
      const outer = path.at(-2)
      if (outer?.type === 'AwaitExpression') replace(outer.start, node.start, '')
      return rule.replace(/<\$0>|\$0/, m => (m === '$0' ? 'await $0' : '(await $0)'))
    }
    const exact =
      (method === 'toEqual' || method === 'toStrictEqual') && promise !== 'rejects' && args.length === 1
        ? patternArgs(node, args)
        : undefined
    if (exact) {
      const rule = not ? `assert(!${IS[exact]}($0, $1))` : `assert.${exact}($0, $1)`
      return rewrite(node, promise ? awaitValue(rule) : rule, all, message)
    }
    // isDeepEqual does not know a matcher of expect. A pattern does.
    if (method === 'toContainEqual' && args.some(hasMatcher)) {
      const kind = !promise && args.length === 1 ? patternArgs(node, args) : undefined
      // An element with the shape of the pattern.
      if (kind === 'match' && !not) return rewrite(node, 'assert.containsMatch($0, $1)', all, message)
      if (kind) return rewrite(node, `assert(${not ? '!' : ''}<$0>.some(ITEM => ${IS[kind]}(ITEM, $1)))`, all, message)
      todo(path, TODO.matcher)
      return undefined
    }
    if (method === 'toHaveTextContent' && args.length === 1 && !promise) {
      // The text of an element has the text in it, or matches.
      const [value] = args
      if (value!.type !== 'Literal') return fail()
      const regex = (value as { regex?: unknown }).regex
      return rewrite(
        node,
        regex
          ? not
            ? 'assert(!<$0>.textContent?.match($1))'
            : 'assert.match(<$0>.textContent, $1)'
          : `assert.${not ? 'notContains' : 'contains'}(<$0>.textContent, $1)`,
        all,
        message,
      )
    }
    // In a test of Playwright, the check waits for the class.
    if (
      method === 'toHaveClass' &&
      (framework === 'playwright' || !/^(['"])[\w-]+\1$/.test(args.length === 1 ? text(args[0]!) : ''))
    )
      return fail()
    // A getBy query gives an element or throws: it has no null.
    if (method === 'toBeInTheDocument' && !args.length && !promise && /\b(get|getAll)By\w+\(/.test(text(subject)))
      return rewrite(node, not ? 'assert(!<$0>.isConnected)' : 'assert(<$0>.isConnected)', all, message)
    if (method === 'toMatch' && args[0] && promise !== 'rejects') {
      // A value can be text or a RegExp, and the two have different forms.
      const value = constantOf(args[0])
      if (value.type !== 'Literal' && value.type !== 'TemplateLiteral' && !newRegExp(value)) {
        todo(
          path,
          'toMatch takes text or a RegExp. For a RegExp: assert.match(value, pattern). For text: assert.contains(value, text).',
        )
        return undefined
      }
      const regex = newRegExp(value) || (value.type === 'Literal' && (value as { regex?: unknown }).regex)
      // The arguments of a rule keep their order, so not `re.test(a)`.
      const rule = regex
        ? not
          ? 'assert(!<$0>.match($1))'
          : 'assert.match($0, $1)'
        : `assert.${not ? 'notContains' : 'contains'}($0, $1)`
      return rewrite(node, promise ? awaitValue(rule) : rule, all, message)
    }
    if (/^toHaveBeen|^toBeCalled/.test(method)) {
      const real = realImport(subject)
      if (real) todo(path, real)
    }
    if (method === 'toHaveBeenNthCalledWith' && !not && !promise) {
      const n = args[0]
      // A name or a member has a number at run time: `calls[n - 1]`.
      const name = n?.type === 'Identifier' || (n?.type === 'MemberExpression' && plainPath(n))
      if (
        !n ||
        (!name && (n.type !== 'Literal' || typeof n.value !== 'number' || !Number.isInteger(n.value) || n.value < 1))
      )
        return fail()
      changes++
      used.add('assert')
      const index = name ? `${text(n)} - 1` : (n.value as number) - 1
      replace(node.start, subject.start, `assert.${patternArgs(node, args.slice(1)) ?? 'deepEqual'}(`)
      listArgs(node, subject.end, n.end, args.slice(1), `.calls[${index}]?.args, [`, said('])'))
      return [subject, ...args.slice(1)]
    }
    if (
      method === 'toHaveBeenCalledExactlyOnceWith' &&
      !not &&
      !promise &&
      plainPath(subject) &&
      path.at(-2)?.type === 'ExpressionStatement'
    ) {
      changes++
      used.add('assert')
      const parts = args.map(arg => valueParts(arg))
      const kind = patternArgs(node, args)
      const safe = parts.every(Boolean) && (!!kind || !args.some(hasMatcher))
      // The pattern of wasCalledWith has the rules of matchOnly.
      if (safe && kind) onlyPatterns.add(node)
      if (safe) wrapValues(parts.flat() as Node[])
      const check = safe ? 'wasCalledWith(' : `${kind ?? 'deepEqual'}(`
      const head = `${said(`assert.wasCalledTimes(${text(subject)}, 1)`)}\n${indentAt(node.start)}assert.${check}`
      const calls = safe ? '' : '.calls[0]?.args'
      replace(node.start, subject.start, head)
      listArgs(node, subject.end, (node.callee as Node).end, args, `${calls}, [`, said('])'))
      return all
    }
    const parts = method === 'toHaveBeenCalledWith' && !not && !promise && args.map(arg => valueParts(arg))
    const values = parts && parts.every(Boolean) ? (parts.flat() as Node[]) : undefined
    if (values && (patternArgs(node, args) || !args.some(hasMatcher))) {
      // jest and vitest pass if any call had the arguments.
      changes++
      used.add('assert')
      if (patternArgs(node, args)) onlyPatterns.add(node)
      wrapValues(values)
      replace(node.start, subject.start, 'assert.wasCalledWith(')
      listArgs(node, subject.end, (node.callee as Node).end, args, ', [', said('])'))
      return all
    }
    if (method === 'toHaveBeenCalledWith' && !promise) {
      // jest and vitest pass if any call had the arguments.
      const name = ['call', 'entry', 'one'].find(n => !all.some(arg => mentions(arg, n))) ?? '_call'
      const wrap = !SIMPLE.has(subject.type)
      // With a matcher of expect, the arguments are a pattern.
      const kind = patternArgs(node, args)
      const compare = kind ? IS[kind] : 'isDeepEqual'
      const head = `${wrap ? ')' : ''}.calls.some(${name} => ${compare}(${name}.args, [`
      changes++
      used.add('assert').add(compare)
      replace(node.start, subject.start, (not ? 'assert(!' : 'assert(') + (wrap ? '(' : ''))
      listArgs(node, subject.end, (node.callee as Node).end, args, head, said('])))'))
      return all
    }
    if (method === 'toHaveBeenLastCalledWith' && !not && !promise) {
      // The arguments of the last call.
      changes++
      used.add('assert')
      replace(node.start, subject.start, `assert.${patternArgs(node, args) ?? 'deepEqual'}(`)
      listArgs(node, subject.end, (node.callee as Node).end, args, '.calls.at(-1)?.args, [', said('])'))
      return all
    }
    if (promise === 'rejects' && /^toThrow(Error)?$/.test(method) && !not) {
      expectedError(args[0], path)
      awaited(node, path)
      return rewrite(node, args.length ? 'assert.rejects($0, $1)' : 'assert.rejects($0, Error)', all, message)
    }
    if (promise === 'rejects') {
      // The promise has no value to await: `await` throws its error.
      if (!not && (method === 'toBeInstanceOf' || method === 'toMatchObject') && args.length === 1) {
        awaited(node, path)
        return rewrite(node, 'assert.rejects($0, $1)', all, message)
      }
      // A reason that is a value: `assert.rejects(p)` gives it.
      const equal =
        not || args.length !== 1
          ? undefined
          : method === 'toBe'
            ? 'equal'
            : method !== 'toEqual' && method !== 'toStrictEqual'
              ? undefined
              : args.some(hasMatcher)
                ? patternArgs(node, args)
                : 'deepEqual'
      if (equal)
        return rewrite(node, awaitValue(`assert.${equal}($0, $1)`).replace('$0', 'assert.rejects($0)'), all, message)
      keptExpects.add(node)
      todo(path, TODO.rejects)
      return undefined
    }
    // toHaveProperty('a.b') passes for one key with the name 'a.b',
    // and for the key b of the object at the key a. The subject is
    // in the code two times, so it must be a path of names.
    const dotted =
      method === 'toHaveProperty' && args.length === 1 && !promise && args[0]!.type === 'Literal'
        ? /^[\w-]+(\.[\w-]+)+$/.exec(String(args[0]!.value))?.[0].split('.')
        : undefined
    if (dotted && purePath(subject)) {
      const object = `Object(${text(subject)})`
      const member = (key: string, i: number): string =>
        /^[A-Za-z_]\w*$/.test(key) ? `${i ? '?.' : '.'}${key}` : `${i ? '?.' : ''}['${key}']`
      const parent = object + dotted.slice(0, -1).map(member).join('')
      const has = `Reflect.has(${object}, '${dotted.join('.')}') || Reflect.has(Object(${parent}), '${dotted.at(-1)}')`
      replace(node.start, node.end, said(not ? `assert(!(${has}))` : `assert(${has})`))
      used.add('assert')
      changes++
      return []
    }
    // toHaveProperty('a.b', value) of vitest: the value of the key
    // 'a.b' if the object has it, else of the path.
    const path2 =
      method === 'toHaveProperty' && args.length === 2 && !promise && args[0]!.type === 'Literal'
        ? /^[\w-]+(\.[\w-]+)+$/.exec(String(args[0]!.value))?.[0].split('.')
        : undefined
    if (path2 && framework === 'vitest' && purePath(subject)) {
      const object = `Object(${text(subject)})`
      const flat = `'${path2.join('.')}'`
      const deep = path2.map(k => (/^[A-Za-z_]\w*$/.test(k) ? `?.${k}` : `?.['${k}']`)).join('')
      const kind = patternArgs(node, [args[1]!])
      const check = not ? `assert(!${kind ? IS[kind] : 'isDeepEqual'}(` : `assert.${kind ?? 'deepEqual'}(`
      replace(
        node.start,
        args[1]!.start,
        `${check}Reflect.has(${object}, ${flat}) ? ${object}[${flat}] : ${object}${deep}, `,
      )
      replace(args[1]!.end, node.end, said(not ? '))' : ')'))
      used.add('assert')
      if (not) used.add(kind ? IS[kind] : 'isDeepEqual')
      changes++
      return [args[1]!]
    }
    if (method === 'toMatchInlineSnapshot' && args[0] && staticText(args[0]) === undefined) return fail()
    // not.toHaveLength(2) fails for a value with no length: then the
    // length in the new check is 2.
    if (method === 'toHaveLength' && not && !promise) {
      // A Set and a Map have a size.
      if (
        typeof args[0]?.value !== 'number' ||
        subject.type === 'ChainExpression' ||
        constantOf(subject).type === 'NewExpression'
      )
        return fail()
      const wrap = !SIMPLE.has(subject.type)
      replace(node.start, subject.start, `assert.notEqual(${wrap ? '(' : ''}`)
      replace(subject.end, node.end, said(`${wrap ? ')' : ''}.length ?? ${text(args[0])}, ${text(args[0])})`))
      used.add('assert')
      changes++
      return [subject]
    }
    // toHaveProperty(['a.b']): a list with one key is that key, with
    // its dots.
    const listed =
      method === 'toHaveProperty' && args[0]?.type === 'ArrayExpression' && (args[0].elements as Node[]).length === 1
        ? (args[0].elements as (Node | null)[])[0]
        : undefined
    const key = listed && ((listed.type === 'Literal' && typeof listed.value === 'string') || plainPath(listed))
    if (method === 'toHaveProperty' && !key && !/^(['"])[\w$-]+\1$/.test(args[0] ? text(args[0]) : '')) return fail()
    let rule = pick((not ? NOT_MATCHERS[method] : undefined) ?? MATCHERS[method] ?? '$9', all.length)
    if (!rule || rule === '$9') return fail()
    // A value of toHaveProperty with a matcher is a pattern.
    const valueKind = method === 'toHaveProperty' && args.length === 2 ? patternArgs(node, [args[1]!]) : undefined
    if (valueKind) rule = rule.replace(/isDeepEqual|deepEqual/, m => (m === 'deepEqual' ? valueKind : IS[valueKind]))
    if (not && !NOT_MATCHERS[method]) {
      // assert(x) becomes assert(!(x)). A different form has no opposite.
      const m = /^assert\((.*)\)$/.exec(rule)
      if (!m || rule.startsWith('assert(!')) return fail()
      rule = `assert(!(${m[1]}))`
    }
    if (promise) rule = awaitValue(rule)
    if (method === 'toMatchObject' && !not && args[0] && functionValue(args[0])) todo(path, TODO.functionValue)
    if (/^toThrow(Error)?$/.test(method)) {
      expectedError(args[0], path)
    }
    // `expect(a?.b).toHaveLength(2)` took a value that is undefined.
    // `a?.b.length` is a type error if `b` can be undefined too. A
    // property can be optional: `a.b?.length` is correct for each
    // type of `b`, and fails as the old check did if `b` is undefined.
    // So can a name whose value comes from `a?.b`.
    const optionalName = (): boolean => {
      for (let i = path.length - 1; i >= 0; i--) {
        const body = path[i]!.body
        for (const statement of Array.isArray(body) ? (body as Node[]) : [])
          for (const one of statement.type === 'VariableDeclaration' ? (statement.declarations as Node[]) : [])
            if (nameOf(one.id as Node) === nameOf(subject)) return (one.init as Node | null)?.type === 'ChainExpression'
      }
      return false
    }
    if (
      !not &&
      !promise &&
      (subject.type === 'ChainExpression' ||
        (/^(toHaveLength|toContainEqual)$/.test(method) &&
          (subject.type === 'MemberExpression' ||
            (subject.type === 'Identifier' && optionalName()) ||
            // `text.match(re)` can give null.
            (subject.type === 'CallExpression' && nameOf((subject.callee as Node).property as Node) === 'match'))))
    )
      rule = rule.replace('<$0>.', '<$0>?.')
    // vitest reads the size of a Set and of a Map.
    const made = constantOf(subject)
    if (
      method === 'toHaveLength' &&
      made.type === 'NewExpression' &&
      /^(Set|Map)$/.test(String(nameOf(made.callee as Node))) &&
      !declares(nameOf(made.callee as Node)!)
    )
      rule = rule.replace('.length', '.size')
    if (method === 'toEqual' && !not) toEqual++
    // The message of assert.snapshot is a part of the key of its
    // entry in the snapshot file.
    const keyed = rule.includes('assert.snapshot(')
    if (keyed) messageComment(node, message, path)
    return rewrite(node, rule, key ? [subject, listed!, ...args.slice(1)] : all, keyed ? undefined : message)
  }

  const assertCall = (node: Node, path: Node[], method: string): Node[] | undefined => {
    const args = node.arguments as Node[]
    // assertArrayIncludes(list, ['a', 1]) of Deno: one call for each value.
    if (method === 'assertArrayIncludes') {
      const [list, values] = args
      const items = values?.type === 'ArrayExpression' ? (values.elements as (Node | null)[]) : []
      if (args.length !== 2 || !items.length || !items.every(item => item?.type === 'Literal')) {
        todo(path, TODO.arrayIncludes)
        return undefined
      }
      used.add('assert')
      changes++
      // A list that is not a name must run one time: one pattern
      // has each value.
      if (items.length > 1 && (path.at(-2)?.type !== 'ExpressionStatement' || !/^[\w$.]+$/.test(text(list!)))) {
        used.add('any')
        replace(node.start, list!.start, 'assert.match(')
        replace(list!.end, node.end, `, any.arrayWith(${items.map(item => text(item!)).join(', ')}))`)
        return [list!]
      }
      const semi = source[node.end] === ';' ? ';' : ''
      replace(node.start, list!.start, 'assert.contains(')
      replace(
        list!.end,
        node.end,
        items.map(item => `, ${text(item!)})`).join(`${semi}\n${indentAt(node.start)}assert.contains(${text(list!)}`),
      )
      return [list!]
    }
    // assertThrows(fn, 'text') of Deno: the text is the message of a failure.
    const text2 =
      /^assert(Throws|Rejects)$/.test(method) &&
      args.length === 2 &&
      (args[1]!.type === 'TemplateLiteral' || typeof args[1]!.value === 'string')
    const rule = text2
      ? `assert.${method === 'assertThrows' ? 'throws' : 'rejects'}($0, Error, $1)`
      : ASSERT[method] && pick(ASSERT[method], args.length)
    if (!rule) {
      todo(
        path,
        `ubq has no ${method.startsWith('assert') ? '' : 'assert.'}${method}. Write an assertion with assert, assert.equal, assert.deepEqual, assert.match, or assert.throws.`,
      )
      return undefined
    }
    if (method === 'rejects' || method === 'assertRejects') awaited(node, path)
    // await assertSnapshot(t, value): assert.snapshot gives no promise.
    const outer = path.at(-2)!
    if (method === 'assertSnapshot' && outer.type === 'AwaitExpression') replace(outer.start, node.start, '')
    const count = rule.match(/\$\d/g)?.length ?? 0
    // A message is the argument after the last one of the rule.
    const use = method === 'fail' || method === 'assertSnapshot' || text2 ? rule : withMessage(rule, count, args)
    if (method === 'fail' && inLoop(path)) todo(path, TODO.failLoop)
    if (!path.some(n => FUNCTION.has(n.type))) rootAssert(path)
    return rewrite(node, use, args)
  }

  const tapCall = (node: Node, path: Node[], method: string): Node[] | undefined => {
    const args = node.arguments as Node[]
    const callee = node.callee as Node
    /** True if the call is in the function of a test. */
    const inTest = path.some(n => FUNCTION.has(n.type))
    if (method === 'test') {
      // The function that has the test object as its parameter: a
      // test of tap, or a helper function that gets the object.
      const object = nameOf(callee.object as Node)
      const at = path.findLastIndex(
        n =>
          (FUNCTION.has(n.type) || n.type === 'FunctionDeclaration') &&
          (n.params as Node[]).some(p => nameOf(p) === object),
      )
      const owner = path[at - 1]
      const ownerCallee = owner?.type === 'CallExpression' ? (owner.callee as Node) : undefined
      if (
        at >= 0 &&
        !tapTests.has(nameOf(ownerCallee) ?? '') &&
        !(
          ownerCallee?.type === 'MemberExpression' &&
          roleOf(ownerCallee.object as Node) === 'tap' &&
          nameOf(ownerCallee.property as Node) === 'test'
        )
      )
        todo(path, TODO.helperTests)
      definition(node, path, 'test', true)
      return args
    }
    if (method === 'end' || method === 'plan' || method === 'endAll') {
      // The function of the call, and the call that the function is
      // an argument of.
      const at = path.findLastIndex(n => FUNCTION.has(n.type))
      const fn = path[at]
      const owner = at > 0 ? path[at - 1]! : undefined
      const callee = owner?.type === 'CallExpression' ? (owner.callee as Node) : undefined
      const root = callee?.type === 'MemberExpression' ? (callee.object as Node) : callee
      const ofTest =
        !fn ||
        roleOf(root) === 'test' ||
        roleOf(root) === 'tap' ||
        (root?.type === 'MemberExpression' && roleOf(root.object as Node) === 'test')
      const param = fn && nameOf((fn.params as Node[])[0])
      /** True if a function in the test function uses the test object. */
      const inner = (n: Node, top = true): boolean =>
        (!top && FUNCTION.has(n.type) && !!param && mentions(n, param)) ||
        children(n).some(c => !(n.type === 'CallExpression' && SYNC.test(text(n.callee as Node))) && inner(c, false))
      const end = endCalls.get(node)
      if (end) {
        replace(node.start, node.end, `${end}()`)
        changes++
        return []
      }
      if (method !== 'plan' && !ofTest) {
        todo(path, TODO.end)
        return []
      }
      // t.plan(0, 'not on Windows'): tap skips the file.
      if (method === 'plan' && args.length > 1 && args[0]!.value === 0) {
        todo(path, TODO.planSkip)
        return undefined
      }
      // tap and tape: a test with a plan ends after that count of
      // assertions, also if its function ended before.
      // The plan of a describe counts its subtests: it goes away.
      if (
        method === 'plan' &&
        framework !== 'ava' &&
        fn &&
        !fn.async &&
        !promised.has(fn) &&
        !groupFunctions.has(fn) &&
        inner(fn)
      )
        todo(path, TODO.plan)
      else if (!removeStatement(path)) todo(path, `ubq has no t.${method}. A test ends when its function ends.`)
      return []
    }
    if (method === 'timeout' || method === 'timeoutAfter') {
      todo(path, TODO.testTimeout)
      return undefined
    }
    if (/^(notThrows|notThrowsAsync|doesNotThrow)$/.test(method)) {
      // t.notThrows(() => f(x)) becomes f(x)
      const [fn] = args
      const body = fn?.body as Node | undefined
      const code =
        fn?.type === 'ArrowFunctionExpression' && !(fn.params as Node[]).length
          ? body!.type !== 'BlockStatement' && body!.type !== 'ObjectExpression'
            ? body
            : undefined
          : method === 'notThrowsAsync' && fn && !FUNCTION.has(fn.type)
            ? fn
            : undefined
      const parent = path.at(-2)
      const statement = parent?.type === 'AwaitExpression' ? path.at(-3) : parent
      if (!code || args.length > 2 || statement?.type !== 'ExpressionStatement') {
        todo(path, TODO.notThrows)
        return undefined
      }
      replace(node.start, code.start, method === 'notThrowsAsync' && parent === statement ? 'await ' : '')
      replace(code.end, node.end, '')
      if (method === 'notThrowsAsync') asyncFunction(path)
      messageComment(node, args[1], path)
      changes++
      return [code]
    }
    if (framework === 'ava' && (method === 'throws' || method === 'throwsAsync')) {
      const [fn, expected, message] = args
      const name = method === 'throws' ? 'assert.throws' : 'assert.rejects'
      const props = expected?.type === 'ObjectExpression' ? (expected.properties as Node[]) : undefined
      const keys = props?.map(p => (p.type === 'Property' && !p.computed ? nameOf(p.key as Node) : undefined))
      // { instanceOf: TypeError } is the class. An object with no
      // class is a pattern.
      const only = keys?.length === 1 && keys[0] === 'instanceOf' ? (props![0]!.value as Node) : undefined
      const pattern = keys?.every(key => key && key !== 'instanceOf' && key !== 'is')
      if (!fn || (expected && !only && !pattern && nameOf(expected) !== 'undefined')) {
        todo(path, TODO.avaThrows)
        return undefined
      }
      messageComment(node, message, path)
      if (method === 'throwsAsync') awaited(node, path)
      return only
        ? rewrite(node, `${name}($0, $1)`, [fn, only])
        : rewrite(node, pattern ? `${name}($0, $1)` : `${name}($0, Error)`, args)
    }
    if (method === 'comment' || (framework === 'ava' && method === 'log')) {
      replace(callee.start, callee.end, 'console.log')
      changes++
      return args
    }
    if (/^(beforeEach|afterEach|before)$/.test(method)) {
      // At the top level, or in a test with subtests: that test is
      // a describe now. tap runs the hook for each subtest.
      const fn = path.findLast(n => FUNCTION.has(n.type) || n.type === 'FunctionDeclaration')
      if (fn && !groupFunctions.has(fn)) todo(path, TODO.hookInTest)
      else hookCall(path, callee, args, method)
      return undefined
    }
    if (method === 'mockImport' || method === 'mockRequire' || method === 'mock') {
      const [spec, mocks] = args
      const entries = mocks?.type === 'ObjectExpression' ? (mocks.properties as Node[]) : undefined
      const plain = entries?.every(
        p => p.type === 'Property' && !p.computed && !p.shorthand && (p.key as Node).type === 'Literal',
      )
      if (method !== 'mockImport' || spec?.type !== 'Literal' || (mocks && !plain)) {
        todo(path, TODO.mock)
        return undefined
      }
      // t.mockImport('../a.js', { '../b.js': { f } })
      changes++
      used.add('mockImport')
      replace(node.start, spec.start, 'mockImport(() => import(')
      // tap gives a new instance of the module and of what it
      // imports, with no mock.
      if (!entries?.length) {
        replace(spec.end, node.end, '), [], { fresh: true })')
        return []
      }
      let last = spec.end
      const kept: Node[] = []
      entries.forEach((p, i) => {
        const key = p.key as Node
        const value = p.value as Node
        replace(last, key.start, i ? '], [() => import(' : '), [[() => import(')
        replace(key.end, value.start, '), ')
        last = value.end
        kept.push(value)
      })
      replace(last, node.end, ']])')
      return kept
    }
    if (method === 'type' && args.length >= 2) {
      const typeName = args[1]!.type === 'Literal' && typeof args[1]!.value === 'string'
      return rewrite(
        node,
        withMessage(typeName ? 'assert.equal(typeof $0, $1)' : 'assert(<$0> instanceof $1)', 2, args),
        args,
      )
    }
    if (method === 'resolves') {
      todo(path, TODO.resolves)
      return undefined
    }
    const table = framework === 'ava' ? AVA : framework === 'tape' ? TAPE : TAP
    // t.equal(a, b, 'message', { todo: 'reason' })
    const extra = args.at(-1)
    const option =
      extra?.type === 'ObjectExpression' &&
      (extra.properties as Node[]).some(
        p => /^(skip|todo)$/.test(String(nameOf(p.key as Node))) && (p.value as Node | undefined)?.value !== false,
      )
    // In the test of the top-level code: a skip with a reason, then
    // the end of the process. tap skipped the rest of the file.
    if (option && rootHead && !path.some(n => FUNCTION.has(n.type))) {
      const statement = path.at(-2)!
      const body = path.at(-3)?.body as Node[] | undefined
      const next = body?.[body.indexOf(statement) + 1]
      const reason = (extra.properties as Node[]).find(p => nameOf(p.key as Node) === 'skip')?.value as Node | undefined
      if (
        statement.type === 'ExpressionStatement' &&
        next?.type === 'ExpressionStatement' &&
        text(next).startsWith('process.exit(') &&
        !source.slice(statement.end, next.start).trim() &&
        (reason?.type === 'TemplateLiteral' || (reason?.type === 'Literal' && typeof reason.value === 'string')) &&
        // A name skip of the file would hide the skip of the test.
        !/\b(const|let|var|function)\s+skip\b/.test(source)
      ) {
        // One edit from the skip to the end of the exit: the line of
        // the exit goes away.
        replace(statement.start, next.end, `return skip(${text(reason)})`)
        rootHead.text = rootHead.text.replace(/\(\) => \{\n$/, '({ skip }) => {\n')
        changes++
        return undefined
      }
    }
    if (option) todo(path, TODO.assertOption)
    const rule = table[method] && pick(table[method], args.length)
    if (!rule) {
      todo(
        path,
        method === 'fixture'
          ? 'ubq has no form of t.fixture. testdir() makes files and folders. For a symbolic link, call symlinkSync of node:fs after testdir().'
          : method === 'try'
            ? 'ubq has no form of t.try. To try assertions and get true or false: passes(() => check(value)).'
            : `ubq has no form of t.${method}. See: ubq guide convert.`,
      )
      return undefined
    }
    // An Error instance as the expected error is not a form of ubq.
    if (/^(throws|throw|rejects)$/.test(method) && /^(Identifier|NewExpression)$/.test(String(args[1]?.type)))
      expectedError(args[1], path)
    // tap: t.throws(fn, 'message') has a message, and no expected error.
    const count = rule.match(/\$\d/g)?.length ?? 0
    let use = rule
    if (/^(throws|throw|rejects)$/.test(method) && args[1]?.type === 'Literal' && typeof args[1].value === 'string') {
      use = withMessage(pick(table[method]!, 1)!, 1, args)
    } else if (!/^(fail|teardown|after|testdir)$/.test(method)) use = withMessage(use, count, args)
    if (method === 'fail' && inLoop(path)) todo(path, TODO.failLoop)
    if (method === 'rejects') awaited(node, path)
    // The rule awaits the promise, and assert.match returns nothing.
    if (method.startsWith('resolveMatch')) {
      const parent = path.at(-2)
      if (parent?.type === 'AwaitExpression') replace(parent.start, node.start, '')
      asyncFunction(path)
    }
    if (!inTest && use.startsWith('assert')) rootAssert(path)
    // t.equal(a, b, 'message', { pattern }): tap shows the values of
    // the object when the assertion fails.
    const kept = new Set(use.match(/\$\d/g))
    if (
      !option &&
      use.startsWith('assert') &&
      extra?.type === 'ObjectExpression' &&
      !kept.has(`$${args.length - 1}`) &&
      (extra.properties as Node[]).some(p => !/^(skip|todo)$/.test(String(nameOf(p.key as Node))))
    )
      todo(path, TODO.diagnostic)
    // A class in a pattern of tap is a check of the class of the
    // value: String is a check of its typeof.
    if (use.startsWith('assert.match(') && !ownAny) {
      const classes = (n: Node | undefined | null): void => {
        // A name that the file declares with const, let, or var can
        // be an object of a pattern. So can a name in capitals, such
        // as EXPECTED, if it is not a class of the runtime, as URL is.
        if (
          n?.type === 'Identifier' &&
          /^[A-Z]/.test(nameOf(n)!) &&
          (/[a-z]/.test(nameOf(n)!) || typeof (globalThis as Record<string, unknown>)[nameOf(n)!] === 'function') &&
          !new RegExp(`\\b(const|let|var)\\s+${nameOf(n)}\\b`).test(source)
        ) {
          const name = nameOf(n)!
          replace(
            n.start,
            n.end,
            /^(Number|String|Boolean|Function|BigInt|Symbol|Object)$/.test(name)
              ? `any.${name.toLowerCase()}`
              : name === 'Array'
                ? 'any.array'
                : `any.instanceOf(${name})`,
          )
          used.add('any')
        } else if (n?.type === 'ObjectExpression')
          for (const p of n.properties as Node[]) {
            if (p.type === 'Property' && !p.shorthand) classes(p.value as Node)
          }
        else if (n?.type === 'ArrayExpression') for (const e of n.elements as (Node | null)[]) classes(e)
      }
      classes(args[1])
    }
    return rewrite(node, use, args)
  }

  // The comment that names the environment of the file goes away:
  // the `dom` key of the configuration has the files with a DOM.
  const docblock =
    /\/\*[\s*]*@(?:vitest|jest)-environment\s+(node|jsdom|happy-dom)[\s*]*\*\/[ \t]*\r?\n?/.exec(source) ??
    /^[ \t]*\/\/\s*@(?:vitest|jest)-environment\s+(node|jsdom|happy-dom)[ \t]*\r?\n?/m.exec(source)
  const imports = (module: RegExp): boolean =>
    (program.body as Node[]).some(
      node => node.type === 'ImportDeclaration' && module.test(String((node.source as { value?: unknown }).value)),
    )
  // A file that asks for a DOM, or that uses a library that needs
  // one. A file with the node environment makes its own DOM.
  const dom: Converted['dom'] =
    docblock?.[1] === 'jsdom' || docblock?.[1] === 'happy-dom'
      ? docblock[1]
      : !docblock && imports(/^@testing-library\//)
        ? true
        : undefined
  if (docblock) {
    replace(docblock.index, docblock.index + docblock[0].length, '')
    changes++
  }
  // process.env.NAME = value, before an import of the file.
  const lastImport = (program.body as Node[]).findLast(node => node.type === 'ImportDeclaration')
  if (esm && lastImport)
    for (const node of program.body as Node[])
      if (
        node.start < lastImport.start &&
        node.type === 'ExpressionStatement' &&
        /^process\.env\b[^=]*=[^=]/.test(text(node))
      )
        todo([program, node], TODO.envFirst)
  // A file of tap with assertions at the top level, and no tests:
  // the code after the imports goes into one test.
  const rest = (program.body as Node[]).filter(node => lastImport && node.start > lastImport.start)
  const tapNames = [...roles].filter(([, role]) => role === 'tap').map(([name]) => name)
  const calls = (pattern: string): boolean =>
    tapNames.some(name => new RegExp(`\\b${name}\\.(${pattern})\\(`).test(rest.map(text).join('\n')))
  if (
    framework === 'tap' &&
    esm &&
    rest.length &&
    !tapTests.size &&
    !rest.some(node => node.type.startsWith('Export')) &&
    !calls('test|only|skip|todo') &&
    calls(Object.keys(TAP).join('|'))
  ) {
    wrapRoot = true
    const top = (n: Node): boolean =>
      n.type === 'AwaitExpression' ||
      (n.type === 'ForOfStatement' && n.await === true) ||
      children(n).some(c => !FUNCTION.has(c.type) && c.type !== 'FunctionDeclaration' && top(c))
    let from = lineStart(rest[0]!.start)
    // A comment just above the first statement is about it: it goes
    // into the test too.
    while (from > lastImport!.end && /^\s*(\/\/|\/\*|\*)/.test(source.slice(lineStart(from - 1), from)))
      from = lineStart(from - 1)
    const name = file
      .split(/[\\/]/)
      .pop()!
      .replace(/(\.(test|spec))?\.[cm]?[jt]sx?$/, '')
    rootHead = {
      start: from,
      end: from,
      text: `${todoComment('', TODO.rootTest)}test('${name.replace(/['\\]/g, '\\$&')}', ${rest.some(top) ? 'async ' : ''}() => {\n`,
    }
    edits.push(rootHead)
    edits.push({ start: rest.at(-1)!.end, end: rest.at(-1)!.end, text: '\n})' })
    shifts.push({ start: from - 1, end: rest.at(-1)!.end, by: 2 })
    rootSpan = [from, rest.at(-1)!.end]
    used.add('test')
    changes++
  }
  // --- The clocks of the file ---
  /** A block where the name `clock` is the clock of fakeClock(), after the position `from`. */
  const clockScopes: { block: Node; from: number; call: Node }[] = []
  /** Each `vi.useFakeTimers()` call that becomes fakeClock(): true if a hook makes the clock. */
  const clockCalls = new Map<Node, boolean>()
  /**
   * `vi.useFakeTimers()` with no argument, as a statement of a test
   * or of a `beforeEach` or `beforeAll` hook. In a test it becomes
   * `const clock = fakeClock()`. In a hook, a `let clock` before the
   * hook gets the clock, for each test that the hook is for.
   */
  const planClocks = (node: Node, path: Node[]): void => {
    path = [...path, node]
    const [outer, fn, block, statement] = path.slice(-5)
    const callee = node.type === 'CallExpression' ? (node.callee as Node) : undefined
    if (
      callee?.type === 'MemberExpression' &&
      roleOf(callee.object as Node) === 'vi' &&
      nameOf(callee.property as Node) === 'useFakeTimers' &&
      !(node.arguments as Node[]).length &&
      statement?.type === 'ExpressionStatement' &&
      block?.type === 'BlockStatement' &&
      fn &&
      FUNCTION.has(fn.type) &&
      outer?.type === 'CallExpression' &&
      (outer.arguments as Node[]).includes(fn)
    ) {
      let base = outer.callee as Node
      while (base.type === 'MemberExpression' || base.type === 'CallExpression')
        base = (base.type === 'MemberExpression' ? base.object : base.callee) as Node
      const role = roleOf(base)
      // The statement of the hook, and the block that it is in.
      const [scope, hook] = path.slice(-7)
      if (role === 'test') {
        clockScopes.push({ block, from: statement.end, call: node })
        clockCalls.set(node, false)
      } else if (
        role === 'hook' &&
        nameOf(outer.callee as Node)?.startsWith('before') &&
        hook?.type === 'ExpressionStatement' &&
        (scope?.type === 'BlockStatement' || scope?.type === 'Program')
      ) {
        clockScopes.push({ block: scope, from: hook.start, call: node })
        clockCalls.set(node, true)
        const type = /\.[cm]?tsx?$/.test(file) ? ': FakeClock' : ''
        const indent = /[ \t]*$/.exec(source.slice(0, hook.start))![0]
        edits.push({ start: hook.start, end: hook.start, text: `let clock${type}\n${indent}` })
        if (type) used.add('type FakeClock')
      }
    }
    for (const child of children(node)) planClocks(child, path)
  }
  // A file with the name `clock` gets no clock from this command.
  const named = (node: Node): boolean => nameOf(node) === 'clock' || children(node).some(named)
  if (!named(program)) planClocks(program, [])
  /**
   * True if the name `clock` is a clock at the place of `path`: the
   * place is in a block with a clock, and after the start of each
   * clock of the blocks that it is in.
   */
  const hasClock = (path: Node[]): boolean => {
    const around = clockScopes.filter(({ block }) => path.includes(block))
    return around.length > 0 && around.every(({ from }) => path.at(-1)!.start >= from)
  }
  /**
   * The `vi.useFakeTimers()` calls whose clock runs a timer of 0 ms at
   * the current time, as the old tool does: a test moves that clock
   * by 0, or starts a timer of 0 ms on it.
   */
  const zeroClocks = new Set<Node>()
  const planZero = (node: Node, path: Node[]): void => {
    path = [...path, node]
    if (node.type === 'CallExpression' && hasClock(path)) {
      const callee = node.callee as Node
      const [first, second] = node.arguments as Node[]
      const isZero = (n: Node | undefined): boolean => n?.type === 'Literal' && n.value === 0
      const moves =
        callee.type === 'MemberExpression' &&
        roleOf(callee.object as Node) === 'vi' &&
        /^advanceTimersByTime(Async)?$/.test(String(nameOf(callee.property as Node))) &&
        isZero(first)
      const starts = nameOf(callee) === 'setTimeout' && !!first && (!second || isZero(second))
      if (moves || starts) for (const { block, call } of clockScopes) if (path.includes(block)) zeroClocks.add(call)
    }
    for (const child of children(node)) planZero(child, path)
  }
  if (clockScopes.length) planZero(program, [])

  // --- The module mocks of the file ---
  /**
   * `vi.spyOn(ns, 'key')`, where `ns` is `import * as ns`, in a file
   * that imports one module of the project: the module under test.
   * The namespace becomes a mock object with a spy on the real
   * function for each such key, and the import of the module under
   * test becomes a `mockImport` with that object. The `spyOn` calls
   * then change the object.
   */
  const planMocks = (): void => {
    const imports = (program.body as Node[]).filter(n => n.type === 'ImportDeclaration')
    const local = (n: Node): string => (n.local as { name: string }).name
    const moduleOf = (n: Node): string => (n.source as { value: string }).value
    const specifiers = (n: Node): Node[] => n.specifiers as Node[]
    const whole = (n: Node): boolean => specifiers(n).some(one => one.type === 'ImportNamespaceSpecifier')
    const from = (one: Node): string => (one.type === 'ImportDefaultSpecifier' ? 'default' : text(one.imported as Node))
    const pattern = (list: Node[]): string =>
      `{ ${list.map(one => (from(one) === local(one) ? from(one) : `${from(one)}: ${local(one)}`)).join(', ')} }`
    // The imports of project modules that load a module.
    const own = imports.filter(n => n.importKind !== 'type' && moduleOf(n).startsWith('.') && specifiers(n).length)
    if (/\brequire\(/.test(source)) return
    /** Each `import(...)` of the file, and true if it is in a function. */
    const dynamic = new Map<Node, boolean>()
    /** The two nodes around each one. */
    const around = new Map<Node, [Node | undefined, Node | undefined]>()
    const findDynamic = (node: Node, inner: boolean, up?: Node, top?: Node): void => {
      if (node.type === 'ImportExpression') {
        dynamic.set(node, inner)
        around.set(node, [up, top])
      }
      for (const child of children(node))
        findDynamic(child, inner || FUNCTION.has(node.type) || node.type === 'FunctionDeclaration', node, up)
    }
    findDynamic(program, false)

    // --- vi.mock(module, factory) ---
    /** A module that the file replaces: its statement, the object of its factory, and the name of the mock object. */
    type Factory = {
      statement: Node
      call: Node
      path: Node
      object: Node
      module: string
      keys: Set<string>
      name: string
      spread: boolean
      /** The uses of the real module in the values of the object, and the name for it. */
      refs: Node[]
      /** The `vi.importActual` calls of those uses. */
      actual: Node[]
      real: string
    }
    const factories: Factory[] = []
    /** The vi.mock calls that replace nothing: the factory gives only the real module. */
    const same: Node[] = []
    const ACTUAL = /\b(importOriginal|importActual|requireActual)\b/
    const bare = (n: Node): Node =>
      /^TS(As|Satisfies|NonNull)Expression$/.test(n.type) ? bare(n.expression as Node) : n
    for (const statement of program.body as Node[]) {
      const call = statement.type === 'ExpressionStatement' ? (statement.expression as Node) : undefined
      const callee = call?.type === 'CallExpression' ? (call.callee as Node) : undefined
      if (
        callee?.type !== 'MemberExpression' ||
        roleOf(callee.object as Node) !== 'vi' ||
        nameOf(callee.property as Node) !== 'mock'
      )
        continue
      const [first, fn, ...rest] = call!.arguments as Node[]
      // vi.mock(import('dep'), factory) names the module 'dep'.
      const path = first?.type === 'ImportExpression' ? (first.source as Node) : first
      if (path !== first) dynamic.delete(first!)
      if (path?.type !== 'Literal' || typeof path.value !== 'string' || !fn || rest.length || !FUNCTION.has(fn.type))
        return
      const params = fn.params as Node[]
      // The names that have the real module.
      const actual = new Set<string>()
      if (params.length > 1 || (params[0] && params[0].type !== 'Identifier')) return
      let object = fn.body as Node
      if (object.type === 'BlockStatement') {
        const body = object.body as Node[]
        const last = body.at(-1)
        for (const one of body.slice(0, -1)) {
          const [declared, ...more] = one.type === 'VariableDeclaration' ? (one.declarations as Node[]) : []
          const name = declared && nameOf(declared.id as Node)
          let init = declared?.init as Node | undefined
          if (init?.type === 'AwaitExpression') init = init.argument as Node
          // `await import('dep')` in the factory of 'dep' is the real module.
          const same = init?.type === 'ImportExpression' && (init.source as Node).value === path.value
          if (name === undefined || more.length || !init || !(same || ACTUAL.test(text(init)))) return
          if (same) dynamic.delete(init)
          actual.add(name)
        }
        if (last?.type !== 'ReturnStatement' || !last.argument) return
        object = last.argument as Node
      }
      object = bare(object)
      if (object.type !== 'ObjectExpression') return
      const keys = new Set<string>()
      const refs: Node[] = []
      const calls: Node[] = []
      const param = nameOf(params[0])
      const findRefs = (n: Node): void => {
        if (n.type === 'Identifier' && actual.has(nameOf(n)!)) refs.push(n)
        // `(await importOriginal()).key` reads the real module.
        const called = n.type === 'AwaitExpression' ? (n.argument as Node) : undefined
        const callee = called?.type === 'CallExpression' ? (called.callee as Node) : undefined
        const given = (called?.arguments ?? []) as Node[]
        if (
          callee &&
          (param !== undefined && nameOf(callee) === param
            ? !given.length
            : callee.type === 'MemberExpression' &&
              roleOf(callee.object as Node) === 'vi' &&
              nameOf(callee.property as Node) === 'importActual' &&
              given.length === 1 &&
              given[0]!.value === path.value)
        ) {
          const inParens = source[n.start - 1] === '(' && source[n.end] === ')'
          refs.push({ start: n.start - +inParens, end: n.end + +inParens } as Node)
          calls.push(called!)
          return
        }
        for (const child of children(n))
          if (
            !(
              (n.type === 'Property' || n.type === 'MemberExpression') &&
              !n.computed &&
              child === (n.key ?? n.property)
            )
          )
            findRefs(child)
      }
      let spreads = 0
      for (const one of object.properties as Node[]) {
        if (one.type !== 'SpreadElement') findRefs(one.value as Node)
        // An other use of the function that gives the real module.
        if (
          one.type !== 'SpreadElement' &&
          param !== undefined &&
          mentions(one, param) &&
          !refs.some(
            ref => ref.start >= one.start && ref.end <= one.end && source.slice(ref.start, ref.end).includes(param),
          )
        )
          return
        if (one.type === 'SpreadElement') {
          const spread = bare(one.argument as Node)
          if (spreads++ || (!actual.has(nameOf(spread)!) && !ACTUAL.test(text(spread)))) return
        } else {
          const key = one.computed ? undefined : nameOf(one.key as Node)
          if (key === undefined || key === '__esModule') return
          keys.add(key)
        }
      }
      const module = path.value
      // `import type * as dep` is not a value: it stays.
      const namespace = imports
        .filter(n => n.importKind !== 'type' && moduleOf(n) === module && whole(n))
        .map(n => local(specifiers(n).find(one => one.type === 'ImportNamespaceSpecifier')!))[0]
      const base = module
        .replace(/\.[cm]?[jt]sx?$/, '')
        .split(/[/:]/)
        .at(-1)!
        .replace(/[^\w$]+(\w?)/g, (_, next: string) => next.toUpperCase())
      const name = namespace ?? `${base}Mock`
      const real = `${namespace ?? base}Real`
      if (!keys.size && spreads && !namespace) {
        same.push(statement)
        continue
      }
      if (
        !/^[A-Za-z_$][\w$]*$/.test(name) ||
        (!namespace && declares(name)) ||
        (refs.length && declares(real)) ||
        factories.some(f => f.name === name || f.module === module)
      )
        return
      factories.push({
        statement,
        call: call!,
        path,
        object,
        module,
        keys,
        name,
        spread: spreads > 0,
        refs,
        actual: calls,
        real,
      })
    }
    // A vi.mock call in a function, vi.doMock, or a vi.hoisted call
    // that stays.
    if (
      source.split(/\b(?:vi|jest)\.(?:mock|doMock|hoisted)\(/).length - 1 !==
      factories.length + same.length + hoistedCalls.size
    )
      return
    const replaced = new Map(factories.map(f => [f.module, f]))
    // `import('../src/a.ts')` in other code loads a module under
    // test. An import of a package stays.
    /**
     * `await import('dep')` of a replaced module, its mock object, and
     * the names that read it.
     */
    const reads: [Node, Factory, string[]][] = []
    for (const [node] of dynamic) {
      const module = (node.source as Node).value
      if (typeof module !== 'string') return
      const factory = replaced.get(module)
      if (factory) {
        // `const { a } = await import('dep')` reads the mock object,
        // if the factory has each name.
        const [awaited, declared] = around.get(node)!
        const id = declared?.type === 'VariableDeclarator' ? (declared.id as Node) : undefined
        if (
          awaited?.type !== 'AwaitExpression' ||
          declared!.init !== awaited ||
          id?.type !== 'ObjectPattern' ||
          !(id.properties as Node[]).every(
            one =>
              one.type === 'Property' &&
              !one.computed &&
              factory.keys.has(nameOf(one.key as Node)!) &&
              (one.value as Node).type === 'Identifier' &&
              !declares(nameOf(one.value as Node)!),
          )
        )
          return
        reads.push([awaited, factory, (id.properties as Node[]).map(one => nameOf(one.value as Node)!)])
      }
      if (factory || !module.startsWith('.')) dynamic.delete(node)
    }

    // --- vi.spyOn(namespace, 'key') ---
    const names = new Set(own.flatMap(n => specifiers(n).map(local)))
    /** A namespace, then the keys that the file spies on. */
    const keys = new Map<string, Set<string>>()
    const spyKey = (call: Node | undefined, object: Node): string | undefined => {
      const [first, key, ...rest] = (call?.arguments ?? []) as Node[]
      return call?.type === 'CallExpression' &&
        makes(call) === 'spyOn' &&
        first === object &&
        !rest.length &&
        key?.type === 'Literal' &&
        typeof key.value === 'string'
        ? key.value
        : undefined
    }
    const collect = (node: Node): void => {
      const [object] = (node.arguments ?? []) as Node[]
      const name = object && nameOf(object)
      const key = name !== undefined && namespaces.has(name) ? spyKey(node, object!) : undefined
      if (key !== undefined) keys.set(name!, (keys.get(name!) ?? new Set()).add(key))
      children(node).forEach(collect)
    }
    collect(program)
    const spied = [...keys].filter(([name]) => !replaced.has(namespaces.get(name)!))
    /** The namespaces whose mock object has each real export too: the file uses them in an other way. */
    const entire = new Set<string>()
    // The namespace of a replaced module is the mock object: it has
    // the keys of the factory, and with a spread of the real module,
    // each other export.
    const spreads = (name: string): boolean =>
      !!factories.find(f => f.name === name)?.spread && !declares(`${name}Real`)
    for (const { module, name, keys: has } of factories)
      if (namespaces.get(name) === module) {
        if ([...(keys.get(name) ?? [])].some(key => !has.has(key))) {
          if (!spreads(name)) return
          entire.add(name)
        }
        keys.set(name, has)
      }
    /** The names of project modules that the file uses as a type, and as a value. */
    const typeUse = new Set<string>()
    const valueUse = new Set<string>()
    /** The places in a type where a spied namespace is the real module. */
    const realUses: Node[] = []
    // False for a use of a namespace that a mock object cannot serve.
    const fits = (node: Node, parent?: Node): boolean => {
      if (node.type === 'ImportDeclaration') return true
      const name = node.type === 'Identifier' ? nameOf(node)! : undefined
      if (name !== undefined && names.has(name))
        (parent && /^TS(TypeReference|QualifiedName|ClassImplements|InterfaceHeritage)$/.test(parent.type)
          ? typeUse
          : valueUse
        ).add(name)
      const set = name === undefined ? undefined : keys.get(name)
      if (
        set &&
        spyKey(parent, node) === undefined &&
        !(
          parent?.type === 'MemberExpression' &&
          parent.object === node &&
          !parent.computed &&
          set.has(nameOf(parent.property as Node)!)
        )
      ) {
        // `typeof dep` and `dep.Kind` in a type.
        const inType =
          (parent?.type === 'TSTypeQuery' && parent.exprName === node) ||
          (parent?.type === 'TSQualifiedName' && parent.left === node)
        if (replaced.has(namespaces.get(name!)!) && !spreads(name!)) return false
        if (inType) realUses.push(node)
        // An other use of the namespace: the mock object has each
        // real export too.
        else entire.add(name!)
      }
      return children(node).every(child => fits(child, node))
    }
    if (!fits(program)) return
    /** True for a name of an import that the file uses only as a type. */
    const isType = (one: Node): boolean =>
      one.importKind === 'type' || (typeUse.has(local(one)) && !valueUse.has(local(one)))
    const typeText = (one: Node): string => (one.importKind === 'type' ? text(one) : `type ${text(one)}`)
    const bareType = (name: string): string => name.replace(/^type\s+/, '')
    /** True for a name that the file uses as a type and as a value, such as a class. */
    const dual = (one: Node): boolean =>
      one.type !== 'ImportNamespaceSpecifier' && typeUse.has(local(one)) && valueUse.has(local(one))
    // A type of a namespace of a module under test: a const is not
    // a type. A name that is a type and a value gets a type with
    // the name, from an import of the type with an other name.
    if (
      own.some(n =>
        specifiers(n).some(one =>
          one.type === 'ImportNamespaceSpecifier'
            ? typeUse.has(local(one)) && !keys.has(local(one))
            : dual(one) && (declares(`${local(one)}Type`) || replaced.has(moduleOf(n))),
        ),
      )
    )
      return
    const modules = new Set([...spied.map(([name]) => namespaces.get(name)), ...replaced.keys()])
    // A mock that replaces nothing goes away. An empty mock would
    // give a new instance of the module, and vitest gives none.
    const removeSame = (): void => {
      for (const statement of same) {
        mockCalls.set(statement.expression as Node, [])
        removeLine(statement)
      }
    }
    if (!modules.size) {
      removeSame()
      return
    }
    // The modules under test: each other import of a project module.
    const loaded = own.filter(n => !modules.has(moduleOf(n)) && !specifiers(n).every(isType))
    // mockImport makes a new instance only of a module that imports
    // a mock: each other module stays a plain import.
    const reached = loaded.filter(n => reaches?.(moduleOf(n), [...modules] as string[]) ?? true)
    /** True if the code reads the name when it runs: not in a function. */
    const runs = (n: Node, name: string): boolean =>
      nameOf(n) === name ||
      (!FUNCTION.has(n.type) && n.type !== 'FunctionDeclaration' && children(n).some(child => runs(child, name)))
    // A mock object that reads a name of a module when it is made:
    // the module loads before the mocks. It stays a plain import
    // if it imports no other mock.
    const feeds = new Set<Node>()
    const candidates = reached.length ? reached : loaded
    for (const n of candidates) {
      const fed = factories.filter(f => specifiers(n).some(one => runs(f.object, local(one)))).map(f => f.module)
      if (!fed.length) continue
      const others = ([...modules] as string[]).filter(module => !fed.includes(module))
      if (others.length && (reaches?.(moduleOf(n), others) ?? true)) return
      feeds.add(n)
    }
    const subjects = candidates.filter(n => !feeds.has(n))
    if (
      !modules.size ||
      !(subjects.length || dynamic.size) ||
      [...dynamic.keys()].some(node => modules.has((node.source as Node).value as string)) ||
      subjects.some(n => specifiers(n).length > 1 && whole(n)) ||
      spied.some(([name]) => declares(`${name}Real`)) ||
      // A second import of the module of a spied namespace. For a
      // package, only with a spied export: the name of the file is
      // the real export. The other exports of a project module are
      // those of the new instance, and an import of the file is not.
      imports.some(
        n =>
          n.importKind !== 'type' &&
          spied.some(
            ([name, keys]) =>
              namespaces.get(name) === moduleOf(n) &&
              !specifiers(n).some(one => local(one) === name) &&
              (moduleOf(n).startsWith('.') ||
                specifiers(n).some(one => one.type !== 'ImportSpecifier' || keys.has(from(one)))),
          ),
      )
    )
      return

    // --- The imports of a replaced module ---
    /** A factory, then the line that gives the names of its spies. */
    const given = new Map<Factory, string>()
    const changed: [Node, string | undefined][] = []
    /** A factory, then the name of the import of its real module. */
    const realNames = new Map<Factory, Node>()
    const moved: string[] = []
    for (const n of imports) {
      const factory = n.importKind === 'type' ? undefined : replaced.get(moduleOf(n))
      if (!factory) continue
      if (whole(n)) {
        if (specifiers(n).length > 1) return
        const [one] = specifiers(n) as [Node]
        // The real module stays, with an other name.
        if (factory.refs.length || entire.has(local(one)) || realUses.some(use => nameOf(use) === local(one)))
          realNames.set(factory, one.local as Node)
        else changed.push([n, undefined])
        continue
      }
      const mock = specifiers(n).filter(one => !isType(one) && factory.keys.has(from(one)))
      const real = specifiers(n).filter(one => !mock.includes(one))
      // The real exports of a replaced project module are those of
      // the new instance, and an import of the file is not.
      if (real.some(one => !isType(one)) && moduleOf(n).startsWith('.')) return
      if (real.some(one => one.type === 'ImportDefaultSpecifier') || given.has(factory)) return
      if (mock.length) given.set(factory, `const ${pattern(mock)} = ${factory.name}`)
      moved.push(...mock.map(local))
      // `import { type A }` loads the module, and `import type`
      // does not.
      const kept = real.map(one => (isType(one) ? typeText(one) : text(one)))
      const only = real.every(isType)
        ? `import type { ${kept.map(bareType).join(', ')} }`
        : `import { ${kept.join(', ')} }`
      changed.push([n, real.length ? `${only} from ${text(n.source as Node)}` : undefined])
    }
    // The code between the imports and the last vi.mock call runs
    // before the new instance loads.
    const lastImport = imports.at(-1)!
    const lastFactory = factories.at(-1)
    // An import at the top level needs the mock objects: they are
    // after the last import and the last vi.mock call.
    const ready = Math.max(lastImport.end, lastFactory?.statement.end ?? 0)
    if ([...dynamic].some(([node, inner]) => !inner && node.start < ready)) return
    if (lastFactory) {
      const late = [...subjects.flatMap(n => specifiers(n).map(local)), ...moved]
      // With an import after the last vi.mock call, the new lines
      // are before that import: each statement above them counts.
      const first = lastFactory.statement.start < lastImport.end ? 0 : lastImport.end
      const between = (program.body as Node[]).filter(
        n =>
          n.type !== 'ImportDeclaration' &&
          n.start >= first &&
          n.end < lastFactory.statement.start &&
          !factories.some(f => f.statement === n) &&
          !same.includes(n),
      )
      // A name in a type is no value: `vi.fn<(options: Options) => void>()`.
      const value = (n: Node, name: string): boolean =>
        nameOf(n) === name ||
        (/^TS(As|Satisfies|NonNull)Expression$/.test(n.type)
          ? value(n.expression as Node, name)
          : !n.type.startsWith('TS') && children(n).some(child => value(child, name)))
      if (between.some(n => late.some(name => value(n, name)))) return
    }
    // A statement that reads a mock object when it runs, before the
    // line that makes the object.
    const made: [string, number][] = [
      ...spied.map(([name]): [string, number] => [name, ready]),
      ...factories
        .filter(f => namespaces.get(f.name) === f.module)
        .map((f): [string, number] => [f.name, f.statement.start]),
    ]
    if (
      (program.body as Node[]).some(
        n =>
          n.type !== 'ImportDeclaration' &&
          !factories.some(f => f.statement === n) &&
          made.some(([name, at]) => n.start < at && runs(n, name)),
      )
    )
      return

    // --- The edits ---
    removeSame()
    const lines: string[] = []
    // A `;` after the new lines, if the code after `at` starts with
    // `(` or `[`: with no `;`, that code is a call of the line.
    const end = (at: number): string => (/^(\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*[([`]/.test(source.slice(at)) ? ';' : '')
    for (const [name, set] of spied) {
      mockObjects.add(name)
      const of = imports.find(n => specifiers(n).some(one => local(one) === name))!
      const one = specifiers(of).find(one => local(one) === name)!
      replace((one.local as Node).start, (one.local as Node).end, `${name}Real`)
      const real = entire.has(name) ? `...${name}Real, ` : ''
      lines.push(`const ${name} = { ${real}${[...set].map(key => `${key}: spy(${name}Real.${key})`).join(', ')} }`)
    }
    for (const [n, to] of changed) {
      if (to === undefined) removeLine(n)
      else replace(n.start, n.end, to)
    }
    for (const name of moved) {
      imported.delete(name)
      mockSpies.add(name)
    }
    mocked.clear()
    const loader = (n: Node): string => `() => import(${text(n.source as Node)})`
    const one = (n: Node): string =>
      whole(n) ? local(specifiers(n)[0]!) : pattern(specifiers(n).filter(one => !isType(one)))
    /** The import of the types of a module under test. */
    const types = (n: Node): string | undefined => {
      const list = [
        ...specifiers(n).filter(isType).map(typeText),
        ...specifiers(n)
          .filter(dual)
          .map(one => `type ${from(one)} as ${local(one)}Type`),
      ]
      return list.length ? `import type { ${list.map(bareType).join(', ')} } from ${text(n.source as Node)}` : undefined
    }
    // The walk changes these: it does not reach one in code that a
    // rule removes.
    for (const node of realUses) realTypes.add(node)
    const mocks = [
      ...spied.map(([name]) => `[() => import('${namespaces.get(name)!}'), ${name}]`),
      ...factories.map(f => `[() => import(${text(f.path)}), ${f.name}]`),
    ].join(', ')
    const [first] = subjects
    if (first)
      lines.push(
        subjects.length === 1
          ? `const ${one(first)} = await mockImport(${loader(first)}, [${mocks}])`
          : `const [${subjects.map(one).join(', ')}] = await mockImport([${subjects.map(loader).join(', ')}], [${mocks}])`,
      )
    for (const one of subjects.flatMap(n => specifiers(n).filter(dual)))
      lines.push(`type ${local(one)} = ${local(one)}Type`)
    // Each import in a test gives a new instance with the mocks.
    for (const [node] of dynamic) {
      edits.push({ start: node.start, end: node.start, text: 'mockImport(() => ' })
      edits.push({ start: node.end, end: node.end, text: `, [${mocks}])` })
    }
    for (const [awaited, factory, names] of reads) {
      replace(awaited.start, awaited.end, factory.name)
      for (const name of names) mockSpies.add(name)
    }
    for (const factory of factories) {
      const { statement, call, object, name } = factory
      mockObjects.add(name)
      const properties = (object.properties as Node[]).filter(property => property.type !== 'SpreadElement')
      const kept = realNames.get(factory)
      if (kept) replace(kept.start, kept.end, `${name}Real`)
      // With only the real module, the mock is empty: a new instance.
      if (!properties.length && !kept) replace(object.start, object.end, '{}')
      else
        for (const property of object.properties as Node[])
          if (property.type === 'SpreadElement') {
            if (kept) replace(property.start, property.end, `...${name}Real`)
            else removeProperty(property)
          }
      mockCalls.set(call, properties)
      for (const property of properties) if (property.kind === 'get') todo([program, property], TODO.getter)
      // A value of the object reads the real module.
      for (const ref of factory.refs) replace(ref.start, ref.end, factory.real)
      for (const call of factory.actual) actualCalls.add(call)
      const lead = factory.refs.length && !kept ? `import * as ${factory.real} from ${text(factory.path)}\n` : ''
      replace(statement.start, object.start, `${lead}const ${name} = `)
      const names = given.get(factory)
      const tail = factory === lastFactory && lines.length ? `\n\n${lines.join('\n')}${end(statement.end)}` : ''
      replace(object.end, statement.end, (names ? `\n${names}` : '') + tail)
    }
    for (const subject of subjects) {
      const kept = types(subject)
      if (subject === lastImport && !lastFactory)
        replace(subject.start, subject.end, [...(kept ? [kept] : []), ...lines].join('\n') + end(subject.end))
      else if (kept) replace(subject.start, subject.end, kept)
      else removeLine(subject)
    }
    if (!lastFactory && !subjects.includes(lastImport) && lines.length)
      edits.push({ start: lastImport.end, end: lastImport.end, text: `\n\n${lines.join('\n')}${end(lastImport.end)}` })
    used.add('mockImport')
    if (spied.length) used.add('spy')
  }
  // `const names = vi.hoisted(fn)` at the top level, where no code
  // before the statement has one of the names: vitest runs `fn`
  // before each other statement of the file, and the code of its
  // place then has the same values.
  for (const statement of program.body as Node[]) {
    const [declared, ...more] = statement.type === 'VariableDeclaration' ? (statement.declarations as Node[]) : []
    let call = declared?.init as Node | undefined
    if (call?.type === 'AwaitExpression') call = call.argument as Node
    const callee = call?.type === 'CallExpression' ? (call.callee as Node) : undefined
    const [fn, ...rest] = (call?.arguments ?? []) as Node[]
    if (
      callee?.type === 'MemberExpression' &&
      roleOf(callee.object as Node) === 'vi' &&
      nameOf(callee.property as Node) === 'hoisted' &&
      !more.length &&
      fn &&
      !rest.length &&
      FUNCTION.has(fn.type) &&
      !(fn.params as Node[]).length &&
      !text(declared!.id as Node)
        .match(/[\w$]+/g)!
        .some(name => new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`).test(source.slice(0, statement.start)))
    )
      hoistedCalls.add(call!)
  }
  // `const span = { end: vi.fn() } as unknown as Span`, with a check
  // of `span.end` as a spy: the cast hides the type of the spy. The
  // spy gets its own `const` before the object, and each such check
  // uses that name. The command then converts the new text.
  const nameEdits: { start: number; end: number; text: string }[] = []
  const nameScopes: { block: Node; name: string }[] = []
  let spyNames = 0
  /** The count of uses of a name in a node, as a variable. */
  const variable = (n: Node, name: string, parent?: Node): number =>
    (nameOf(n) === name &&
    !(parent?.type === 'MemberExpression' && parent.property === n && !parent.computed) &&
    !(parent?.type === 'Property' && parent.key === n && !parent.computed && !parent.shorthand)
      ? 1
      : 0) + children(n).reduce((sum, child) => sum + variable(child, name, n), 0)
  const nameSpies = (block: Node): void => {
    for (const line of Array.isArray(block.body) ? (block.body as Node[]) : []) {
      const [one, ...more] = line.type === 'VariableDeclaration' ? (line.declarations as Node[]) : []
      const object = nameOf(one?.id as Node | undefined)
      let literal = one?.init as Node | undefined
      while (literal?.type === 'TSAsExpression') literal = literal.expression as Node
      if (
        line.kind !== 'const' ||
        more.length ||
        !object ||
        literal?.type !== 'ObjectExpression' ||
        // With no cast and no type, the key has the type of the spy.
        (literal === one!.init && !(one!.id as Node).typeAnnotation) ||
        // The name of the object is one variable in the block.
        children(block).some(function again(n: Node): boolean {
          return (
            (n !== one &&
              /^(VariableDeclarator|FunctionDeclaration|ClassDeclaration)$/.test(n.type) &&
              namesIn(n.id as Node).includes(object)) ||
            ((n.params as Node[] | undefined) ?? []).flatMap(namesIn).includes(object) ||
            children(n).some(again)
          )
        })
      )
        continue
      for (const property of literal.properties as Node[]) {
        const key =
          property.type === 'Property' && !property.computed && !property.shorthand
            ? nameOf(property.key as Node)
            : undefined
        const value = property.value as Node | undefined
        const made = value?.type === 'CallExpression' ? (implChain(value)?.root ?? value) : undefined
        if (!key || !made || makes(made) !== 'spy') continue
        // The uses of the key as a spy, and each other change of it.
        const uses: Node[] = []
        let changed = false
        const find = (n: Node, parent?: Node): void => {
          if (n.type === 'MemberExpression' && nameOf(n.object as Node) === object) {
            const outer = parent?.type === 'CallExpression' ? (parent.callee as Node) : undefined
            if (
              n.computed ||
              (parent?.type === 'AssignmentExpression' && parent.left === n && nameOf(n.property as Node) === key)
            )
              changed = true
            else if (
              nameOf(n.property as Node) === key &&
              (parent?.type === 'MemberExpression'
                ? parent.object === n && String(nameOf(parent.property as Node)).startsWith('mock')
                : outer !== n &&
                  (roleOf(outer) === 'expect' || nameOf(outer?.property as Node | undefined) === 'mocked'))
            )
              uses.push(n)
          }
          for (const child of children(n)) find(child, n)
        }
        find(block)
        const name = [key, `${object}${key[0]!.toUpperCase()}${key.slice(1)}`].find(
          name =>
            !reservedWord(name) &&
            !variable(block, name) &&
            !nameScopes.some(s => s.name === name && s.block.start <= block.end && block.start <= s.block.end),
        )
        if (!uses.length || changed || !name) continue
        nameScopes.push({ block, name })
        spyNames++
        const indent = indentAt(line.start)
        nameEdits.push(
          {
            start: line.start,
            end: line.start,
            text: `const ${name} = ${text(value!).replaceAll(`\n${indentAt(property.start)}`, `\n${indent}`)}\n${indent}`,
          },
          { start: property.start, end: property.end, text: name === key ? name : `${key}: ${name}` },
          ...uses.map(use => ({ start: use.start, end: use.end, text: name })),
        )
      }
    }
    children(block).forEach(nameSpies)
  }
  nameSpies(program)
  if (nameEdits.length) {
    let code = source
    for (const edit of nameEdits.toReversed().sort((a, b) => b.start - a.start))
      code = code.slice(0, edit.start) + edit.text + code.slice(edit.end)
    // The place of each statement to remove, in the new text.
    const at = (place: number): number =>
      nameEdits.reduce(
        (sum, edit) =>
          sum + (edit.start < place || edit.end === place ? edit.text.length - (edit.end - edit.start) : 0),
        place,
      )
    const result = convertSource(
      code,
      file,
      parse,
      children,
      migrate,
      new Set([...drop].map(at)),
      globals,
      patterned,
      helpers,
      reaches,
      wrapped,
    )
    return result && { ...result, changes: result.changes + spyNames }
  }
  if (roles.size) planMocks()

  walk(program, [])
  // A type import of the old tool, if each use of its names is `Spy` now.
  for (const node of keptTypeImports) {
    const names = (node.specifiers as Node[]).map(s => (s.local as { name: string }).name)
    if (names.some(name => source.split(new RegExp(`\\b${name}\\b`)).length - 2 !== spyTypes.get(name))) continue
    todos.delete(node.start)
    removed.push(node)
  }

  // --- Two tests with one name ---
  {
    const seen = new Set<string>()
    /** `groups` has the names of the groups around the node, if the file shows each one. */
    const visit = (node: Node, groups: string[] | undefined, path: Node[]): void => {
      path = [...path, node]
      // In a loop or a branch, the names of the run are not certain.
      if (LOOP.test(node.type) || /^((If|Switch)Statement|(Conditional|Logical)Expression)$/.test(node.type))
        groups = undefined
      const args = node.type === 'CallExpression' ? (node.arguments as Node[]) : []
      let base = node.type === 'CallExpression' ? (node.callee as Node) : undefined
      let group = false
      while (base?.type === 'MemberExpression' && !base.computed) {
        group ||= nameOf(base.property as Node) === 'describe'
        base = base.object as Node
      }
      const role = roleOf(base)
      const name = args[0]?.type === 'Literal' && typeof args[0].value === 'string' ? args[0].value : undefined
      const fn = args.find(arg => FUNCTION.has(arg.type))
      const kind = role === 'describe' || (role === 'test' && group) ? 'describe' : role === 'test' ? 'test' : undefined
      if (kind === 'test' && groups && name !== undefined) {
        const id = [...groups, name].join(' > ')
        if (seen.has(id)) todo(path, TODO.duplicate)
        seen.add(id)
      }
      for (const child of children(node))
        visit(
          child,
          !FUNCTION.has(child.type) && child.type !== 'FunctionDeclaration'
            ? groups
            : groups && kind === 'describe' && child === fn && name !== undefined
              ? [...groups, name]
              : undefined,
          path,
        )
    }
    if (framework !== 'tap') visit(program, [], [])
  }

  // --- The test object as an argument ---
  /** The names of the functions whose parameter for the test object goes away. */
  const freed = new Map<string, number>()
  const passed: NonNullable<Converted['passed']> = []
  {
    const indexOf = ({ arg, call }: (typeof passes)[number]): number => (call.arguments as Node[]).indexOf(arg)
    const calleeOf = ({ call }: (typeof passes)[number]): string => nameOf(call.callee as Node) ?? ''
    // A function of the file that a call gives the object to.
    for (const pass of passes) {
      const fn = functions.get(calleeOf(pass))
      const param = (fn?.params as Node[] | undefined)?.[indexOf(pass)]
      if (fn && !helperFns.has(fn) && roleOf(param) === 'tap') helperFns.set(fn, indexOf(pass))
    }
    const nameOfFn = new Map([...functions].flatMap(([name, fn]) => (fn ? [[fn, name] as const] : [])))
    /** Calls `each` for each place of the name in the code, with its parent. */
    const places = (node: Node, name: string, each: (place: Node, parent: Node) => void, parent?: Node): void => {
      if (
        parent &&
        nameOf(node) === name &&
        !(parent.type === 'MemberExpression' && parent.property === node && !parent.computed) &&
        !(parent.key === node && !parent.computed)
      )
        each(node, parent)
      for (const child of children(node)) places(child, name, each, node)
    }
    const ok = new Set<Node>()
    for (const [fn, index] of helperFns) {
      const param = (fn.params as Node[])[index]!
      const name = nameOf(param)!
      // A TODO in the function is work for a person. A name of
      // ubqtest gets a new name below.
      let good =
        !used.has(name) &&
        !helpers.valued?.has(nameOfFn.get(fn)!) &&
        ![...todos.keys()].some(at => at >= functionStart.get(fn)! && at < fn.end)
      // Each use of the object has a new form, or is an argument.
      places(fn.body as Node, name, place => {
        good &&=
          edits.some(e => e.start <= place.start && e.end >= place.end) || passes.some(pass => pass.arg === place)
      })
      // Each use of the function is a call that passes the object.
      places(program, nameOfFn.get(fn)!, (place, parent) => {
        good &&=
          parent.id === place ||
          parent.type === 'ExportSpecifier' ||
          passes.some(pass => pass.call === parent && pass.call.callee === place && indexOf(pass) === index)
      })
      if (good) ok.add(fn)
    }
    /** True if the function of the call has no parameter for the object after the conversion. */
    const free = (pass: (typeof passes)[number]): boolean => {
      const name = calleeOf(pass)
      const fn = functions.get(name)
      return fn === undefined
        ? helpers.gone?.get(name) === indexOf(pass)
        : fn !== null && ok.has(fn) && helperFns.get(fn) === indexOf(pass)
    }
    // A helper that passes the object to a function that keeps its
    // parameter keeps its own.
    for (let size = -1; size !== ok.size;) {
      size = ok.size
      for (const fn of ok)
        if (passes.some(pass => pass.arg.start >= fn.start && pass.arg.end <= fn.end && !free(pass))) ok.delete(fn)
    }
    /** Removes one of the parameters or of the arguments. */
    const cut = (list: Node[], i: number, span?: [number, number]): void => {
      if (list.length === 1) replace(span?.[0] ?? list[0]!.start, span?.[1] ?? list[0]!.end, span ? '()' : '')
      else if (i < list.length - 1) replace(list[i]!.start, list[i + 1]!.start, '')
      else replace(list[i - 1]!.end, list[i]!.end, '')
    }
    for (const fn of ok) {
      cut(fn.params as Node[], helperFns.get(fn)!, paramSpan(fn))
      freed.set(nameOfFn.get(fn)!, helperFns.get(fn)!)
      changes++
    }
    for (const pass of passes) {
      if (free(pass)) cut(pass.call.arguments as Node[], indexOf(pass))
      else todo(pass.path, TODO.passed)
      const local = calleeOf(pass)
      const module = functions.has(local) ? undefined : imported.get(local)
      if (module?.startsWith('.')) passed.push({ module, name: importedAs.get(local)!, local, index: indexOf(pass) })
    }
    // A type import of the old tool that only those parameters used.
    for (const node of typeImports) {
      let rest = source
      for (const { start, end } of [node, ...[...ok].map(fn => (fn.params as Node[])[helperFns.get(fn)!]!)])
        rest = rest.slice(0, start) + ' '.repeat(end - start) + rest.slice(end)
      if ((node.specifiers as Node[]).some(s => new RegExp(`\\b${(s.local as { name: string }).name}\\b`).test(rest)))
        continue
      todos.delete(node.start)
      removed.push(node)
    }
  }

  // --- The names of the file ---
  /**
   * A name that a scope declares: the start of the statement of
   * its first declaration, and each place of the name in the code,
   * with the text between the old name and the new one there:
   * `{ test }` becomes `{ test: testCase }`. `keep` is true for a
   * name of the old tool, and for an export.
   */
  type Binding = { at: number; keep: boolean; places: Map<number, string> }
  const scopes = new Map<Node, Map<string, Binding>>()
  const declare = (node: Node, scope: Node, path: Node[]): void => {
    path = [...path, node]
    const inner = SCOPE.test(node.type) ? node : scope
    const patterns =
      node.type === 'VariableDeclaration'
        ? (node.declarations as Node[]).map(d => d.id)
        : node.type === 'ImportDeclaration'
          ? (node.specifiers as Node[]).map(s => s.local)
          : node.type === 'CatchClause'
            ? [node.param]
            : node.type === 'ClassDeclaration'
              ? [node.id]
              : ((node.params ?? []) as Node[])
    const add = (to: Node, pattern: unknown): void => {
      const names = scopes.get(to) ?? new Map<string, Binding>()
      scopes.set(to, names)
      const statement = statementOf(path)
      for (const name of declared(pattern as Node | null | undefined))
        if (!names.has(name))
          names.set(name, {
            at: statement.start,
            keep:
              removed.includes(statement) ||
              workersImports.includes(statement) ||
              (to !== node && path.at(-2)!.type.startsWith('Export')),
            places: new Map(),
          })
    }
    for (const pattern of patterns) add(inner, pattern)
    // The name of a function declaration is a name of the code
    // around it. The name of a function expression is a name of
    // the function.
    if (node.type.includes('Function')) add(node.type === 'FunctionDeclaration' ? scope : inner, node.id)
    for (const child of children(node)) declare(child, inner, path)
  }
  declare(program, program, [])
  const resolveNames = (node: Node, chain: Node[], path: Node[]): void => {
    path = [...path, node]
    if (scopes.has(node)) chain = [...chain, node]
    const name = nameOf(node)
    const parent = path.at(-2)
    const binding = name === undefined ? undefined : chain.findLast(s => scopes.get(s)!.has(name))
    if (
      binding &&
      parent &&
      // Not the name of a property, of a key, or of a method.
      !(parent.type === 'MemberExpression' && parent.property === node && !parent.computed) &&
      !(parent.key === node && !parent.computed) &&
      // `import { a as b }`, `export { a as b }`: only the name of the file.
      !(/^(Im|Ex)portSpecifier$/.test(parent.type) && parent.local !== node)
    ) {
      const found = scopes.get(binding)!.get(name!)!
      if (parent.type === 'ExportSpecifier') found.keep = true
      // `{ test }` and `{ test = 1 }`: the key keeps its name.
      const pair = parent.type === 'AssignmentPattern' && parent.left === node ? path.at(-3)! : parent
      found.places.set(node.start, pair.shorthand ? ': ' : parent.imported === node ? ' as ' : '')
    }
    for (const child of children(node)) resolveNames(child, chain, path)
  }
  resolveNames(program, [], [])
  /** True if a change of the command has the name at this place in it. */
  const changed = (at: number, name: string): boolean => edits.some(e => e.start < at + name.length && e.end > at)
  if (givenTest) used.delete('test')
  // An export of the file with a name of ubqtest keeps its name.
  // The import of ubqtest then keeps the local name of the old
  // import, and its uses keep it too:
  // `import { test as vitestTest } from 'ubqtest'`.
  const aliases = new Map<string, string>()
  for (const [name, binding] of scopes.get(program) ?? []) {
    const locals = [...importedRoles].filter(local => roles.get(local) === name && local !== name)
    if (!used.has(name) || !binding.keep || locals.length !== 1) continue
    if ([...removed, ...workersImports].some(node => node.start === binding.at)) continue
    const local = locals[0]!
    const uses = edits.filter(edit => new RegExp(`(?<![\\w$.])${name}(?![\\w$])`).test(edit.text))
    // The name in a longer text of a change: the result does not
    // parse, and the file does not change.
    if (uses.some(edit => edit.text !== name || !source.startsWith(local, edit.start))) continue
    for (const edit of uses) edit.text = local
    aliases.set(name, local)
  }
  // A name of the file that hides a name of the ubqtest import
  // gets a new name. Not if the old tool gave the file that name:
  // the rules of the old tool changed the code that uses it.
  for (const names of scopes.values())
    for (const [name, binding] of names) {
      if (!used.has(name) || binding.keep || aliases.has(name)) continue
      const places = [...binding.places]
      // The changes of the command removed each use of the name.
      const mention = new RegExp(`(?<![\\w$.])${name}(?![\\w$])`)
      if (places.every(([at]) => edits.some(e => e.start <= at && e.end >= at + name.length && !mention.test(e.text))))
        continue
      if (scopes.get(program)?.get(name)?.keep || places.some(([at]) => changed(at, name))) {
        todos.set(
          binding.at,
          (todos.get(binding.at) ?? new Set()).add(
            `The name ${name} of this code hides the ${name} of ubqtest. Give it a different name, in each place that uses it.`,
          ),
        )
        continue
      }
      let to = RENAME[name] ?? `${name}_`
      while (mentions(program, to)) to += '_'
      for (const [at, between] of places) replace(at, at + name.length, between ? name + between + to : to)
      changes++
    }

  // --- The import of ubqtest, in place of the old imports ---
  const names = [...used]
    .sort()
    .map(name => (aliases.has(name) ? `${name} as ${aliases.get(name)}` : name))
    .join(', ')
  // The new line has the form of the line that it replaces, or of
  // the first import of the file: a `;`, and the quotes.
  const like = removed[0] ?? (program.body as Node[]).find(node => node.type === 'ImportDeclaration')
  const semi = like && text(like).endsWith(';') ? ';' : ''
  const quote = like && /"[^'"]*"\)?;?$/.test(text(like)) ? '"' : "'"
  const line = names
    ? (commonJs ? `const { ${names} } = require('ubqtest')` : `import { ${names} } from 'ubqtest'`).replaceAll(
        "'",
        quote,
      ) + semi
    : ''
  // The page of a test, and the names of the Playwright library
  // that the file had from `@playwright/test`.
  const more = [
    (usesBrowser || browserValues.size > 0) &&
      (commonJs ? "const { NAMES } = require('ubqtest/browser')" : "import { NAMES } from 'ubqtest/browser'").replace(
        'NAMES',
        [...browserValues, ...(usesBrowser ? ['browser'] : [])].sort().join(', '),
      ),
    libraryTypes.length && `import type { ${libraryTypes.join(', ')} } from 'playwright-core'`,
    libraryValues.length && `import { ${libraryValues.join(', ')} } from 'playwright-core'`,
  ]
    .filter(text => typeof text === 'string')
    .map(text => `\n${text.replaceAll("'", quote)}${semi}`)
    .join('')
  /** `;` if code is after a statement on its line: the new text must not join that code. */
  const before = (node: Node): string => {
    const end = source.indexOf('\n', node.end)
    return source.slice(node.end, end < 0 ? source.length : end).trim() ? ';' : ''
  }
  // A name of the old tool that the new text still uses, under a
  // TODO: its import stays.
  /** The statements of the old tool that go away. */
  const gone = new Set(removed)
  const stays = (local: Node): boolean => {
    const name = nameOf(local)!
    return (
      !used.has(name) &&
      ![...aliases.values()].includes(name) &&
      // The command imports it from `playwright-core`.
      !libraryTypes.includes(name) &&
      !libraryValues.includes(name) &&
      [...scopes.get(program)!.get(name)!.places.keys()].some(
        at => ![...gone].some(node => node.start <= at && at < node.end) && !changed(at, name),
      )
    )
  }
  /** The text that stays of a statement of the old tool. */
  const left = new Map<Node, string>()
  // From the last statement: `const test = anyTest as TestFn` of
  // ava uses the import above it.
  for (const node of [...removed].reverse())
    if (node.type === 'ImportDeclaration') {
      const keep = (node.specifiers as Node[]).filter(s => stays(s.local as Node))
      const named = keep.filter(s => s.type === 'ImportSpecifier').map(text)
      const parts = keep.filter(s => s.type !== 'ImportSpecifier').map(text)
      if (named.length) parts.push(`{ ${named.join(', ')} }`)
      if (parts.length) left.set(node, `import ${parts.join(', ')} from ${text(node.source as Node)}${semi}`)
    } else {
      const { id, init } = (node.declarations as { id: Node; init: Node }[])[0]!
      const keep = children(id).filter(p => nameOf(p.value as Node | undefined) && stays(p.value as Node))
      if (keep.length) left.set(node, `${node.kind} { ${keep.map(text).join(', ')} } = ${text(init)}${semi}`)
      else if (id.type === 'Identifier' && stays(id)) {
        left.set(node, text(node))
        gone.delete(node)
      }
    }
  removed.forEach((node, i) => {
    const join = before(node)
    const lines = [i === 0 ? (line + more).replace(/^\n/, '') : '', left.get(node) ?? ''].filter(Boolean)
    if (lines.length) replace(node.start, node.end, lines.join('\n') + (semi ? '' : join))
    else replace(node.start, source[node.end] === '\n' ? node.end + 1 : node.end, '')
  })
  if (!removed.length && line) {
    // After a `#!` line.
    const at = source.startsWith('#!') ? source.indexOf('\n') + 1 : 0
    edits.push({ start: at, end: at, text: line + '\n' })
  }
  const [workersImport, ...moreWorkers] = workersImports
  // One file can have two imports of the module. The first one gets
  // the new lines.
  for (const node of moreWorkers) replace(node.start, source[node.end] === '\n' ? node.end + 1 : node.end, '')
  if (workersImport) {
    const lines: string[] = []
    if (workersKept.length) lines.push(`import { ${workersKept.join(', ')} } from 'cloudflare:workers'`)
    if (workersUsed.size) lines.push(`import { ${[...workersUsed].sort().join(', ')} } from 'ubqtest/workers'`)
    if (workersLeft.length) {
      lines.push(`import { ${workersLeft.join(', ')} } from 'cloudflare:test'`)
      todos.set(workersImport.start, (todos.get(workersImport.start) ?? new Set()).add(TODO.workers))
    }
    replace(workersImport.start, workersImport.end, lines.join('\n') + before(workersImport))
    changes++
  }
  if (shifts.length) {
    // The text of a template literal is a value: it does not move.
    const templates: Node[] = []
    const find = (n: Node): void => {
      if (n.type === 'TemplateLiteral') templates.push(n)
      else for (const child of children(n)) find(child)
    }
    find(program)
    const space = /[ \t]*/y
    for (const { start, end, by } of shifts)
      for (let at = source.indexOf('\n', start) + 1; at > 0 && at < end; at = source.indexOf('\n', at) + 1) {
        space.lastIndex = at
        const lead = space.exec(source)![0].length
        const cut = Math.min(-by, lead)
        if (
          /^[\r\n]?$/.test(source.charAt(at + lead)) ||
          templates.some(t => t.start < at && at < t.end) ||
          // Spaces put in come before a change that starts at the line.
          edits.some(e => (by > 0 ? e.start < at : e.start < at + Math.max(cut, 1)) && e.end > at)
        )
          continue
        edits.push(by < 0 ? { start: at, end: at + cut, text: '' } : { start: at, end: at, text: ' '.repeat(by) })
      }
  }
  // The first TODO of a file with a text has the full text. Each
  // later one has its first sentence: a file can have the same
  // text 25 times.
  const full = new Map<string, string>()
  for (const [at, messages] of [...todos].sort((a, b) => a[0] - b[0])) {
    const from = lineStart(at)
    // A line in the code that goes into a test moves right. Its
    // spaces are put in before this TODO: the line gets them again.
    const root = !!rootSpan && rootSpan[0] <= from && from < rootSpan[1]
    const indent = (root ? '  ' : '') + /^\s*/.exec(source.slice(from, at))![0]
    const comment = (message: string): string => {
      // ubq: not measured: each TODO text has a full stop
      const short = `${/^.*?[.:](?=\s|$)/.exec(message)?.[0] ?? message} ${AS_ABOVE}`
      // Two texts can have the same first sentence. Only the text
      // that the sentence is for has the short form.
      if (short.length < message.length && full.get(short) === message) return todoComment(indent, short)
      if (!full.has(short)) full.set(short, message)
      return todoComment(indent, message)
    }
    const lines = [...messages].map(comment).join('')
    edits.push({ start: from, end: from, text: root ? lines.slice(2) + '  ' : lines })
  }

  // Text that is put in comes before a change at the same place.
  edits.sort((a, b) => a.start - b.start || a.end - b.end)
  let code = ''
  let at = 0
  for (const edit of edits) {
    if (edit.start < at)
      // ubq: not measured: no known input makes two changes overlap
      throw new Error(
        `the command cannot change line ${source.slice(0, edit.start).split('\n').length}. Write that statement in a different form, or convert this file by hand.`,
      )
    code += source.slice(at, edit.start) + edit.text
    at = edit.end
  }
  code += source.slice(at)
  code = valueConsts(code, file, parse, children)
  // The setup file of the vitest config applied the migrations of
  // D1 for each test file. In ubq, the test file does that.
  // Not in a CommonJS file: it has no `await` at its top level.
  const lines = commonJs
    ? []
    : migrate.filter(binding => !code.includes(`migrate('${binding}')`)).map(binding => `await migrate('${binding}')`)
  if (lines.length) {
    const imports = (parse(code, file).body as Node[]).filter(n => n.type === 'ImportDeclaration')
    const helpers = imports.find(n => (n.source as { value?: unknown }).value === 'ubqtest/workers')
    // After the line of the last import. The file has one: that of ubqtest.
    const lineEnd = code.indexOf('\n', imports.at(-1)!.end)
    // ubq: not measured: a test file has code after its last import
    const at = lineEnd < 0 ? code.length : lineEnd
    const added = `${helpers ? '' : "\nimport { migrate } from 'ubqtest/workers'"}\n\n${lines.join('\n')}`
    code = code.slice(0, at) + added + code.slice(at)
    if (helpers && !/\bmigrate\b/.test(code.slice(helpers.start, helpers.end)))
      code =
        code.slice(0, helpers.start) +
        code.slice(helpers.start, helpers.end).replace(
          /\{([^}]*)\}/,
          (_, names: string) =>
            `{ ${[
              ...names
                .split(',')
                .map(name => name.trim())
                .filter(Boolean),
              'migrate',
            ]
              .sort()
              .join(', ')} }`,
        ) +
        code.slice(helpers.end)
    changes++
  }
  // The new text must be code.
  let after: Node
  try {
    after = parse(code, file)
  } catch (error) {
    const { message } = error as Error
    // The place is in the new text, not in the file.
    // ubq: not measured: each message of the parser ends with a place
    const line = code.split('\n')[+(/\((\d+):\d+\)$/.exec(message)?.[1] ?? 0) - 1]
    throw new Error(
      `the command made text that is not code (${message.replace(/ \(\d+:\d+\)$/, '')}) from the statement that became: ${line?.trim()}. The file did not change. Convert this file by hand.`,
    )
  }
  const inline = snapshots.some(call => call.inline) ? inlineEntries(after, children, snapshots) : undefined
  // --- Names of the old tool that the new text still uses ---
  // The rules above know many forms of the old tool, and not each
  // one. A statement that still uses a name of the old tool, and
  // has no TODO, gets one here: with no TODO, only a run finds it.
  {
    declare(after, after, [])
    const top = scopes.get(after)
    const startOfLine = (at: number): number => code.lastIndexOf('\n', at - 1) + 1
    /** True if the lines above the statement are a comment with a TODO. */
    const hasTodo = (statement: Node): boolean => {
      for (let at = startOfLine(statement.start); at > 0;) {
        const from = startOfLine(at - 1)
        const line = code.slice(from, at)
        if (!/^\s*\/\//.test(line)) return false
        if (line.includes('TODO(ubq)')) return true
        at = from
      }
      return false
    }
    /** The statements of the new text that load the old tool. */
    const oldStarts = new Set(
      (after.body as Node[])
        .filter(node => {
          // A TODO at the statement is about each of its names.
          if (hasTodo(node)) return false
          const init = (node.declarations as Node[] | undefined)?.[0]?.init as Node | undefined
          const module =
            node.type === 'ImportDeclaration'
              ? (node.source as { value: string }).value
              : init?.type === 'CallExpression' && nameOf(init.callee as Node) === 'require'
                ? String(((init.arguments as Node[])[0] as { value?: unknown } | undefined)?.value)
                : ''
          return module in FRAMEWORKS || module === 'cloudflare:test'
        })
        .map(node => node.start),
    )
    const watched = new Set([
      ...roles.keys(),
      ...leftNames.keys(),
      ...toolTypes.keys(),
      ...(GLOBAL_TOOLS.has(framework) ? GLOBALS : []),
    ])
    /** The start of a statement, then the names of the old tool in it. */
    const leftover = new Map<number, Set<string>>()
    const visit = (node: Node, chain: Node[], path: Node[]): void => {
      if (oldStarts.has(node.start) && path.length === 1) return
      path = [...path, node]
      if (scopes.has(node)) chain = [...chain, node]
      const name = nameOf(node)
      const parent = path.at(-2)
      if (
        name !== undefined &&
        parent &&
        !(parent.type === 'MemberExpression' && parent.property === node && !parent.computed) &&
        !(parent.key === node && !parent.computed && !parent.shorthand) &&
        !/^(Im|Ex)portSpecifier$/.test(parent.type) &&
        parent.type !== 'LabeledStatement' &&
        // A parameter of a function type is no value.
        !(parent.type.startsWith('TS') && (parent.parameters as Node[] | undefined)?.includes(node))
      ) {
        const scope = chain.findLast(s => scopes.get(s)!.has(name))
        const old = scope ? scope === after && oldStarts.has(top!.get(name)!.at) : watched.has(name)
        const statements = path.filter((n, i) => /^(Program|BlockStatement|SwitchCase)$/.test(path[i - 1]?.type ?? ''))
        if (old && statements.length && !statements.some(hasTodo)) {
          const at = statements.at(-1)!.start
          leftover.set(at, (leftover.get(at) ?? new Set()).add(name))
        }
      }
      for (const child of children(node)) visit(child, chain, path)
    }
    visit(after, [], [])
    for (const [at, names] of [...leftover].sort((a, b) => b[0] - a[0])) {
      const from = startOfLine(at)
      const list = [...names].sort().join(', ')
      code =
        code.slice(0, from) +
        todoComment(
          /^[ \t]*/.exec(code.slice(from))![0],
          `This statement uses ${list} of ${framework}, and the command has no rule for this form. Write it with the functions of ubqtest: ubq guide convert has the forms.`,
        ) +
        code.slice(from)
    }
  }
  const found: Converted['todos'] = []
  const all = code.split('\n')
  all.forEach((text, i) => {
    const m = /\/\/ TODO\(ubq\): (.*)$/.exec(text) ?? /'TODO\(ubq\): (the reason)'/.exec(text)
    if (!m || !text.trim().startsWith('//')) return
    // The next lines of a comment that todoComment wrapped.
    let message = m[1]!
    for (let j = i + 1; j < all.length; j++) {
      const more = /^\s*\/\/ (?!TODO\(ubq\))(.*)$/.exec(all[j]!)
      if (!more) break
      message += ` ${more[1]}`
    }
    // The report has the full text of each TODO.
    found.push({ line: i + 1, text: full.get(message) ?? message })
  })
  return {
    code,
    framework,
    changes: changes + removed.length,
    todos: found,
    toEqual,
    matchers,
    ...(dom && { dom }),
    ...(docblock?.[1] === 'node' && { noDom: true }),
    ...(guess && { guess }),
    ...(freed.size && { helpers: freed }),
    ...(passed.length && { passed }),
    ...(inline && { inline }),
  }
}

/** True if a folder of `root`, or a folder above it, has the package in node_modules. */
const installed = (root: string, name: string): boolean => {
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'node_modules', name))) return true
    if (dirname(dir) === dir) return false
  }
}

/** A file that can have code. Not a declaration file. */
const CODE = /(?<!\.d)\.([cm]?[jt]s|[jt]sx)$/
/** The default name of a test file. */
const TEST_NAME = /\.test\.([cm]?[jt]s|[jt]sx)$/
/** The program that formats files, for each formatter package. */
const FORMATTERS: [pkg: string, bin: string, ...args: string[]][] = [
  ['prettier', 'prettier', '--write'],
  // Not an error if the config of the formatter ignores each file.
  ['oxfmt', 'oxfmt', '--no-error-on-unmatched-pattern'],
  ['@biomejs/biome', 'biome', 'format', '--write'],
  ['dprint', 'dprint', 'fmt'],
]

/**
 * Formats the files with the formatter of the project, or of a
 * project around it (a workspace). Returns the text of a note.
 */
export const formatFiles = (root: string, files: string[]): string | undefined => {
  for (let dir = root; ; dir = dirname(dir)) {
    let pkg: Record<string, Record<string, string> | undefined> = {}
    try {
      pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    } catch {
      // No package.json that is JSON in this folder.
    }
    const found = FORMATTERS.find(([name]) => pkg.devDependencies?.[name] ?? pkg.dependencies?.[name])
    if (found) {
      const [, bin, ...args] = found
      const byHand = `To format the changed files: npx ${[bin, ...args, ...files].join(' ')}`
      const windows = process.platform === 'win32'
      // ubq: not measured: the tests of one run are on one system
      const program = join(dir, 'node_modules/.bin', windows ? `${bin}.cmd` : bin)
      if (!existsSync(program)) return `this command did not format the code: ${bin} is not installed. ${byHand}`
      // A command line has a limit of length.
      for (let i = 0; i < files.length; i += 50) {
        const run = spawnSync(program, [...args, ...files.slice(i, i + 50)], {
          cwd: root,
          encoding: 'utf8',
          shell: windows,
        })
        if (run.status !== 0) {
          const why = (run.error?.message ?? run.stderr).trim().split('\n')[0] || `exit code ${run.status}`
          return `this command did not format the code: ${bin} failed (${why}). ${byHand}`
        }
      }
      return `formatted the changed files with ${bin}.`
    }
    if (dirname(dir) === dir) return undefined
  }
}

/**
 * A comment of an other coverage tool that leaves out code. The
 * `stop` comment of a range is not a place: its `start` comment is.
 */
const IGNORE = /\/[*/]\s*(c8|istanbul|v8)\s+ignore\b(?!\s+stop)/

/** A file of types. */
const TYPES = /\.d\.[cm]?ts$/

/** With more type errors than this after a conversion, type errors are warnings. */
const TYPE_ERRORS = 5

/** A pattern of an ignore file that already leaves out `.ubq`. */
const UBQ_IGNORED = /^\/?(\*\*\/)?\.ubq(\/(\*\*)?)?$/

/**
 * Adds `.ubq` to the ignore files of the formatters and linters in
 * the project root: the store and the test folders of ubq are not
 * code of the project. Returns the names of the changed files, and
 * of the configs that this command cannot change.
 */
const ignoreState = (root: string, dry: boolean): { added: string[]; byHand: string[] } => {
  const added: string[] = []
  const byHand: string[] = []
  for (const name of ['.prettierignore', '.eslintignore']) {
    const path = join(root, name)
    if (!existsSync(path)) continue
    const text = readFileSync(path, 'utf8')
    if (text.split(/\r?\n/).some(line => UBQ_IGNORED.test(line.trim()))) continue
    if (!dry) writeFileSync(path, `${text}${text && !text.endsWith('\n') ? '\n' : ''}.ubq\n`)
    added.push(name)
  }
  // The configs of oxfmt and oxlint have a list of patterns.
  for (const name of ['.oxfmtrc.json', '.oxfmtrc.jsonc', '.oxlintrc.json']) {
    const path = join(root, name)
    if (!existsSync(path)) continue
    const text = readFileSync(path, 'utf8')
    let config: { ignorePatterns?: unknown }
    try {
      config = JSON.parse(text) as typeof config
    } catch {
      // A comment or a trailing comma: the text must stay as it is.
      byHand.push(name)
      continue
    }
    const list = config.ignorePatterns ?? []
    if (!Array.isArray(list)) {
      byHand.push(name)
      continue
    }
    if (list.some(p => typeof p === 'string' && UBQ_IGNORED.test(p))) continue
    config.ignorePatterns = [...list, '.ubq']
    // The new entry goes into the text of the list, or a new list
    // goes before the last `}`, so that the layout of the file
    // stays. Not if that gives a different config, such as for a
    // pattern with `]` in it.
    const found = /("ignorePatterns"\s*:\s*\[)([^\]]*?)(\s*\])/.exec(text)
    const items = found?.[2] ?? ''
    const comma = !items.trim() ? '' : items.includes('\n') ? `,${/\n\s*/.exec(items)![0]}` : ', '
    const body = text.slice(0, text.lastIndexOf('}')).trimEnd()
    const indent = /\n[ \t]*(?=")/.exec(body)?.[0] ?? ' '
    let next = found
      ? `${text.slice(0, found.index)}${found[1]}${items}${comma}".ubq"${found[3]}${text.slice(found.index + found[0].length)}`
      : `${body}${body.endsWith('{') ? '' : ','}${indent}"ignorePatterns": [".ubq"]${text.slice(body.length)}`
    try {
      if (!isDeepStrictEqual(JSON.parse(next), config)) next = ''
    } catch {
      next = ''
    }
    next ||= JSON.stringify(config, null, /^\{\n(\s+)/.exec(text)?.[1] ?? 2) + '\n'
    if (!dry) writeFileSync(path, next)
    added.push(name)
  }
  // A config that is code.
  for (const name of readdirSync(root)) if (/^(eslint\.config\.[cm]?[jt]s|biome\.jsonc?)$/.test(name)) byHand.push(name)
  return { added, byHand }
}

/**
 * The path of the `before` script of tap, from `"tap"` in
 * package.json or a `before:` line of `.taprc`.
 */
const tapBefore = (root: string): string | undefined => {
  let value: unknown
  try {
    value = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { tap?: { before?: unknown } }).tap?.before
  } catch {
    // No package.json that is JSON.
  }
  if (value === undefined)
    try {
      value = /^before:\s*(['"]?)(.+?)\1\s*$/m.exec(readFileSync(join(root, '.taprc'), 'utf8'))?.[2]
    } catch {
      // No .taprc.
    }
  return typeof value === 'string' ? value.replace(/^\.\//, '') : undefined
}

/** `ubq convert <files or folders>`. Prints the report with `out`. Returns the exit code. */
export const convertCommand = async (args: string[], out: (text: string) => void): Promise<number> => {
  const compiler = args.find(a => a.startsWith('--transform'))
  if (compiler !== undefined) {
    // The option changes package.json, also with `--dry`.
    if (args.length > 1)
      throw new UsageError(
        'ubq convert --transform=<name> takes no other argument: it sets the "transform" key in package.json. Then convert the files: ubq convert <files or folders>',
      )
    return setupTransform(compiler.slice('--transform='.length), out)
  }
  const dry = args.includes('--dry')
  const at = args.indexOf('--from')
  const from = at === -1 ? undefined : (args[at + 1] as GlobalsTool | undefined)
  if (at !== -1 && !GLOBALS_TOOLS.includes(from!))
    throw new UsageError(
      `ubq convert --from needs the test tool that gives the globals of the files: ${GLOBALS_TOOLS.join(', ')}. Such as: ubq convert --from vitest test. A file that imports its test tool does not need it.`,
    )
  const paths = args.filter((a, i) => a !== '--dry' && (at === -1 || (i !== at && i !== at + 1)))
  if (!paths.length || paths.some(p => p.startsWith('--')))
    throw new UsageError(
      'ubq convert needs test files or folders, such as: ubq convert test. With --dry, it changes no file. With --from and jest, vitest, or mocha, a file that imports no test tool is a file of that tool.',
    )
  const { parse, children } = createRequire(import.meta.url)(INSTRUMENT) as typeof import('./instrument.ts')
  const files: string[] = []
  /** The files that the command line names. */
  const named = new Set<string>()
  /** Files of types, such as `env.d.ts`, in the folders. */
  const types: string[] = []
  for (const path of paths) {
    const full = resolve(path)
    let folder: boolean
    try {
      folder = statSync(full).isDirectory()
    } catch {
      throw new UsageError(`no such file or folder: ${path}`)
    }
    if (!folder) {
      files.push(full)
      named.add(full)
    } else {
      const ignored = gitIgnored(full)
      // Not packages, hidden folders, and files that git ignores.
      // Not a link to a folder: the links of packages can make a
      // loop.
      const walk = (dir: string): void => {
        for (const entry of readdirSync(join(full, dir), { withFileTypes: true })) {
          const name = dir + entry.name
          if (entry.isDirectory()) {
            if (entry.name !== 'node_modules' && !entry.name.startsWith('.') && !ignored(`${name}/`)) walk(`${name}/`)
          } else if (ignored(name)) continue
          else if (CODE.test(name)) files.push(join(full, name))
          else if (TYPES.test(name)) types.push(join(full, name))
        }
      }
      walk('')
    }
  }
  // A project of the vitest plugin for Workers: its vitest config
  // has what the `workers` key of the ubq configuration needs.
  const root = projectRoot()
  const vitest = vitestWorkers(root, parse, children)
  /** For each test file of a Workers project: the D1 bindings that its setup file migrated. */
  const migrations = new Map<string, string[]>()
  /** Setup files that only applied migrations. */
  const spent: string[] = []
  const setupNotes: string[] = []
  for (const project of vitest?.projects ?? []) {
    const bindings: string[] = []
    for (const setup of project.setupFiles) {
      let found: ReturnType<typeof setupMigrations>
      try {
        found = setupMigrations(readFileSync(join(root, setup), 'utf8'))
      } catch {
        continue
      }
      bindings.push(...found.bindings)
      if (found.only) spent.push(setup)
      else
        setupNotes.push(
          `note: ${setup} is a setup file of ${vitest!.file}. ubq has no setup files. Export its work as a function, and await that function at the top level of each test file. See "A Cloudflare Worker" in: ubq guide convert`,
        )
    }
    if (bindings.length)
      for (const found of globSync(project.entry.include, { cwd: root })) {
        const path = join(root, found)
        if (!migrations.has(path)) migrations.set(path, bindings)
      }
  }
  const sources = new Map(files.map(path => [path, readFileSync(path, 'utf8')]))
  const before = tapBefore(root)
  const drop = restorePlan(sources, parse, children)
  const patterned = patternImports(sources, parse, children)
  const options = optionImports(sources, parse)
  let changed = 0
  let todos = 0
  /** The count of `toEqual` calls that became `assert.deepEqual`. */
  let toEqual = 0
  /** The files with a matcher outside an `expect()` call that became a pattern, and the count of such matchers. */
  const free: string[] = []
  let matchers = 0
  /** The count of inline snapshots whose text is in a snapshot file now. */
  let inlined = 0
  /** The files with inline snapshots that have no entry, and the count of such snapshots. */
  const unsaved: string[] = []
  let textless = 0
  /** Files that use no test tool that this command knows. */
  const unknown: string[] = []
  /** The text of each hint of the report, in the order of its first place. */
  const hints: string[] = []
  let failed = 0
  const unnamed: string[] = []
  /** The converted files with tests that import from `cloudflare:` or `ubqtest/workers`. */
  const workers: string[] = []
  /** The converted files with tests of `Deno.test`. */
  const deno: string[] = []
  /** True if a file had tests of Playwright Test. */
  let playwright = false
  const written: string[] = []
  /** The paths of the converted files. */
  const converted: string[] = []
  /** Files that still name a test tool that the project removes. */
  const old: string[] = []
  /** The test files that need a DOM, and the package that a comment of one of them names. */
  const domFiles: string[] = []
  /** The files with a comment that asks for the node environment. */
  const noDomFiles: string[] = []
  let domPackage: 'jsdom' | 'happy-dom' | undefined
  /** True if a file had tests of jest. */
  let jest = false
  /** True if a file had a test tool that sets NODE_ENV to "test". */
  let setsNodeEnv = false
  /** For each folder: the tools that the project shows for its files with globals. */
  const shown = new Map<string, GlobalsTool[]>()
  /** The files with a tool that is a guess, and the tools that the project showed. */
  const guessed: string[] = []
  const tools = new Set<GlobalsTool>()
  /** What each file gets about the helpers of the run: see Helpers. */
  const helperArgs = new Map<string, Helpers>()
  /** The imports of each module that reachesMock read. */
  const importLists = new Map<string, string[]>()
  let otherClock: boolean | undefined
  /**
   * True if a config of jest or vitest, or a file of the project
   * that does not have the name of a test file, can make a fake
   * clock for a test: the text has `fakeTimers`, `timers: 'fake'`,
   * or `useFakeTimers`. True also if git cannot list the files.
   */
  const clockElsewhere = (): boolean => {
    if (otherClock !== undefined) return otherClock
    const git = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
    return (otherClock =
      git.status !== 0 ||
      git.stdout.split('\n').some(file => {
        const config = /(^|\/)(package\.json|(vitest|vite|jest)\.[\w.]+)$/.test(file)
        if (!config && (!/\.[cm]?[jt]sx?$/.test(file) || /\.(test|spec)\.[^./]+$/.test(file))) return false
        let text: string
        try {
          text = readFileSync(join(root, file), 'utf8')
        } catch {
          return false
        }
        return (config ? /fakeTimers|\btimers["']?\s*:\s*["'](fake|modern|legacy)/ : /\buseFakeTimers\b/).test(text)
      }))
  }
  const convertFile = (path: string): Converted | undefined => {
    let found = shown.get(dirname(path))
    if (!found) shown.set(dirname(path), (found = from ? [from] : globalsTool(dirname(path), root)))
    const result = convertSource(
      sources.get(path)!,
      path,
      parse,
      children,
      migrations.get(path),
      drop.get(path),
      found.length === 1 ? found[0] : undefined,
      patterned.get(path),
      { ...helperArgs.get(path), otherClock: clockElsewhere, options: options.get(path) },
      (specifier, mocks) => reachesMock(path, specifier, mocks, importLists),
      // Not a module with its own function of that name.
      (specifier, names) =>
        ownsName(path, specifier, names)
          ? undefined
          : reachedTool(path, specifier, name => name in FRAMEWORKS, importLists),
    )
    if (result?.guess) for (const tool of found) tools.add(tool)
    return result
  }
  // A test file of tap can pass its test object to a function of
  // a helper file. The helper file has no other sign of the tool.
  // So the files that pass the object, and the files that get it,
  // are converted here until the result does not change. The loop
  // below converts each file with that result.
  {
    /** For each file: the calls that pass the object to a file of the run. */
    const calls = new Map<string, (NonNullable<Converted['passed']>[number] & { to: string })[]>()
    /** For each file: the functions whose parameter for the object went away. */
    const freed = new Map<string, Map<string, number>>()
    let todo = files.filter(path => /['"](tap|tape|ava)['"]/.test(sources.get(path)!))
    // A helper that a file of the run uses as a value keeps its
    // parameter: code that the command does not see calls it.
    if (todo.length)
      for (const [path, valued] of valueImports(sources, parse, children))
        helperArgs.set(path, { ...helperArgs.get(path), valued })
    for (let state = ''; todo.length;) {
      const next = new Set<string>()
      for (const path of todo) {
        let result: Converted | undefined
        try {
          result = convertFile(path)
        } catch {
          // The loop below reports the error.
        }
        freed.set(path, result?.helpers ?? new Map())
        calls.set(
          path,
          (result?.passed ?? []).flatMap(pass => {
            const to = resolveImport(path, pass.module, sources)
            return to ? [{ ...pass, to }] : []
          }),
        )
      }
      for (const [path, passes] of calls) {
        const gone = new Map<string, number>()
        for (const { to, name, local, index } of passes) {
          const given = (helperArgs.get(to) ?? {}).given ?? new Map<string, number>()
          helperArgs.set(to, { ...helperArgs.get(to), given: given.set(name, index) })
          next.add(to)
          if (freed.get(to)?.get(name) === index) gone.set(local, index)
        }
        if (passes.length) {
          helperArgs.set(path, { ...helperArgs.get(path), gone })
          next.add(path)
        }
      }
      const now = JSON.stringify(
        [...helperArgs].map(([path, { given, gone }]) => [path, [...(given ?? [])], [...(gone ?? [])]]),
      )
      todo = now === state ? [] : [...next]
      state = now
    }
  }
  // The type errors before the command writes a file.
  const typedBefore = dry ? [] : files.filter(path => /\.[cm]?tsx?$/.test(path))
  const errorsBefore = typedBefore.length ? await typeErrors(typedBefore) : undefined
  for (const path of files.sort()) {
    const file = rel(path)
    let result: Converted | undefined
    // The before script is not a test file. Its text stays, with a
    // TODO at the top. A second run adds no second TODO.
    if (file === before) {
      const head = todoComment('', TODO.before)
      const code = sources.get(path)!
      result = {
        code: code.startsWith(head) ? code : head + code,
        framework: 'tap',
        changes: 0,
        todos: [{ line: 1, text: TODO.before }],
        toEqual: 0,
        matchers: 0,
      }
    } else
      try {
        result = convertFile(path)
        if (result?.guess) guessed.push(`${file} (${result.framework})`)
      } catch (error) {
        out(`not converted ${file}: ${(error as Error).message}`)
        failed++
        continue
      }
    if (!result) {
      unknown.push(file)
      continue
    }
    converted.push(path)
    if (OLD_TOOL.test(result.code)) old.push(file)
    if (result.framework === 'playwright') playwright = true
    if (result.framework === 'jest') jest = true
    if (result.framework === 'jest' || result.framework === 'vitest') setsNodeEnv = true
    if (result.noDom) noDomFiles.push(file)
    if (result.dom) {
      domFiles.push(file)
      if (result.dom !== true) domPackage ??= result.dom
    }
    changed++
    todos += result.todos.length
    toEqual += result.toEqual
    matchers += result.matchers
    if (result.matchers) free.push(file)
    written.push(file)
    if (!dry) writeFileSync(path, result.code)
    if (result.inline) {
      const { entries } = result.inline
      if (entries.size && !dry) addEntries(root, file, entries)
      inlined += entries.size
      textless += result.inline.left
      if (result.inline.left) unsaved.push(file)
    }
    // A file with no tests is a helper. Its name is not a problem.
    if (
      !TEST_NAME.test(file) &&
      // The type check reads a file of type tests. It does not run.
      !typeTests(file, result.code) &&
      (/^\s*(test|describe)\(/m.test(result.code) || result.todos.some(t => t.text === TODO.rootAssert))
    )
      unnamed.push(file)
    // A file with no test in it does not run: only the type check reads it.
    if (workersTest(result.code, file) && /^\s*(test|describe)\(/m.test(result.code)) workers.push(file)
    if (result.framework === 'deno' && /^\s*test\(/m.test(result.code)) deno.push(file)
    out(
      counted`${dry ? 'to convert' : 'converted'} ${file} (${result.framework}): ${result.changes} change|changes, ${result.todos.length} TODO`,
    )
    // The text of a hint is long, and many places have the same
    // one. A place has the number of its hint and the first
    // sentence. The full text of each hint is below the files.
    for (const t of result.todos) {
      if (!hints.includes(t.text)) hints.push(t.text)
      // ubq: not measured: each TODO text has a full stop
      out(`  ${file}:${t.line}  [${hints.indexOf(t.text) + 1}] ${/^.*?[.:](?=\s|$)/.exec(t.text)?.[0] ?? t.text}`)
    }
  }
  // A file that a converted file imports runs as the tests do: as
  // an ES module, it has no `__dirname`. The file can be source of
  // the project, so the command does not change it.
  const helpers = importedFiles(sources, parse, converted)
  const dirnames = unknown.filter(file => {
    const path = resolve(root, file)
    return helpers.has(path) && moduleNames(sources.get(path)!, path, parse, children)
  })
  if (hints.length) out('hints:')
  hints.forEach((text, i) => out(`  [${i + 1}] ${text}`))
  const parts = [
    counted`${changed} file|files ${dry ? 'to change' : 'changed'}`,
    counted`${todos} TODO comment|comments`,
  ]
  if (failed) parts.push(counted`${failed} file|files not converted (see the lines above)`)
  // Most files of a folder are not test files. The report names
  // one only if the command line has it, or if it has the name of
  // a test file.
  const listed = unknown.filter(file => named.has(resolve(root, file)) || /\.(test|spec)\.[^./]+$/.test(file))
  if (listed.length) {
    const more = listed.length > 10 ? `, and ${listed.length - 10} more` : ''
    parts.push(counted`${listed.length} file|files with no known test tool (${listed.slice(0, 10).join(', ')}${more})`)
  }
  out(`convert: ${parts.join(', ')}`)
  if (unnamed.length && !config().include) {
    const folders = [...new Set(unnamed.map(f => f.split('/')[0]!))]
    // The end that the names share, such as `.spec.ts`. A glob for
    // each file of the folder would make each source file a test file.
    const end = (file: string): string => /(\.[\w-]+)?\.[cm]?[jt]sx?$/.exec(file)![0]
    const globs = folders.flatMap(f =>
      unnamed.includes(f)
        ? [f]
        : [...new Set(unnamed.filter(u => u.startsWith(`${f}/`)).map(end))].sort().map(e => `${f}/**/*${e}`),
    )
    out(
      counted`note: ${unnamed.length} of these files has|have tests, and does|do not have a name that ubq runs (*.test.ts): ${unnamed.slice(0, 5).join(', ')}${unnamed.length > 5 ? ', ...' : ''}. Rename them, or add to package.json: "ubq": { "include": ${JSON.stringify(globs)} }. Use "exclude" for files in that folder that are not test files.`,
    )
  }
  for (const path of [...unknown.map(file => resolve(root, file)), ...types])
    try {
      // A note below says to remove a setup file that only applied migrations.
      if (!spent.includes(rel(path)) && OLD_TOOL.test(readFileSync(path, 'utf8'))) old.push(rel(path))
    } catch {
      // ubq: not measured: the command read each of these files
    }
  if (dirnames.length)
    out(
      counted`note: ${dirnames.length} file|files that a converted test imports reads|read __dirname or __filename, and Node gives an ES module no such names: ${dirnames.join(', ')}. The command did not change them. In a helper of the tests, write import.meta.dirname and import.meta.filename. In source of the project that also builds as CommonJS, keep the names, and set the "transform" key: ubq guide requirements.`,
    )
  if (guessed.length)
    out(
      counted`note: ${guessed.length} file|files imports|import no test tool, and ${tools.size ? `the project has ${[...tools].sort().join(' and ')}` : 'the project has no config file and no dependency of jest, vitest, or mocha'}. The tool of each one is a guess from its text: ${guessed.slice(0, 5).join(', ')}${guessed.length > 5 ? ', ...' : ''}. To give the tool: ubq convert --from <jest, vitest, or mocha> <files>`,
    )
  if (old.length && changed)
    out(
      `note: these files still name the old test tool: ${old.sort().join(', ')}. Change them before you remove that tool.`,
    )
  // The comments of other coverage tools, in the files that git has
  // or would add.
  const git = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  })
  const ignores: string[] = []
  /** The files that read NODE_ENV, and are not a converted test file. */
  const nodeEnv: string[] = []
  for (const file of git.status === 0 ? git.stdout.split('\n') : [])
    if (/\.[cm]?[jt]sx?$/.test(file) && existsSync(join(root, file))) {
      const text = readFileSync(join(root, file), 'utf8')
      if (/\bNODE_ENV\b/.test(text) && !converted.includes(join(root, file))) nodeEnv.push(file)
      text.split('\n').forEach((line, i) => {
        if (IGNORE.test(line)) ignores.push(`${file}:${i + 1}`)
      })
    }
  if (ignores.length && changed)
    out(
      `note: ubq does not read c8 or istanbul ignore comments: ${ignores.slice(0, 5).join(', ')}${ignores.length > 5 ? `, and ${ignores.length - 5} more` : ''}. At each range that no test can run, write: // ubq: not measured: <reason>`,
    )
  for (const note of setupNotes) out(note)
  if (spent.length && changed)
    out(
      `note: each test file now applies the D1 migrations (await migrate(...)). The setup file is not necessary: remove ${spent.join(', ')}.`,
    )
  if (vitest && !config().workers) {
    // The complete key, so that the first run loads each file.
    const key = vitest.projects.map(project => project.entry)
    const pkgPath = join(root, 'package.json')
    let wrote = false
    if (!dry)
      try {
        const text = readFileSync(pkgPath, 'utf8')
        const pkg = JSON.parse(text) as { ubq?: Record<string, unknown> }
        pkg.ubq = { ...pkg.ubq, workers: key }
        writeFileSync(pkgPath, JSON.stringify(pkg, null, /^\{\n(\s+)/.exec(text)?.[1] ?? 2) + '\n')
        wrote = true
      } catch {
        // No package.json that is JSON. The text below has the key.
      }
    out(
      `${wrote ? 'wrote "ubq.workers" to package.json' : 'add to "ubq" in package.json'}, from ${vitest.file}: "workers": ${JSON.stringify(key)}`,
    )
    for (const project of vitest.projects) for (const note of project.notes) out(`note: ${note}`)
    // A project can have a second wrangler config for the vitest
    // plugin, which did not load each binding.
    for (const { config: path } of key)
      if (/test/i.test(path.split('/').at(-1)!))
        out(
          `note: ${path} has "test" in its name. If it is a copy of the wrangler config of the Worker that exists only to leave out "containers" or a service binding, it is not necessary: ubq loads a config with them. Then give the config of the Worker in "config", and remove the copy.`,
        )
  } else if (workers.length && !config().workers)
    out(
      counted`note: ${workers.length} of these files is|are tests of a Cloudflare Worker (${workers.slice(0, 5).join(', ')}${workers.length > 5 ? ', ...' : ''}). Such a file must run in the Workers runtime. Add to package.json: "ubq": { "workers": [{ "config": "wrangler.jsonc", "include": ["test/**/*.test.ts"] }] }, with the path of the wrangler config and the globs of these files.`,
    )
  if (deno.length)
    out(
      counted`note: ${deno.length} of these files was|were tests of Deno.test (${deno.slice(0, 5).join(', ')}${deno.length > 5 ? ', ...' : ''}). To run them on Deno: deno run -A node_modules/ubqtest/cli.js. Deno.test had no time limit, and a test of ubq has one, 5000 ms: for more, the "timeout" key, or test(name, { timeout: ms }, fn). ubq has no sanitize options: its own rules for a timer, a promise, or a process that a test leaves are in "Rules that fail a test" of GUIDE.md.`,
    )
  // Playwright Test: the calls of a `test.extend()` result with a
  // name of the project, which the command does not change.
  for (const [path, source] of sources) {
    if (!source.includes('@playwright/test')) continue
    for (const [, name] of source.matchAll(/^(?:export )?const (\w+) = \w+\.extend\b/gm)) {
      if (WRAPPED.has(name!)) continue
      const calls = new Map<string, number>()
      let users = 0
      for (const [other, text] of sources) {
        if (other === path || !text.includes(name!)) continue
        const found = [...readFileSync(other, 'utf8').matchAll(new RegExp(`\\b${name}((?:\\.\\w+)*)\\(`, 'g'))]
        for (const [, method] of found) calls.set(name + method!, (calls.get(name + method!) ?? 0) + 1)
        if (found.length) users++
      }
      const total = [...calls.values()].reduce((sum, n) => sum + n, 0)
      if (total)
        out(
          `note: ${users} ${users === 1 ? 'file has' : 'files have'} ${total} calls of ${name}, the result of test.extend() in ${rel(path)}, and the command did not change them: ${[
            ...calls,
          ]
            .sort((a, b) => b[1] - a[1])
            .map(([call, n]) => `${call}() ${n}`)
            .join(
              ', ',
            )}. Write ${name} by hand as a function that calls test of ubq, with a function for each method: see "Many files with one test.extend" in ubq guide convert.`,
        )
    }
  }
  // Vite puts each define value in the source. ubq sets it as a
  // global. vitest sets each value of `test.env` in the
  // environment of the tests, and so does ubq.
  const defined = viteDefine(
    root,
    parse,
    children,
    (vitest?.projects ?? []).flatMap(project => project.setupFiles),
  )
  // The environment of the old config is the DOM of each test file.
  // With no DOM in the config, the files that ask for one get it.
  const environment = defined?.environment ?? jestEnvironment(root)
  const keys = {
    define: defined?.define ?? {},
    env: defined?.env ?? {},
    dom: environment
      ? // The page of jest has this address.
        { package: environment, ...(jest && { url: 'http://localhost/' }) }
      : domFiles.length
        ? { package: domPackage ?? 'jsdom', include: domFiles.sort() }
        : {},
    retries: defined?.retries,
    parallel: defined?.parallel,
    runs: defined?.runs ?? [],
  }
  for (const key of ['define', 'env', 'dom', 'retries', 'parallel', 'runs'] as const) {
    const value = keys[key]
    if (config()[key] !== undefined || (typeof value === 'object' ? !Object.keys(value).length : value === undefined))
      continue
    const pkgPath = join(root, 'package.json')
    let wrote = false
    if (!dry)
      try {
        const text = readFileSync(pkgPath, 'utf8')
        const pkg = JSON.parse(text) as { ubq?: Record<string, unknown> }
        pkg.ubq = { ...pkg.ubq, [key]: keys[key] }
        writeFileSync(pkgPath, JSON.stringify(pkg, null, /^\{\n(\s+)/.exec(text)?.[1] ?? 2) + '\n')
        wrote = true
      } catch {
        // No package.json that is JSON. The text below has the key.
      }
    out(
      `${wrote ? `wrote "ubq.${key}" to package.json` : 'add to "ubq" in package.json'}: "${key}": ${JSON.stringify(keys[key])}`,
    )
    if (key === 'dom') {
      const name = (keys.dom as { package: string }).package
      out(
        `note: the "dom" key gives ${'include' in keys.dom ? counted`${domFiles.length} test file|files` : 'each test file'} the DOM of ${name}, before the file loads. See: ubq guide dom` +
          (installed(root, name) ? '' : `. The project does not have ${name}: npm install --save-dev ${name}`),
      )
      if (!('include' in keys.dom) && noDomFiles.length)
        out(
          counted`note: ${noDomFiles.length} test file|files had a comment that asks for the node environment: ${noDomFiles.join(', ')}. The command removed the comment, and the "dom" key gives each test file the DOM. To give a file no DOM, name the other test files in "include" of the "dom" key.`,
        )
    }
  }
  for (const note of defined?.notes ?? []) out(`note: ${note}`)
  if (setsNodeEnv && nodeEnv.length && !('NODE_ENV' in { ...config().env, ...keys.env }))
    out(
      counted`note: jest and vitest set NODE_ENV to "test" for the tests, and ubq does not. ${nodeEnv.length} file|files of the project reads|read NODE_ENV: ${nodeEnv.slice(0, 5).join(', ')}${nodeEnv.length > 5 ? `, and ${nodeEnv.length - 5} more` : ''}. If the code under test needs that value, add to "ubq" in package.json: "env": { "NODE_ENV": "test" }`,
    )
  if (playwright && !config().browser) for (const note of playwrightNotes(root, parse, children)) out(`note: ${note}`)
  // tap writes snapshots when npm starts it for a script named snap
  // or snapshot. In ubq, --update does that.
  try {
    const pkgPath = join(root, 'package.json')
    const text = readFileSync(pkgPath, 'utf8')
    const pkg = JSON.parse(text) as { scripts?: Record<string, string> }
    const scripts = pkg.scripts ?? {}
    const snap = ['snap', 'snapshot'].filter(key => scripts[key] === 'tap')
    if (scripts.test === 'tap' && snap.length) {
      const to = { test: 'ubq', ...Object.fromEntries(snap.map(key => [key, 'ubq --update'])) }
      pkg.scripts = { ...scripts, ...to }
      if (!dry) writeFileSync(pkgPath, JSON.stringify(pkg, null, /^\{\n(\s+)/.exec(text)?.[1] ?? 2) + '\n')
      out(
        `${dry ? 'to change' : 'changed'} the scripts of package.json: ${Object.entries(to)
          .map(([key, value]) => `"${key}": "${value}"`)
          .join(', ')}`,
      )
    }
  } catch {
    // No package.json that is JSON.
  }
  if (changed) {
    const { added, byHand } = ignoreState(root, dry)
    if (added.length) out(`${dry ? 'to add' : 'added'} .ubq to ${added.join(', ')}`)
    if (byHand.length)
      out(
        `note: add .ubq to the files that ${byHand.join(', ')} leave${byHand.length === 1 ? 's' : ''} out. It has the store and the test folders of ubq.`,
      )
  }
  // The old tool typed as `any` what ubq types. A cast is at each
  // such form with a type error, before the formatter runs.
  const typed = dry ? [] : converted.filter(path => /\.[cm]?tsx?$/.test(path))
  const { casts = 0, comments = 0, left = 0 } = (typed.length && (await addCasts(typed, parse, children))) || {}
  if (casts)
    out(
      counted`note: the type check found errors at ${casts} place|places where the old tool gave the type any. Each has a type cast now. The count of TODO comments above does not have the ${comments} comment|comments of these casts: // ${CAST_TODO}`,
    )
  if (errorsBefore && left) {
    // Not the errors in a file that the command did not convert:
    // the check after the conversion does not read that file.
    const kept = new Set(typedBefore.filter(path => !converted.includes(path)).map(rel))
    const before = errorsBefore.filter(file => !kept.has(file!)).length
    out(
      counted`note: the type check finds ${left} error|errors in the converted files and in what they import. Before the conversion, it found ${before}.`,
    )
  }
  // Many old type errors: the project can run its tests now, and
  // correct the types later.
  if (left > TYPE_ERRORS && config().typecheck === undefined && config().skipTypecheck === undefined) {
    const pkgPath = join(root, 'package.json')
    let wrote = false
    try {
      const text = readFileSync(pkgPath, 'utf8')
      const pkg = JSON.parse(text) as { ubq?: Record<string, unknown> }
      pkg.ubq = { ...pkg.ubq, typecheck: 'warn' }
      writeFileSync(pkgPath, JSON.stringify(pkg, null, /^\{\n(\s+)/.exec(text)?.[1] ?? 2) + '\n')
      wrote = true
    } catch {
      // No package.json. The text below has the key.
    }
    out(
      `${wrote ? 'wrote "ubq.typecheck" to package.json' : 'add to "ubq" in package.json'}: "typecheck": "warn". The type check found ${left} errors. With the key, a run prints them on stderr and does not fail for them. Remove the key when the types are correct.`,
    )
  }
  // The changes keep the code correct, not its format.
  const formatted = written.length && !dry ? formatFiles(root, written) : undefined
  if (formatted) out(`note: ${formatted}`)
  // The one change that is not correct in each case (Q71).
  if (toEqual)
    out(
      counted`note: ${toEqual} toEqual call|calls became assert.deepEqual. assert.deepEqual fails for a key with the value undefined that the expected value does not have, and toEqual passes. The failure has a hint.`,
    )
  if (matchers)
    out(
      counted`note: ${matchers} matcher|matchers of expect outside an expect() call got the form of a pattern, in ${free.slice(0, 5).join(', ')}${free.length > 5 ? `, and ${free.length - 5} more` : ''}. A pattern is correct in assert.match and in assert.matchOnly: the code that gets the value must compare with one of them. assert.deepEqual fails for a pattern, with a hint. For a typed parameter that gets the value, use the type Pattern<T> of ubqtest.`,
    )
  if (inlined)
    out(
      counted`${dry ? 'to write' : 'wrote'} the text of ${inlined} inline snapshot|snapshots to ubq-snapshots/. Commit that folder.`,
    )
  if (textless)
    out(
      counted`note: ${textless} inline snapshot|snapshots became assert.snapshot with no saved text, in ${unsaved.slice(0, 5).join(', ')}${unsaved.length > 5 ? `, and ${unsaved.length - 5} more` : ''}. The value is not a string, or the name of its test or its number in the test is not certain. First run ubq: it checks the snapshots that have text. Then run ubq --update <file>, and compare each new entry with the old text in git diff.`,
    )
  // The snapshot files of the old tool: `__snapshots__/<name>.snap`
  // of jest and vitest, and `<name>-snapshots/` of Playwright Test.
  const stay = converted
    .flatMap(path => [join(dirname(path), '__snapshots__', `${basename(path)}.snap`), `${path}-snapshots`])
    .filter(path => existsSync(path))
    .map(rel)
  if (stay.length)
    out(
      counted`note: ${stay.length} snapshot file|files of the old tool stays|stay, and ubq does not read it|them: ${stay.slice(0, 5).join(', ')}${stay.length > 5 ? `, and ${stay.length - 5} more` : ''}. Run ubq --update, compare the new entries in ubq-snapshots/ with the old text, and then remove the old file|files.`,
    )
  // A TODO can look easy. The reader must know why it is there.
  if (todos)
    out(
      `note: ${toEqual || matchers ? `other than ${[toEqual && 'toEqual', matchers && 'the matchers outside expect()'].filter(Boolean).join(' and ')}, this` : 'this'} command makes only the changes that are correct in each case. A TODO can be easy to do by hand: the command leaves it if the change is not safe for each program that has that form.`,
    )
  if (changed) out('next: read `ubq guide convert`, do each TODO(ubq), then run: ubq')
  return 0
}
