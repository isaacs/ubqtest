// assert.wasCalledTimes and assert.wasCalledWith: a failure shows the
// calls of the spy, or a hint for a spy with no calls.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, test } from 'ubqtest'
import { project, remove } from './setup.ts'

test('wasCalledTimes and wasCalledWith', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  writeFileSync(
    join(p.dir, 's.test.ts'),
    `import { any, assert, spy, test } from 'ubqtest'
test('pass', () => {
  const s = spy((name: string, user: { id: number; at?: number }) => name)
  assert.wasCalledTimes(s, 0)
  s('ann', { id: 1 })
  s('bob', { id: 2, at: 5 })
  assert.wasCalledTimes(s, 2)
  assert.wasCalledWith(s, ['bob', { id: any.number, at: 5 }])
})
test('times', () => {
  const s = spy()
  s('a', 1)
  s({ b: 2 })
  assert.wasCalledTimes(s, 1)
})
test('times, one line for each call', () => {
  const s = spy()
  s()
  s(new Error('boom'), { a: { b: { c: [1, 2, 3], d: 'x'.repeat(60) } }, e: 1 })
  s('y'.repeat(300))
  assert.wasCalledTimes(s, 1)
})
test('many', () => {
  const s = spy()
  for (let i = 0; i < 10; i++) s(i)
  assert.wasCalledTimes(s, 0)
})
test('times, no calls', () => assert.wasCalledTimes(spy(), 1))
test('with', () => {
  const s = spy()
  s('ann', { id: 1 })
  s('bob', { id: 3, at: 4 })
  assert.wasCalledWith(s, ['bob', { id: 3 }])
})
test('with, undefined key', () => {
  const s = spy()
  s({ id: 1, at: undefined })
  assert.wasCalledWith(s, [{ id: 1 }])
})
test('with a function as a value', () => {
  const handler = spy()
  const on = spy()
  on('click', handler)
  assert.wasCalledWith(on, ['click', any.deepEqual(handler)])
  assert.wasCalledTimes(handler, 0)
  // The function itself, as a test outside a pattern.
  assert.deepEqual([any.deepEqual([handler])([handler]), any.deepEqual(/a/)(/b/)], [true, false])
  on('key', { re: /a/, id: 1 })
  assert.wasCalledWith(on, ['key', any.deepEqual({ re: /b/, id: 1 })])
})
test('with, no calls', () => assert.wasCalledWith(spy(), ['x']))
test('not a spy', () => assert.wasCalledWith((() => {}) as never, []))
`,
  )
  const blocks = p
    .ubq('s.test.ts')
    .out.split('\n\n')
    .map(block => block.split('\n').filter(line => !/^ {2}(at|>|rerun:) /.test(line)))
  const hint =
    '  hint: if the code under test imports the function from a module, check that it uses the same instance of the module as the test. With mockImport, give the spy in the mock of the module.'
  assert.deepEqual(blocks.slice(0, -1), [
    [
      'FAIL s.test.ts > times',
      '  expected 1 call of the spy, it has 2 calls. The calls:',
      "    1: [ 'a', 1 ]",
      '    2: [ { b: 2 } ]',
    ],
    [
      'FAIL s.test.ts > times, one line for each call',
      '  expected 1 call of the spy, it has 3 calls. The calls:',
      '    1: []',
      `    2: [ Error: boom, { a: { b: { c: [ 1, 2, 3 ], d: '${'x'.repeat(60)}' } }, e: 1 } ]`,
      `    3: [ '${'y'.repeat(199)}… ]`,
    ],
    [
      'FAIL s.test.ts > many',
      '  expected 0 calls of the spy, it has 10 calls. The calls:',
      ...[0, 1, 2, 3, 4, 5, 6, 7].map(i => `    ${i + 1}: [ ${i} ]`),
      '    and 2 more',
    ],
    ['FAIL s.test.ts > times, no calls', '  expected 1 call of the spy, it has 0 calls', hint],
    [
      'FAIL s.test.ts > with',
      '  expected a call of the spy with the arguments. It has 2 calls, and the differences are from the nearest one',
      '  calls[1].args[1].at',
      '    actual:   4',
      '    expected: (missing)',
    ],
    [
      'FAIL s.test.ts > with, undefined key',
      '  expected a call of the spy with the arguments. It has 1 call, and the differences are from the nearest one',
      '  hint: each difference is a key with the value undefined that the expected value does not have. toEqual of vitest and jest passes for such a key, and ubq does not. Remove the key from the value, or add it to the expected value with the value undefined. To add each key to an expected value that is an object literal: ubq convert --undefined-keys. The keys: [0].at',
      '  calls[0].args[0].at',
      '    actual:   undefined',
      '    expected: (missing)',
    ],
    [
      'FAIL s.test.ts > with a function as a value',
      '  expected a call of the spy with the arguments. It has 2 calls, and the differences are from the nearest one',
      '  calls[1].args[1].re',
      '    actual:   /a/',
      '    expected: /b/',
    ],
    ['FAIL s.test.ts > with, no calls', '  expected a call of the spy with the arguments, it has 0 calls', hint],
    [
      'FAIL s.test.ts > not a spy',
      '  TypeError: assert.wasCalledWith needs a spy as its first argument, got [Function (anonymous)]',
    ],
  ])
})
