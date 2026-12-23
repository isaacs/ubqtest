// `ubq convert`: the reset and the restore of a spy.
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
