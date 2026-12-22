// `ubq convert --undefined-keys`.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, test } from 'ubqtest'
import { project } from './setup.ts'

test('convert --undefined-keys adds the keys that the failures of a run name', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true, force: true }))
  assert.deepEqual(
    [p.ubq('convert', '--undefined-keys').err, p.ubq('convert', '--undefined-keys', 'x').err],
    [
      'ubq: no run. Run: ubq\n',
      'ubq: ubq convert --undefined-keys takes a run number, or no argument for the last run\n',
    ],
  )
  const file = join(p.dir, 'keys.test.ts')
  writeFileSync(join(p.dir, 'package.json'), '{ "type": "module", "devDependencies": { "prettier": "3" } }')
  writeFileSync(
    file,
    `import { any, assert, isDeepEqual, isMatch, isMatchOnly, spy, test } from 'ubqtest'
const v: Record<string, unknown> = { id: 1, a: undefined, 'b c': undefined, in: { d: undefined, list: [{ e: undefined }] } }
const expected = { id: 1 }
test('many lines', () => {
  assert.deepEqual(v, {
    id: 1,
    in: { list: [{}] },
  })
})
test('one line', () => assert.matchOnly([v], [any.objectWith({ in: { list: [{}] } as object })]))
test('a name', () => assert.deepEqual({ ...v, in: 1 }, { ...expected, in: 1 }))
test('no literal', () => assert.deepEqual({ id: 1, a: undefined }, expected))
test('after a spread', () => assert.deepEqual([1, { a: undefined }], [...[1], {}]))
test('two assertions', () => {
  assert.deepEqual({ a: undefined }, {})
  assert.deepEqual({ b: undefined }, {})
})
test('other', () => assert.equal(1, 2))
test('a call', () => assert.deepEqual({ a: undefined }, globalThis.Object.freeze({})))
test('a key in quotes', () => assert.deepEqual({ 'x y': { a: undefined } }, { 'x y': {} }))
const s = spy()
s({ id: 1, links: undefined }, 'e')
test('a spy call', () => assert(s.calls.some(call => isDeepEqual(call.args, [{ id: 1 }, 'e']))))
test('two comparisons', () => assert(isDeepEqual({ a: undefined }, {}) && isMatchOnly({ a: undefined }, {})))
test('a partial pattern', () => assert(isMatch({ a: undefined }, { b: 1 })))
test('one', () => assert.deepEqual({ a: undefined }, {})); test('two', () => assert.deepEqual({ b: undefined }, {}))
test('wasCalledWith', () => assert.wasCalledWith(s, [{ id: 1 }, 'e']))
test('any.deepEqual', () => assert.wasCalledWith(s, [any.deepEqual({ id: 1 }), 'e']))
`,
  )
  assert.equal(p.ubq('keys.test.ts').last, 'fail: 16 failed, 0 passed')
  // The command runs the failed tests again, for the second
  // assertion of a test.
  assert.deepEqual(p.ubq('convert', '--undefined-keys').out.split('\n'), [
    'added 16 keys to keys.test.ts',
    'not added: 4 keys. At each place, the expected value is not an object literal in the call of assert.deepEqual, assert.matchOnly, assert.wasCalledWith, isDeepEqual, or isMatchOnly, or the file changed after run 3: keys.test.ts:14 .a, keys.test.ts:15 [1].a, keys.test.ts:21 .a, keys.test.ts:26 .a',
    'note: this command did not format the code: prettier is not installed. To format the changed files: npx prettier --write keys.test.ts',
    'convert: 16 keys with the value undefined added in 1 file, with 2 runs of the failed tests. In run 3, 6 tests failed for an other cause: ubq failures 3',
    '',
  ])
  assert.deepEqual(readFileSync(file, 'utf8').split('\n').slice(3, 19), [
    "test('many lines', () => {",
    '  assert.deepEqual(v, {',
    '    id: 1,',
    '    in: { list: [{ e: undefined }], d: undefined },',
    '    a: undefined,',
    '    "b c": undefined,',
    '  })',
    '})',
    "test('one line', () => assert.matchOnly([v], [any.objectWith({ in: { list: [{ e: undefined }], d: undefined } as object })]))",
    'test(\'a name\', () => assert.deepEqual({ ...v, in: 1 }, { ...expected, in: 1, a: undefined, "b c": undefined }))',
    "test('no literal', () => assert.deepEqual({ id: 1, a: undefined }, expected))",
    "test('after a spread', () => assert.deepEqual([1, { a: undefined }], [...[1], {}]))",
    "test('two assertions', () => {",
    '  assert.deepEqual({ a: undefined }, { a: undefined })',
    '  assert.deepEqual({ b: undefined }, { b: undefined })',
    '})',
  ])
  assert.contains(
    readFileSync(file, 'utf8'),
    "assert(s.calls.some(call => isDeepEqual(call.args, [{ id: 1, links: undefined }, 'e']))))\n",
  )
  assert.contains(readFileSync(file, 'utf8'), "assert.wasCalledWith(s, [{ id: 1, links: undefined }, 'e']))\n")
  assert.contains(
    readFileSync(file, 'utf8'),
    "assert.wasCalledWith(s, [any.deepEqual({ id: 1, links: undefined }), 'e']))\n",
  )
  // A second time: each key is there.
  assert.contains(p.ubq('convert', '--undefined-keys', '1').out, 'convert: no failure of run 1 names a key')
  // The file changed after the run: no place has its call.
  writeFileSync(file, "import { assert, test } from 'ubqtest'\ntest('t', () => assert(true))\n")
  assert.contains(p.ubq('convert', '--undefined-keys', '1').out, 'not added: 19 keys.')
  // Each failed test passes with its keys: a different last line.
  writeFileSync(
    join(p.dir, 'pass.test.ts'),
    "import { assert, test } from 'ubqtest'\ntest('t', () => assert.deepEqual({ a: undefined }, {}))\n",
  )
  p.ubq('pass.test.ts')
  assert.equal(
    p.ubq('convert', '--undefined-keys').out.split('\n').at(-2),
    'convert: 1 key with the value undefined added in 1 file, with 1 run of the failed tests. Each of them passes in run 5.',
  )
  // A run that the store does not have.
  assert.equal(p.ubq('convert', '--undefined-keys', '9').err, 'ubq: run 9 is not in the store\n')
})
