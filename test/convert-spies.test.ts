// `ubq convert`: the reset, the restore, and the name of a spy, and
// a mock with no factory.
import { createRequire } from 'node:module'
import { assert, test } from 'ubqtest'
import { convertSource, todoComment } from '../src/convert.ts'
import { fullTodos } from './todos.ts'

// The load hook of the counters loads the parser with `require`,
// while this file loads. A static import of the same module from
// this file is an error in Node (a cycle of `require` and `import`).
// Deno cannot load this module with `require`.
const { parse, children }: typeof import('../src/instrument.ts') = process.versions.deno
  ? await import('../src/instrument.ts')
  : createRequire(import.meta.url)('../src/instrument.ts')

/** The lines of a TODO comment. */
const todo = (text: string, indent = ''): string[] => todoComment(indent, text).trimEnd().split('\n')

const convert = (source: string, file = 'a.ts') => {
  const r = fullTodos(convertSource(source, file, parse, children))
  return r && { ...r, code: r.code.trimEnd().split('\n') }
}

const RESET =
  'To reset a spy, write 3 statements: s.calls.length = 0, s.impl = first, and s.next.length = 0. For "first", vitest 3 uses the function that the spy got when the code made it, vi.fn(first), and undefined for vi.fn(). jest always uses undefined. The convert command writes the statements for a spy that a const in a block around the call makes. For a spy that a test makes, delete this call: the spy is new in each test.'
const RESET_ALL =
  'spy.clear() forgets the calls of each spy of the file. It does not change impl or next. vitest 3 also gives each spy the function that it got when the code made it, vi.fn(first), or undefined for vi.fn(). jest always gives undefined. The convert command writes s.impl = first for each spy that a const in a block around the call makes. For each other spy that a test changes, write s.impl = first, and s.next.length = 0 if a test adds to next.'

test('vitest: mockReset gives a spy its first implementation', () => {
  const r = convert(`import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
const base = () => 1
const s = vi.fn(base)
const long = vi.fn((x: number) => {
  return x + 1
})
const chain = vi.fn(base).mockReturnValueOnce(2)
const cast = vi.fn() as Mock
const tool = vi.fn(() => vi.fn())
let later = vi.fn(base)
let bare = vi.fn()
describe('g', () => {
  beforeEach(() => {
    s.mockReset()
    long.mockReset()
    chain.mockReset()
    cast.mockReset()
    tool.mockReset()
    later.mockReset()
    bare.mockReset()
  })
  it('a', () => {
    const base = 2
    s.mockReset()
    expect(s).not.toHaveBeenCalled()
  })
  it('b', (base) => {
    s.mockReset()
    function long() {}
    chain.mockReset()
    expect(s).not.toHaveBeenCalled()
  })
})
`)
  const from = r!.code.indexOf('  beforeEach(() => {')
  assert.deepEqual(r?.code.slice(from, from + 35), [
    '  beforeEach(() => {',
    '    s.calls.length = 0',
    '    s.impl = base',
    '    s.next.length = 0',
    '    long.calls.length = 0',
    '    long.impl = (x: number) => {',
    '      return x + 1',
    '    }',
    '    long.next.length = 0',
    '    chain.calls.length = 0',
    '    chain.impl = base',
    '    chain.next.length = 0',
    '    cast.calls.length = 0',
    '    cast.impl = undefined',
    '    cast.next.length = 0',
    // An implementation with a name of vitest, and a `let`.
    ...todo(RESET, '    '),
    '    tool.mockReset()',
    ...todo(RESET, '    '),
    '    later.mockReset()',
    // The only declaration of the name has no implementation.
    '    bare.calls.length = 0',
    '    bare.impl = undefined',
    '    bare.next.length = 0',
    '  })',
  ])
  // A test or a parameter declares a name of the implementation.
  assert.equal(r?.code.filter(line => /^ {4}(s|chain)\.mockReset\(\)$/.test(line)).length, 3)
})

test('jest: mockReset and resetAllMocks give a spy no implementation', () => {
  const r = convert(`const s = jest.fn(() => 1)
const chain = jest.fn().mockReturnValue(2)
beforeEach(() => {
  s.mockReset()
  chain.mockReset()
  jest.resetAllMocks()
})
it('a', () => {
  expect(s).not.toHaveBeenCalled()
})
`)
  const from = r!.code.indexOf('beforeEach(() => {')
  assert.deepEqual(r?.code.slice(from, from + 9), [
    'beforeEach(() => {',
    '  s.calls.length = 0',
    '  s.impl = undefined',
    '  chain.calls.length = 0',
    '  chain.impl = undefined',
    '  spy.clear()',
    '  s.impl = undefined',
    '  chain.impl = undefined',
    '})',
  ])
  assert.deepEqual(r?.todos, [])
})

test('vitest: resetAllMocks resets each spy that the call can see', () => {
  const r = convert(`import { beforeEach, describe, expect, it, vi } from 'vitest'
const s = vi.fn(() => 1)
beforeEach(() => vi.resetAllMocks())
describe('g', () => {
  const inner = vi.fn()
  beforeEach(() => {
    vi.resetAllMocks()
  })
  it('a', () => {
    s.mockReturnValueOnce(1)
    expect(s).not.toHaveBeenCalled()
  })
})
const after = vi.fn()
vi.resetAllMocks()
`)
  assert.deepEqual(r?.code.slice(1), [
    'const s = spy(() => 1)',
    // A spy of an inner block is not in scope here.
    ...todo(RESET_ALL),
    'beforeEach(() => {',
    '  spy.clear()',
    '  s.impl = () => 1',
    '  s.next.length = 0',
    '  after.impl = undefined',
    '  after.next.length = 0',
    '})',
    "describe('g', () => {",
    '  const inner = spy()',
    '  beforeEach(() => {',
    '    spy.clear()',
    '    s.impl = () => 1',
    '    s.next.length = 0',
    '    after.impl = undefined',
    '    after.next.length = 0',
    '    inner.impl = undefined',
    '    inner.next.length = 0',
    '  })',
    "  test('a', () => {",
    '    s.next.push(() => 1)',
    '    assert.wasCalledTimes(s, 0)',
    '  })',
    '})',
    'const after = spy()',
    ...todo(RESET_ALL),
    'spy.clear()',
    's.impl = () => 1',
    's.next.length = 0',
    'after.impl = undefined',
    'after.next.length = 0',
  ])
})

test('vitest: resetAllMocks with a spy that the call cannot see keeps a TODO', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
const o = { f() {} }
it('a', () => {
  vi.resetAllMocks()
  const own = vi.fn()
  const same = vi.resetAllMocks()
  expect(own).not.toHaveBeenCalled()
})
it('b', () => {
  vi.spyOn(o, 'f')
  vi.resetAllMocks()
  expect(o.f).not.toHaveBeenCalled()
})
`)
  assert.deepEqual(r?.code.slice(3), [
    "test('a', () => {",
    ...todo(RESET_ALL, '  '),
    '  spy.clear()',
    '  const own = spy()',
    ...todo(RESET_ALL, '  '),
    '  const same = vi.resetAllMocks()',
    '  assert.wasCalledTimes(own, 0)',
    '})',
    "test('b', () => {",
    "  spyOn(o, 'f')",
    ...todo(RESET_ALL, '  '),
    '  spy.clear()',
    '  assert.wasCalledTimes(o.f, 0)',
    '})',
  ])
  assert.equal(r?.todos.length, 3)
})

const RESTORED =
  'The convert command removed a call here that put spies back. A spyOn spy goes back when its test ends, and a second spyOn on a key replaces the first. If the code after this place needs the real method, call s.restore() here for each spyOn spy: const s = spyOn(object, key). A spy of spy() has no restore.'

test('vitest: mockRestore before the end of a test is restore() of a spyOn spy', () => {
  const r = convert(`import { afterEach, expect, it, vi } from 'vitest'
import * as dep from './dep'
const o = { f: () => 1, g: () => 2 }
const top = vi.spyOn(o, 'g')
afterEach(() => {
  o.f()
  top.mockRestore()
})
it('a', () => {
  const s = vi.spyOn(o, 'f').mockReturnValue(3)
  const made = vi.fn()
  made()
  const real = vi.spyOn(dep, 'load')
  let changed = vi.spyOn(o, 'f')
  expect(o.f()).toBe(3)
  s.mockRestore()
  made.mockRestore()
  real.mockRestore()
  changed.mockRestore()
  expect(o.f()).toBe(1)
  onDone(() => top.mockRestore())
  vi.restoreAllMocks()
  expect(o.g()).toBe(2)
  s.mockRestore()
})
`)
  const code = r!.code.filter(line => !/^\s*\/\//.test(line))
  assert.deepEqual(code.slice(5), [
    // The end of the test puts the method back after a hook.
    'afterEach(() => {',
    '  o.f()',
    '})',
    "test('a', () => {",
    "  const s = spyOn(o, 'f', () => 3)",
    '  const made = spy()',
    '  made()',
    "  vi.spyOn(dep, 'load')",
    "  spyOn(o, 'f')",
    '  assert.equal(o.f(), 3)',
    '  s.restore()',
    // No call stays for a spy() spy, a spy of vitest, and a `let`.
    '  assert.equal(o.f(), 1)',
    '  onDone(() => top.restore())',
    '  assert.equal(o.g(), 2)',
    '})',
  ])
  assert.deepEqual(
    r?.todos.map(t => t.text).filter(text => text === RESTORED),
    [RESTORED, RESTORED, RESTORED, RESTORED],
  )
})

test('vitest: a spy in an object with a cast gets its own name', () => {
  const source = `import { expect, it, vi } from 'vitest'
import type { Span } from './span'
const top = { end: vi.fn(), name: 'x' } as unknown as Span
it('a', () => {
  const span = {
    end: vi.fn(),
    setAttribute: vi.fn((k: string) => {
      return k
    }),
    other: vi.fn().mockReturnValue(1),
    unused: vi.fn(),
    'quoted': vi.fn(),
    nested: { end: vi.fn() },
  } as unknown as Span
  const typed: Span = { end: vi.fn() }
  const open = { end: vi.fn() }
  run(span, typed, open)
  expect(span.end).toHaveBeenCalled()
  expect(span.setAttribute).toHaveBeenCalledWith('a')
  expect(span.other.mock.calls[0]).toEqual([1])
  expect(vi.mocked(typed.end)).toHaveBeenCalledTimes(1)
  expect(open.end).toHaveBeenCalledTimes(1)
  expect(top.end).toHaveBeenCalledTimes(1)
  span.end()
  restore()
})
it('b', () => {
  const span = { end: vi.fn(), delete: vi.fn() } as Span
  const end = 1
  span.end.mockClear()
  expect(span.end).not.toHaveBeenCalled()
  expect(span.delete).not.toHaveBeenCalled()
})
`
  // The statement `restore()` goes: see restorePlan.
  const r = convertSource(source, 'a.ts', parse, children, [], new Set([source.indexOf('  restore()') + 2]))
  assert.deepEqual(r?.code.trimEnd().split('\n').slice(2), [
    // A test of the file has the variable `end`.
    'const topEnd = spy()',
    "const top = { end: topEnd, name: 'x' } as unknown as Span",
    "test('a', () => {",
    '  const end = spy()',
    '  const setAttribute = spy((k: string) => {',
    '    return k',
    '  })',
    '  const other = spy((..._args: any[]) => 1)',
    '  const span = {',
    '    end,',
    '    setAttribute,',
    '    other,',
    // A spy with no check, a key that is no name, and a key of an
    // inner object stay.
    '    unused: spy(),',
    "    'quoted': spy(),",
    '    nested: { end: spy() },',
    '  } as unknown as Span',
    '  const typedEnd = spy()',
    '  const typed: Span = { end: typedEnd }',
    // With no cast and no type, the key has the type of the spy.
    '  const open = { end: spy() }',
    '  run(span, typed, open)',
    '  assert(end.calls.length > 0)',
    "  assert.wasCalledWith(setAttribute, ['a'])",
    '  assert.deepEqual(other.calls[0]!.args, [1])',
    '  assert.wasCalledTimes(typedEnd, 1)',
    '  assert.wasCalledTimes(open.end, 1)',
    '  assert.wasCalledTimes(topEnd, 1)',
    '  span.end()',
    '})',
    "test('b', () => {",
    '  const spanEnd = spy()',
    '  const spanDelete = spy()',
    '  const span = { end: spanEnd, delete: spanDelete } as Span',
    '  const end = 1',
    '  spanEnd.calls.length = 0',
    '  assert.wasCalledTimes(spanEnd, 0)',
    '  assert.wasCalledTimes(spanDelete, 0)',
    '})',
  ])
  assert.equal(r?.todos.length, 0)
})

test('vitest: a spy in an object keeps its place if the case is not clear', () => {
  const source = `import { expect, it, vi } from 'vitest'
import type { Span } from './span'
it('a', () => {
  const set = { end: vi.fn() } as Span
  set.end = vi.fn()
  expect(set.end).toHaveBeenCalled()
  const keyed = { end: vi.fn() } as Span
  keyed[name]()
  expect(keyed.end).toHaveBeenCalled()
  const again = { end: vi.fn() } as Span
  const f = (again: Span) => again
  expect(again.end).toHaveBeenCalled()
  const twice = { end: vi.fn() } as Span
  {
    const twice = 1
  }
  expect(twice.end).toHaveBeenCalled()
  const taken = { end: vi.fn() } as Span
  const end = 1, takenEnd = 2
  expect(taken.end).toHaveBeenCalled()
  let changes = { end: vi.fn() } as Span
  expect(changes.end).toHaveBeenCalled()
  const a = { end: vi.fn() } as Span, b = 1
  expect(a.end).toHaveBeenCalled()
})
`
  const r = convert(source)
  assert.equal(r?.code.filter(line => line.endsWith('{ end: spy() } as Span')).length, 6)
  assert.equal(r?.code.filter(line => line.endsWith('{ end: spy() } as Span, b = 1')).length, 1)
  assert.equal(r?.code.filter(line => /^ {2}assert\(\w+\.end\.calls\.length > 0\)$/.test(line)).length, 7)
})

const MOCK =
  "Use mockImport: const { f } = await mockImport(() => import('<the module under test>'), [[() => import('<the dependency>'), { fn: spy(impl) }]]). The mock gives only the exports to replace: each other export is the real one. For a mock that each test needs, call it one time at the top level of the file, with the mock object in a const: spyOn(mock, 'fn', impl) then changes it for one test. The paths are from this test file. The mock replaces the dependency in each project module of the new instance, not in a package of node_modules: if only a package imports the dependency, see \"A dependency of a dependency\" in ubq guide mock."

test('vitest: the TODO of vi.mock with no factory names the mock object to write', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
import { load } from '../src/load'
vi.mock('node:fs')
vi.mock('../src/dep', { spy: true })
vi.mock('../src/other', make)
vi.doMock('../src/late')
it('a', () => {
  expect(load()).toBe(1)
})
`)
  assert.deepEqual(r?.code.slice(3, -3), [
    ...todo(
      `${MOCK} This call has no factory: the old tool makes each export of the module a spy that returns undefined. ubq has no automock. Write the mock object by hand, with { fn: spy() } for each export that the test reads.`,
    ),
    "vi.mock('node:fs')",
    ...todo(
      `${MOCK} With { spy: true }, the old tool makes each export of the module a spy that calls the real function. ubq has no automock. Write the mock object by hand, with { fn: spy(real.fn) } for each export that the test reads: const real = await import('<the dependency>').`,
    ),
    "vi.mock('../src/dep', { spy: true })",
    ...todo(MOCK),
    "vi.mock('../src/other', make)",
    ...todo(MOCK),
    "vi.doMock('../src/late')",
  ])
})
