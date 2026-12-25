// Forms that a trial conversion of a large project found: for each,
// the source and the lines of the result of `ubq convert`.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { assert, cleanup, test } from 'ubqtest'
import { convertSource } from '../src/convert.ts'
import { project, remove } from './setup.ts'
import { fullTodos } from './todos.ts'

// See test/convert.test.ts for the reason of this form.
const { parse, children }: typeof import('../src/instrument.ts') = process.versions.deno
  ? await import('../src/instrument.ts')
  : createRequire(import.meta.url)('../src/instrument.ts')

/** The lines of the converted code. */
const convert = (
  source: string[],
  file = 'a.test.ts',
  reaches?: (specifier: string, mocks: string[]) => boolean,
): string[] | undefined =>
  fullTodos(
    convertSource(source.join('\n') + '\n', file, parse, children, [], new Set(), undefined, new Set(), {}, reaches),
  )
    ?.code.trimEnd()
    .split('\n')
/** The lines with no comment. */
const code = (lines: string[] | undefined): string[] => (lines ?? []).filter(line => !/^\s*\/\//.test(line))

test('arrayContaining of values in a spy check: each element has one form', () => {
  assert.deepEqual(
    convert([
      "import { expect, it, vi } from 'vitest'",
      "it('a', () => {",
      '  const s = vi.fn()',
      '  expect(s).toHaveBeenCalledWith(expect.arrayContaining([a, /b/]))',
      '})',
    ]),
    [
      "import { any, assert, isMatchOnly, spy, test } from 'ubqtest'",
      "test('a', () => {",
      '  const s = spy()',
      '  assert.wasCalledWith(s, [any.arrayWith((item: unknown) => isMatchOnly(item, any.deepEqual(a)), (item: unknown) => isMatchOnly(item, any.deepEqual(/b/)))])',
      '})',
    ],
  )
})

test('a call on the result of a timer function of vi stays, with a TODO', () => {
  const code = convert([
    "import { beforeEach, it, vi } from 'vitest'",
    'beforeEach(() => { vi.useFakeTimers() })',
    "it('a', () => {",
    '  vi.advanceTimersToNextTimer().runAllTimers()',
    '  vi.runAllTimers()',
    '})',
  ])!
  assert(code.includes('  vi.advanceTimersToNextTimer().runAllTimers()'), code.join('\n'))
  assert(code.includes('  // TODO(ubq): Use clock.nextSync(), with the clock of fakeClock(). It'))
  assert(code.includes('  clock.runAllSync()'))
})

test('a rejects assertion that the test stores gets no await', () => {
  assert.deepEqual(
    convert([
      "import { expect, it } from 'vitest'",
      "it('a', async () => {",
      "  const later = expect(p).rejects.toThrow('boom')",
      '  reject()',
      '  await later',
      "  await Promise.all([expect(q).rejects.toThrow('q')])",
      "  expect(r).rejects.toThrow('r')",
      '})',
    ]),
    [
      "import { assert, test } from 'ubqtest'",
      "test('a', async () => {",
      '  const later = assert.rejects(p, /boom/)',
      '  reject()',
      '  await later',
      '  await Promise.all([assert.rejects(q, /q/)])',
      '  await assert.rejects(r, /r/)',
      '})',
    ],
  )
})

test('toEqual with a matcher: a value that can be a function is in any.deepEqual', () => {
  assert.deepEqual(
    convert([
      "import { expect, it } from 'vitest'",
      "it('a', () => {",
      '  expect(o).toEqual({ dsn: expect.any(String), transport: options.transport, n: 1, run })',
      '  expect(list).toEqual([expect.any(Function), handler])',
      '})',
    ]),
    [
      "import { any, assert, test } from 'ubqtest'",
      "test('a', () => {",
      '  assert.matchOnly(o, { dsn: any.string, transport: any.deepEqual(options.transport), n: 1, run: any.deepEqual(run) })',
      '  assert.matchOnly(list, [any.function, any.deepEqual(handler)])',
      '})',
    ],
  )
})

test('a statement that reads a mock object before its line: the mocks stay, with a TODO', () => {
  // The namespace of a spy, and the namespace of a vi.mock call.
  for (const [module, key] of [
    ['../src/dep', 'run'],
    ['../src/dep2', 'two'],
  ])
    assert.deepEqual(
      code(
        convert([
          "import { expect, it, vi } from 'vitest'",
          `import * as dep from '${module}'`,
          "import { go } from '../src/sub'",
          `const runSpy = vi.spyOn(dep, '${key}').mockImplementation(() => 'fake')`,
          "vi.mock('../src/dep2', () => ({ two: () => '2' }))",
          "it('a', () => {",
          '  expect(go()).toBe(1)',
          '})',
        ]),
      ),
      [
        "import { assert, test } from 'ubqtest'",
        "import { vi } from 'vitest'",
        `import * as dep from '${module}'`,
        "import { go } from '../src/sub'",
        `const runSpy = vi.spyOn(dep, '${key}').mockImplementation(() => 'fake')`,
        "vi.mock('../src/dep2', () => ({ two: () => '2' }))",
        "test('a', () => {",
        '  assert.equal(go(), 1)',
        '})',
      ],
    )
  // A function reads the object after the line.
  assert.deepEqual(
    convert([
      "import { expect, it, vi } from 'vitest'",
      "import * as dep from '../src/dep'",
      "import { go } from '../src/sub'",
      "const setup = () => vi.spyOn(dep, 'run')",
      "vi.mock('../src/dep2', () => ({ two: () => '2' }))",
      "it('a', () => {",
      '  setup()',
      '  expect(go()).toBe(1)',
      '})',
    ]),
    [
      "import { assert, mockImport, spy, spyOn, test } from 'ubqtest'",
      "import * as depReal from '../src/dep'",
      "const setup = () => spyOn(dep, 'run')",
      "const dep2Mock = { two: () => '2' }",
      '',
      'const dep = { run: spy(depReal.run) }',
      "const { go } = await mockImport(() => import('../src/sub'), [[() => import('../src/dep'), dep], [() => import('../src/dep2'), dep2Mock]])",
      "test('a', () => {",
      '  setup()',
      '  assert.equal(go(), 1)',
      '})',
    ],
  )
})

test('a mock object that reads an import: the import stays, if its module imports no other mock', () => {
  const source = [
    "import { expect, it, vi } from 'vitest'",
    "import { count, mockDep } from './mocks'",
    "import { run } from './src'",
    "vi.mock('./dep', () => ({ dep: mockDep }))",
    "vi.mock('./other', () => ({ other: () => 1 }))",
    "it('a', () => {",
    '  expect(run()).toBe(count())',
    '})',
  ]
  assert.deepEqual(
    convert(source, 'a.test.ts', (specifier, mocks) => specifier !== './mocks' || mocks.includes('./dep')),
    [
      "import { assert, mockImport, test } from 'ubqtest'",
      "import { count, mockDep } from './mocks'",
      'const depMock = { dep: mockDep }',
      'const otherMock = { other: () => 1 }',
      '',
      "const { run } = await mockImport(() => import('./src'), [[() => import('./dep'), depMock], [() => import('./other'), otherMock]])",
      "test('a', () => {",
      '  assert.equal(run(), count())',
      '})',
    ],
  )
  // The module of the import can import the other mock.
  assert(convert(source)!.includes("vi.mock('./dep', () => ({ dep: mockDep }))"))
  // Each module under test gives a value to a mock object.
  assert(
    convert(
      source.filter(line => !line.includes('./src')),
      'a.test.ts',
      () => false,
    )!.includes("vi.mock('./dep', () => ({ dep: mockDep }))"),
  )
})

test('toHaveLength of a Set or a Map reads the size', () => {
  assert.deepEqual(
    convert([
      "import { expect, it } from 'vitest'",
      "it('a', () => {",
      '  const ids = new Map()',
      '  expect(new Set(list)).toHaveLength(1)',
      '  expect(ids).toHaveLength(2)',
      '  expect(list).toHaveLength(3)',
      '})',
    ]),
    [
      "import { assert, test } from 'ubqtest'",
      "test('a', () => {",
      '  const ids = new Map()',
      '  assert.equal(new Set(list).size, 1)',
      '  assert.equal(ids.size, 2)',
      '  assert.equal(list.length, 3)',
      '})',
    ],
  )
})

test('a matcher of expect after resolves.toEqual, and in a branch of a conditional', () => {
  assert.deepEqual(
    code(
      convert([
        "import { expect, it } from 'vitest'",
        "it('a', async () => {",
        '  await expect(p).resolves.toEqual(expect.objectContaining({ a: 1 }))',
        '  await expect(p).resolves.toEqual({ a: expect.any(Number) })',
        '  expect(s).toHaveBeenCalledWith(expect.objectContaining({ a: c ? { b: 1 } : expect.any(Object) }))',
        '  expect(o).toEqual({ a: expect.any(String) ? expect.any(Object) : 1 })',
        '})',
      ]),
    ),
    [
      "import { any, assert, isMatchOnly, test } from 'ubqtest'",
      "import { expect } from 'vitest'",
      "test('a', async () => {",
      '  assert.match(await p, { a: 1 })',
      '  assert.matchOnly(await p, { a: any.number })',
      '  assert(s.calls.some(call => isMatchOnly(call.args, [any.objectWith({ a: c ? { b: 1 } : any.object })])))',
      '  assert.deepEqual(o, { a: expect.any(String) ? expect.any(Object) : 1 })',
      '})',
    ],
  )
})

test('mockReturnValue of code that makes a value: the code runs one time', () => {
  assert.deepEqual(
    convert([
      "import { it, vi } from 'vitest'",
      "it('a', () => {",
      "  vi.spyOn(o, 'get').mockReturnValue({ ...o.get(), x: 1 })",
      "  vi.spyOn(o, 'load').mockResolvedValue(new Response('a'))",
      "  vi.spyOn(o, 'fail').mockRejectedValue(make())",
      '  const s = vi.fn().mockReturnValue(vi.fn())',
      '  s.mockReturnValue(n++)',
      '  s.mockReturnValueOnce(make())',
      "  s.mockRejectedValue(new TypeError('x'))",
      '  s.mockResolvedValue(Promise.resolve(1))',
      '  s.mockReturnValue(() => make())',
      // The argument stays in the statement, where a const above it
      // would run the argument at a different time.
      "  vi.spyOn(make(), 'get').mockReturnValue(make())",
      '  const value4 = 1',
      '  s.mockReturnValue(make())',
      '})',
      'const later = () => vi.fn().mockReturnValue(make())',
    ]),
    [
      "import { spy, spyOn, test } from 'ubqtest'",
      "test('a', () => {",
      '  const value = { ...o.get(), x: 1 }',
      "  spyOn(o, 'get', () => value)",
      "  const value2 = new Response('a')",
      "  spyOn(o, 'load', async () => value2)",
      '  const error = make()',
      "  spyOn(o, 'fail', async () => { throw error })",
      '  const value3 = spy()',
      '  const s = spy((..._args: any[]) => value3)',
      '  const value5 = n++',
      '  s.impl = () => value5',
      '  const value6 = make()',
      '  s.next.push(() => value6)',
      "  s.impl = async () => { throw new TypeError('x') }",
      '  s.impl = async () => Promise.resolve(1)',
      '  s.impl = () => () => make()',
      "  spyOn(make(), 'get', (value => () => value)(make()))",
      '  const value4 = 1',
      '  const value7 = make()',
      '  s.impl = () => value7',
      '})',
      'const later = () => spy((value => (..._args: any[]) => value)(make()))',
    ],
  )
})

test('mockReturnValue of code that makes a value, in a file with semicolons', () => {
  assert.deepEqual(
    convert(["import { it, vi } from 'vitest';", "it('a', () => {", '  s.mockReturnValue(make());', '});']),
    [
      "import { test } from 'ubqtest';",
      "test('a', () => {",
      '  const value = make();',
      '  s.impl = () => value;',
      '});',
    ],
  )
})

test('a mock object that reads the real module in a value, and type names of a replaced module', () => {
  assert.deepEqual(
    convert([
      "import { expect, it, vi } from 'vitest'",
      "import { type default as Dep, y } from '../src/dep'",
      "import { run } from '../src/run'",
      "vi.mock('pkg', async importOriginal => ({",
      "  a: (await importOriginal<typeof import('pkg')>()).a,",
      "  b: wrap((await vi.importActual('pkg')).b),",
      '  c: vi.fn(),',
      '}))',
      "vi.mock('../src/dep', () => ({ y: vi.fn() }))",
      "it('a', () => {",
      '  const v: Dep = run()',
      '  expect(y).toHaveBeenCalledTimes(1)',
      '})',
    ]),
    [
      "import { assert, mockImport, spy, test } from 'ubqtest'",
      "import type { default as Dep } from '../src/dep'",
      "import * as pkgReal from 'pkg'",
      'const pkgMock = {',
      '  a: pkgReal.a,',
      '  b: wrap(pkgReal.b),',
      '  c: spy(),',
      '}',
      'const depMock = { y: spy() }',
      'const { y } = depMock',
      '',
      "const { run } = await mockImport(() => import('../src/run'), [[() => import('pkg'), pkgMock], [() => import('../src/dep'), depMock]])",
      "test('a', () => {",
      '  const v: Dep = run()',
      '  assert.wasCalledTimes(y, 1)',
      '})',
    ],
  )
  // An other use of the function that gives the real module.
  assert(
    convert([
      "import { it, vi } from 'vitest'",
      "import { run } from '../src/run'",
      "vi.mock('pkg', importOriginal => ({ a: importOriginal }))",
      "it('a', () => run())",
    ])!.includes("vi.mock('pkg', importOriginal => ({ a: importOriginal }))"),
  )
})

test('a spy on a getter: stub for one value, and a TODO for each other form', () => {
  assert.deepEqual(
    code(
      convert([
        "import { it, vi } from 'vitest'",
        "it('a', () => {",
        "  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(make())",
        "  const g = vi.spyOn(o, 'k', 'get').mockReturnValue(1)",
        "  vi.spyOn(o, 'k', 'set')",
        '})',
      ]),
    ),
    [
      "import { stub, test } from 'ubqtest'",
      "import { vi } from 'vitest'",
      "test('a', () => {",
      "  stub(navigator, 'userAgent', make())",
      "  const g = vi.spyOn(o, 'k', 'get').mockReturnValue(1)",
      "  vi.spyOn(o, 'k', 'set')",
      '})',
    ],
  )
  // spyOn of bun:test.
  assert(
    convert(["import { it, spyOn } from 'bun:test'", "it('a', () => {", "  spyOn(o, 'k', 'get')", '})'])!.includes(
      '  // TODO(ubq): ubq has no spy on a getter or a setter. For a getter that',
    ),
  )
})

test('a vi.mock call that gives only the real module goes away', () => {
  assert.deepEqual(
    convert([
      "import { expect, it, vi } from 'vitest'",
      "import { metrics } from 'pkg'",
      "import { run } from '../src/run'",
      "vi.mock('pkg', async () => ({ ...(await vi.importActual('pkg')) }))",
      "it('a', () => {",
      "  const gauge = vi.spyOn(metrics, 'gauge')",
      '  expect(run()).toBe(1)',
      '})',
    ]),
    [
      "import { assert, spyOn, test } from 'ubqtest'",
      "import { metrics } from 'pkg'",
      "import { run } from '../src/run'",
      "test('a', () => {",
      "  const gauge = spyOn(metrics, 'gauge')",
      '  assert.equal(run(), 1)',
      '})',
    ],
  )
  // With an other mock, the module is not in the list of mockImport.
  assert.deepEqual(
    convert([
      "import { expect, it, vi } from 'vitest'",
      "import { run } from '../src/run'",
      "vi.mock('pkg', async importOriginal => ({ ...(await importOriginal()) }))",
      "vi.mock('../src/dep', () => ({ dep: vi.fn() }))",
      "it('a', () => {",
      '  expect(run()).toBe(1)',
      '})',
    ]),
    [
      "import { assert, mockImport, spy, test } from 'ubqtest'",
      'const depMock = { dep: spy() }',
      '',
      "const { run } = await mockImport(() => import('../src/run'), [[() => import('../src/dep'), depMock]])",
      "test('a', () => {",
      '  assert.equal(run(), 1)',
      '})',
    ],
  )
})

test('waitFor with an assertion in its function gets a TODO', () => {
  const lines = convert([
    "import { expect, it, vi } from 'vitest'",
    "import { waitFor as wait } from '@testing-library/react'",
    "import { waitFor } from './other'",
    "it('a', async () => {",
    '  await wait(() => expect(n).toBe(1))',
    "  await wait(() => screen.getByText('x'))",
    '  await waitFor(() => expect(n).toBe(2))',
    '  await vi.waitFor(() => { expect(n).toEqual(o); expect(m).toBe(3) })',
    '})',
  ])!
  const polled = '  // TODO(ubq): waitFor calls the function again after it throws. In ubq, a'
  assert.equal(lines[lines.indexOf('  await wait(() => assert.equal(n, 1))') - 7], polled)
  assert.equal(
    lines[lines.indexOf("  await wait(() => screen.getByText('x'))") - 1],
    '  await wait(() => assert.equal(n, 1))',
  )
  assert.equal(
    lines[lines.indexOf('  await waitFor(() => assert.equal(n, 2))') - 1],
    "  await wait(() => screen.getByText('x'))",
  )
  assert.equal(
    lines[lines.indexOf('  await vi.waitFor(() => { assert.deepEqual(n, o); assert.equal(m, 3) })') - 7],
    polled,
  )
})

test('forms with no type error: not.toBeUndefined, and the length of a match', () => {
  assert.deepEqual(
    convert([
      "import { expect, it } from 'vitest'",
      "it('a', () => {",
      '  expect(a.b).not.toBeUndefined()',
      '  expect(text.match(/a/g)).toHaveLength(1)',
      '  expect(list()).toHaveLength(1)',
      '})',
    ]),
    [
      "import { assert, test } from 'ubqtest'",
      "test('a', () => {",
      '  assert(a.b !== undefined)',
      '  assert.equal(text.match(/a/g)?.length, 1)',
      '  assert.equal(list().length, 1)',
      '})',
    ],
  )
})

test('getMockImplementation, an async describe, and a spy on the namespace of import()', () => {
  assert.deepEqual(
    convert([
      "import { describe, it, vi } from 'vitest'",
      "describe('g', async () => {",
      "  it('a', async () => {",
      '    const s = vi.fn()',
      '    s.getMockImplementation()?.(1)',
      "    const ns = await import('../src/ns')",
      "    vi.spyOn(ns, 'run')",
      '    const other = await load()',
      "    vi.spyOn(other, 'run')",
      '  })',
      "  it('b', async () => {",
      '    const other = 1',
      "    const ns = await import('../src/ns')",
      '  })',
      '})',
    ]),
    [
      "import { describe, spy, spyOn, test } from 'ubqtest'",
      "import { vi } from 'vitest'",
      '// TODO(ubq): The function of describe must not be async in ubq. Await at',
      '// the top level of the file, before describe().',
      "describe('g', async () => {",
      "  test('a', async () => {",
      '    const s = spy()',
      '    s.impl?.(1)',
      "    const ns = await import('../src/ns')",
      '    // TODO(ubq): spyOn cannot replace an export of a module: ns is the',
      "    // module '../src/ns', and the code under test has its own import of",
      '    // it. Use mockImport: const subject = await mockImport(() =>',
      "    // import('<the module under test>'), [[() => import('../src/ns'), {",
      '    // run: spy(impl) }]]). The other exports of the module are the real',
      '    // ones. Then call the code of subject, not of the import at the top of',
      '    // the file, and assert on the spy.',
      "    vi.spyOn(ns, 'run')",
      '    const other = await load()',
      "    spyOn(other, 'run')",
      '  })',
      "  test('b', async () => {",
      '    const other = 1',
      "    const ns = await import('../src/ns')",
      '  })',
      '})',
    ],
  )
})

test('a file that imports some names of vitest and uses the others as globals', () => {
  assert.deepEqual(
    convert([
      "import { afterEach, vi } from 'vitest'",
      "import { it } from './cases'",
      "describe('g', () => {",
      '  afterEach(() => {})',
      "  test('a', () => {",
      '    const s = vi.fn()',
      '    expect(s).toHaveBeenCalledTimes(0)',
      '    it(1)',
      '  })',
      '})',
    ]),
    [
      "import { afterEach, assert, describe, spy, test } from 'ubqtest'",
      "import { it } from './cases'",
      "describe('g', () => {",
      '  afterEach(() => {})',
      "  test('a', () => {",
      '    const s = spy()',
      '    assert.wasCalledTimes(s, 0)',
      '    it(1)',
      '  })',
      '})',
    ],
  )
})

test('a name from a row of each with the mark of an ID in it stays as it is', () => {
  assert.deepEqual(
    convert([
      "import { describe, expect, it } from 'vitest'",
      "it.each(['> 2', '1'])('parses %s', v => {})",
      "it.each([['a > b', 1]])('q %j', (a, b) => {})",
      "describe.each([{ n: 'a > b' }])('$n', ({ n }) => {})",
      "it.each(['>2', '1'])('parses %s', v => {})",
    ]),
    [
      "import { describe, test } from 'ubqtest'",
      "for (const v of ['> 2', '1']) test(`parses ${v}`, () => {})",
      "for (const [a, b] of [['a > b', 1]] as const) test(`q ${JSON.stringify(a)}`, () => {})",
      "for (const { n } of [{ n: 'a > b' }]) describe(`${n}`, () => {})",
      "for (const v of ['>2', '1']) test(`parses ${v}`, () => {})",
    ],
  )
})

test('a second test with the name of a test above it, in the same groups, gets a TODO', () => {
  const DUPLICATE = [
    '// TODO(ubq): A test above this one has the same name, in groups with the',
    '// same names. ubq does not load a file with two tests of one name in a',
    '// group. Give this test a different name, or delete it if it is a copy.',
  ]
  assert.deepEqual(
    convert([
      "import { describe, it, test } from 'vitest'",
      "it('a', () => {})",
      "it.skip('a', () => {})",
      "describe('g', () => {",
      "  it('a', () => {})",
      "  it('b', () => {})",
      '})',
      "describe('g', () => {",
      "  test('b', () => {})",
      '})',
      "describe('h', () => {",
      "  test('b', () => {})",
      '})',
      "describe.each([1, 2])('n %s', n => {",
      "  test('b', () => {})",
      '})',
      "for (const n of [1, 2]) describe(`${n}`, () => { it('a', () => {}) })",
      "if (x) it('c', () => {})",
      "else it('c', () => {})",
      "const make = () => it('d', () => {})",
      'make()',
      "it('d', () => {})",
    ]),
    [
      "import { describe, test } from 'ubqtest'",
      "test('a', () => {})",
      "// TODO(ubq): Give the reason: { skip: 'the reason' }.",
      ...DUPLICATE,
      "test('a', { skip: 'TODO(ubq): the reason' }, () => {})",
      "describe('g', () => {",
      "  test('a', () => {})",
      "  test('b', () => {})",
      '})',
      "describe('g', () => {",
      ...DUPLICATE.map(line => `  ${line}`),
      "  test('b', () => {})",
      '})',
      "describe('h', () => {",
      "  test('b', () => {})",
      '})',
      'for (const n of [1, 2]) describe(`n ${n}`, () => {',
      "  test('b', () => {})",
      '})',
      "for (const n of [1, 2]) describe(`${n}`, () => { test('a', () => {}) })",
      "if (x) test('c', () => {})",
      "else test('c', () => {})",
      "const make = () => test('d', () => {})",
      'make()',
      "test('d', () => {})",
    ],
  )
})

test('no TODO for a name that is no value, for a name that is gone, and for calls that end a test', () => {
  const r = convert([
    "import { expect, it, vi } from 'vitest'",
    'type Handler = (context: unknown, suite: string) => void',
    'interface Opts { run(context: string): void; require?: string }',
    "it('a', () => {",
    "  const spy = vi.spyOn(o, 'a').mockReturnValue('cdn')",
    '  init()',
    '  expect(o.x).toBe(1)',
    '  spy.mockRestore()',
    '})',
    "it('b', () => {",
    "  const one = vi.spyOn(o, 'a')",
    "  const two = vi.spyOn(o, 'b')",
    '  run()',
    '  expect(one).toHaveBeenCalled()',
    '  one.mockRestore()',
    '  two.mockRestore()',
    '})',
    "it('c', () => {",
    '  const s = vi.fn()',
    '  s(1)',
    '  expect(s).toHaveBeenNthCalledWith(n, 1)',
    '  expect(s).toHaveBeenNthCalledWith(o.n, 1)',
    '  expect(s).toHaveBeenNthCalledWith(f(), 1)',
    '})',
  ])
  assert.deepEqual(r, [
    "import { assert, spy, spyOn, test } from 'ubqtest'",
    "import { expect } from 'vitest'",
    'type Handler = (context: unknown, suite: string) => void',
    'interface Opts { run(context: string): void; require?: string }',
    "test('a', () => {",
    "  spyOn(o, 'a', () => 'cdn')",
    '  init()',
    '  assert.equal(o.x, 1)',
    '})',
    "test('b', () => {",
    "  const one = spyOn(o, 'a')",
    "  spyOn(o, 'b')",
    '  run()',
    '  assert(one.calls.length > 0)',
    '})',
    "test('c', () => {",
    '  const s = spy()',
    '  s(1)',
    '  assert.deepEqual(s.calls[n - 1]?.args, [1])',
    '  assert.deepEqual(s.calls[o.n - 1]?.args, [1])',
    '  // TODO(ubq): ubq has no toHaveBeenNthCalledWith. Write an assertion with',
    '  // assert, assert.equal, assert.deepEqual, or assert.match.',
    '  expect(s).toHaveBeenNthCalledWith(f(), 1)',
    '})',
  ])
})

test('a hook with only mockRestore calls goes, and the results of a spy have their own TODO', () => {
  assert.deepEqual(
    convert([
      "import { afterEach, expect, it, vi } from 'vitest'",
      'afterEach(() => {',
      '  a.mockRestore()',
      '  o.b.mockRestore()',
      '})',
      "it('a', () => {",
      '  const s = vi.fn()',
      '  expect(s.mock.results[0].value).toBe(1)',
      '  expect(s.mock.invocationCallOrder[0]).toBe(1)',
      '  expect(s.mock.settledResults[0].value).toBe(1)',
      '})',
    ]),
    [
      "import { assert, spy, test } from 'ubqtest'",
      "test('a', () => {",
      '  const s = spy()',
      '  // TODO(ubq): A call of a spy is s.calls[i]: { args, result, error }.',
      '  // s.mock.results[i].value is s.calls[i]?.result for a call that',
      '  // returned, and s.calls[i]?.error for a call that threw. The result of',
      '  // an async function is its promise: await it.',
      '  assert.equal(s.mock.results[0].value, 1)',
      '  // TODO(ubq): ubq gives a call of a spy no order number. To test the',
      '  // order of the calls of two spies, give each spy an implementation that',
      '  // adds a name to one list: spy(() => order.push("a")). Then assert on',
      '  // the list.',
      '  assert.equal(s.mock.invocationCallOrder[0], 1)',
      '  // TODO(ubq): A call of a spy is s.calls[i]: { args, result, error }.',
      '  // s.mock.results[i].value is s.calls[i]?.result for a call that',
      '  // returned, and s.calls[i]?.error for a call that threw. The result of',
      '  // an async function is its promise: await it.',
      '  assert.equal(s.mock.settledResults[0].value, 1)',
      '})',
    ],
  )
})

test('the types of a mock of the old tool are the type Spy', () => {
  assert.deepEqual(
    convert([
      "import { expect, it, vi, type Mock, type Mocked, type MockInstance } from 'vitest'",
      "import type { MockedFunction } from 'vitest'",
      'let a: Mock',
      'let b: Mock<any>',
      'let c: MockInstance<typeof fetch>',
      'let d: MockedFunction<(a: number) => string>',
      'let e: ReturnType<typeof vi.fn>',
      'let f: ReturnType<typeof vi.spyOn>',
      'let g: Mock<[number], string>',
      'let h: Mock<[number]>',
      'let i: Mocked<Client>',
      "it('a', () => {",
      '  expect(a).toBe(b)',
      '})',
    ]),
    [
      "import { assert, test, type Spy } from 'ubqtest'",
      "import { type Mock, type Mocked } from 'vitest'",
      'let a: Spy',
      'let b: Spy',
      'let c: Spy<typeof fetch>',
      'let d: Spy<(a: number) => string>',
      'let e: Spy',
      'let f: Spy',
      '// TODO(ubq): ubq has no types of jest or vitest. A spy has the type Spy<F>',
      "// of 'ubqtest': import { type Spy } from 'ubqtest'. For an object of",
      "// spies, give each key its type: { load: Spy<Service['load']> }. A",
      '// function that returns the object gives the types with no annotation:',
      '// const make = () => ({ load: spy(async () => user) }).',
      'let g: Mock<[number], string>',
      '// TODO(ubq): ubq has no types of jest or vitest. A spy has the type Spy<F>',
      "// of 'ubqtest': import { type Spy } from 'ubqtest'. For an object of",
      "// spies, give each key its type: { load: Spy<Service['load']> }. A",
      '// function that returns the object gives the types with no annotation:',
      '// const make = () => ({ load: spy(async () => user) }).',
      'let h: Mock<[number]>',
      '// TODO(ubq): ubq has no types of jest or vitest. A spy has the type Spy<F>',
      "// of 'ubqtest': import { type Spy } from 'ubqtest'. For an object of",
      "// spies, give each key its type: { load: Spy<Service['load']> }. A",
      '// function that returns the object gives the types with no annotation:',
      '// const make = () => ({ load: spy(async () => user) }).',
      'let i: Mocked<Client>',
      "test('a', () => {",
      '  assert.equal(a, b)',
      '})',
    ],
  )
  // A file with its own Spy keeps the types of the old tool.
  assert.contains(
    convert([
      "import { expect, it, type Mock } from 'vitest'",
      'type Spy = 1',
      'let a: Mock',
      "it('a', () => {",
      '  expect(a).toBe(1)',
      '})',
    ]),
    'let a: Mock',
  )
})

test('vi.mocked(s) and a cast of s, where the file makes s as a spy, are s', () => {
  assert.deepEqual(
    code(
      convert([
        "import { expect, it, vi, type Mock } from 'vitest'",
        'const send = vi.fn() as Mock',
        'let other = vi.fn()',
        'other = 1',
        "it('a', () => {",
        '  vi.mocked(send).mockReturnValue(1)',
        '  vi.mocked(send).mockReturnValueOnce(2)',
        '  ;(send as Mock).mockResolvedValue(3)',
        '  ;(send as any).mockReturnValueOnce(4)',
        '  expect(vi.mocked(send)).toHaveBeenCalledTimes(1)',
        '  vi.mocked(given).mockReturnValue(1)',
        '})',
        "it('b', () => {",
        '  const other = make()',
        '  vi.mocked(other).mockReturnValue(1)',
        '})',
      ]),
    ),
    [
      "import { assert, spy, test } from 'ubqtest'",
      "import { vi } from 'vitest'",
      'const send = spy()',
      'let other = spy()',
      'other = 1',
      "test('a', () => {",
      '  send.impl = () => 1',
      '  send.next.push(() => 2)',
      '  ;send.impl = async () => 3',
      '  ;send.next.push(() => 4)',
      '  assert.wasCalledTimes(send, 1)',
      '  vi.mocked(given).mockReturnValue(1)',
      '})',
      "test('b', () => {",
      '  const other = make()',
      '  vi.mocked(other).mockReturnValue(1)',
      '})',
    ],
  )
})

test('env() for a key in brackets, in a beforeEach hook, and in a test of each', () => {
  assert.deepEqual(
    convert([
      "import { beforeEach, expect, it } from 'vitest'",
      'beforeEach(() => {',
      "  process.env.A = 'x'",
      '})',
      "it('a', () => {",
      "  process.env['B'] = 'y'",
      "  delete process.env['C']",
      "  process.env['a-b'] = 'y'",
      '  // @ts-expect-error read only',
      "  process.env.NODE_ENV = 'production'",
      '  expect(1).toBe(1)',
      '})',
      "it.each(['a', 'b'])('%s', v => {",
      "  process.env.F = 'z'",
      '  expect(v).toBe(v)',
      '})',
    ]),
    [
      "import { assert, beforeEach, env, test } from 'ubqtest'",
      'beforeEach(() => {',
      "  env({ A: 'x' })",
      '})',
      "test('a', () => {",
      "  env({ B: 'y' })",
      '  env({ C: undefined })',
      "  process.env['a-b'] = 'y'",
      "  env({ NODE_ENV: 'production' })",
      '  assert.equal(1, 1)',
      '})',
      "for (const v of ['a', 'b']) test(`${v}`, () => {",
      "  env({ F: 'z' })",
      '  assert.equal(v, v)',
      '})',
    ],
  )
})

test('toHaveProperty with a list of one key, and with a path and a value', () => {
  assert.deepEqual(
    code(
      convert([
        "import { expect, it } from 'vitest'",
        "it('a', () => {",
        "  expect(o).toHaveProperty(['a.b'])",
        "  expect(o).toHaveProperty(['a.b'], 1)",
        '  expect(o).not.toHaveProperty([KEY])',
        "  expect(o).toHaveProperty('a.b', 1)",
        "  expect(o).not.toHaveProperty('a.b-c', expect.any(String))",
        "  expect(o).not.toHaveProperty('a.b', 2)",
        "  expect(o).toHaveProperty(['a', 'b'], 1)",
        '  expect(o).toHaveProperty([f()])',
        "  expect(f()).toHaveProperty('a.b', 1)",
        '})',
      ]),
    ),
    [
      "import { any, assert, isDeepEqual, isMatch, test } from 'ubqtest'",
      "import { expect } from 'vitest'",
      "test('a', () => {",
      "  assert(Reflect.has(Object(o), 'a.b'))",
      "  assert.deepEqual(Object(o)['a.b'], 1)",
      '  assert(!Reflect.has(Object(o), KEY))',
      "  assert.deepEqual(Reflect.has(Object(o), 'a.b') ? Object(o)['a.b'] : Object(o)?.a?.b, 1)",
      "  assert(!isMatch(Reflect.has(Object(o), 'a.b-c') ? Object(o)['a.b-c'] : Object(o)?.a?.['b-c'], any.string))",
      "  assert(!isDeepEqual(Reflect.has(Object(o), 'a.b') ? Object(o)['a.b'] : Object(o)?.a?.b, 2))",
      "  expect(o).toHaveProperty(['a', 'b'], 1)",
      '  expect(o).toHaveProperty([f()])',
      "  expect(f()).toHaveProperty('a.b', 1)",
      '})',
    ],
  )
  // jest reads only the path.
  assert.contains(
    convert(["it('a', () => {", "  expect(o).toHaveProperty('a.b', 1)", '})'], 'a.test.js'),
    "  expect(o).toHaveProperty('a.b', 1)",
  )
})

test('vi.mock above the import of the module under test', () => {
  const source = [
    "import { expect, it, vi } from 'vitest'",
    "vi.mock('../src/b', () => ({ b: vi.fn(() => 2) }))",
    "import { a } from '../src/a'",
    "it('x', () => {",
    '  expect(a()).toBe(2)',
    '})',
  ]
  assert.deepEqual(convert(source), [
    "import { assert, mockImport, spy, test } from 'ubqtest'",
    'const bMock = { b: spy(() => 2) }',
    '',
    "const { a } = await mockImport(() => import('../src/a'), [[() => import('../src/b'), bMock]])",
    "test('x', () => {",
    '  assert.equal(a(), 2)',
    '})',
  ])
  // A factory with no export: an empty mock.
  assert.contains(convert(source.map(line => line.replace('{ b: vi.fn(() => 2) }', '{}'))), 'const bMock = {}')
  // A statement above the call reads the import: the new line would
  // be below it.
  assert.contains(
    convert([source[0]!, 'const x = a()', ...source.slice(1)]),
    "vi.mock('../src/b', () => ({ b: spy(() => 2) }))",
  )
})

test('ubq convert: a note if the project reads NODE_ENV, which jest and vitest set', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  spawnSync('git', ['init', '-q'], { cwd: p.dir })
  mkdirSync(join(p.dir, 'old'))
  writeFileSync(
    join(p.dir, 'old/a.test.ts'),
    "import { expect, it } from 'vitest'\nit('a', () => { expect(process.env.NODE_ENV).toBe('test') })\n",
  )
  const notes = (): string[] =>
    p
      .ubq('convert', '--dry', 'old')
      .out.split('\n')
      .filter(line => line.includes('NODE_ENV'))
  // Only the test file reads it.
  assert.deepEqual(notes(), [])
  writeFileSync(join(p.dir, 'src/mode.ts'), 'export const mode = process.env.NODE_ENV\n')
  assert.deepEqual(notes(), [
    'note: jest and vitest set NODE_ENV to "test" for the tests, and ubq does not. 1 file of the project reads NODE_ENV: src/mode.ts. If the code under test needs that value, add to "ubq" in package.json: "env": { "NODE_ENV": "test" }',
  ])
  for (const name of ['a', 'b', 'c', 'd', 'e'])
    writeFileSync(join(p.dir, `src/${name}.ts`), 'export const mode = process.env.NODE_ENV\n')
  assert.match(notes(), [/6 files of the project read NODE_ENV: src\/a\.ts, .*, and 1 more\. If/])
  p.configure({ env: { NODE_ENV: 'test' } })
  assert.deepEqual(notes(), [])
})

test('an import of test from a local module with its own function of that name stays', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  const files: Record<string, string> = {
    'utils.ts':
      'import { test as vitestTest } from "vitest";\nexport function test(url: string, cb: (p: { n: number }) => void) {\n  vitestTest(`wrapped ${url}`, () => cb({ n: 1 }));\n}\n',
    'again.ts': 'export * from "./utils";\n',
    'arrow.ts':
      'import { it } from "vitest";\nexport const test = (name: string, fn: () => void): void => it(name, fn);\n',
    'extended.ts':
      'import { test as base } from "vitest";\nexport const test = base.extend({});\nexport { test as it };\n',
    // Two modules that export each other, with no tool.
    'bare.ts': 'export { test } from "./hollow";\n',
    'hollow.ts': 'export * from "./bare";\n',
    'e.test.ts': 'import { test } from "./bare";\ntest("x", () => {\n  expect(1).toBe(1);\n});\n',
    'a.test.ts':
      'import { expect } from "vitest";\nimport { test } from "./utils";\ntest(import.meta.url, ({ n }) => {\n  expect(n).toBe(1);\n});\n',
    'b.test.ts':
      'import { expect } from "vitest";\nimport { test } from "./again";\ntest(import.meta.url, ({ n }) => {\n  expect(n).toBe(1);\n});\n',
    'c.test.ts':
      'import { expect } from "vitest";\nimport { test } from "./arrow";\ntest("x", () => {\n  expect(1).toBe(1);\n});\n',
    'd.test.ts':
      'import { expect } from "vitest";\nimport { it } from "./extended";\nit("x", () => {\n  expect(1).toBe(1);\n});\n',
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(p.dir, name), text)
  p.ubq('convert', 'a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts', 'e.test.ts')
  const read = (name: string): string[] => readFileSync(join(p.dir, name), 'utf8').split('\n')
  assert.deepEqual(read('a.test.ts').slice(0, 3), [
    'import { assert } from "ubqtest";',
    'import { test } from "./utils";',
    'test(import.meta.url, ({ n }) => {',
  ])
  assert.equal(read('b.test.ts')[1], 'import { test } from "./again";')
  assert.equal(read('c.test.ts')[1], 'import { test } from "./arrow";')
  // The value of base.extend(...) is the test function of the tool.
  assert.deepEqual(read('d.test.ts').slice(0, 2), ['import { assert, test } from "ubqtest";', 'test("x", () => {'])
  assert.contains(read('e.test.ts'), 'import { test as testCase } from "./bare";')
})

test('a spy on a namespace, with a second import of the module', () => {
  const source = (names: string): string[] => [
    "import { expect, it, vi } from 'vitest'",
    `import { ${names} } from 'dep'`,
    "import * as Dep from 'dep'",
    "import { run } from '../src/a'",
    "it('x', () => {",
    "  const s = vi.spyOn(Dep, 'fn').mockReturnValue(1)",
    '  run(other)',
    '  expect(s).toHaveBeenCalled()',
    '})',
  ]
  assert.deepEqual(convert(source('other')), [
    "import { assert, mockImport, spy, spyOn, test } from 'ubqtest'",
    "import { other } from 'dep'",
    "import * as DepReal from 'dep'",
    'const Dep = { fn: spy(DepReal.fn) }',
    "const { run } = await mockImport(() => import('../src/a'), [[() => import('dep'), Dep]])",
    "test('x', () => {",
    "  const s = spyOn(Dep, 'fn', () => 1)",
    '  run(other)',
    '  assert(s.calls.length > 0)',
    '})',
  ])
  // The second import has the spied export: fn of the file is the
  // real one.
  assert.contains(convert(source('other, fn')), "  const s = vi.spyOn(Dep, 'fn').mockReturnValue(1)")
  // A project module: its other exports are those of the new instance.
  assert.contains(
    convert(source('other').map(line => line.replace("'dep'", "'../src/dep'"))),
    "  const s = vi.spyOn(Dep, 'fn').mockReturnValue(1)",
  )
})

test('not.toHaveLength, and the TODO texts for the context of a test', () => {
  assert.deepEqual(
    convert([
      "import { expect, test } from 'vitest'",
      "import type { TestContext } from 'vitest'",
      'const list = [1]',
      "test('len', () => {",
      '  expect(list).not.toHaveLength(0)',
      '  expect(f()).not.toHaveLength(2)',
      '  expect(a || b).not.toHaveLength(2)',
      '  expect(new Set([1])).not.toHaveLength(0)',
      '})',
      'export function wrap(name: string, cb: (p: { ctx: TestContext }) => void) {',
      '  test(`w ${name}`, ctx => cb({ ctx }))',
      '}',
    ]),
    [
      "import { assert, test } from 'ubqtest'",
      "import { expect } from 'vitest'",
      '// TODO(ubq): ubq has no types of jest or vitest. The parameter of a test',
      "// function has the type TestContext of 'ubqtest': { signal, skip(reason)",
      '// }. It has no other key of the context of the old tool.',
      "import type { TestContext } from 'vitest'",
      'const list = [1]',
      "test('len', () => {",
      '  assert.notEqual(list.length ?? 0, 0)',
      '  assert.notEqual(f().length ?? 2, 2)',
      '  assert.notEqual((a || b).length ?? 2, 2)',
      '  // TODO(ubq): ubq has no not.toHaveLength. Write an assertion with',
      '  // assert, assert.equal, assert.deepEqual, or assert.match.',
      '  expect(new Set([1])).not.toHaveLength(0)',
      '})',
      'export function wrap(name: string, cb: (p: { ctx: TestContext }) => void) {',
      '  // TODO(ubq): The parameter of a test function of ubq is its context: {',
      '  // signal, skip(reason) }. It has no other key of the context of vitest.',
      '  // Use the functions of ubqtest in place of the other keys. If the code',
      '  // reads only signal and skip, delete this comment.',
      '  test(`w ${name}`, ctx => cb({ ctx }))',
      '}',
    ],
  )
})

test('a type of the module under test above a vi.mock call does not stop the change', () => {
  const source = (use: string): string[] => [
    "import { expect, it, vi } from 'vitest'",
    "import { run, type Options } from '../src/a'",
    `const release = ${use}`,
    "vi.mock('../src/b', () => ({ b: () => release }))",
    "it('x', () => {",
    '  expect(run()).toBe(2)',
    '})',
  ]
  assert.deepEqual(convert(source('vi.fn<(options: Options) => string>(() => text as Options)')), [
    "import { assert, mockImport, spy, test } from 'ubqtest'",
    "import type { Options } from '../src/a'",
    'const release = spy<(options: Options) => string>(() => text as Options)',
    'const bMock = { b: () => release }',
    '',
    "const { run } = await mockImport(() => import('../src/a'), [[() => import('../src/b'), bMock]])",
    "test('x', () => {",
    '  assert.equal(run(), 2)',
    '})',
  ])
  // A value of the module under test: the line of mockImport is below.
  assert.contains(convert(source('run() as Options')), "vi.mock('../src/b', () => ({ b: () => release }))")
})

test('not.toThrowError() is not.toThrow()', () => {
  assert.deepEqual(
    code(
      convert([
        "import { expect, it } from 'vitest'",
        "it('a', () => {",
        '  expect(fn).not.toThrowError()',
        '  expect(() => fn(1)).not.toThrowError()',
        '  expect(1).toBe(1)',
        '})',
      ]),
    ),
    ["import { assert, test } from 'ubqtest'", "test('a', () => {", '  fn()', '  fn(1)', '  assert.equal(1, 1)', '})'],
  )
})

test('a file of @effect/vitest does not change', () => {
  assert.equal(
    convert([
      "import { describe, expect, it } from '@effect/vitest'",
      "describe('a', () => {",
      "  it.effect('x', () => run())",
      "  it('y', () => {",
      '    expect(1).toBe(1)',
      '  })',
      '})',
    ]),
    undefined,
  )
})

test('a type import of library types of @playwright/test comes from playwright-core', () => {
  assert.deepEqual(
    convert(
      [
        "import type { Locator, Page } from '@playwright/test'",
        'export const title = (page: Page, at: Locator): Promise<string> => page.title()',
      ],
      'helper.ts',
    ),
    [
      "import type { Locator, Page } from 'playwright-core'",
      'export const title = (page: Page, at: Locator): Promise<string> => page.title()',
    ],
  )
  // `TestInfo` is a type of the test tool: it stays, with a TODO.
  const TODO = [
    '// TODO(ubq): ubq has no types of Playwright Test. TestInfo has no equal:',
    '// ubq has no test object. A type of the Playwright library, such as Page,',
    "// Locator, or BrowserContext, comes from 'playwright-core'.",
  ]
  const kept = convert(
    [
      "import type { Page, TestInfo, Locator as L } from '@playwright/test'",
      'export const name = (page: Page, at: L, info: TestInfo) => info.title',
    ],
    'helper.ts',
  )
  assert.deepEqual(kept, [
    ...TODO,
    "import type { TestInfo } from '@playwright/test'",
    "import type { Page, Locator as L } from 'playwright-core'",
    'export const name = (page: Page, at: L, info: TestInfo) => info.title',
  ])
  const only = convert(
    ["import type { TestInfo } from '@playwright/test'", 'export const name = (info: TestInfo) => info.title'],
    'helper.ts',
  )
  assert.deepEqual(only, [
    ...TODO,
    "import type { TestInfo } from '@playwright/test'",
    'export const name = (info: TestInfo) => info.title',
  ])
  // The same for a type in an import of values. Each statement that
  // uses the type has a TODO too.
  const mixed = convert(
    [
      "import { test, type Page, type TestInfo, type Fixtures } from '@playwright/test'",
      'const name = (page: Page, info: TestInfo) => info.title',
      "test('a', () => {})",
    ],
    'a.spec.ts',
  )
  assert.deepEqual(mixed, [
    ...TODO,
    "import { test } from 'ubqtest'",
    "import type { Page } from 'playwright-core'",
    "import { type TestInfo } from '@playwright/test'",
    '// TODO(ubq): This statement uses TestInfo of playwright, and the command',
    '// has no rule for this form. Write it with the functions of ubqtest: ubq',
    '// guide convert has the forms.',
    'const name = (page: Page, info: TestInfo) => info.title',
    "test('a', () => {})",
  ])
})
