// The `runs` key: several runs of the tests, each with its own
// files, environment, and time limit.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, env, test } from 'ubqtest'
import { cli, project } from './setup.ts'

/** A project with two entries, and a test file that each one runs. */
const twoRuns = () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  p.configure({
    env: { MODE: 'top', KEEP: 'yes' },
    timeout: 1000,
    runs: [
      { name: 'one', env: { MODE: 'one' } },
      { name: 'two', env: { MODE: 'two' }, timeout: 3000, exclude: ['b.test.ts'] },
    ],
  })
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    `import { assert, test } from 'ubqtest'
test('env', () => {
  assert.equal(process.env.KEEP, 'yes')
  assert.equal(process.env.MODE, process.env.WANT ?? process.env.MODE)
})
test('mode', () => assert.equal(process.env.MODE, process.env.FAIL_IN === process.env.MODE ? 'other' : process.env.MODE))
`,
  )
  writeFileSync(
    join(p.dir, 'b.test.ts'),
    "import { assert, test } from 'ubqtest'\ntest('b', () => assert.equal(process.env.MODE, 'one'))\n",
  )
  return p
}

test('each entry runs, with its own env and files', () => {
  const p = twoRuns()
  const r = p.ubq()
  assert.equal(r.code, 0, r.out + r.err)
  assert.match(r.out, /^run one:\npass: 3 tests/)
  assert.match(r.out, /\nrun two:\npass: 2 tests/)
  assert.match(r.out, /\nruns: 2 passed\. Total: 5 tests\n$/)
})

test('a module gives the runs, and each entry has its export conditions', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'node_modules/pkg'))
  writeFileSync(
    join(p.dir, 'node_modules/pkg/package.json'),
    JSON.stringify({ name: 'pkg', type: 'module', exports: { browser: './b.js', default: './d.js' } }),
  )
  writeFileSync(join(p.dir, 'node_modules/pkg/b.js'), "export default 'browser'\n")
  writeFileSync(join(p.dir, 'node_modules/pkg/d.js'), "export default 'default'\n")
  writeFileSync(
    join(p.dir, 'ubq-runs.ts'),
    "const names: string[] = ['default', 'browser']\nexport default names.map(name => ({ name, env: { WANT: name }, ...(name === 'browser' && { conditions: [name] }) }))\n",
  )
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    "import { assert, test } from 'ubqtest'\nimport which from 'pkg'\ntest('the export of the condition', () => assert.equal(which, process.env.WANT))\n",
  )
  p.configure({ runs: './ubq-runs.ts' })
  const r = p.ubq()
  assert.equal(r.code, 0, r.out + r.err)
  assert.match(r.out, /^run default:\npass: 1 test.*\nrun browser:\npass: 1 test.*\nruns: 2 passed\. Total: 2 tests\n$/)
  // A change of the list runs each test again.
  assert.match(p.ubq('--changed').err, /no changes, no new tests, no failed tests/)
  writeFileSync(
    join(p.dir, 'ubq-runs.ts'),
    "export default [{ name: 'default', env: { WANT: 'default', MORE: '1' } }]\n",
  )
  assert.match(p.ubq('--changed').out, /^run default:\nchanged: package\.json\npass: 1 test/)
  // A variable of the environment replaces a key for one run.
  env({ UBQ_TIMEOUT: '0' })
  assert.match(
    p.ubq().err,
    /^ubq: UBQ_TIMEOUT must be a number of milliseconds, such as 5000, or null for no value, not "0"\n/,
  )
})

test('--run runs one entry; a name that is not an entry is an error', () => {
  const p = twoRuns()
  const r = p.ubq('--run', 'two')
  assert.equal(r.code, 0, r.out + r.err)
  assert.match(r.out, /^pass: 2 tests/)
  assert(!r.out.includes('run one'))
  const bad = p.ubq('--run', 'three')
  assert.equal(bad.code, 4)
  assert.match(bad.err, /no entry "three" in "ubq.runs" in package.json. The names are: one, two/)
  assert.equal(p.ubq('--run').code, 4)
})

test('a file argument runs only in the entries that have the file', () => {
  const p = twoRuns()
  const r = p.ubq('b.test.ts')
  assert.equal(r.code, 0, r.out + r.err)
  assert.match(r.out, /^run one:\npass: 1 test/)
  // The entry that does not have the file says so, with no error.
  assert.match(r.out, /\nrun two:\nno test files: the run two does not have the files of the command\n/)
  assert.equal(r.err, '')
  assert.match(r.out, /\nruns: 1 passed\. Total: 1 test\n$/)
})

test('a failure names its entry, and --failed runs it again only there', () => {
  const p = twoRuns()
  writeFileSync(join(p.dir, 'package.json'), JSON.stringify({ type: 'module', ubq: undefined }))
  p.configure({
    env: { KEEP: 'yes', FAIL_IN: 'two' },
    runs: [
      { name: 'one', env: { MODE: 'one' } },
      { name: 'two', env: { MODE: 'two' }, exclude: ['b.test.ts'] },
    ],
  })
  const r = p.ubq()
  assert.equal(r.code, 1, r.out + r.err)
  assert.match(r.out, /rerun: ubq --run two a\.test\.ts:6/)
  assert.match(r.out, /\nruns: 1 of 2 failed: two\. Total: 1 failed, 4 passed\. Run one with: ubq --run <name>\n$/)
  // The same test passed in the entry one: only two runs it again.
  const again = p.ubq('--failed')
  assert.equal(again.code, 1, again.out + again.err)
  assert.match(again.out, /^run one:\nrun two:\n/)
  assert.match(again.err, /ubq: no failed tests/)
  assert.match(again.out, /run two:\nFAIL a\.test\.ts > mode/)
  // After a fix, the entry two has no failed test.
  p.configure({
    env: { KEEP: 'yes' },
    runs: [
      { name: 'one', env: { MODE: 'one' } },
      { name: 'two', env: { MODE: 'two' }, exclude: ['b.test.ts'] },
    ],
  })
  assert.equal(p.ubq('--failed').code, 0)
  assert.equal(p.ubq('--run', 'two', '--failed').code, 0)
  assert.match(p.ubq('--run', 'two', '--failed').err, /no failed tests/)
})

test('failures, show, history, and diff name the entry', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  p.configure({
    env: { FAIL_IN: 'two' },
    runs: [
      { name: 'one', env: { MODE: 'one' } },
      { name: 'two', env: { MODE: 'two' } },
    ],
  })
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    "import { assert, test } from 'ubqtest'\ntest('mode', () => assert.notEqual(process.env.MODE, process.env.FAIL_IN))\n",
  )
  assert.equal(p.ubq().code, 1)
  // The last run of each entry.
  const f = p.ubq('failures')
  assert.equal(f.code, 1, f.out + f.err)
  assert.match(f.out, /^run one:\npass: 1 test \(run 1\)\nrun two:\nFAIL a\.test\.ts > mode/)
  assert.match(f.out, /rerun: ubq --run two a\.test\.ts:2/)
  assert.match(f.out, /\nfail: 1 failed, 0 passed \(run 2\)\n$/)
  // One run by its number.
  assert.match(p.ubq('failures', '1').out, /^run one:\npass: 1 test \(run 1\)\n$/)
  const s = p.ubq('show', 'a.test.ts > mode')
  assert.equal(s.code, 0, s.out + s.err)
  assert.match(s.out, /^run one:\npass a\.test\.ts > mode\n {2}run 1,/)
  assert.match(s.out, /\nrun two:\nfail a\.test\.ts > mode\n {2}run 2,/)
  assert.match(s.out, /rerun: ubq --run two a\.test\.ts:2/)
  // The same code passes in one entry and fails in the other: that
  // is not a flaky test.
  assert.equal(p.ubq().code, 1)
  const h = p.ubq('history', 'a.test.ts > mode')
  assert.match(h.out, /run 1 .* one {2}.*pass/)
  assert.match(h.out, /run 2 .* two {2}.*fail/)
  assert(!h.out.includes('flaky'), h.out)
  // diff compares the last run with the run before it of its entry.
  const d = p.ubq('diff')
  assert.equal(d.code, 0, d.out + d.err)
  assert.equal(d.out, 'run 2 to run 4: no changes\n')
  // An entry with no run yet has no part.
  p.configure({ runs: [{ name: 'one' }, { name: 'two' }, { name: 'three' }] })
  assert.match(p.ubq('failures').out, /^run one:\n.*\nrun two:\n[^]*\(run 4\)\n$/)
})

test('the time limit of an entry', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  p.configure({ timeout: 100, runs: [{ name: 'short' }, { name: 'long', timeout: 2000 }] })
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    "import { assert, test } from 'ubqtest'\ntest('slow', async () => assert(await new Promise(resolve => setTimeout(resolve, 300, true))))\n",
  )
  const r = p.ubq()
  assert.equal(r.code, 1, r.out + r.err)
  assert.match(r.out, /\nruns: 1 of 2 failed: short\./)
})

test('the config checks the runs key', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const runs of [[], [{ name: 'a' }, { name: 'a' }], [{ name: 'a b' }], [{ name: 'a', other: 1 }], [{}]]) {
    p.configure({ runs })
    const r = p.ubq()
    assert.equal(r.code, 4, JSON.stringify(runs))
    assert.match(r.err, /"ubq.runs" in package.json must be a list of objects, each with a unique "name"/)
  }
})

test('"coverage": "full" checks the coverage of all entries, after the last one', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'src/mode.ts'),
    "export const mode = (): string => {\n  if (process.env.MODE === 'one') return 'first'\n  return 'second'\n}\n",
  )
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    "import { assert, test } from 'ubqtest'\nimport { mode } from './src/mode.ts'\ntest('mode', () => assert(mode()))\n",
  )
  p.configure({
    include: ['a.test.ts'],
    coverage: 'full',
    runs: [
      { name: 'one', env: { MODE: 'one' } },
      { name: 'two', env: { MODE: 'two' } },
    ],
  })
  const r = p.ubq()
  assert.equal(r.code, 0, r.out + r.err)
  assert.match(r.out, /\nruns: 2 passed\. Total: 2 tests\n$/)
  // With one entry, a line ran in no test.
  p.configure({ include: ['a.test.ts'], coverage: 'full', runs: [{ name: 'one', env: { MODE: 'one' } }] })
  const one = p.ubq()
  assert.equal(one.code, 1, one.out + one.err)
  assert.match(
    one.out,
    /\nruns: 1 passed\. Total: 1 test\n1 range of code ran in no test of any run, and the configuration has "coverage": "full"\. See them: ubq uncovered\n$/,
  )
})

test('--changed reads the results of each entry', () => {
  const p = twoRuns()
  assert.equal(p.ubq('--run', 'one').code, 0)
  // The entry two has no run: its test files are new.
  const r = p.ubq('--changed')
  assert.equal(r.code, 0, r.out + r.err)
  assert.match(r.out, /^run one:\nrun two:\nnew: a\.test\.ts\npass: 2 tests/)
  assert.match(r.err, /^ubq: no changes, no new tests, no failed tests\n$/)
  const again = p.ubq('--changed')
  assert.equal(again.code, 0)
  // Nothing to do is a good state.
  assert.equal(again.out, 'run one:\nrun two:\nruns: 2 passed\n')
})

test('each entry has its own JUnit file, and ubq check reads each entry', () => {
  const p = twoRuns()
  p.configure({
    junit: 'out/results.xml',
    env: { KEEP: 'yes', FAIL_IN: 'one' },
    runs: [
      { name: 'one', env: { MODE: 'one' } },
      { name: 'two', env: { MODE: 'two' }, exclude: ['b.test.ts'] },
    ],
  })
  const r = p.ubq()
  assert.equal(r.code, 1)
  // The entry one has two test files: their order can be the cause.
  assert.match(r.out, /\nFor the same test order, run: ubq --run one --seed \d+\n/)
  assert.match(readFileSync(join(p.dir, 'out/results.one.xml'), 'utf8'), /tests="3" failures="1"/)
  assert.match(readFileSync(join(p.dir, 'out/results.two.xml'), 'utf8'), /tests="2" failures="0"/)
  assert(!existsSync(join(p.dir, 'out/results.xml')))
  const check = p.ubq('check')
  assert.equal(check.code, 1, check.out + check.err)
  // The line names the entry.
  assert.match(check.out, /1 failed test: a\.test\.ts > mode \(--run one\)\./)
})

test('an error of the command in an entry is exit code 4, and no tests in each entry is 2', () => {
  const p = twoRuns()
  const bad = p.ubq('--nope')
  assert.equal(bad.code, 4)
  assert.match(bad.err, /unknown option: --nope/)
  p.configure({ include: ['none/**'], runs: [{ name: 'one' }, { name: 'two' }] })
  const none = p.ubq()
  assert.equal(none.code, 2, none.out + none.err)
  assert.match(none.out, /\nruns: 0 passed\n$/)
})

test('an include pattern can name the files of a different package', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const a = join(p.dir, 'a')
  const b = join(p.dir, 'b')
  for (const dir of [join(a, 'src'), join(b, 'suites/x'), join(b, 'suites/.hidden'), join(b, 'suites/node_modules')])
    mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(a, 'package.json'),
    JSON.stringify({ type: 'module', ubq: { include: ['../b/suites/**/*.test.ts'] } }),
  )
  writeFileSync(join(b, 'package.json'), '{ "type": "module" }')
  writeFileSync(join(a, 'src/two.ts'), 'export const two = () => 2\n')
  // `other` does not run.
  writeFileSync(join(b, 'own.ts'), "export const own = () => 'b'\nexport const other = () => 'c'\n")
  const file =
    "import { assert, test } from 'ubqtest'\nimport { two } from '../../../a/src/two.ts'\nimport { own } from '../../own.ts'\ntest('x', () => assert.equal(two() + own(), '2b'))\n"
  writeFileSync(join(b, 'suites/x/a.test.ts'), file)
  // Not test files: a folder whose name starts with a dot, and
  // node_modules.
  writeFileSync(join(b, 'suites/.hidden/a.test.ts'), file)
  writeFileSync(join(b, 'suites/node_modules/a.test.ts'), file)
  const ubq = (...args: string[]) =>
    spawnSync('node', [cli, ...args], { cwd: a, encoding: 'utf8', env: { ...process.env, CI: '' } })
  const r = ubq()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /^pass: 1 test/)
  // The path is from the root of the package that runs it. The
  // store has the coverage of the other package, for --changed.
  const rows = ubq('sql', 'select distinct tfile, file from coverage order by file')
  assert.equal(
    rows.stdout,
    ['../b/own.ts', '../b/suites/x/a.test.ts', 'src/two.ts']
      .map(file => `{"tfile":"../b/suites/x/a.test.ts","file":"${file}"}\n`)
      .join(''),
  )
  assert.equal(ubq('../b/suites/x/a.test.ts > x').status, 0)
  // The reports have only the files of the package.
  const report = ubq('uncovered')
  assert(!report.stdout.includes('../b/'), report.stdout)
  // A change in the other package runs the tests that ran it.
  assert.match(ubq('--changed').stderr, /no changes/)
  writeFileSync(join(b, 'own.ts'), "export const own = () => 'b' + ''\nexport const other = () => 'c'\n")
  const changed = ubq('--changed')
  assert.equal(changed.status, 0, changed.stdout + changed.stderr)
  assert.match(changed.stdout, /^changed: \.\.\/b\/own\.ts\npass: 1 test/)
  // ubq mutate changes a file of the other package.
  writeFileSync(join(b, 'own.ts'), "export const own = () => (1 + 1 === 2 ? 'b' : 'x')\n")
  assert.equal(ubq().status, 0)
  const mutate = ubq('mutate', '../b/own.ts')
  assert.equal(mutate.status, 0, mutate.stdout + mutate.stderr)
  assert.match(mutate.stdout, /^mutate: 0 of [1-9]\d* changes survived\n$/)
  // --diff: the changes of the other package, if it is in the git
  // repository of this one.
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
      { cwd, encoding: 'utf8' },
    )
    assert.equal(r.status, 0, r.stderr)
  }
  const commit = (cwd: string) => {
    writeFileSync(join(cwd, '.gitignore'), 'node_modules\n.ubq\n')
    git(cwd, 'init', '-q')
    git(cwd, 'add', '.')
    git(cwd, 'commit', '-q', '-m', 'first')
    writeFileSync(join(b, 'own.ts'), "export const own = () => (2 + 0 === 2 ? 'b' : 'x')\n")
    assert.equal(ubq().status, 0)
    return ubq('mutate', '--diff')
  }
  // The repository of a: b is not in it.
  const outside = commit(a)
  assert.equal(outside.stdout, 'mutate: 0 of 0 changes survived\n', outside.stderr)
  rmSync(join(a, '.git'), { recursive: true })
  rmSync(join(a, '.gitignore'))
  // One repository for the two packages.
  writeFileSync(join(b, 'own.ts'), "export const own = () => (1 + 1 === 2 ? 'b' : 'x')\n")
  const inside = commit(p.dir)
  assert.match(
    inside.stdout,
    /^SURVIVED \.\.\/b\/own\.ts:1:29\n[^]*\nmutate: 1 of 5 changes survived\n$/,
    inside.stderr,
  )
})

test('each entry has its own snapshots, and reads the file with no name if it has none', () => {
  const p = twoRuns()
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    "import { assert, test } from 'ubqtest'\ntest('snap', () => assert.snapshot(process.env.SAME ?? process.env.MODE))\n",
  )
  const snap = (name: string) => join(p.dir, `ubq-snapshots/a.test.ts${name}.snap`)
  const none = p.ubq('--run', 'two', 'a.test.ts')
  assert.match(
    none.out,
    /no snapshot for this assertion \(snap 1\)\. To write it: ubq --run two --update 'a\.test\.ts > snap'/,
  )
  const update = p.ubq('--update', 'a.test.ts')
  assert.equal(update.code, 0, update.out + update.err)
  assert.match(update.out, /^updated 1 snapshot: ubq-snapshots\/a\.test\.ts\.two\.snap$/m)
  assert.match(readFileSync(snap('.one'), 'utf8'), /`\none\n`/)
  assert.match(readFileSync(snap('.two'), 'utf8'), /`\ntwo\n`/)
  assert.equal(existsSync(snap('')), false)
  assert.equal(p.ubq('a.test.ts').code, 0)

  // The file of a project that had no runs key: entry one reads it.
  // An update writes a file only for the entry with a different value.
  writeFileSync(snap(''), readFileSync(snap('.one')))
  rmSync(snap('.one'))
  rmSync(snap('.two'))
  assert.equal(p.ubq('--run', 'one', 'a.test.ts').code, 0)
  assert.match(p.ubq('--run', 'two', 'a.test.ts').out, /If the new value is correct: ubq --run two --update/)
  assert.equal(p.ubq('--update', 'a.test.ts').code, 0)
  assert.deepEqual([existsSync(snap('.one')), existsSync(snap('.two'))], [false, true])
  assert.equal(p.ubq('a.test.ts').code, 0)
})
