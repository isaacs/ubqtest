// The `pretest`, `posttest`, and `service` keys: commands before
// and after the tests, and a process that runs while they run.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { assert, cleanup, test } from 'ubqtest'
import { cli, project, remove } from './setup.ts'

const PASS = "import { assert, test } from 'ubqtest'\ntest('p', () => assert(true))\n"
const signals = { skip: process.platform === 'win32' && 'Windows has no signals' }

const setup = () => {
  const p = project()
  cleanup(() => remove(p.dir))
  writeFileSync(join(p.dir, 'p.test.ts'), PASS)
  return p
}

/** True if the process exists. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('pretest and posttest run before and after the tests', () => {
  const p = setup()
  writeFileSync(join(p.dir, 'pre.js'), "import { writeFileSync } from 'node:fs'\nwriteFileSync('pre', '1')\n")
  writeFileSync(join(p.dir, 'post.js'), "import { writeFileSync } from 'node:fs'\nwriteFileSync('post', '1')\n")
  writeFileSync(
    join(p.dir, 'order.test.ts'),
    "import { existsSync } from 'node:fs'\nimport { assert, test } from 'ubqtest'\ntest('pretest ran', () => assert.deepEqual([existsSync('pre'), existsSync('post')], [true, false]))\n",
  )
  p.configure({ pretest: 'node pre.js', posttest: 'node post.js' })
  // One file runs in a child process too: posttest waits for it.
  const one = p.ubq('order.test.ts')
  assert.deepEqual([one.code, one.last], [0, 'pass: 1 test'], one.out + one.err)
  assert.equal(existsSync(join(p.dir, 'post')), true)

  // A failed pretest: no test runs, and posttest still runs.
  remove(join(p.dir, 'post'))
  writeFileSync(join(p.dir, 'fail.js'), "console.log('no database')\nprocess.exit(3)\n")
  p.configure({ pretest: 'node fail.js', posttest: 'node post.js' })
  const failed = p.ubq('order.test.ts', 'p.test.ts')
  assert.equal(failed.code, 4)
  assert.equal(failed.out, '')
  assert.equal(failed.err, 'ubq: "ubq.pretest" in package.json (node fail.js) ended with exit code 3:\n  no database\n')
  assert.equal(existsSync(join(p.dir, 'post')), true)

  // A failed posttest fails a run that passed.
  writeFileSync(join(p.dir, 'quiet.js'), 'process.exit(1)\n')
  p.configure({ posttest: 'node quiet.js' })
  const post = p.ubq('p.test.ts')
  assert.deepEqual([post.code, post.last], [4, 'pass: 1 test'])
  assert.equal(post.err, 'ubq: "ubq.posttest" in package.json (node quiet.js) ended with exit code 1\n')

  p.configure({ service: '' })
  assert.match(p.ubq('p.test.ts').err, /"ubq\.service" in package\.json must be a command that writes one line/)
})

test('the first line of the service is UBQ_SERVICE_OUTPUT, and the service stops after the run', () => {
  const p = setup()
  writeFileSync(
    join(p.dir, 'service.js'),
    [
      "import { writeFileSync } from 'node:fs'",
      "process.on('SIGHUP', () => { writeFileSync('stopped', 'SIGHUP'); process.exit(0) })",
      'console.log(\'{"port":1234}\\nmore\')',
      'setInterval(() => {}, 1000)',
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(p.dir, 'env.test.ts'),
    "import { assert, test } from 'ubqtest'\ntest('env', () => assert.equal(process.env.UBQ_SERVICE_OUTPUT, '{\"port\":1234}'))\n",
  )
  p.configure({ service: 'node service.js' })
  for (const files of [['env.test.ts'], ['env.test.ts', 'p.test.ts']]) {
    remove(join(p.dir, 'stopped'))
    const r = p.ubq(...files)
    assert.equal(r.code, 0, r.out + r.err)
    assert.equal(r.err, '')
    // Windows has no signals: the service has no chance to write.
    if (process.platform !== 'win32') assert.equal(readFileSync(join(p.dir, 'stopped'), 'utf8'), 'SIGHUP')
  }
})

test('a service that does not stop at SIGHUP gets SIGTERM, then SIGKILL', signals, () => {
  const p = setup()
  writeFileSync(
    join(p.dir, 'service.js'),
    [
      "import { appendFileSync, writeFileSync } from 'node:fs'",
      "writeFileSync('pid', String(process.pid))",
      "for (const signal of ['SIGHUP', 'SIGTERM']) process.on(signal, () => appendFileSync('signals', signal + ' '))",
      "console.log('ready')",
      'setInterval(() => {}, 1000)',
      '',
    ].join('\n'),
  )
  p.configure({ service: 'node service.js' })
  const r = p.ubq('p.test.ts')
  assert.equal(r.code, 0, r.out + r.err)
  assert.equal(readFileSync(join(p.dir, 'signals'), 'utf8'), 'SIGHUP SIGTERM ')
  assert.equal(alive(+readFileSync(join(p.dir, 'pid'), 'utf8')), false)
})

test('a service that ends before the tests end: a warning with its output', () => {
  const p = setup()
  writeFileSync(
    join(p.dir, 'service.js'),
    [
      "import { existsSync, writeFileSync } from 'node:fs'",
      "console.log('ready')",
      'const wait = () => {',
      "  if (!existsSync('go')) return setTimeout(wait, 20)",
      "  console.log('more')",
      '  setTimeout(crash, 300)',
      '}',
      'const crash = () => {',
      "  writeFileSync('crashed', '1')",
      "  process.stderr.write('lost\\n' + 'x'.repeat(70_000) + '\\noops\\n', () => (process.platform === 'win32' ? process.exit(3) : process.kill(0, 'SIGKILL')))",
      '}',
      'wait()',
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(p.dir, 'crash.test.ts'),
    [
      "import { existsSync, writeFileSync } from 'node:fs'",
      "import { setTimeout } from 'node:timers/promises'",
      "import { assert, test } from 'ubqtest'",
      "test('crash', { timeout: 10_000 }, async () => {",
      "  writeFileSync('go', '1')",
      "  while (!existsSync('crashed')) await setTimeout(20)",
      '  await setTimeout(500)',
      '  assert(true)',
      '})',
      '',
    ].join('\n'),
  )
  p.configure({ service: 'node service.js' })
  const r = p.ubq('crash.test.ts')
  assert.equal(r.code, 0, r.out + r.err)
  const how = process.platform === 'win32' ? 'exit code 3' : 'signal SIGKILL'
  // The warning shows the end of the log, and the log has all of it.
  assert.equal(
    r.err.replace(/x{4000,}/, 'x...'),
    `ubq: warning: "ubq.service" in package.json (node service.js) ended with ${how} before the tests ended. Its output is in .ubq/service.log:\n  x...\n  oops\n`,
  )
  assert.equal(
    readFileSync(join(p.dir, '.ubq/service.log'), 'utf8'),
    `ready\nmore\nlost\n${'x'.repeat(70_000)}\noops\n`,
  )
})

test('a service that ends before its first line fails the run', () => {
  const p = setup()
  writeFileSync(join(p.dir, 'service.js'), "process.stdout.write('half')\nprocess.exitCode = 2\n")
  p.configure({ service: 'node service.js' })
  const r = p.ubq('p.test.ts')
  assert.deepEqual([r.code, r.out], [4, ''])
  assert.equal(
    r.err,
    'ubq: "ubq.service" in package.json (node service.js) ended with exit code 2 before it wrote a line to stdout. Its output is in .ubq/service.log:\n  half\n',
  )
})

test('a service that writes no line in 30 seconds fails the run', { timeout: 60_000 }, () => {
  const p = setup()
  writeFileSync(
    join(p.dir, 'service.js'),
    "import { writeFileSync } from 'node:fs'\nwriteFileSync('pid', String(process.pid))\nsetInterval(() => {}, 1000)\n",
  )
  p.configure({ service: 'node service.js' })
  const r = p.ubq('p.test.ts')
  assert.deepEqual([r.code, r.out], [4, ''])
  assert.equal(
    r.err,
    'ubq: "ubq.service" in package.json (node service.js) did not write a line to stdout in 30 seconds. Its output is in .ubq/service.log\n',
  )
  assert.equal(alive(+readFileSync(join(p.dir, 'pid'), 'utf8')), false)
})

test('Ctrl-C stops the run, and posttest runs', signals, async () => {
  const p = setup()
  writeFileSync(join(p.dir, 'post.js'), "import { writeFileSync } from 'node:fs'\nwriteFileSync('post', '1')\n")
  writeFileSync(
    join(p.dir, 'wait.test.ts'),
    "import { writeFileSync } from 'node:fs'\nimport { test } from 'ubqtest'\ntest('waits', () => {\n  writeFileSync('started', '')\n  return new Promise(r => setTimeout(r, 10_000))\n})\n",
  )
  p.configure({ posttest: 'node post.js' })
  const child = spawn('node', [cli, 'wait.test.ts', 'p.test.ts'], { cwd: p.dir, env: { ...process.env, CI: '' } })
  const closed = new Promise(r => child.on('close', r))
  while (!existsSync(join(p.dir, 'started'))) await setTimeout(20)
  process.kill(child.pid!, 'SIGINT')
  assert.equal(await closed, 130)
  assert.equal(readFileSync(join(p.dir, 'post'), 'utf8'), '1')
})
