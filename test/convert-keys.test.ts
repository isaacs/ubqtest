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
    `import { any, assert, test } from 'ubqtest'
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
test('one', () => assert.deepEqual({ a: undefined }, {})); test('two', () => assert.deepEqual({ b: undefined }, {}))
`,
  )
  assert.equal(p.ubq('keys.test.ts').last, 'fail: 11 failed, 0 passed')
  assert.deepEqual(p.ubq('convert', '--undefined-keys', '1').out.split('\n'), [
    'added 12 keys to keys.test.ts',
    'not added: 3 keys. At each place, the expected value is not an object literal in the call of assert.deepEqual or assert.matchOnly, or the file changed after run 1: keys.test.ts:12 .a, keys.test.ts:13 [1].a, keys.test.ts:19 .a',
    'note: this command did not format the code: prettier is not installed. To format the changed files: npx prettier --write keys.test.ts',
    'convert: 12 keys with the value undefined added in 1 file. A failure names the keys of the first failed assertion of its test. Run ubq --failed, and this command again, until no failure has the hint.',
    '',
  ])
  assert.deepEqual(readFileSync(file, 'utf8').split('\n').slice(3, 18), [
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
    '  assert.deepEqual({ b: undefined }, {})',
  ])
  // A second time for the same run: each key is there.
  assert.contains(p.ubq('convert', '--undefined-keys', '1').out, 'convert: no failure of run 1 names a key')
  // The second assertion of a test fails in the next run.
  assert.equal(p.ubq('--failed').last, 'fail: 5 failed, 6 passed')
  assert.contains(p.ubq('convert', '--undefined-keys').out, 'added 1 key to keys.test.ts\n')
  assert.equal(p.ubq('--failed').last, 'fail: 4 failed, 1 passed, 6 not selected')
  // The file changed after the run: no place has its call.
  writeFileSync(file, '')
  assert.contains(p.ubq('convert', '--undefined-keys', '1').out, 'not added: 15 keys.')
  // A run with no key to add, and a run that the store does not have.
  assert.deepEqual(
    [p.ubq('convert', '--undefined-keys', '3').out.split('\n').at(-2), p.ubq('convert', '--undefined-keys', '9').err],
    ['convert: no failure of run 3 names a key that this command can add', 'ubq: run 9 is not in the store\n'],
  )
})
