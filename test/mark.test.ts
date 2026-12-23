// markSource: a test names a data file as part of its source.
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, markSource, test } from 'ubqtest'
import { cli, project, remove } from './setup.ts'

const bun = spawnSync('bun', ['--version']).status === 0
const deno = spawnSync('deno', ['--version']).status === 0

const FILES = {
  'data/one.txt': 'a\nb\nc\n',
  'data/sub/two.txt': 'x\n',
  'data/built.out': 'made by a build\n',
  '.gitignore': '*.out\n',
  'each.test.ts': `import { readFileSync } from 'node:fs'
import { assert, beforeEach, describe, markSource, test } from 'ubqtest'
// A helper marks the file for the test that calls it.
const read = (name: string): string => {
  markSource(name)
  return readFileSync(name, 'utf8')
}
test('a file', () => assert.equal(read('data/one.txt').length, 6))
test('a folder', () => {
  markSource('data/sub')
  assert(true)
})
test('a file that is not there', () => {
  markSource('data/later.txt')
  assert(true)
})
test('no mark', () => assert(true))
describe('a hook', () => {
  beforeEach(() => markSource('data/sub/two.txt'))
  test('for each test', () => assert(true))
})
`,
  'top.test.ts': `import { assert, markSource, test } from 'ubqtest'
markSource('data')
test('t1', () => assert(true))
test('t2', () => assert(true))
`,
  'all.test.ts': `import { assert, beforeAll, markSource, test } from 'ubqtest'
beforeAll(() => markSource('data/one.txt'))
test('t1', () => assert(true))
test('t2', () => assert(true))
`,
}

const make = (): ReturnType<typeof project> => {
  const p = project()
  cleanup(() => remove(p.dir))
  p.configure({ include: ['*.test.ts'] })
  mkdirSync(join(p.dir, 'data/sub'), { recursive: true })
  for (const [file, text] of Object.entries(FILES)) writeFileSync(join(p.dir, file), text)
  // A package and a link in a marked folder are not source.
  mkdirSync(join(p.dir, 'data/node_modules'))
  writeFileSync(join(p.dir, 'data/node_modules/dep.js'), '')
  symlinkSync(join(p.dir, 'data/sub'), join(p.dir, 'data/link'), 'junction')
  spawnSync('git', ['init', '-q'], { cwd: p.dir })
  return p
}

/** The lines of the output of `--changed` that name a change or a result. */
const changed = (p: ReturnType<typeof project>): string[] => {
  const r = p.ubq('--changed')
  return (r.out + r.err)
    .split('\n')
    .filter(line => /^(changed|pass|fail|ubq):/.test(line))
    .map(line => line.replace(/ \(run .*/, ''))
}

test('a change to a marked file selects the tests that marked it', () => {
  const p = make()
  assert.equal(p.ubq().last, 'pass: 9 tests')
  const rows = p.ubq(
    'sql',
    "select tfile, test, file from coverage where file like 'data/%' order by tfile, test, file",
  )
  assert.deepEqual(
    rows.out
      .trim()
      .split('\n')
      .map(line => Object.values(JSON.parse(line) as Record<string, string>).join(' | ')),
    [
      // A mark in a beforeAll hook, or at the top level, is of the file.
      'all.test.ts |  | data/one.txt',
      'each.test.ts | each.test.ts > a file | data/one.txt',
      'each.test.ts | each.test.ts > a file that is not there | data/later.txt',
      'each.test.ts | each.test.ts > a folder | data/sub/two.txt',
      'each.test.ts | each.test.ts > a hook > for each test | data/sub/two.txt',
      // Not the file that git ignores.
      'top.test.ts |  | data/one.txt',
      'top.test.ts |  | data/sub/two.txt',
    ],
  )
  assert.deepEqual(changed(p), ['ubq: no changes, no new tests, no failed tests'])

  writeFileSync(join(p.dir, 'data/one.txt'), 'a\nB\nc\n')
  assert.deepEqual(changed(p), ['changed: data/one.txt', 'pass: 5 tests, 4 not selected'])
  writeFileSync(join(p.dir, 'data/sub/two.txt'), 'y\n')
  assert.deepEqual(changed(p), ['changed: data/sub/two.txt', 'pass: 4 tests, 3 not selected'])
  // A file that now exists is a change.
  writeFileSync(join(p.dir, 'data/later.txt'), 'new\n')
  assert.deepEqual(changed(p), ['changed: data/later.txt', 'pass: 1 test, 4 not selected'])
  writeFileSync(join(p.dir, 'data/built.out'), 'made again\n')
  assert.deepEqual(changed(p), ['ubq: no changes, no new tests, no failed tests'])
})

test('a mark selects its test on Bun and Deno', { skip: !bun && !deno && 'needs Bun or Deno' }, () => {
  for (const runtime of [...(bun ? [['bun']] : []), ...(deno ? [['deno', 'run', '-A']] : [])]) {
    const p = make()
    const run = (...args: string[]): string => {
      const r = spawnSync(runtime[0]!, [...runtime.slice(1), cli, ...args], { cwd: p.dir, encoding: 'utf8' })
      return r.stdout + r.stderr
    }
    assert.match(run(), /^pass: 9 tests /m)
    writeFileSync(join(p.dir, 'data/one.txt'), 'a\nB\nc\n')
    assert.match(run('--changed'), /^changed: data\/one\.txt\npass: 5 tests, 4 not selected /m)
  }
})

test('wrong uses of markSource', async () => {
  assert.throws(() => markSource(''), {
    name: 'TypeError',
    message: 'markSource() needs the path of a file or a folder',
  })
  assert.throws(() => markSource(7 as never), TypeError)
  assert.throws(() => markSource('../other/data.txt'), /^markSource: \.\.\/other\/data\.txt is outside the project$/)
  const p = make()
  rmSync(join(p.dir, 'top.test.ts'))
  writeFileSync(
    join(p.dir, 'late.test.ts'),
    `import { assert, markSource, test } from 'ubqtest'
let late: Promise<void> | undefined
test('ends before the call', () => {
  late = new Promise<void>(done => setTimeout(done, 20)).then(() => markSource('data'))
  assert(true)
})
test('sees the error', async () => {
  await assert.rejects(late!, /^markSource\\(\\) was called after its test ended\\./)
})
`,
  )
  assert.equal(p.ubq('late.test.ts').last, 'pass: 2 tests')
})
