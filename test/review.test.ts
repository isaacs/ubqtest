// `ubq review`: the changes to the tests that a person must look at.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, test } from 'ubqtest'
import { project, remove } from './setup.ts'

const SRC = `export const add = (a: number, b: number): number => a + b
export const sub = (a: number, b: number): number => a - b
`
const TEST = `import { assert, describe, test } from 'ubqtest'
import { add, sub } from '../lib/math.ts'
describe('math', () => {
  test('add', () => {
    assert.equal(add(1, 2), 3)
    assert.equal(add(2, 2), 4)
  })
  test('sub', () => assert.equal(sub(3, 1), 2))
  test('neg', () => assert.equal(sub(1, 3), -2))
  test('old name', () => assert(sub(0, 0) === 0))
  test('snap', () => assert.snapshot({ a: add(1, 1) }))
})
`

/** A project in git with one source file and one test file, and a run with its snapshots. */
const setup = () => {
  const p = project()
  cleanup(() => remove(p.dir))
  mkdirSync(join(p.dir, 'lib'))
  mkdirSync(join(p.dir, 'test'))
  writeFileSync(join(p.dir, 'lib/math.ts'), SRC)
  writeFileSync(join(p.dir, 'test/math.test.ts'), TEST)
  writeFileSync(join(p.dir, '.gitignore'), 'node_modules\n.ubq\n')
  const git = (...args: string[]) => {
    const r = spawnSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
      { cwd: p.dir, encoding: 'utf8' },
    )
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  assert.equal(p.ubq('--update', 'test/math.test.ts').code, 0)
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-q', '-m', 'first')
  const review = (...args: string[]) => {
    const r = p.ubq('review', ...args)
    // The hash of a commit changes with each run.
    return { ...r, out: r.out.replace(/\b[0-9a-f]{7}\b/g, 'HASH') }
  }
  return { ...p, git, review, file: (name: string) => join(p.dir, name) }
}

test('ubq review: removed, skipped, and weaker tests, changed snapshots, and new not measured comments', () => {
  const p = setup()
  let r = p.review()
  assert.equal(r.code, 0)
  assert.equal(r.out, 'review: nothing to do\n')

  // The code changes, and the tests follow it.
  writeFileSync(
    p.file('lib/math.ts'),
    SRC.replace('a + b\n', 'a + b + 1\n') + '// ubq: not measured: hard to test\nexport const x = 1\n',
  )
  writeFileSync(
    p.file('test/math.test.ts'),
    TEST.replace('    assert.equal(add(1, 2), 3)\n    assert.equal(add(2, 2), 4)\n', '    assert.equal(add(1, 2), 4)\n')
      .replace("test('sub', () =>", "test('sub', { skip: 'flaky' }, () =>")
      .replace("  test('neg', () => assert.equal(sub(1, 3), -2))\n", '')
      .replace("'old name'", "'new name'"),
  )
  assert.equal(p.ubq('--update', 'test/math.test.ts').code, 0)
  r = p.review()
  assert.equal(r.code, 1)
  assert.equal(
    r.out,
    [
      'removed: test/math.test.ts > math > neg (test/math.test.ts:9 in HASH)',
      'skipped: test/math.test.ts > math > sub (test/math.test.ts:7), skip: flaky',
      'fewer assertions: test/math.test.ts > math > add (test/math.test.ts:4), 2 before, 1 now. The test runs code that changed: lib/math.ts:1',
      '  - assert.equal(add(1, 2), 3)',
      '  - assert.equal(add(2, 2), 4)',
      '  + assert.equal(add(1, 2), 4)',
      'snapshot changed: test/math.test.ts > math > snap 1. To see it: git diff HASH -- ubq-snapshots/test/math.test.ts.snap',
      'not measured: lib/math.ts: hard to test',
      'review: 5 changes to review, since the last commit',
      '',
    ].join('\n'),
  )
})

test('ubq review: a changed snapshot of an entry of the runs key has the name of the entry', () => {
  const p = setup()
  p.configure({ runs: [{ name: 'one' }, { name: 'two' }] })
  const snap = (name: string) => p.file(`ubq-snapshots/test/math.test.ts${name}.snap`)
  const text = readFileSync(snap(''), 'utf8')
  writeFileSync(snap('.two'), text)
  // Not an entry: the name stays as it is.
  writeFileSync(snap('.old'), text)
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'runs')
  for (const name of ['.two', '.old']) writeFileSync(snap(name), text.replace('a: 2', 'a: 3'))
  assert.deepEqual(
    p
      .review()
      .out.match(/^snapshot changed: .*(?=\. To see)/gm)
      ?.sort(),
    [
      'snapshot changed: test/math.test.ts > math > snap 1 (run two)',
      'snapshot changed: test/math.test.ts.old > math > snap 1',
    ],
  )
})

test('ubq review: changed assertions, conditional skips, a moved file, and names that review cannot know', () => {
  const p = setup()
  p.git('mv', 'test/math.test.ts', 'test/m.test.ts')
  // A moved file with the same tests: nothing to look at.
  let r = p.review()
  assert.equal(r.code, 0)

  // A new type argument, or a new form of a number, is no change.
  writeFileSync(
    p.file('test/m.test.ts'),
    TEST.replace('assert.equal(sub(3, 1), 2)', 'assert.equal(sub(3, 1), 3)')
      .replace('assert.equal(add(1, 2), 3)', 'assert.equal<number>(add(1, 2), 3.0)')
      .replace("test('neg', () =>", "test('neg', { skip: process.platform === 'win32' && 'no' }, () =>")
      .replace(
        "describe('math', () => {",
        "describe('math', () => {\n  for (const n of [1]) test(`n ${n}`, () => assert(n))",
      ),
  )
  r = p.review()
  assert.equal(
    r.out,
    [
      "skipped: test/m.test.ts > math > neg (test/m.test.ts:10), skip: when process.platform === 'win32' && 'no'",
      'assertions changed: test/m.test.ts > math > sub (test/m.test.ts:9)',
      '  - assert.equal(sub(3, 1), 2)',
      '  + assert.equal(sub(3, 1), 3)',
      'review: 2 changes to review, since the last commit',
      '',
    ].join('\n'),
  )
})

test('ubq review: a removed test file, a removed snapshot, a group with a new name, and the configuration', () => {
  const p = setup()
  writeFileSync(
    p.file('test/other.test.ts'),
    "import { assert, test as it } from 'ubqtest'\nit('one', () => {\n  assert(1)\n  assert(2)\n  assert(3)\n  assert(4)\n  assert(5)\n})\n",
  )
  // Not a ubq test file, and a file that does not parse.
  writeFileSync(p.file('test/plain.ts'), "import { test } from 'node:test'\ntest('x', () => {})\n")
  writeFileSync(p.file('test/broken.test.ts'), "import { test } from 'ubqtest'\ntest('x', () => {\n")
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'second')

  rmSync(p.file('test/plain.ts'))
  rmSync(p.file('test/broken.test.ts'))
  writeFileSync(
    p.file('test/other.test.ts'),
    "import { assert, test as it } from 'ubqtest'\nit('one', () => assert(1))\n",
  )
  // Each test of the group keeps its body.
  writeFileSync(
    p.file('test/math.test.ts'),
    TEST.replace("describe('math'", "describe('maths'").replace(/\n {2}test\('snap'.*\n/, '\n'),
  )
  writeFileSync(p.file('package.json'), JSON.stringify({ type: 'module', ubq: { exclude: ['test/math.test.ts'] } }))
  let r = p.review()
  assert.equal(r.code, 1)
  assert.equal(
    r.out,
    [
      'configuration: the "ubq" key of package.json changed (- before, + now)',
      '  - (none)',
      '  + {',
      '  +   "exclude": [',
      '  +     "test/math.test.ts"',
      '  +   ]',
      '  + }',
      'removed: test/math.test.ts > math > snap (test/math.test.ts:11 in HASH)',
      'fewer assertions: test/other.test.ts > one (test/other.test.ts:2), 5 before, 1 now',
      '  - assert(2)',
      '  - assert(3)',
      '  - assert(4)',
      '  - and 1 more',
      'review: 3 changes to review, since the last commit',
      '',
    ].join('\n'),
  )
  rmSync(p.file('test/math.test.ts'))
  rmSync(p.file('lib/math.ts'))
  rmSync(p.file('ubq-snapshots'), { recursive: true })
  r = p.review()
  assert.match(r.out, /^snapshot removed: test\/math\.test\.ts > math > snap 1$/m)
  assert.match(r.out, /^removed: test\/math\.test\.ts > math > add \(test\/math\.test\.ts:4 in HASH\)$/m)
  assert.match(r.out, /^review: 8 changes/m)
})

test('ubq review: a change in the ubq key shows each line of the key', () => {
  const p = setup()
  const pkg = (ubq: unknown): void => writeFileSync(p.file('package.json'), JSON.stringify({ type: 'module', ubq }))
  pkg({ exclude: ['a.ts'], timeout: 100 })
  p.git('commit', '-q', '-am', 'config')
  // A change outside the key is not a change to review.
  writeFileSync(
    p.file('package.json'),
    JSON.stringify({ type: 'module', name: 'x', ubq: { exclude: ['a.ts'], timeout: 100 } }),
  )
  assert.notContains(p.review().out, 'configuration')
  pkg({ exclude: ['b.ts'], timeout: 100 })
  assert.equal(
    p.review().out,
    [
      'configuration: the "ubq" key of package.json changed (- before, + now)',
      '    {',
      '      "exclude": [',
      '  -     "a.ts"',
      '  +     "b.ts"',
      '      ],',
      '      "timeout": 100',
      '    }',
      'review: 1 change to review, since the last commit',
      '',
    ].join('\n'),
  )
})

test('ubq review --diff: from where the branch left the commit', () => {
  const p = setup()
  p.git('checkout', '-q', '-b', 'work')
  p.git('checkout', '-q', 'main')
  // A newer test on main is not a removal on the branch.
  writeFileSync(p.file('test/new.test.ts'), "import { assert, test } from 'ubqtest'\ntest('new', () => assert(1))\n")
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'on main')
  p.git('checkout', '-q', 'work')
  writeFileSync(p.file('test/math.test.ts'), TEST.replace("  test('neg', () => assert.equal(sub(1, 3), -2))\n", ''))
  p.git('commit', '-q', '-am', 'on the branch')
  const r = p.review('--diff=main')
  assert.equal(r.code, 1)
  assert.equal(
    r.out,
    'removed: test/math.test.ts > math > neg (test/math.test.ts:9 in HASH)\nreview: 1 change to review, since main\n',
  )
})

test('ubq review: notes on the store, and wrong arguments', () => {
  const p = setup()
  writeFileSync(p.file('lib/math.ts'), SRC.replace('a + b\n', 'a + b + 1\n'))
  writeFileSync(p.file('test/math.test.ts'), TEST.replace('add(1, 2), 3', 'add(1, 2), 4'))
  let r = p.review()
  assert.match(
    r.out,
    /^note: code changed after the last run of its tests in lib\/math\.ts, so review does not know which tests run the changed lines\. Run: ubq --changed$/m,
  )
  rmSync(p.file('.ubq'), { recursive: true })
  r = p.review()
  assert.match(r.out, /^note: no run is stored, so review does not know which tests run the changed code\. Run: ubq$/m)
  // With no items, the note is the output: the review is not complete.
  writeFileSync(p.file('test/math.test.ts'), TEST)
  r = p.review()
  assert.equal(r.out, 'note: no run is stored, so review does not know which tests run the changed code. Run: ubq\n')

  r = p.review('--diff=nope')
  assert.equal(r.code, 4)
  assert.equal(r.err, 'ubq: ubq review needs a git commit. Not a commit here: nope\n')
  r = p.review('now')
  assert.equal(r.code, 4)
  assert.equal(r.err, 'ubq: ubq review takes --diff=<commit>, not: now\n')
})

test('ubq review: a note on the tests of the last run that the source does not show', () => {
  const p = setup()
  writeFileSync(
    p.file('test/w.ts'),
    "import { test } from 'ubqtest'\nexport const wrap = (name: string, fn: () => void) => test(name, fn)\n",
  )
  writeFileSync(
    p.file('test/math.test.ts'),
    TEST.replace("import { add, sub } from '../lib/math.ts'\n", "$&import { wrap } from './w.ts'\n")
      .replace("describe('math', () => {\n", "$&  wrap('wrapped', () => assert(add(1, 1) === 2))\n")
      .replace("describe('math', () => {\n", '$&  for (const n of [1]) test(`n ${n}`, () => assert(n))\n'),
  )
  assert.equal(p.ubq('test/math.test.ts').code, 0)
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'wrapped')
  writeFileSync(
    p.file('test/math.test.ts'),
    readFileSync(p.file('test/math.test.ts'), 'utf8').replace('add(1, 1) === 2', 'add(1, 1) > 0'),
  )
  const r = p.review()
  assert.deepEqual(r.out.split('\n'), [
    'assertions changed: test/math.test.ts > math > wrapped (test/math.test.ts:6)',
    '  - assert(add(1, 1) === 2)',
    '  + assert(add(1, 1) > 0)',
    'note: in 1 changed file, ubq review did not compare 1 test of the last run: a function other than test makes it, or its name is not plain text. Read the diff of these tests: test/math.test.ts (1).',
    'review: 1 change to review, since the last commit',
    '',
  ])
})

test('ubq review: a test that moved into a loop is not removed', () => {
  const p = setup()
  writeFileSync(
    p.file('test/each.test.ts'),
    "import { describe, expect, it } from 'vitest'\ndescribe.each([1, 2])('m %s', n => {\n  it('a', () => expect(n).toBe(n))\n})\nit('gone', () => expect(1).toBe(1))\nit('same', () => expect(1).toBe(1))\n",
  )
  // More files with tests of a loop than the note names.
  const LOOP = "import { assert, test } from 'ubqtest'\nfor (const n of [1]) test(`n ${n}`, () => assert(n))\n"
  for (let i = 0; i < 11; i++) writeFileSync(p.file(`test/loop${i}.test.ts`), LOOP)
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'each')
  writeFileSync(
    p.file('test/math.test.ts'),
    TEST.replace(
      "describe('math', () => {",
      "for (const m of [1, 2])\n  describe(`m ${m}`, () =>\n  describe('math', () => {",
    ).replace(/\}\)\n$/, '}))\n'),
  )
  writeFileSync(
    p.file('test/each.test.ts'),
    "import { assert, describe, test } from 'ubqtest'\nfor (const n of [1, 2])\n  describe(`m ${n}`, () => {\n    test('a', () => assert.equal(n, n))\n  })\ntest('same', () => assert.equal(1, 1))\n",
  )
  for (let i = 0; i < 11; i++) writeFileSync(p.file(`test/loop${i}.test.ts`), `${LOOP}// changed\n`)
  assert.equal(p.ubq('--update').code, 0)
  const r = p.review()
  assert.deepEqual(r.out.split('\n'), [
    'removed: test/each.test.ts > gone (test/each.test.ts:5 in HASH, before the conversion)',
    'snapshot removed: test/math.test.ts > math > snap 1',
    `note: in 13 changed files, ubq review did not compare 23 tests of the last run: a function other than test makes them, or their names are not plain text. Read the diff of these tests: test/math.test.ts (10, with the names of 5 tests of the last commit), test/each.test.ts (2), ${[
      0, 1, 10, 2, 3, 4, 5, 6,
    ]
      .map(i => `test/loop${i}.test.ts (1)`)
      .join(
        ', ',
      )}, and 3 more files. Review does not list 5 tests of the last commit as removed: the source does not show them now, and tests that review did not compare have their names.`,
    'review: 2 changes to review, since the last commit',
    '',
  ])
})

test('ubq review: the tests that a wrapper function makes', () => {
  const p = setup()
  writeFileSync(
    p.file('test/w.ts'),
    `import { assert, test } from 'ubqtest'
export const myTest = (name: string, fn: () => void) => test(name, fn)
export function both(name: string, fn: () => void) {
  test(\`\${name} [esm]\`, fn)
  test(name + ' [cjs]', fn)
}
export const withOptions = (name: string, options: { skip?: string }, fn: () => void) =>
  test(name, options, async () => {
    await fn()
  })
export const computed = (fn: () => void) => test(String(Math.random()), fn)
export const half = (name: string) => test(name + 1, () => assert(1))
export const one = (name: string) => test(name)
`,
  )
  const ASSERTS = '() => {\n  assert.equal(1, 1)\n  assert.equal(2, 2)\n})\n'
  writeFileSync(
    p.file('test/wrap.test.ts'),
    `import { assert, test } from 'ubqtest'
import { both, computed, half, myTest, withOptions } from './w'
import { add } from '../lib/math.ts'
import data from './data.json' with { type: 'json' }
const local = (n: string, f: () => void) => test(n, f)
test('direct', ${ASSERTS}myTest('wrapped', ${ASSERTS}both('mode', ${ASSERTS}local('here', ${ASSERTS}withOptions('options', {}, () => assert.equal(add(1, 1), 2))
computed(() => assert.equal(1, 1))
half('n')
test('data', () => assert.equal(data.a, 1))
`,
  )
  // A module that is not code.
  writeFileSync(p.file('test/data.json'), '{ "a": 1 }\n')
  assert.equal(p.ubq('test/wrap.test.ts').code, 0)
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'wrapped')
  writeFileSync(
    p.file('test/wrap.test.ts'),
    readFileSync(p.file('test/wrap.test.ts'), 'utf8')
      .replaceAll('  assert.equal(2, 2)\n', '')
      .replace('{}, () =>', "{ skip: 'later' }, () =>")
      .replace('computed(() => assert.equal(1, 1))', 'computed(() => {})'),
  )
  const r = p.review()
  assert.deepEqual(r.out.split('\n'), [
    'skipped: test/wrap.test.ts > options (test/wrap.test.ts:18), skip: later',
    ...[
      'direct (test/wrap.test.ts:6)',
      'wrapped (test/wrap.test.ts:9)',
      'mode [esm] (test/wrap.test.ts:12)',
      'mode [cjs] (test/wrap.test.ts:12)',
      'here (test/wrap.test.ts:15)',
    ].flatMap(t => [`fewer assertions: test/wrap.test.ts > ${t}, 2 before, 1 now`, '  - assert.equal(2, 2)']),
    'note: in 1 changed file, ubq review did not compare 2 tests of the last run: a function other than test makes them, or their names are not plain text. Read the diff of these tests: test/wrap.test.ts (2).',
    'review: 6 changes to review, since the last commit',
    '',
  ])
})

test('ubq review: a wrapper of the test of the old tool, in a converted file', () => {
  const p = setup()
  writeFileSync(
    p.file('test/w.ts'),
    "import { test } from 'vitest'\nexport const myTest = (name: string, fn: () => void) => test(name, fn)\n",
  )
  writeFileSync(
    p.file('test/old.test.ts'),
    "import { expect } from 'vitest'\nimport { myTest } from './w.ts'\nmyTest('a', () => {\n  expect(1).toBe(1)\n  expect(2).toBe(2)\n})\n",
  )
  p.configure({ exclude: ['test/old.test.ts'] })
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'tests of vitest')
  writeFileSync(
    p.file('test/w.ts'),
    "import { test } from 'ubqtest'\nexport const myTest = (name: string, fn: () => void) => test(name, fn)\n",
  )
  writeFileSync(
    p.file('test/old.test.ts'),
    "import { assert } from 'ubqtest'\nimport { myTest } from './w.ts'\nmyTest('a', () => {\n  assert.equal(1, 1)\n})\n",
  )
  const r = p.review()
  assert.deepEqual(r.out.split('\n'), [
    'fewer assertions: test/old.test.ts > a (test/old.test.ts:3), 2 before the conversion, 1 now',
    '  - assert.equal(2, 2)',
    'review: 1 change to review, since the last commit',
    '',
  ])
})

test('ubq review: a cast, a non-null mark, and new keys with the value undefined', () => {
  const p = setup()
  const FILE = `import { assert, test } from 'ubqtest'
const spy = { calls: [{ args: [1] }] }
test('casts', () => {
  assert.deepEqual(spy.calls[0].args, [1])
  assert.equal(spy.calls.at(-1)?.args?.[0], 1)
  assert.equal(spy.calls.at(-1)?.args.at?.(0), 1)
})
test('keys', () => {
  assert.deepEqual({ a: 1 } as object, { a: 1 })
  assert.deepEqual([{ a: { b: 1 } }], [{ a: { b: 1 } }])
})
test('keys and more', () => {
  assert.matchOnly({ a: 1 }, { a: 1 })
  assert.matchOnly({ a: 1 }, { a: 1, c: undefined })
  assert.matchOnly({ a: 1 }, { a: 1 })
  assert.matchOnly([1], [1])
})
`
  writeFileSync(p.file('test/casts.test.ts'), FILE)
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'casts')
  writeFileSync(
    p.file('test/casts.test.ts'),
    FILE.replace('spy.calls[0].args, [1])', 'spy.calls[0]!.args as any[], [1] as any)')
      .replace('spy.calls.at(-1)?.args?.[0]', '(spy.calls.at(-1)?.args as any[])?.[0]!')
      .replace('spy.calls.at(-1)?.args.at?.(0)', '(spy.calls.at(-1)?.args.at as any)?.(0)')
      .replace('{ a: 1 } as object, { a: 1 })', '{ a: 1 } as object, { a: 1, b: undefined })')
      .replace('[{ a: { b: 1 } }])', '[{ a: { b: 1, c: undefined }, d: undefined }])')
      // A key that went away, a key with a different value, and a
      // value that is not an object.
      .replace('{ a: 1, c: undefined })', '{ a: 1 })')
      .replace(
        'assert.matchOnly({ a: 1 }, { a: 1 })\n  assert.matchOnly([1]',
        'assert.matchOnly({ a: 1 }, { a: 1, d: 2 })\n  assert.matchOnly([1]',
      )
      .replace('assert.matchOnly([1], [1])', 'assert.matchOnly([1], { a: undefined })')
      .replace(
        "test('keys and more', () => {\n  assert.matchOnly({ a: 1 }, { a: 1 })",
        "test('keys and more', () => {\n  assert.matchOnly({ a: 1 }, { e: undefined, a: 1 })",
      ),
  )
  const r = p.review()
  assert.deepEqual(r.out.split('\n'), [
    'assertions changed: test/casts.test.ts > keys and more (test/casts.test.ts:12)',
    '  - assert.matchOnly({ a: 1 }, { a: 1, c: undefined })',
    '  - assert.matchOnly([1], [1])',
    '  + assert.matchOnly({ a: 1 }, { a: 1, d: 2 })',
    '  + assert.matchOnly([1], { a: undefined })',
    'note: 3 assertions in 2 tests have new keys with the value undefined in their expected values, and no other change. The list does not have them.',
    'review: 1 change to review, since the last commit',
    '',
  ])
})

test('ubq review: a call of a function with an assertion is an assertion', () => {
  const p = setup()
  writeFileSync(
    p.file('test/h.ts'),
    `import { assert } from 'ubqtest'
export const same = (a: unknown, b: unknown) => assert.equal(a, b)
export function late(a: unknown) {
  if (a) assert(a)
}
export const none = (a: unknown) => a
`,
  )
  const FILE = `import { assert, test } from 'ubqtest'
import { none, same as alike } from './h.ts'
const name = './h.ts'
const { late } = await import('./h.ts')
await import(name)
const local = (a: number) => assert(a > 0)
test('helpers', () => {
  alike(1, 1)
  late(2)
  local(3)
  none(4)
})
`
  writeFileSync(p.file('test/helpers.test.ts'), FILE)
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'helpers')
  writeFileSync(
    p.file('test/helpers.test.ts'),
    FILE.replace('  late(2)\n', '').replace('local(3)', 'local(4)').replace('  none(4)\n', ''),
  )
  const r = p.review()
  assert.deepEqual(r.out.split('\n'), [
    'fewer assertions: test/helpers.test.ts > helpers (test/helpers.test.ts:7), 3 before, 2 now',
    '  - late(2)',
    '  - local(3)',
    '  + local(4)',
    'review: 1 change to review, since the last commit',
    '',
  ])
})

test('ubq review: a long assertion shows its start and the part that changed', () => {
  const p = setup()
  const keys = (n: number) => Array.from({ length: n }, (_, i) => `key${i}: ${i}`).join(', ')
  const FILE = `import { assert, test } from 'ubqtest'
const o: object = {}
test('long', () => {
  assert.match(o as object, [{ ${keys(40)} }])
  assert.match(o, [{ ${keys(30)} }])
  assert.match(o, { ${keys(20)} })
  assert.match(o, {})
})
`
  writeFileSync(p.file('test/long.test.ts'), FILE)
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'long')
  writeFileSync(
    p.file('test/long.test.ts'),
    // A change in the middle with a different format, at the end,
    // and at the start, and a short assertion.
    FILE.replace('[{ key0: 0', '[\n{\nkey0: 0')
      .replace('key20: 20,', 'key20: 21,')
      .replace('key39: 39 }]', 'key39: 39,\n},\n]')
      .replace('key29: 29 }])', 'key29: 30 }])')
      .replace('assert.match(o, { key0: 0', 'assert.match(o, { key0: 1')
      .replace('assert.match(o, {})', 'assert.match(o, { a: 1 })'),
  )
  const r = p.review()
  assert.deepEqual(r.out.split('\n'), [
    'assertions changed: test/long.test.ts > long (test/long.test.ts:3)',
    '  - assert.match(o as object, [{ key0: 0, ke … ey17: 17, key18: 18, key19: 19, key20: 20, key21: 21, key22: 22, key23: 23, key24: 24, key25: 25, key26: 26, key27: 27, key28: 28, key29: 29, key30: 30, key31:  … (451 characters)',
    '  - assert.match(o, [{ key0: 0, key1: 1, key … key26: 26, key27: 27, key28: 28, key29: 29 }]) (331 characters)',
    '  - assert.match(o, { key0: 0, key1: 1, key2: 2, key3: 3, key4: 4, key5: 5, key6: 6, key7: 7, key8: 8, key9: 9, key10: 10, key11: 11, key12: 12, key13: 13, key14: 14, key15: 15, key16: 16, key17: 17, key1 … (219 characters)',
    '  - and 1 more',
    '  + assert.match(o as object, [ { key0: 0, k … ey17: 17, key18: 18, key19: 19, key20: 21, key21: 21, key22: 22, key23: 23, key24: 24, key25: 25, key26: 26, key27: 27, key28: 28, key29: 29, key30: 30, key31:  … (455 characters)',
    '  + assert.match(o, [{ key0: 0, key1: 1, key … key26: 26, key27: 27, key28: 28, key29: 30 }]) (331 characters)',
    '  + assert.match(o, { key0: 1, key1: 1, key2: 2, key3: 3, key4: 4, key5: 5, key6: 6, key7: 7, key8: 8, key9: 9, key10: 10, key11: 11, key12: 12, key13: 13, key14: 14, key15: 15, key16: 16, key17: 17, key1 … (219 characters)',
    '  + and 1 more',
    'review: 1 change to review, since the last commit',
    '',
  ])
})

test('ubq review: an assertion that moved into passes() is weaker', () => {
  const p = setup()
  writeFileSync(
    p.file('test/math.test.ts'),
    TEST.replace(
      "import { assert, describe, test } from 'ubqtest'",
      "import { assert, describe, passes, test } from 'ubqtest'",
    ).replace('    assert.equal(add(2, 2), 4)', '    if (!passes(() => assert.equal(add(2, 2), 4))) return'),
  )
  const r = p.review()
  assert.contains(
    r.out,
    'fewer assertions: test/math.test.ts > math > add (test/math.test.ts:4), 2 before, 1 now\n  - assert.equal(add(2, 2), 4)\n',
  )
})

test('ubq review: the forms of names and options, new files, and a package.json that is not JSON', () => {
  const p = setup()
  const FORMS = `import { assert, test } from 'ubqtest'
console.log('loads')
test(\`plain template\`, () => assert(1))
test('quoted key', { timeout: 100, 'skip': 'later' }, () => assert(1))
test('skip false', { skip: false }, () => assert(1))
test('timeout only', { timeout: 100 }, () => assert(1))
`
  writeFileSync(p.file('test/forms.test.ts'), FORMS)
  writeFileSync(p.file('lib/swap.ts'), '// ubq: not measured: gone\nexport const s = 1\n')
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'second')
  writeFileSync(
    p.file('test/forms.test.ts'),
    FORMS.replace('test(`plain template`, () => assert(1))', 'test(`plain template`, () => assert(2))')
      .replace("'skip': 'later'", "'skip': 'later', other: 1")
      .replace('{ skip: false }', '{ skip: false, timeout: 9 }')
      .replace('{ timeout: 100 }, () => assert(1)', "{ timeout: 100, skip: 'now' }, () => assert(1)"),
  )
  // A new file in git, and a file that git does not have yet.
  writeFileSync(p.file('lib/staged.ts'), '// ubq: not measured:\nexport const s = 1\n')
  p.git('add', 'lib/staged.ts')
  writeFileSync(p.file('lib/new.ts'), '// a comment\n/* ubq: not measured: only on a Mac */\nexport const n = 1\n')
  // Not code, and a link to a folder, which git lists as a file.
  writeFileSync(p.file('notes.md'), '// ubq: not measured: text\n')
  symlinkSync(p.file('lib'), p.file('linked'), 'junction')
  // A file that is now a link to a folder.
  rmSync(p.file('lib/swap.ts'))
  symlinkSync(p.file('test'), p.file('lib/swap.ts'), 'junction')
  // The snapshots of a new test file.
  mkdirSync(p.file('ubq-snapshots/test'), { recursive: true })
  writeFileSync(p.file('ubq-snapshots/test/forms.test.ts.snap'), '')
  writeFileSync(p.file('package.json'), '{')
  const r = p.review()
  assert.equal(
    r.out,
    [
      'configuration: the "ubq" key of package.json changed (- before, + now)',
      '  - (none)',
      '  + (not JSON)',
      'skipped: test/forms.test.ts > timeout only (test/forms.test.ts:6), skip: now',
      'assertions changed: test/forms.test.ts > plain template (test/forms.test.ts:3)',
      '  - assert(1)',
      '  + assert(2)',
      // The three that were there before are not new.
      'cannot fail: assert(2) (test/forms.test.ts:3)',
      'not measured: lib/staged.ts: (no reason)',
      'not measured: lib/new.ts: only on a Mac',
      'review: 6 changes to review, since the last commit',
      '',
    ].join('\n'),
  )
})

test('ubq review: a test with a new name and its old assertions, and text that is not a comment', () => {
  const p = setup()
  writeFileSync(
    p.file('test/math.test.ts'),
    TEST.replace(
      "  test('sub', () => assert.equal(sub(3, 1), 2))",
      "  test('sub of two', { skip: 'later' }, () => {\n    assert.equal(sub(3, 1), 2)\n    assert.equal(sub(4, 1), 3)\n  })",
    ).replace("test('neg', () => assert.equal(sub(1, 3), -2))", "test('negative', () => assert(sub(1, 3) < 0))"),
  )
  // Only a comment in program code counts.
  writeFileSync(
    p.file('lib/math.ts'),
    SRC + "export const hint = '// ubq: not measured: in a string'\n// ubq: not measured: real\nexport const r = 1\n",
  )
  writeFileSync(
    p.file('test/math.test.ts'),
    readFileSync(p.file('test/math.test.ts'), 'utf8') + '// ubq: not measured: in a test\n',
  )
  const r = p.review()
  assert.equal(
    r.out,
    [
      'removed: test/math.test.ts > math > neg (test/math.test.ts:9 in HASH)',
      'skipped: test/math.test.ts > math > sub of two (was math > sub) (test/math.test.ts:8), skip: later',
      'not measured: lib/math.ts: real',
      'note: code changed after the last run of its tests in lib/math.ts, so review does not know which tests run the changed lines. Run: ubq --changed',
      'review: 3 changes to review, since the last commit',
      '',
    ].join('\n'),
  )
})

test('ubq review: with a store of merged coverage, as in CI', () => {
  const p = setup()
  // A test file whose name comes before its source in the diff.
  writeFileSync(p.file('lib/math.test.ts'), TEST.replace('../lib/math.ts', './math.ts'))
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'second')
  writeFileSync(p.file('lib/math.ts'), SRC.replace('a + b\n', 'a + b + 1\n'))
  writeFileSync(
    p.file('lib/math.test.ts'),
    TEST.replace('../lib/math.ts', './math.ts')
      .replace('add(1, 2), 3', 'add(1, 2), 4')
      .replace('add(2, 2), 4', 'add(2, 2), 5'),
  )
  p.ubq('lib/math.test.ts')
  // The store of a CI job, merged into a new store.
  rmSync(p.file('stores'), { recursive: true, force: true })
  mkdirSync(p.file('stores'))
  renameSync(p.file('.ubq'), p.file('stores/job'))
  assert.equal(p.ubq('merge', 'stores/job').code, 0)
  const r = p.review()
  assert.match(
    r.out,
    /^assertions changed: lib\/math\.test\.ts > math > add \(lib\/math\.test\.ts:4\)\. The test runs code that changed: lib\/math\.ts:1$/m,
  )
})

test('ubq review: a converted file is compared with the tests of the old tool', () => {
  const p = setup()
  writeFileSync(
    p.file('test/old.test.ts'),
    `import { describe, expect, expectTypeOf, it } from 'vitest'
describe('g', () => {
  it('same', () => expect(1).toBe(1))
  it('gone', () => expect(1).toBe(1))
  it('weaker', () => {
    expect([1]).toEqual([1])
    expectTypeOf(1).toBeNumber()
  })
  it('now skipped', () => expect(1).toBe(1))
  it.skip('skipped before', () => expect(1).toBe(1))
  it.each([1, 2])('row %s', n => expect(n).toBe(n))
  it('a > b: new name', () => expect(1).toBe(1))
  it('a > b: new name and weaker', () => expect(1).toBe(1))
  it('new value', () => {
    expect(1 + 1).toBe(2)
    expect({ a: 1, b: 'x' }).toEqual({ a: 1, b: 'x' })
  })
  it('new format', () => {
    expect({ a: 1, b: 'x' }).toEqual({ a: 1, b: 'x' })
    expect(() => f('a')).toThrow()
  })
  it('by hand', () => {
    expectTypeOf(1).toBeNumber()
    expect(1).toBe(1)
  })
  it('nested', async () => {
    const p = Promise.reject(new Error('x'))
    await expect(p).rejects.toBeDefined()
  })
})
`,
  )
  // A test file of tap.
  writeFileSync(
    p.file('test/tap.test.ts'),
    "import t from 'tap'\nt.test('a', t => {\n  t.equal(1, 1)\n  t.end()\n})\nt.test('gone', t => {\n  t.end()\n})\n",
  )
  // A tool that the command does not know: the assertions are
  // compared by count.
  writeFileSync(
    p.file('test/own.test.ts'),
    "import { assert, test } from './tool.ts'\ntest('a', () => {\n  assert.same(1, 1)\n  assert.same(2, 2)\n})\ntest('b', () => assert.same(1, 1))\n",
  )
  // A file with the globals of its tool: the config file shows
  // the tool.
  mkdirSync(p.file('test/globals'))
  writeFileSync(p.file('test/globals/vitest.config.ts'), 'export default {}\n')
  writeFileSync(p.file('test/globals/a.test.ts'), "it('a', () => {\n  expect(1).toBe(1)\n})\n")
  // A file that no parser can read.
  writeFileSync(p.file('test/loop.test.ts'), "import t from 'tap'\nt.test('a', t => {\n")
  p.configure({
    exclude: [
      'test/old.test.ts',
      'test/loop.test.ts',
      'test/tap.test.ts',
      'test/own.test.ts',
      'test/globals/a.test.ts',
    ],
  })
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'tests of vitest')
  writeFileSync(
    p.file('test/old.test.ts'),
    `import { assert, describe, test } from 'ubqtest'
describe('g', () => {
  test('same', () => assert.equal(1, 1))
  test('weaker', () => {
    assert.deepEqual([1], [1])
  })
  test('now skipped', { skip: 'later' }, () => assert.equal(1, 1))
  test('skipped before', { skip: 'todo' }, () => assert.equal(1, 1))
  for (const n of [1, 2]) test(\`row \${n}\`, () => assert.equal(n, n))
  test('a, b: new name', () => assert.equal(1, 1))
  test('a, b: new name and weaker', () => {})
  test('new value', () => {
    assert.equal(1 + 1, 3)
    assert({ a: 1, b: 'x' })
  })
  test("new format", () => {
    assert.deepEqual(
      { a: 1, b: "x" },
      {
        a: 1,
        b: "x",
      },
    );
    assert.throws(() => f("a"), Error);
  })
  test('by hand', () => {
    assert.type<number, number>()
    assert.equal(1, 1)
  })
  test('nested', async () => {
    const p = Promise.reject(new Error('x'))
    assert((await assert.rejects(p, /./)) !== undefined)
  })
})
`,
  )
  writeFileSync(
    p.file('test/globals/a.test.ts'),
    "import { assert, test } from 'ubqtest'\ntest('a', () => {\n  assert.equal(1, 1)\n})\n",
  )
  // A new file that is not code.
  writeFileSync(p.file('notes.txt'), 'notes\n')
  writeFileSync(
    p.file('test/tap.test.ts'),
    "import { assert, test } from 'ubqtest'\ntest('a', () => assert.equal(1, 2))\n",
  )
  writeFileSync(
    p.file('test/own.test.ts'),
    "import { assert, test } from 'ubqtest'\ntest('a', () => assert.equal(1, 1))\ntest('b', () => assert.equal(1, 2))\n",
  )
  writeFileSync(p.file('test/loop.test.ts'), "import { assert, test } from 'ubqtest'\ntest('a', () => assert(1))\n")
  const r = p.review()
  assert.deepEqual(
    [r.code, r.out.split('\n')],
    [
      1,
      [
        'removed: test/old.test.ts > g > gone (test/old.test.ts:4 in HASH, before the conversion)',
        'removed: test/tap.test.ts > gone (test/tap.test.ts in HASH, before the conversion)',
        'skipped: test/old.test.ts > g > now skipped (test/old.test.ts:7), skip: later',
        'fewer assertions: test/old.test.ts > g > weaker (test/old.test.ts:4), 2 before the conversion, 1 now',
        '  - expectTypeOf(1).toBeNumber()',
        'fewer assertions: test/old.test.ts > g > a, b: new name and weaker (was g > a > b: new name and weaker) (test/old.test.ts:11), 1 before the conversion, 0 now',
        '  - assert.equal(1, 1)',
        'fewer assertions: test/own.test.ts > a (test/own.test.ts:2), 2 before the conversion, 1 now',
        'assertions changed: test/old.test.ts > g > new value (test/old.test.ts:12), - what ubq convert makes of the old test, + now',
        '  - assert.equal(1 + 1, 2)',
        "  - assert.deepEqual({ a: 1, b: 'x' }, { a: 1, b: 'x' })",
        '  + assert.equal(1 + 1, 3)',
        "  + assert({ a: 1, b: 'x' })",
        'assertions changed: test/old.test.ts > g > by hand (test/old.test.ts:26), - what ubq convert makes of the old test, + now',
        '  - expectTypeOf(1).toBeNumber()',
        '  + assert.type<number, number>()',
        'assertions changed: test/old.test.ts > g > nested (test/old.test.ts:30), - what ubq convert makes of the old test, + now',
        '  - expect(p).rejects.toBeDefined()',
        '  + assert((await assert.rejects(p, /./)) !== undefined)',
        'assertions changed: test/tap.test.ts > a (test/tap.test.ts:2), - what ubq convert makes of the old test, + now',
        '  - assert.equal(1, 1)',
        '  + assert.equal(1, 2)',
        'cannot fail: assert(1) (test/loop.test.ts:2)',
        'note: 1 file had no ubq tests at the last commit, and has them now. ubq review found no test of a different tool with a name that is plain text in these files, so it did not compare their tests. Compare the count of tests that pass with the count of the old tool.',
        'review: 11 changes to review, since the last commit',
        '',
      ],
    ],
  )
})

test('ubq review: tests of a callback that gets the test function, and of a test.extend result', () => {
  const p = setup()
  writeFileSync(
    p.file('test/both.ts'),
    `import { test as base } from 'vitest'
export const both = (fn: (mode: string, test: typeof base) => void) => {
  for (const mode of ['esm', 'cjs']) fn(mode, ((name: string, f: () => void) => base(name + ' [' + mode + ']', f)) as typeof base)
}
export const mine = base.extend({})
export const more = mine.extend({})
`,
  )
  writeFileSync(
    p.file('test/cb.test.ts'),
    `import { expect, test as plain } from 'vitest'
import { both, mine, more } from './both.ts'
const local = plain.extend({})
local('local', () => {
  expect(1).toBe(1)
  expect(2).toBe(2)
})
both((mode, test) => {
  test('in a callback', () => {
    expect(mode).toBeTruthy()
    expect(2).toBe(2)
  })
})
mine('extended', () => {
  expect(1).toBe(1)
  expect(2).toBe(2)
})
more('extended again', () => {
  expect(1).toBe(1)
})
mine.skip('gone', () => {
  expect(1).toBe(1)
})
`,
  )
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'tests of vitest')
  writeFileSync(
    p.file('test/both.ts'),
    `import { test as base } from 'ubqtest'
type Test = (name: string, f: () => void) => void
export const both = (fn: (mode: string, test: Test) => void) => {
  for (const mode of ['esm', 'cjs']) fn(mode, (name, f) => base(name + ' [' + mode + ']', f))
}
export const mine = (name: string, f: () => void) => base(name, f)
export const more = (name: string, f: () => void) => base(name, f)
`,
  )
  writeFileSync(
    p.file('test/cb.test.ts'),
    `import { assert, test } from 'ubqtest'
import { both, mine, more } from './both.ts'
test('local', () => {
  assert.equal(1, 1)
})
both((mode, test) => {
  test('in a callback', () => {
    assert(mode)
  })
})
mine('extended', () => {
  assert.equal(1, 1)
})
more('extended again', () => {
  assert.equal(1, 1)
})
`,
  )
  assert.equal(p.ubq('test/cb.test.ts').last, 'pass: 5 tests')
  const r = p.review()
  assert.deepEqual(r.out.split('\n'), [
    'removed: test/cb.test.ts > gone (test/cb.test.ts:21 in HASH, before the conversion)',
    'fewer assertions: test/cb.test.ts > local (test/cb.test.ts:3), 2 before the conversion, 1 now',
    '  - assert.equal(2, 2)',
    'fewer assertions: test/cb.test.ts > in a callback (test/cb.test.ts:7), 2 before the conversion, 1 now',
    '  - assert.equal(2, 2)',
    'fewer assertions: test/cb.test.ts > extended (test/cb.test.ts:11), 2 before the conversion, 1 now',
    '  - assert.equal(2, 2)',
    'review: 4 changes to review, since the last commit',
    '',
  ])
})

test('ubq review: a note for a hook or a mock that changed, and for the assertion counts of the old tool', () => {
  const p = setup()
  writeFileSync(
    p.file('test/old.test.ts'),
    `import { beforeEach, expect, it, vi } from 'vitest'
let n = 0
beforeEach(() => {
  n = 1
})
it('a > b', () => {
  expect.assertions(1)
  expect(n).toBe(1)
})
it('same body', () => {
  expect.hasAssertions()
  expect(vi.fn()).not.toHaveBeenCalled()
})
`,
  )
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'tests of vitest')
  assert.equal(p.ubq('convert', 'test/old.test.ts').code, 0)
  // What the command makes: no note for the setup.
  const counts =
    'note: the test files of the last commit had 2 calls of expect.assertions or expect.hasAssertions. ubq has no count of assertions for a test: a test with no assertion fails. If such a test has an assertion in a callback, look that the test waits for the callback.'
  assert.deepEqual(p.review().out.split('\n'), [counts, ''])
  // A hook that changed, and a test with a new name and the same body.
  const text = readFileSync(p.file('test/old.test.ts'), 'utf8')
  writeFileSync(p.file('test/old.test.ts'), text.replace('n = 1', 'n = 1 + 0').replace("'same body'", "'a new name'"))
  assert.deepEqual(p.review().out.split('\n'), [
    'note: in 1 test file, a hook, a mock, a stub, or a fake clock changed, or is new or gone. Review shows only tests and assertions. Read the diff of the setup of this file: test/old.test.ts.',
    counts,
    '',
  ])
  // The same for a file that had ubq tests at the base.
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'converted')
  assert.equal(p.review().out, 'review: nothing to do\n')
  const now = readFileSync(p.file('test/old.test.ts'), 'utf8')
  writeFileSync(p.file('test/old.test.ts'), now.replace('n = 1 + 0', 'n = 1'))
  assert.deepEqual(p.review().out.split('\n'), [
    'note: in 1 test file, a hook, a mock, a stub, or a fake clock changed, or is new or gone. Review shows only tests and assertions. Read the diff of the setup of this file: test/old.test.ts.',
    '',
  ])
  // More than 10 such files: the note names 10.
  const HOOK =
    "import { assert, beforeEach, test } from 'ubqtest'\nlet n = 0\nbeforeEach(() => {\n  n = 1\n})\ntest('a', () => assert.equal(n, 1))\n"
  const names = Array.from({ length: 11 }, (_, i) => `test/h${String(i).padStart(2, '0')}.test.ts`)
  for (const name of names) writeFileSync(p.file(name), HOOK)
  p.git('add', '.')
  p.git('commit', '-q', '-m', 'hooks')
  for (const name of names) writeFileSync(p.file(name), HOOK.replace('n = 1', 'n = 2 - 1'))
  assert.match(
    p.review().out,
    /^note: in 11 test files, a hook, .* Read the diff of the setup of these files: test\/h00\.test\.ts, .*, and 1 more file\.$/m,
  )
})
