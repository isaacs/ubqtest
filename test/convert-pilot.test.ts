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
