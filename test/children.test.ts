// Coverage of the processes that a test starts.
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, test } from 'ubqtest'
import { cli, project } from './setup.ts'

const bun = spawnSync('bun', ['--version']).status === 0
const deno = spawnSync('deno', ['--version']).status === 0

/** A project with a command, a server, and tests that start them. */
const make = () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true, force: true }))
  mkdirSync(join(p.dir, 'lib'))
  mkdirSync(join(p.dir, 'test'))
  writeFileSync(
    join(p.dir, 'lib/cli.ts'),
    `import { greet } from './greet.ts'
const [name] = process.argv.slice(2)
if (!name) {
  console.error('usage: cli <name>')
  process.exit(2)
}
console.log(greet(name))
`,
  )
  writeFileSync(
    join(p.dir, 'lib/greet.ts'),
    "export const greet = (name: string): string => (name === 'x' ? 'no' : `hello ${name}`)\nexport const never = (): number => 0\n",
  )
  writeFileSync(
    join(p.dir, 'lib/server.ts'),
    `import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { greet } from './greet.ts'
const server = createServer((req, res) => {
  if (req.url === '/x') return res.end(greet('x'))
  res.end(greet('server'))
}).listen(0, () => console.log((server.address() as AddressInfo).port))
`,
  )
  return p
}
const lines = (text: string): string[] => text.trimEnd().split('\n')

test('the code of a child process is coverage of the test that started it', () => {
  const p = make()
  writeFileSync(
    join(p.dir, 'test/cli.test.ts'),
    `import { spawn, spawnSync } from 'node:child_process'
import { assert, cleanup, test } from 'ubqtest'

test('the command greets', () => {
  assert.equal(spawnSync('node', ['lib/cli.ts', 'a'], { encoding: 'utf8' }).stdout, 'hello a\\n')
})
test('a child with a new environment', () => {
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }
  assert.equal(spawnSync('node', ['lib/cli.ts'], { env }).status, 2)
})
test('a server that the test stops', async () => {
  const child = spawn('node', ['lib/server.ts'], { stdio: ['ignore', 'pipe', 'inherit'] })
  cleanup(async () => {
    // Windows has no signal that a process can catch. The child
    // writes its counts on a timer.
    if (process.platform === 'win32') await new Promise(done => setTimeout(done, 2000))
    await new Promise(done => child.on('close', done).kill())
  })
  const port = await new Promise(done => child.stdout.once('data', data => done(+String(data))))
  assert.equal(await (await fetch(\`http://localhost:\${port}/\`)).text(), 'hello server')
})
`,
  )
  assert.equal(p.ubq().last, 'pass: 3 tests')
  assert.deepEqual(lines(p.ubq('uncovered').out), [
    "lib/greet.ts:1:62  ? 'no'",
    'lib/greet.ts:2:22  (): number => 0',
    "lib/server.ts:5:25  return res.end(greet('x'))",
    '3 uncovered ranges in 2 of the 3 files that tests ran',
  ])
  assert.deepEqual(lines(p.ubq('covers', 'lib/cli.ts:4').out), ['test/cli.test.ts > a child with a new environment'])
  assert.deepEqual(lines(p.ubq('covers', 'lib/cli.ts:7').out), [
    'test/cli.test.ts > a child with a new environment',
    'test/cli.test.ts > the command greets',
  ])
  assert.deepEqual(lines(p.ubq('covers', 'lib/server.ts:6').out), ['test/cli.test.ts > a server that the test stops'])
  // A change to code that only a child runs selects the test of that child.
  writeFileSync(
    join(p.dir, 'lib/cli.ts'),
    `import { greet } from './greet.ts'
const [name] = process.argv.slice(2)
if (!name) {
  console.error('usage: cli <name>')
  process.exit(2)
}
console.log(greet(name) + '!')
`,
  )
  assert.deepEqual(
    lines(p.ubq('--changed').out.replace(/ \(run \d+[^)]*\)\n$/, '')).filter(line => /^(changed|FAIL|fail)/.test(line)),
    ['changed: lib/cli.ts', 'FAIL test/cli.test.ts > the command greets', 'fail: 1 failed, 1 passed, 1 not selected'],
  )
})

/** A project with a child that runs code after its test ended, and a child with an old copy of the environment. */
const late = () => {
  const p = make()
  writeFileSync(
    join(p.dir, 'lib/late.ts'),
    `const late = (): number => 5
console.log('ready')
setTimeout(() => {
  console.log(late())
}, 1500)
`,
  )
  writeFileSync(
    join(p.dir, 'test/late.test.ts'),
    `import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { assert, test } from 'ubqtest'

test('starts the child', async () => {
  const child = spawn('node', ['lib/late.ts'], { stdio: ['ignore', 'pipe', 'inherit'] })
  const line = await new Promise(done => child.stdout.once('data', done))
  assert.equal(String(line).trim(), 'ready')
  // The child writes its first counts in this time. The store adds
  // the later counts of the same file to them.
  await sleep(600)
})
test('a different test', async () => {
  await sleep(1500)
  assert.equal(1, 1)
})
let env: NodeJS.ProcessEnv
test('copies the environment', () => {
  env = { ...process.env }
  assert(env.UBQ_CHILD_COVERAGE)
})
test('a copy of the environment from an earlier test', async () => {
  const child = spawn('node', ['lib/cli.ts', 'a'], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  const line = await new Promise(done => child.stdout.once('data', done))
  assert.equal(String(line).trim(), 'hello a')
  await new Promise(done => child.on('close', done))
})
`,
  )
  return p
}
/** Checks the test of the first statement and of the timer of the child, and the test of the copy. */
const checkLate = (p: ReturnType<typeof make>, copy: string): void => {
  for (const line of [2, 4])
    assert.deepEqual(lines(p.ubq('covers', `lib/late.ts:${line}`).out), ['test/late.test.ts > starts the child'])
  assert.deepEqual(lines(p.ubq('covers', 'lib/cli.ts:7').out), [`test/late.test.ts > ${copy}`])
}

test('the code that a child runs after its test ended is coverage of that test', () => {
  const p = late()
  assert.equal(p.ubq().last, 'pass: 4 tests')
  checkLate(p, 'a copy of the environment from an earlier test')
})

test(
  'with the runner on Deno, a child with an old copy of the environment has the test of the copy',
  { skip: !deno && 'deno is not installed' },
  () => {
    const p = late()
    const r = spawnSync('deno', ['run', '-A', cli], { cwd: p.dir, encoding: 'utf8', env: { ...process.env, CI: '' } })
    assert.match(r.stdout, /^pass: 4 tests/m, r.stdout + r.stderr)
    checkLate(p, 'copies the environment')
  },
)

test('a test turns off coverage in a child and the processes below it', () => {
  const p = make()
  writeFileSync(
    join(p.dir, 'test/off.test.ts'),
    `import { execSync, spawn, spawnSync } from 'node:child_process'
import { assert, test } from 'ubqtest'

const env = { ...process.env, UBQ_CHILD_COVERAGE: '0' }
const options = (code: string) => spawnSync('node', ['-e', code], { encoding: 'utf8', env }).stdout
test('the child', async () => {
  assert.equal(spawnSync('node', ['lib/cli.ts', 'a'], { encoding: 'utf8', env }).stdout, 'hello a\\n')
  const child = spawn('node', ['lib/cli.ts', 'b'], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  assert.equal(String(await new Promise(done => child.stdout.once('data', done))), 'hello b\\n')
  assert.equal(execSync('node lib/cli.ts c', { encoding: 'utf8', env }), 'hello c\\n')
  const has = "String(process.env.NODE_OPTIONS).includes('child-preload')"
  assert.equal(options(\`console.log(\${has})\`), 'false\\n')
  const below = \`require('child_process').spawnSync('node', ['-p', "\${has}"], { env: { PATH: process.env.PATH } }).stdout\`
  assert.equal(options(\`process.stdout.write(\${below})\`), 'false\\n')
})
`,
  )
  const r = p.ubq()
  assert.equal(r.last, 'pass: 1 test', r.out)
  assert.deepEqual(lines(p.ubq('covers', 'lib/cli.ts:7').out), ['no test ran lib/cli.ts:7'])
  // The options of the child keep each option that is not of ubq.
  // On Deno, ubq does not change the options that a spawn gets.
  if (process.versions.deno) return
  const env = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS} --no-deprecation`, UBQ_CHILD_COVERAGE: '0' }
  const child = spawnSync('node', ['-p', '[process.env.NODE_OPTIONS, process.env.BUN_OPTIONS]'], {
    encoding: 'utf8',
    env,
  })
  assert.equal(child.stdout, "[ '--no-deprecation', undefined ]\n")
})

test('a CommonJS child, and a child with a require hook for .ts files', () => {
  const p = make()
  mkdirSync(join(p.dir, 'cjs'))
  // No type: Node finds the type of each module from its source.
  writeFileSync(join(p.dir, 'cjs/package.json'), '{}\n')
  // As the hook of tsx/cjs does: it gives the file to Node as CommonJS.
  writeFileSync(
    join(p.dir, 'cjs/hook.cjs'),
    `const { readFileSync } = require('node:fs')
require.extensions['.ts'] = (module, file) =>
  module._compile(readFileSync(file, 'utf8').replace(/^import \\* as (\\w+) from ('[^']*')/gm, 'const $1 = require($2)'), file)
`,
  )
  writeFileSync(
    join(p.dir, 'cjs/solo.ts'),
    "import * as path from 'node:path'\nconsole.log(path.basename('a/b'), typeof require === 'function' ? 'cjs' : 'esm')\n",
  )
  writeFileSync(join(p.dir, 'cjs/main.ts'), "const n: number = 1\nconsole.log('main', n, typeof require)\n")
  writeFileSync(join(p.dir, 'cjs/main.js'), "console.log('main', typeof require)\n")
  writeFileSync(
    join(p.dir, 'test/cjs.test.ts'),
    `import { spawnSync } from 'node:child_process'
import { assert, test } from 'ubqtest'

const run = (...args: string[]) => {
  const r = spawnSync('node', args, { encoding: 'utf8' })
  assert.equal(r.stderr, '')
  return r.stdout
}
test('the hook', () => {
  assert.equal(run('-r', './cjs/hook.cjs', 'cjs/solo.ts'), 'b cjs\\n')
})
test('the main modules', () => {
  assert.equal(run('cjs/main.ts'), 'main 1 function\\n')
  assert.equal(run('cjs/main.js'), 'main function\\n')
})
`,
  )
  const r = p.ubq()
  assert.equal(r.last, 'pass: 2 tests', r.out)
  assert.deepEqual(lines(p.ubq('covers', 'cjs/main.ts:2').out), ['test/cjs.test.ts > the main modules'])
  assert.deepEqual(lines(p.ubq('covers', 'cjs/main.js:1').out), ['test/cjs.test.ts > the main modules'])
})

test('a Deno child, and a Node child with the runner on Deno', { skip: !deno && 'deno is not installed' }, () => {
  const p = make()
  writeFileSync(
    join(p.dir, 'test/deno.test.ts'),
    `import { spawnSync } from 'node:child_process'
import { assert, test } from 'ubqtest'

test('deno run', () => {
  const r = spawnSync('deno', ['run', '-A', 'lib/cli.ts', 'a'], { encoding: 'utf8' })
  assert.equal(r.stdout, 'hello a\\n', r.stderr)
})
test('node', () => {
  const r = spawnSync('node', ['lib/cli.ts', 'b'], { encoding: 'utf8' })
  assert.equal(r.stdout, 'hello b\\n', r.stderr)
})
`,
  )
  // The first start of Deno on a CI machine with much load takes
  // more than the default limit of a test.
  p.configure({ timeout: 30_000 })
  const first = p.ubq()
  assert.equal(first.last, 'pass: 2 tests', first.out)
  const r = spawnSync('deno', ['run', '-A', cli], { cwd: p.dir, encoding: 'utf8', env: { ...process.env, CI: '' } })
  assert.match(r.stdout, /^pass: 2 tests/m, r.stdout + r.stderr)
})

test('a child that replaces Symbol.for while it loads a module', () => {
  const p = make()
  mkdirSync(join(p.dir, 'node_modules/dep'), { recursive: true })
  writeFileSync(join(p.dir, 'node_modules/dep/index.js'), 'module.exports = 42\n')
  // As miniflare does while it loads source-map-support.
  writeFileSync(
    join(p.dir, 'lib/child.cjs'),
    `const original = Symbol.for
Symbol.for = key => {
  if (key !== 'only/this') throw new Error('unexpected key ' + key)
  return Symbol(key)
}
try {
  console.log(require('dep'))
} finally {
  Symbol.for = original
}
`,
  )
  writeFileSync(
    join(p.dir, 'test/child.test.ts'),
    `import { spawnSync } from 'node:child_process'
import { assert, test } from 'ubqtest'

test('the child', () => {
  const r = spawnSync('node', ['lib/child.cjs'], { encoding: 'utf8' })
  assert.equal(r.stdout, '42\\n', r.stderr)
})
`,
  )
  assert.equal(p.ubq().last, 'pass: 1 test')
})

test('a child process on Bun has coverage too', { skip: !bun && 'bun is not installed' }, () => {
  const p = make()
  writeFileSync(
    join(p.dir, 'test/bun.test.ts'),
    `import { spawnSync } from 'node:child_process'
import { assert, test } from 'ubqtest'

test('the command on bun', () => {
  assert.equal(spawnSync('bun', ['lib/cli.ts', 'x'], { encoding: 'utf8' }).stdout, 'no\\n')
})
`,
  )
  assert.equal(p.ubq().last, 'pass: 1 test')
  assert.deepEqual(lines(p.ubq('covers', 'lib/cli.ts:7').out), ['test/bun.test.ts > the command on bun'])
})

test('a Bun subcommand in a child', { skip: !bun && 'bun is not installed' }, () => {
  const p = make()
  writeFileSync(
    join(p.dir, 'test/build.test.ts'),
    `import { spawnSync } from 'node:child_process'
import { assert, test } from 'ubqtest'

test('bun build', () => {
  const r = spawnSync('bun', ['build', 'lib/greet.ts', '--target=bun'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
})
`,
  )
  assert.equal(p.ubq().last, 'pass: 1 test')
})

test('a CommonJS child on Bun', { skip: !bun && 'bun is not installed' }, () => {
  const p = make()
  writeFileSync(join(p.dir, 'lib/dep.cjs'), 'module.exports = 42\n')
  writeFileSync(join(p.dir, 'lib/app.cjs'), "console.log('ok', require('./dep.cjs'))\n")
  writeFileSync(
    join(p.dir, 'test/cjs.test.ts'),
    `import { spawnSync } from 'node:child_process'
import { assert, test } from 'ubqtest'

test('bun app.cjs', () => {
  const r = spawnSync('bun', ['lib/app.cjs'], { encoding: 'utf8' })
  assert.equal(r.stdout, 'ok 42\\n', r.stderr)
})
`,
  )
  assert.equal(p.ubq().last, 'pass: 1 test')
})

test(
  'with the runner on Bun, a child with a new environment has coverage too',
  { skip: !bun && 'bun is not installed' },
  () => {
    const p = make()
    writeFileSync(
      join(p.dir, 'test/env.test.ts'),
      `import { spawnSync } from 'node:child_process'
import { assert, test } from 'ubqtest'

const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }
test('a function of Node', () => {
  assert.equal(spawnSync('node', ['lib/cli.ts'], { env }).status, 2)
})
test('a function of Bun', () => {
  assert.equal(Bun.spawnSync(['node', 'lib/cli.ts'], { env }).exitCode, 2)
})
`,
    )
    const r = spawnSync('bun', [cli], { cwd: p.dir, encoding: 'utf8', env: { ...process.env, CI: '' } })
    assert.match(r.stdout, /^pass: 2 tests/m)
    assert.deepEqual(lines(p.ubq('covers', 'lib/cli.ts:4').out), [
      'test/env.test.ts > a function of Bun',
      'test/env.test.ts > a function of Node',
    ])
  },
)
