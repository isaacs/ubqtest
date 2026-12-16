// `ubq convert`: inline snapshots of vitest, jest, and bun.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, describe, test } from 'ubqtest'
import { inlineText } from '../src/convert-snapshots.ts'
import { snapshotEntries } from '../src/snapshot.ts'
import { project } from './setup.ts'

describe('the text of an inline snapshot', () => {
  for (const [name, snapshot, text] of [
    ['a string in quotes', '"a "b" c"', 'a "b" c'],
    ['a number', '1', '1'],
    ['lines with the indent of the code', '\n    "a\n      b\n\n    c"\n  ', 'a\n  b\n\nc'],
    ['lines with no indent', '\n"a\n  b"\n', 'a\n  b'],
    ['a line with a smaller indent: the indent stays', '\n    "a\n  b"\n', undefined],
    ['a string that ends with a line end', '\n  "a\n  "\n', 'a\n'],
    ['a backslash that is not an escape', String.raw`"a\d"`, String.raw`a\d`],
    ['a backslash that can be an escape', String.raw`"a\"b"`, undefined],
    ['an object', '\n  {\n    "a": 1,\n  }\n', undefined],
  ] as const)
    test(name, () => {
      assert.equal(inlineText(snapshot), text)
    })
})

const SOURCE = `import { describe, expect, it } from 'vitest'
const code = (n: number) => \`if (x) {\\n  f("\${n}")\\n}\\n\`
describe('code', () => {
  it('two calls', async () => {
    expect(code(1)).toMatchInlineSnapshot(\`
      "if (x) {
        f("1")
      }
      "
    \`)
    await expect(Promise.resolve('b')).resolves.toMatchInlineSnapshot(\`"b"\`)
  })
  it(\`an object, then text\`, () => {
    expect({ a: 1 }).toMatchInlineSnapshot(\`
      {
        "a": 1,
      }
    \`)
    expect('after').toMatchInlineSnapshot(
      \`"after"\`,
    )
  })
})
it('a loop', () => {
  expect('first').toMatchInlineSnapshot('"first"')
  for (const x of ['a', 'a']) expect(x).toMatchInlineSnapshot('"a"')
  expect('last').toMatchInlineSnapshot('"last"')
})
for (const n of [1, 2])
  it(\`n \${n}\`, () => {
    expect('x').toMatchInlineSnapshot('"x"')
  })
it('no text', () => {
  expect('x').toMatchInlineSnapshot()
})
`

test('the old text goes to the snapshot file, and a run compares with it', () => {
  const p = project()
  const file = join(p.dir, 'old.test.ts')
  const snap = join(p.dir, 'ubq-snapshots/old.test.ts.snap')
  writeFileSync(file, SOURCE)
  const dry = p.ubq('convert', '--dry', 'old.test.ts').out
  assert.contains(dry, 'to write the text of 4 inline snapshots to ubq-snapshots/.')
  assert(!existsSync(snap))

  const { out } = p.ubq('convert', 'old.test.ts')
  assert.contains(out, 'wrote the text of 4 inline snapshots to ubq-snapshots/.')
  assert.contains(out, 'note: 5 inline snapshots became assert.snapshot with no saved text, in old.test.ts.')
  assert.deepEqual(
    [...snapshotEntries(readFileSync(snap, 'utf8'))],
    [
      ['a loop 1', 'first'],
      ['code > an object, then text 2', 'after'],
      ['code > two calls 1', 'if (x) {\n  f("1")\n}\n'],
      ['code > two calls 2', 'b'],
    ],
  )
  const code = readFileSync(file, 'utf8')
  assert.contains(code, "assert.snapshot(await Promise.resolve('b'))")
  assert(!code.includes('InlineSnapshot'))

  // The text of the old tool is the text that the run compares with.
  assert.equal(p.ubq('old.test.ts > code > two calls').code, 0)
  writeFileSync(file, code.replace("resolve('b')", "resolve('c')"))
  assert.equal(p.ubq('old.test.ts > code > two calls').code, 1)
  // A snapshot with no saved text fails until --update writes it.
  assert.contains(p.ubq('old.test.ts > no text').out, 'no snapshot for this assertion (no text 1)')
})

test('entries that the snapshot file has stay, and assert.snapshot calls of before leave no certain number', () => {
  const p = project()
  const snap = join(p.dir, 'ubq-snapshots/a.test.ts.snap')
  const file = join(p.dir, 'a.test.ts')
  writeFileSync(
    file,
    "import { expect, it } from 'vitest'\nit('a', () => { expect('x').toMatchInlineSnapshot('\"x\"') })\n",
  )
  p.ubq('convert', 'a.test.ts')
  writeFileSync(
    file,
    "import { expect, it } from 'vitest'\nit('b', () => { expect('y').toMatchInlineSnapshot('\"y\"') })\n",
  )
  p.ubq('convert', 'a.test.ts')
  const entries = [
    ['a 1', 'x'],
    ['b 1', 'y'],
  ] as [string, string][]
  assert.deepEqual([...snapshotEntries(readFileSync(snap, 'utf8'))], entries)

  writeFileSync(
    file,
    "import { assert } from 'ubqtest'\nimport { expect, it } from 'vitest'\nit('c', () => {\n  assert.snapshot(1)\n  expect('z').toMatchInlineSnapshot('\"z\"')\n})\n",
  )
  assert.contains(
    p.ubq('convert', 'a.test.ts').out,
    'note: 1 inline snapshot became assert.snapshot with no saved text',
  )
  assert.deepEqual([...snapshotEntries(readFileSync(snap, 'utf8'))], entries)
})

test('property matchers get a TODO', () => {
  const p = project()
  const file = join(p.dir, 'a.test.ts')
  writeFileSync(
    file,
    "import { expect, it } from 'vitest'\nit('a', () => {\n  expect(x).toMatchInlineSnapshot({ id: 1 }, '1')\n})\n",
  )
  assert.contains(p.ubq('convert', 'a.test.ts').out, 'assert.snapshot takes no property matchers.')
  assert.contains(readFileSync(file, 'utf8'), 'expect(x).toMatchInlineSnapshot({ id: 1 }')
})

test('the report names five files with no saved text, and counts the others', () => {
  const p = project()
  for (const n of [1, 2, 3, 4, 5, 6])
    writeFileSync(
      join(p.dir, `t${n}.test.ts`),
      "import { expect, it } from 'vitest'\nit('a', () => { expect([1]).toMatchInlineSnapshot('[1]') })\n",
    )
  const files = [1, 2, 3, 4, 5, 6].map(n => `t${n}.test.ts`)
  assert.contains(
    p.ubq('convert', '--dry', ...files).out,
    'note: 6 inline snapshots became assert.snapshot with no saved text, in t1.test.ts, t2.test.ts, t3.test.ts, t4.test.ts, t5.test.ts, and 1 more.',
  )
})
