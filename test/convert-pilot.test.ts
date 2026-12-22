// Forms that a trial conversion of a large project found: for each,
// the source and the lines of the result of `ubq convert`.
import { createRequire } from 'node:module'
import { assert, test } from 'ubqtest'
import { convertSource } from '../src/convert.ts'
import { fullTodos } from './todos.ts'

// See test/convert.test.ts for the reason of this form.
const { parse, children }: typeof import('../src/instrument.ts') = process.versions.deno
  ? await import('../src/instrument.ts')
  : createRequire(import.meta.url)('../src/instrument.ts')

/** The lines of the converted code. */
const convert = (source: string[], file = 'a.test.ts'): string[] | undefined =>
  fullTodos(convertSource(source.join('\n') + '\n', file, parse, children))
    ?.code.trimEnd()
    .split('\n')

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
