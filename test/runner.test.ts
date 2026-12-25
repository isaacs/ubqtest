// The runner: many files, selection, exit codes, and dead processes.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, cleanup, env, test } from 'ubqtest'
import { config, type Parallel } from '../src/config.ts'
import { fileLimit } from '../src/slots.ts'
import { fixtures as cwd, project, remove } from './setup.ts'

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
/** Runs `ubq` in a project folder. */
const ubqIn =
  (dir: string) =>
  (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync('node', [cli, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, CI: '', ...env } })
    // The run number changes with each run.
    return {
      code: r.status,
      out: r.stdout
        .replace(/ \(run \d+[^)]*\)\n$/, '\n')
        .trimEnd()
        .split('\n'),
      err: r.stderr,
    }
  }
// The fixture project. Other test files run there at the same time,
// so a test must not ask its store for the last run.
const ubq = ubqIn(cwd)

test('one file runs in the CLI process', () => {
  assert.deepEqual(ubq(['pass.ts']), {
    code: 0,
    out: ['skip pass.ts > not on this platform: needs a GPU', 'pass: 5 tests, 1 skipped'],
    err: '',
  })
})

test('a line selects the test that contains it', () => {
  assert.deepEqual(ubq(['pass.ts:14']).out, ['pass: 1 test, 5 not selected'])
  assert.deepEqual(ubq(['pass.ts:14', 'pass.ts:26']).out, ['pass: 2 tests, 4 not selected'])
})

test('a test that a wrapper function makes has the place of the wrapper call in the test file', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'w.ts'),
    "import { test } from 'ubqtest'\nexport const myTest = (name: string, fn: () => unknown) => {\n  // a line\n  test(name, fn)\n}\n",
  )
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    "import { assert } from 'ubqtest'\nimport { myTest } from './w.ts'\nmyTest('wrapped', () => { assert.equal(1, 2) })\nmyTest('slow', () => new Promise(() => {}))\n",
  )
  p.configure({ timeout: 100, hangRerun: false })
  const out = p.ubq('a.test.ts').out
  assert.contains(out, '  rerun: ubq a.test.ts:3\n')
  assert.contains(out, '  at a.test.ts:4:1\n')
  assert.contains(out, '  rerun: ubq a.test.ts:4\n')
  assert.contains(p.ubq('failures').out, '  rerun: ubq a.test.ts:3\n')
  // The line selects the test.
  assert.contains(p.ubq('a.test.ts:3').out, '1 not selected')
})

test('a line before all tests selects nothing, exit code 2', () => {
  const r = ubq(['pass.ts:2'])
  assert.equal(r.code, 2)
  assert.deepEqual(r.out.slice(0, 2), ['ERROR pass.ts', '  no test starts at or before line 2 of this file'])
})

test('many files run in child processes', () => {
  const r = ubq(['pass.ts', 'cov/test/calc.test.ts'])
  assert.deepEqual(r, {
    code: 0,
    out: ['skip pass.ts > not on this platform: needs a GPU', 'pass: 10 tests, 1 skipped'],
    err: '',
  })
})

test('failures and file errors give exit code 1', () => {
  const r = ubq(['pass.ts', 'load-error.ts', 'empty.ts'])
  assert.equal(r.code, 1)
  assert.equal(r.out.at(-1), 'fail: 3 errors, 0 failed, 7 passed, 1 skipped')
})

test('process.exit in a test is an error, not a silent end', () => {
  const plain = spawnSync('node', ['exit.ts'], { cwd, encoding: 'utf8' })
  assert.equal(plain.status, 1)
  assert.match(
    plain.stdout,
    /process\.exit\(0\) was called before the tests ended, in test: exit\.ts > calls process\.exit/,
  )
  const r = ubq(['exit.ts', 'pass.ts'])
  assert.equal(r.code, 1)
  assert.equal(r.out.at(-1), 'fail: 1 error, 0 failed, 6 passed, 1 skipped')
})

test('a process that dies is an error that names the test', () => {
  const r = ubq(['crash.ts', 'pass.ts'])
  assert.equal(r.code, 1)
  assert.deepEqual(r.out.slice(0, 2), [
    'ERROR crash.ts',
    // Windows has no signals: a process that is stopped has exit code 1.
    `  the test process ended before the file did (${process.platform === 'win32' ? 'exit code 1' : 'SIGKILL'}), in test: crash.ts > dies`,
  ])
})

test('no test files gives exit code 2', () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ubq-empty-')))
  writeFileSync(join(dir, 'package.json'), '{}')
  const r = spawnSync('node', [cli], { cwd: dir, encoding: 'utf8' })
  rmSync(dir, { recursive: true })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /no test files/)
})

test('no test files: "include" names files of a different project', () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ubq-nested-')))
  cleanup(() => rmSync(dir, { recursive: true }))
  for (const name of ['esbuild', 'vite']) {
    mkdirSync(join(dir, 'fixtures', name, 'deep'), { recursive: true })
    writeFileSync(join(dir, 'fixtures', name, 'a.test.ts'), '')
    writeFileSync(join(dir, 'fixtures', name, 'package.json'), '{}')
  }
  // The folder nearest to the root is the different project.
  writeFileSync(join(dir, 'fixtures/vite/deep/package.json'), '{}')
  writeFileSync(join(dir, 'fixtures/vite/deep/b.test.ts'), '')
  writeFileSync(join(dir, 'package.json'), '{"ubq":{"include":["fixtures/**/*.test.ts"]}}')
  const r = spawnSync('node', [cli], { cwd: dir, encoding: 'utf8' })
  assert.equal(r.status, 2)
  assert.equal(
    r.stderr,
    'ubq: no test files. The files of "include" are in a different project (a folder with its own package.json): fixtures/esbuild, fixtures/vite. Run ubq in that folder, or name its test files.\n',
  )
  // With no "include" key, the files have the name of a test file,
  // and doctor has a note, also if the project has test files.
  writeFileSync(join(dir, 'package.json'), '{}')
  assert.equal(
    spawnSync('node', [cli], { cwd: dir, encoding: 'utf8' }).stderr,
    'ubq: no test files. The files with the name of a test file are in a different project (a folder with its own package.json): fixtures/esbuild, fixtures/vite. Run ubq in that folder, or name its test files.\n',
  )
  writeFileSync(join(dir, 'own.test.ts'), "import { assert, test } from 'ubqtest'\ntest('a', () => assert(true))\n")
  assert.contains(
    spawnSync('node', [cli, 'doctor'], { cwd: dir, encoding: 'utf8' }).stdout,
    'note 3 files with the name of a test file are in 2 folders with a package.json of their own (fixtures/esbuild, fixtures/vite). Such a folder is a different project, and ubq in this folder does not run its tests. To run them: ubq in that folder, or ubq with the files as arguments.\n',
  )
  rmSync(join(dir, 'own.test.ts'))
  // A folder argument with no test files: "include" does not apply.
  mkdirSync(join(dir, 'empty'))
  assert.match(
    spawnSync('node', [cli, 'empty'], { cwd: dir, encoding: 'utf8' }).stderr,
    /^ubq: no test files\. A test file/,
  )
})

test('a file that does not exist gives exit code 4', () => {
  const r = ubq(['nope.ts'])
  assert.deepEqual([r.code, r.err], [4, 'ubq: no such file: nope.ts\n'])
})

test('in CI, the first line states the runtime and the command', () => {
  assert.match(ubq(['pass.ts'], { CI: '1' }).out[0]!, /^ubq: node \S+, \S+ \S+, ubq pass\.ts$/)
})

test('a failed test shows its console output, and a passed test shows the output of the console of its file', () => {
  // A project of its own: the test reads rows of the store.
  const p = project('output.ts')
  cleanup(() => remove(p.dir))
  const ubq = ubqIn(p.dir)
  const r = ubq(['output.ts'])
  assert.equal(r.err, '')
  assert.deepEqual(r.out, [
    'LOG output.ts',
    '  | printed while the file loads',
    '',
    'LOG output.ts > passes and prints',
    '  | from a test that passes',
    '',
    'FAIL output.ts > fails and prints',
    '  expected values to be equal',
    '  at output.ts:14:10',
    '  > assert.equal(1 as number, 2)',
    '  actual:   1',
    '  expected: 2',
    '  output:',
    '  | step 1: start',
    '  | step 2: about to fail',
    '  rerun: ubq output.ts:10',
    '',
    'fail: 1 failed, 1 passed',
  ])
  assert.deepEqual(ubq(['show', 'output.ts > fails and prints']).out.slice(-4, -1), [
    '  output:',
    '  | step 1: start',
    '  | step 2: about to fail',
  ])
  assert.deepEqual(ubq(['sql', "select text from output where test is null and text like 'printed%'"]).out, [
    '{"text":"printed while the file loads\\n"}',
  ])
})

test('a file that throws while it loads, with a timer open, ends', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  writeFileSync(
    join(p.dir, 'load.ts'),
    `import { assert, test } from 'ubqtest'
setInterval(() => {}, 60_000)
throw new Error('load failed')
test('never registered', () => assert(true))
`,
  )
  const r = ubqIn(p.dir)(['load.ts'])
  assert.equal(r.code, 1)
  assert.match(
    r.out.join('\n'),
    /ERROR load\.ts\n  Error: load failed\n(.*\n)*ERROR load\.ts\n  the tests ended, but the process did not exit\./,
  )
})

test('a plain program keeps its console', () => {
  const r = spawnSync('node', ['output.ts'], { cwd, encoding: 'utf8' })
  assert.deepEqual(r.stdout.split('\n').slice(0, 3), [
    'printed while the file loads',
    'from a test that passes',
    'step 1: start',
  ])
  assert.equal(r.stderr, 'step 2: about to fail\n')
})

test('timersMayStay: a timer that is open after the tests is not an error', () => {
  assert.deepEqual(ubq(['stay.ts']), { code: 0, out: ['pass: 1 test'], err: '' })
  // In a run of two files, each file has a process with pipes.
  assert.equal(ubq(['stay.ts', 'pass.ts']).code, 0)
  // A server is an error as before.
  const r = ubq(['stay.ts'], { STAY_SERVER: '1' })
  assert.equal(r.code, 1)
  assert.match(r.out.join('\n'), /the tests ended, but the process did not exit\..*\n  still open: TCPServerWrap/)
})

test('hangs: a promise that never settles, a timeout, a process that stays alive', () => {
  // A project of its own: the test asks the store for the last run.
  const p = project()
  cleanup(() => remove(p.dir))
  cpSync(join(cwd, 'hang.ts'), join(p.dir, 'hang.ts'))
  const ubq = ubqIn(p.dir)
  const r = ubq(['hang.ts'])
  assert.equal(r.code, 1)
  const text = r.out.join('\n')
  // The test that never settles must not wait for its 5000 ms limit.
  // The message shows that: a test that reaches its limit has "the
  // test did not end in 5000 ms". No check of the time of the run:
  // a slow machine must not fail this test.
  assert.match(text, /FAIL hang\.ts > never settles, nothing pending\n  the promise of the test never settled/)
  assert(!text.includes('did not end in 5000 ms'))
  assert.match(text, /the test did not end in 50 ms\n.*\n.*\n  still open: TCPServerWrap/)
  assert.match(text, /ERROR hang\.ts\n  the tests ended, but the process did not exit\..*\n  still open: TCPServerWrap/)
  // The rerun with async tracking names the lines that opened them.
  assert.deepEqual(r.out.slice(-9, -1), [
    'HANG hang.ts > times out with a server open',
    '  TCPServerWrap opened at hang.ts:11:33',
    '  > const server = createServer().listen(0)',
    '',
    'HANG hang.ts > times out with a timer',
    '  Timeout opened at hang.ts:18:32',
    '  > await new Promise(resolve => setTimeout(resolve, 3000))',
    '',
  ])
  assert.equal(r.out.at(-1), 'fail: 1 error, 3 failed, 1 passed')
  // The store has them too.
  assert(ubq(['failures']).out.includes('  Timeout opened at hang.ts:18:32'))
  assert.deepEqual(ubq(['show', 'hang.ts > times out with a timer']).out.slice(5, 7), [
    '  still open: Timeout',
    '  Timeout opened at hang.ts:18:32',
  ])
  // In JUnit XML, a time-out is a failure.
  assert.match(
    ubq(['show', '--junit']).out.join('\n'),
    /<failure message="the test did not end in 50 ms[^"]*" type="timeout">[^<]*\nstill open: Timeout\nTimeout opened at hang\.ts:18:32<\/failure>/,
  )
})

test('a process that stays alive: the rerun of the file names each place and its test', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  // The timer of the file is in the counts of the start of the
  // file, and a timer with unref() does not keep the process alive.
  writeFileSync(
    join(p.dir, 'open.ts'),
    `import { connect, createServer } from 'node:net'
import { assert, test } from 'ubqtest'
const atLoad = setInterval(() => {}, 60_000)
test('opens a timer', () => {
  setTimeout(() => {}, 120_000).unref()
  assert(atLoad)
})
test('opens a server and a socket', async () => {
  const server = createServer().listen(0)
  await new Promise(done => server.on('listening', done))
  const socket = connect((server.address() as { port: number }).port)
  await new Promise(done => socket.on('connect', done))
  assert(true)
})
`,
  )
  const own = ubqIn(p.dir)
  const r = own(['open.ts'])
  const places = [
    '  Timeout opened at open.ts:3:16',
    '  TCPServerWrap opened at open.ts:9:33, in test: open.ts > opens a server and a socket',
    '  TCPSocketWrap opened at open.ts:11:18, in test: open.ts > opens a server and a socket',
  ] as const
  // A TCP type has its addresses: a port of the system here.
  const out = r.out.map(line => line.replace(/\((port \d+|localhost:\d+, [\w.:]+:\d+)\)/g, '(ADDRESS)'))
  assert.deepEqual(out, [
    'ERROR open.ts',
    '  the tests ended, but the process did not exit. Something that a test or the file opened is still open. Close it in the test that opened it.',
    '  still open: TCPServerWrap (ADDRESS), TCPSocketWrap x2 (ADDRESS)',
    '',
    'HANG open.ts',
    places[0],
    '  > const atLoad = setInterval(() => {}, 60_000)',
    places[1],
    '  > const server = createServer().listen(0)',
    places[2],
    '  > const socket = connect((server.address() as { port: number }).port)',
    '',
    'fail: 1 error, 0 failed, 2 passed',
  ])
  // The store has the places too.
  assert.deepEqual(own(['failures']).out.slice(3, 6), [...places])
})

test('the hangRerun switch turns the rerun off', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  cpSync(join(cwd, 'hang.ts'), join(p.dir, 'hang.ts'))
  p.configure({ hangRerun: false })
  const off = p.ubq('hang.ts')
  assert.deepEqual([off.last, off.out.includes('HANG ')], ['fail: 1 error, 3 failed, 1 passed', false])
})

test('a loop that does not return is stopped, with the line of the loop', () => {
  for (const args of [['busy.ts'], ['busy.ts', 'pass.ts']]) {
    const r = ubq(args)
    assert.deepEqual(r.out.slice(0, 5), [
      'FAIL busy.ts > loops forever',
      '  the test did not end in 100 ms, and the process does not respond. The code is in a loop that does not return.',
      '  at busy.ts:5:3',
      '  > while (true) x += n',
      '  at busy.ts:13:16',
    ])
    assert.match(
      r.out.join('\n'),
      /ERROR busy\.ts\n  ubq stopped the process\. The tests after the stuck test did not run\./,
    )
  }
  assert.equal(ubq(['busy.ts', 'pass.ts']).out.at(-1), 'fail: 1 error, 1 failed, 6 passed, 1 skipped')
  // A run of one file: the process stops itself. It has the exit
  // code of a failure, and the store has the run. It writes nothing
  // to stderr, but for one line of Node on Windows.
  // A project of its own: the test asks the store for the last run.
  const p = project()
  cleanup(() => remove(p.dir))
  cpSync(join(cwd, 'busy.ts'), join(p.dir, 'busy.ts'))
  const own = ubqIn(p.dir)
  const one = own(['busy.ts'])
  assert.deepEqual([one.code, one.err, one.out.at(-1)], [1, '', 'fail: 1 error, 1 failed, 1 passed'])
  assert(own(['failures']).out.includes('FAIL busy.ts > loops forever'))
})

test('processes that a test file leaves behind are stopped', () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ubq-orphan-')))
  const pidFile = join(dir, 'pid')
  const r = ubq(['orphan.ts', 'pass.ts'], { ORPHAN_PID_FILE: pidFile })
  assert.equal(r.code, 0)
  const pid = +readFileSync(pidFile, 'utf8')
  rmSync(dir, { recursive: true })
  // A process that was killed stays in the table as a zombie
  // (state Z) until its parent reads its exit status. In a container
  // whose first process does not do that, it stays for good.
  let state = ''
  try {
    state = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)![0]!
  } catch {}
  if (state === 'Z') return void assert.equal(state, 'Z')
  // Signal 0 tests for the process and sends nothing.
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('a closed stdout does not stop a run of many files', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  // As `head -2`: it prints two lines, and ends with its input open.
  writeFileSync(
    join(p.dir, 'head.mjs'),
    "let text = ''\nprocess.stdin.on('data', d => {\n  text += d\n  const lines = text.split('\\n')\n  if (lines.length > 2) {\n    process.stdout.write(lines.slice(0, 2).join('\\n') + '\\n')\n    process.exit(0)\n  }\n})\n",
  )
  const r = spawnSync(`node "${cli}" fail.ts pass.ts | node head.mjs`, { cwd: p.dir, encoding: 'utf8', shell: true })
  assert.deepEqual([r.stdout.split('\n').length, r.stderr], [3, ''])
  assert.equal(p.ubq('failures').last, 'fail: 15 failed, 5 passed, 1 skipped')
})

test('the console of a test file: a spy sees the code under test, and the output of the code stays hidden', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true, force: true }))
  writeFileSync(
    join(p.dir, 'parse.ts'),
    "export const parse = (text: string): number => {\n  if (!text) console.error('empty text')\n  console.log('parsed', text)\n  return text.length\n}\n",
  )
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    `import { assert, spyOn, test } from 'ubqtest'
import { parse } from './parse.ts'
test('a spy', () => {
  const error = spyOn(console, 'error', () => {})
  parse('')
  assert.equal(error.calls.length, 1)
  // The original of the spy is the global method: hidden.
  spyOn(console, 'log')
  parse('b')
})
test('logs no error', () => {
  const error = spyOn(console, 'error')
  parse('c')
  assert.equal(error.calls.length, 0)
})
test('after the spies', () => {
  console.error('own error')
  globalThis.console.log('hidden')
  // A method that the console of the file does not have.
  assert.equal(console.profile, globalThis.console.profile)
})
test('a new global console', () => {
  const old = globalThis.console
  const lines: unknown[] = []
  globalThis.console = { log: (line: unknown) => lines.push(line) } as unknown as Console
  try {
    console.log('to the new one')
    console.warn = (line: unknown) => lines.push(line)
    globalThis.console.warn('set')
  } finally {
    globalThis.console = old
  }
  assert.deepEqual(lines, ['to the new one', 'set'])
})
`,
  )
  // A file with its own name console gets no import.
  writeFileSync(
    join(p.dir, 'b.test.ts'),
    `import { Console } from 'node:console'
import { assert, test } from 'ubqtest'
const console = new Console(process.stdout)
test('own console', () => {
  console.log('from its own console')
  assert(true)
})
`,
  )
  const r = p.ubq()
  assert.equal(
    r.out.replace(/ \(run \d+\)/, ''),
    [
      'LOG a.test.ts > after the spies',
      '  | own error',
      '',
      "ubq does not show the console output of 4 tests that passed. The first: ubq show 'a.test.ts > a spy'",
      'pass: 5 tests',
      '',
    ].join('\n'),
  )
  assert.equal(
    p.ubq('b.test.ts').out.split('\n')[0],
    "ubq does not show the console output of 1 test that passed. See it: ubq show 'b.test.ts > own console'",
  )
  // Outside the runner, the module is the global console.
  const plain = spawnSync(
    'node',
    ['--input-type=module', '-e', "import c from 'ubqtest/console'\nc.log(c === console)"],
    {
      cwd: p.dir,
      encoding: 'utf8',
    },
  )
  assert.equal(plain.stdout, 'true\n')
})

test('the parallel key: false runs the test files one at a time', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  // Each file fails if a different file runs at the same time.
  for (const name of ['a', 'b', 'c'])
    writeFileSync(
      join(p.dir, `${name}.test.ts`),
      `import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { assert, test } from 'ubqtest'
test('alone', async () => {
  assert.equal(existsSync('lock'), false)
  writeFileSync('lock', '')
  await new Promise(resolve => setTimeout(resolve, 300))
  rmSync('lock')
})
`,
    )
  p.configure({ parallel: false })
  const r = p.ubq()
  assert.equal(r.last, 'pass: 3 tests', r.out)
  p.configure({ parallel: 0 })
  assert.contains(
    p.ubq().err,
    '"ubq.parallel" in package.json must be true, false, a count of test files, such as 4, or a percentage of the CPUs, such as "50%"',
  )
})

test('UBQ_PARALLEL replaces the parallel key', () => {
  const before = config().parallel
  cleanup(() => void (config().parallel = before))
  const cpus = availableParallelism()
  const limit = (parallel: Parallel | undefined, text?: string, usual?: number): number => {
    config().parallel = parallel
    env({ UBQ_PARALLEL: text })
    return fileLimit(usual)
  }
  assert.equal(limit(undefined), cpus + 1)
  assert.equal(limit(true), cpus + 1)
  assert.equal(limit(undefined, undefined, 3), 3)
  assert.equal(limit(false), 1)
  assert.equal(limit(4), 4)
  assert.equal(limit('100%'), cpus)
  assert.equal(limit('50%'), Math.max(1, Math.floor(cpus / 2)))
  // At least one.
  assert.equal(limit('0.1%'), 1)
  assert.equal(limit(false, '2'), 2)
  assert.equal(limit(4, '200%'), cpus * 2)
  assert.equal(limit(4, 'true'), cpus + 1)
  assert.equal(limit(4, 'false'), 1)
  assert.equal(limit(4, ''), 4)
  for (const bad of ['0', 'many', '-1', '1.5'])
    assert.throws(() => limit(4, bad), {
      message: `UBQ_PARALLEL must be true, false, a count of test files, such as 4, or a percentage of the CPUs, such as 50%, not "${bad}"`,
    })
})

test('a run keeps to the count of the parallel key, and to UBQ_PARALLEL', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const log = join(p.dir, 'log.txt')
  for (let i = 0; i < 5; i++)
    writeFileSync(
      join(p.dir, `f${i}.test.ts`),
      `import { appendFileSync, readFileSync } from 'node:fs'
import { assert, test } from 'ubqtest'
test('t', { timeout: 60_000 }, async () => {
  appendFileSync('log.txt', '+')
  // The first files wait for a second one, so that two run at once.
  for (let n = 0; process.env.PAIR && n < 300 && readFileSync('log.txt', 'utf8').split('+').length < 3; n++)
    await new Promise(resolve => setTimeout(resolve, 100))
  await new Promise(resolve => setTimeout(resolve, 100))
  appendFileSync('log.txt', '-')
  assert(true)
})
`,
    )
  /** The most test files that ran at once. */
  const most = (): number => {
    writeFileSync(log, '')
    const r = p.ubq()
    assert.equal(r.last, 'pass: 5 tests', r.out + r.err)
    let now = 0
    return Math.max(...[...readFileSync(log, 'utf8')].map(sign => (now += sign === '+' ? 1 : -1)))
  }
  env({ UBQ_PARALLEL: undefined, PAIR: '1' })
  p.configure({ parallel: 2 })
  assert.equal(most(), 2)
  env({ UBQ_PARALLEL: '1', PAIR: undefined })
  assert.equal(most(), 1)
  env({ UBQ_PARALLEL: 'x' })
  const bad = p.ubq()
  assert.equal(bad.code, 4)
  assert.contains(bad.err, 'UBQ_PARALLEL must be')
})

test('a test that emits beforeExit or a signal goes on, and a last test that never settles, on Node, Bun, and Deno', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  // Code that sends data before the process ends has a listener of
  // the event, and its test emits the event.
  writeFileSync(
    join(p.dir, 'exit.test.ts'),
    `import { assert, test } from 'ubqtest'
test('emits beforeExit', async () => {
  let n = 0
  const listener = () => n++
  process.on('beforeExit', listener)
  process.emit('beforeExit', 0)
  process.emit('beforeExit', 0)
  process.off('beforeExit', listener)
  await new Promise(done => setTimeout(done, 1))
  assert.equal(n, 2)
})
test('emits a signal', () => {
  let n = 0
  const listener = () => n++
  process.on('SIGTERM', listener)
  process.emit('SIGTERM')
  process.off('SIGTERM', listener)
  assert.equal(n, 1)
})
// The last test of the file never settles: one failure, and no
// error of the file.
test('never settles', async () => {
  await new Promise(() => {})
})
`,
  )
  for (const [runtime, args] of [
    ['node', []],
    ['bun', []],
    ['deno', ['run', '-A']],
  ] as const) {
    if (spawnSync(runtime, ['--version']).status !== 0) continue
    // Deno on Windows does not call a listener of an emitted signal.
    if (runtime === 'deno' && process.platform === 'win32') continue
    const r = spawnSync(runtime, [...args, cli, 'exit.test.ts'], { cwd: p.dir, encoding: 'utf8' })
    assert.match(
      r.stdout,
      /^FAIL exit\.test\.ts > never settles\n[^]*\nfail: 1 failed, 2 passed /,
      runtime + r.stdout + r.stderr,
    )
  }
})

test('an async test and an async hook, with a global Promise that a library replaced', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  // zone.js replaces the global Promise. An async function still
  // returns a promise of the runtime.
  writeFileSync(
    join(p.dir, 'zone.test.ts'),
    `import { assert, beforeEach, test } from 'ubqtest'
const Real = Promise
globalThis.Promise = class Other<T> extends Real<T> {} as never
let ready = false
beforeEach(async () => {
  await new Real(done => setTimeout(done, 1))
  ready = true
})
test('async', async () => {
  await new Real(done => setTimeout(done, 1))
  assert(ready)
})
`,
  )
  const r = ubqIn(p.dir)(['zone.test.ts'])
  assert.deepEqual(r.out, ['pass: 1 test'])
})

test('a test file that a vitest worker loads is an error, and writes no run', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  writeFileSync(
    join(p.dir, 'old.ts'),
    `;(globalThis as { __vitest_worker__?: unknown }).__vitest_worker__ = {}
await import('ubqtest').catch((error: Error) => console.log(error.message))
`,
  )
  const r = spawnSync('node', ['old.ts'], { cwd: p.dir, encoding: 'utf8' })
  assert.match(r.stdout, /^vitest loaded a test file of ubq\. Run it with ubq/)
  // No store: the file wrote no run.
  assert(!readdirSync(p.dir).includes('.ubq'))
})
