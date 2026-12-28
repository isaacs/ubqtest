// Commands that work on a change: `--changed` by range, and
// `--diff` of `ubq uncovered` and `ubq mutate`.
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, test } from 'ubqtest'
import { project } from './setup.ts'

const setup = () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  p.configure({ include: ['pass.ts'] })
  const path = join(p.dir, 'src/shape.ts')
  const edit = (from: string, to: string) => {
    const text = readFileSync(path, 'utf8')
    assert(text.includes(from))
    writeFileSync(path, text.replace(from, to))
  }
  const lines = (...args: string[]) => {
    const r = p.ubq(...args)
    return (r.out + r.err)
      .replace(/ \(run \d+[^)]*\)/, '')
      .trimEnd()
      .split('\n')
  }
  return { ...p, edit, lines }
}

test('--changed also runs each test that failed in its last run', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  p.configure({ include: ['flip.ts', 'pass.ts', '*.test.ts'] })
  p.set('fail')
  assert.equal(p.ubq('flip.ts', 'pass.ts').last, 'fail: 1 failed, 7 passed, 1 skipped')
  // No file of the project changed: the test reads a file that is
  // not code. Its last result is a failure, so it runs.
  p.set('pass')
  assert.equal(p.ubq('--changed').last, 'pass: 1 test, 2 not selected')
  assert.equal(p.ubq('--changed').err, 'ubq: no changes, no new tests, no failed tests\n')
  // With a change for a different test of the file, the two run.
  p.set('fail')
  p.ubq('flip.ts')
  p.set('pass')
  writeFileSync(join(p.dir, 'flip.ts'), readFileSync(join(p.dir, 'flip.ts'), 'utf8') + '\n')
  assert.equal(p.ubq('--changed').last, 'pass: 3 tests')
  // A change for one test of a file, and a failed test in it: the
  // two run, and the third test does not.
  writeFileSync(join(p.dir, 'src/n.ts'), 'export const n = (): number => 1\n')
  writeFileSync(
    join(p.dir, 'three.test.ts'),
    `import { readFileSync } from 'node:fs'
import { assert, test } from 'ubqtest'
import { n } from './src/n.ts'
test('x', () => assert.equal(readFileSync(process.env.FLIP_FILE!, 'utf8'), 'pass'))
test('y', () => assert.equal(n(), 1))
test('z', () => assert(true))
`,
  )
  p.set('fail')
  assert.equal(p.ubq('three.test.ts').last, 'fail: 1 failed, 2 passed')
  p.set('pass')
  writeFileSync(join(p.dir, 'src/n.ts'), 'export const n = (): number => 2 - 1\n')
  assert.equal(p.ubq('--changed').last, 'pass: 2 tests, 1 not selected')
})

test('--changed runs only the tests that ran the code that changed', () => {
  const p = setup()
  p.edit('export const load', 'export const never = (): number => 1\n\nexport const load')
  assert.equal(p.ubq('pass.ts').last, 'pass: 5 tests, 1 skipped')
  p.edit("'unknown shape: ?'", "'unknown shape: ?' + ''")
  assert.deepEqual(p.lines('--changed'), ['changed: src/shape.ts', 'pass: 1 test, 5 not selected'])
  p.edit('side: 2', 'side: 1 + 1')
  // `kind of s` and `load` ran that line.
  assert.deepEqual(p.lines('--changed'), ['changed: src/shape.ts', 'pass: 2 tests, 4 not selected'])
  assert.deepEqual(p.lines('--changed'), ['ubq: no changes, no new tests, no failed tests'])
  // The coverage of the tests that did not run has the places of
  // the new content.
  assert.deepEqual(p.lines('covers', 'src/shape.ts:8'), ['pass.ts > load', 'pass.ts > parse > unknown input'])
  assert.deepEqual(p.lines('uncovered', 'src/shape.ts'), [
    'src/shape.ts:12:22  (): number => 1',
    '1 uncovered range in src/shape.ts',
  ])
  // A change in code that no test ran.
  p.edit('never = (): number => 1', 'never = (): number => 2')
  assert.deepEqual(p.lines('--changed'), ['ubq: no tests for changes in src/shape.ts'])
  assert.deepEqual(p.lines('uncovered', 'src/shape.ts')[0], 'src/shape.ts:12:22  (): number => 2')
  // The next change is a change from that content.
  p.edit('never = (): number => 2', 'never = (): number => 3')
  assert.deepEqual(p.lines('--changed'), ['ubq: no tests for changes in src/shape.ts'])
  // Code that runs while the test file loads can change each test.
  p.edit('export const load', 'export const more = 1\nexport const load')
  assert.deepEqual(p.lines('--changed').slice(-1), ['pass: 5 tests, 1 skipped'])
})

test('--changed with two changes in a file: not the tests that ran only the code between them', () => {
  const p = setup()
  assert.equal(p.ubq('pass.ts').last, 'pass: 5 tests, 1 skipped')
  p.edit('r: 1 }', 'r: 2 - 1 }')
  p.edit('`no shape for ${s}`', "`no shape for ${s}` + ''")
  // `unknown input` and `kind of s` ran lines 7 to 9 only.
  assert.deepEqual(p.lines('--changed'), ['changed: src/shape.ts', 'pass: 3 tests, 3 not selected'])
  // Their coverage has the places of the new content.
  assert.deepEqual(p.lines('covers', 'src/shape.ts:9'), ['pass.ts > load', 'pass.ts > parse > unknown input'])
  assert.deepEqual(p.lines('uncovered', 'src/shape.ts'), ['uncovered: none'])
  assert.deepEqual(p.lines('--changed'), ['ubq: no changes, no new tests, no failed tests'])
})

test('--changed runs each test again after a change to the dependencies or the configuration', () => {
  const p = setup()
  const pkg = (more: object, ubq: object = {}) =>
    writeFileSync(
      join(p.dir, 'package.json'),
      JSON.stringify({ type: 'module', ...more, ubq: { include: ['pass.ts'], ...ubq } }),
    )
  const ran = () => p.lines('--changed').filter(line => !line.startsWith('skip '))
  const none = ['ubq: no changes, no new tests, no failed tests']
  assert.equal(p.ubq('pass.ts').last, 'pass: 5 tests, 1 skipped')
  // Not the scripts, and not a key that only names files.
  pkg({ scripts: { test: 'ubq' } }, { exclude: ['nope.ts'] })
  assert.deepEqual(p.lines('--changed'), none)
  pkg({ devDependencies: { left: '1.0.0' } })
  assert.deepEqual(ran(), ['changed: package.json', 'pass: 5 tests, 1 skipped'])
  assert.deepEqual(p.lines('--changed'), none)
  pkg({ devDependencies: { left: '1.0.0' } }, { timeout: 4000 })
  assert.deepEqual(ran(), ['changed: package.json', 'pass: 5 tests, 1 skipped'])
  // A new lock file, and one with a different content. With the
  // new lock file, the dependencies in package.json do not count.
  writeFileSync(join(p.dir, 'package-lock.json'), '{}')
  assert.deepEqual(ran(), ['changed: package-lock.json, package.json', 'pass: 5 tests, 1 skipped'])
  writeFileSync(join(p.dir, 'package-lock.json'), '{ "lockfileVersion": 3 }')
  assert.deepEqual(ran(), ['changed: package-lock.json', 'pass: 5 tests, 1 skipped'])
  assert.deepEqual(p.lines('--changed'), none)
  // A lock file of npm with packages: only a change to the content
  // of a package in node_modules.
  const lock = (packages: object, space?: number) =>
    writeFileSync(join(p.dir, 'package-lock.json'), JSON.stringify({ version: '1.0.0', packages }, null, space))
  const left = { version: '1.0.0', resolved: 'https://registry.npmjs.org/left/-/left-1.0.0.tgz', integrity: 'sha512-a' }
  const git = { version: '1.0.0', resolved: 'git+ssh://git@github.com/x/git.git#abc' }
  lock({ '': { version: '1.0.0' }, 'node_modules/left': left, 'node_modules/git': git })
  assert.deepEqual(ran(), ['changed: package-lock.json', 'pass: 5 tests, 1 skipped'])
  lock(
    {
      'node_modules/git': { ...git, license: 'ISC' },
      'node_modules/left': { ...left, resolved: 'https://mirror.example/left-1.0.0.tgz', dev: true },
      '': { version: '1.0.1' },
      'packages/a': { version: '1.0.1' },
    },
    2,
  )
  assert.deepEqual(p.lines('--changed'), none)
  lock({ 'node_modules/left': { ...left, version: '1.0.1', integrity: 'sha512-b' }, 'node_modules/git': git })
  assert.deepEqual(ran(), ['changed: package-lock.json', 'pass: 5 tests, 1 skipped'])
  lock({
    'node_modules/left': { ...left, integrity: 'sha512-b' },
    'node_modules/git': { ...git, resolved: 'git+x#def' },
  })
  assert.deepEqual(ran(), ['changed: package-lock.json', 'pass: 5 tests, 1 skipped'])
  lock({ 'node_modules/left': { ...left, integrity: 'sha512-b' } })
  assert.deepEqual(ran(), ['changed: package-lock.json', 'pass: 5 tests, 1 skipped'])
  // A lock file that is not JSON: the content of the file.
  writeFileSync(join(p.dir, 'package-lock.json'), '{')
  assert.deepEqual(ran(), ['changed: package-lock.json', 'pass: 5 tests, 1 skipped'])
  // With a lock file, a range in package.json does not count.
  pkg({ devDependencies: { left: '^1.0.0' } }, { timeout: 4000 })
  assert.deepEqual(p.lines('--changed'), none)
  // bun: the packages, not the workspaces.
  rmSync(join(p.dir, 'package-lock.json'))
  const bun = (version: string, range: string, id: string) =>
    writeFileSync(
      join(p.dir, 'bun.lock'),
      `{
  "workspaces": {
    "": { "version": "${version}", "dependencies": { "left": "${range}", }, },
  },
  "packages": {
    "left": ["${id}", "", {}, "sha512-a"],
  }
}
`,
    )
  bun('1.0.0', '^1.0.0', 'left@1.0.0')
  assert.deepEqual(ran(), ['changed: bun.lock, package-lock.json', 'pass: 5 tests, 1 skipped'])
  bun('1.0.1', '^1.0.1', 'left@1.0.0')
  assert.deepEqual(p.lines('--changed'), none)
  bun('1.0.1', '^1.0.1', 'left@1.0.1')
  assert.deepEqual(ran(), ['changed: bun.lock', 'pass: 5 tests, 1 skipped'])
  // pnpm: the version of each dependency, not its range.
  rmSync(join(p.dir, 'bun.lock'))
  const pnpm = (range: string, version: string) =>
    writeFileSync(
      join(p.dir, 'pnpm-lock.yaml'),
      `importers:

  .:
    dependencies:
      left:
        specifier: ${range}
        version: ${version}
`,
    )
  pnpm('^1.0.0', '1.0.0')
  assert.deepEqual(ran(), ['changed: bun.lock, pnpm-lock.yaml', 'pass: 5 tests, 1 skipped'])
  pnpm('^1.0.1', '1.0.0')
  assert.deepEqual(p.lines('--changed'), none)
  pnpm('^1.0.1', '1.0.1')
  assert.deepEqual(ran(), ['changed: pnpm-lock.yaml', 'pass: 5 tests, 1 skipped'])
  rmSync(join(p.dir, 'pnpm-lock.yaml'))
  // A project with no package.json.
  rmSync(join(p.dir, 'package.json'))
  assert.equal(p.ubq('pass.ts').last, 'pass: 5 tests, 1 skipped')
})

test('the coverage of a test file that is gone does not count, also before the next run', () => {
  const p = setup()
  assert.equal(p.ubq('pass.ts').last, 'pass: 5 tests, 1 skipped')
  assert.deepEqual(p.lines('covers', 'src/shape.ts:9'), ['pass.ts > load', 'pass.ts > parse > unknown input'])
  rmSync(join(p.dir, 'pass.ts'))
  assert.deepEqual(p.lines('covers', 'src/shape.ts:9'), ['no test ran src/shape.ts:9'])
})

test('--changed runs the tests of a test file again after a change to a JSON file that it imports', () => {
  const p = setup()
  p.configure({ include: ['pass.ts', 'data.test.ts'] })
  writeFileSync(join(p.dir, 'data.json'), '{\n  "n": 1\n}\n')
  writeFileSync(
    join(p.dir, 'data.test.ts'),
    "import { assert, test } from 'ubqtest'\nimport data from './data.json' with { type: 'json' }\ntest('n', () => assert.equal(data.n, 1))\n",
  )
  assert.equal(p.ubq().code, 0)
  assert.equal(p.ubq('--changed').err, 'ubq: no changes, no new tests, no failed tests\n')
  assert.deepEqual(p.lines('covers', 'data.json:2'), ['data.test.ts > n', 'data.test.ts (while the file loads)'])
  writeFileSync(join(p.dir, 'data.json'), '{\n  "n": 2\n}\n')
  const r = p.ubq('--changed')
  assert.match(r.out, /^changed: data\.json$/m)
  // Not the tests of pass.ts.
  assert.match(r.out, /^fail: 1 failed, 0 passed \(run 2/m)
  assert.match(r.out, /since run 1, where it passed, these lines that it runs changed: data\.json:2$/m)
})

test('--changed removes the coverage of a file that a person ran by its path, if the content is gone', () => {
  const p = setup()
  writeFileSync(join(p.dir, 'src/only.ts'), 'export const one = (): number => 1\n')
  writeFileSync(
    join(p.dir, 'try.ts'),
    "import { assert, test } from 'ubqtest'\nimport { one } from './src/only.ts'\ntest('t', () => assert.equal(one(), 1))\n",
  )
  assert.equal(p.ubq('pass.ts', 'try.ts').code, 0)
  writeFileSync(join(p.dir, 'src/only.ts'), '// A comment.\nexport const one = (): number => 1\n')
  const old = 'src/only.ts  changed after the last run of its tests. Run them first: ubq --changed'
  assert(p.lines('uncovered').includes(old))
  // No run of the tests runs try.ts again.
  assert.equal(p.ubq('--changed').err, 'ubq: no changes, no new tests, no failed tests\n')
  assert(!p.lines('uncovered').includes(old))
})

test('--diff of uncovered and mutate: only the lines that differ from a git commit', () => {
  const p = setup()
  const git = (...args: string[]) => {
    const r = spawnSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
      {
        cwd: p.dir,
        encoding: 'utf8',
      },
    )
    assert.equal(r.status, 0, r.stderr)
  }
  writeFileSync(join(p.dir, '.gitignore'), 'node_modules\n.ubq\n')
  git('init', '-q')
  git('add', '.')
  git('commit', '-q', '-m', 'first')
  assert.equal(p.ubq('pass.ts').last, 'pass: 5 tests, 1 skipped')
  assert.deepEqual(p.lines('uncovered', '--diff'), ['uncovered: none'])

  p.edit(
    "return { kind: 'square', side: 2 }",
    "return s.length > 1 ? { kind: 'square', side: 3 } : { kind: 'square', side: 2 }",
  )
  writeFileSync(join(p.dir, 'src/new.ts'), 'export const fresh = 1\n')
  assert.deepEqual(p.lines('uncovered', '--diff'), [
    'ubq: src/shape.ts changed after the last run of its tests. Run them first: ubq --changed',
  ])
  p.ubq('--changed')
  assert.deepEqual(p.lines('uncovered', '--diff'), [
    "src/shape.ts:7:38  ? { kind: 'square', side: 3 }",
    'src/new.ts  no test loads this file',
    '1 uncovered range in the changed lines of 1 file, 1 changed file that no test loads',
  ])
  assert.deepEqual(p.lines('mutate', '--diff'), [
    'mutate: 0 of 4 changes survived, 1 more are in code that no passing test runs (ubq uncovered)',
  ])
  git('add', '.')
  git('commit', '-q', '-m', 'second')
  assert.deepEqual(p.lines('uncovered', '--diff'), ['uncovered: none'])
  // A file with no change since the commit.
  assert.deepEqual(p.lines('mutate', '--diff', 'src/shape.ts'), ['mutate: 0 of 0 changes survived'])
  // A file that went away has no lines in the diff.
  rmSync(join(p.dir, 'src/new.ts'))
  assert.deepEqual(p.lines('uncovered', '--diff'), ['uncovered: none'])
  writeFileSync(join(p.dir, 'src/new.ts'), 'export const fresh = 1\n')
  assert.deepEqual(p.lines('uncovered', '--diff=HEAD~1', 'src/shape.ts'), [
    "src/shape.ts:7:38  ? { kind: 'square', side: 3 }",
    '1 uncovered range in the changed lines of 1 file',
  ])
  assert.deepEqual(p.lines('uncovered', '--diff=nope'), ["ubq: --diff: fatal: bad revision 'nope'"])
})

test('--diff finds a file whose name git puts in quotes', () => {
  const p = setup()
  const git = (...args: string[]) => {
    const r = spawnSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
      {
        cwd: p.dir,
        encoding: 'utf8',
      },
    )
    assert.equal(r.status, 0, r.stderr)
  }
  // Windows does not allow these characters in a file name. Git
  // writes a tab as `\t`, and the other control characters in octal.
  const names = [
    'a b.ts',
    'é.ts',
    ...(process.platform === 'win32' ? [] : ['q"t.ts', 'b\\s.ts', 'c\td.ts', 'd\x01e.ts']),
  ]
  writeFileSync(join(p.dir, '.gitignore'), 'node_modules\n.ubq\n')
  for (const name of names) writeFileSync(join(p.dir, 'src', name), 'export const x = 1\n')
  git('init', '-q')
  git('add', '.')
  git('commit', '-q', '-m', 'first')
  assert.equal(p.ubq('pass.ts').last, 'pass: 5 tests, 1 skipped')
  // A changed file, and a new file, for each name.
  for (const name of names) {
    writeFileSync(join(p.dir, 'src', name), 'export const x = 2\n')
    writeFileSync(join(p.dir, 'src', `new ${name}`), 'export const y = 1\n')
  }
  const listed = p.lines('uncovered', '--diff').filter(line => line.endsWith('  no test loads this file'))
  assert.deepEqual(
    listed.sort(),
    names.flatMap(name => [`src/${name}  no test loads this file`, `src/new ${name}  no test loads this file`]).sort(),
  )
})
