// `ubq mutate`: the mutation check.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { assert, cleanup, test } from 'ubqtest'
import { project } from './setup.ts'

// The load hook of the counters loads the parser with `require`,
// while this file loads. A static import of the same module from
// this file is an error in Node (a cycle of `require` and `import`).
// Deno cannot load this module with `require`.
const { mutants }: typeof import('../src/instrument.ts') = process.versions.deno
  ? await import('../src/instrument.ts')
  : createRequire(import.meta.url)('../src/instrument.ts')

const SOURCE = `export const price = (cents: number, coupon?: string): number => {
  if (coupon === 'FIVEOFF') return Math.max(0, cents - 500)
  return cents
}
export const never = (): boolean => !price(1)
`
const TEST = `import { assert, test } from 'ubqtest'
import { price } from './src/price.ts'

test('no coupon', () => {
  assert.equal(price(700), 700)
})
test('five off', () => {
  assert.equal(price(1200, 'FIVEOFF'), 700)
})
`

test('the changes of a source: operators, numbers, booleans, and not types', () => {
  const list = mutants(
    `const a: 0 | 1 = x === 1 ? 0 : (y as number) + 2 // a - b
const b = !a && { 1: true }[1] /* || */ || import('./x.ts')
`,
    'a.ts',
  )
  assert(list)
  assert.deepEqual(
    list.map(m => `${m.line}:${m.column} ${m.from} ${m.text}`),
    [
      '1:20 === !==',
      '1:24 1 0',
      '1:28 0 1',
      '1:46 + -',
      '1:48 2 0',
      '2:11 ! ',
      '2:14 && ||',
      '2:22 true false',
      '2:29 1 0',
      '2:41 || &&',
    ],
  )
  assert.equal(mutants('const = 1', 'a.ts'), undefined)
  assert.equal(mutants('const = 1', 'a.mjs'), undefined)
})

test('a change in code that the tests run only in a child process does not survive', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'src'), { recursive: true })
  writeFileSync(
    join(p.dir, 'src/tool.ts'),
    "export const sign = (n: number): string => (n === 1 ? 'one' : 'other')\nconsole.log(sign(Number(process.argv[2])))\n",
  )
  // The child gets the environment of the test, or a new one.
  const sync = (options: string): string =>
    `const run = async (n: string): Promise<string> => execFileSync(process.execPath, ['src/tool.ts', n], ${options}).trim()`
  const forms = [
    sync("{ encoding: 'utf8' }"),
    sync("{ encoding: 'utf8', env: {} }"),
    `const run = async (n: string): Promise<string> => {
  const child = spawn(process.execPath, ['src/tool.ts', n], { env: {} })
  let out = ''
  child.stdout.setEncoding('utf8').on('data', chunk => (out += chunk))
  await once(child, 'close')
  return out.trim()
}`,
  ]
  for (const form of forms) {
    writeFileSync(
      join(p.dir, 'tool.test.ts'),
      `import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { assert, test } from 'ubqtest'

${form}
test('one', async () => assert.equal(await run('1'), 'one'))
test('two', async () => assert.equal(await run('2'), 'other'))
`,
    )
    assert.equal(p.ubq('tool.test.ts').last, 'pass: 2 tests', form)
    const r = p.ubq('mutate', 'src/tool.ts')
    assert.deepEqual([r.code, r.out.trimEnd().split('\n').at(-1)], [0, 'mutate: 0 of 3 changes survived'], form + r.out)
  }
})

test('mutate lists each change that no test fails for, and does not change the file', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'src'), { recursive: true })
  writeFileSync(join(p.dir, 'src/price.ts'), SOURCE)
  writeFileSync(join(p.dir, 'price.test.ts'), TEST)
  assert.deepEqual([p.ubq('mutate', 'src/price.ts').code, p.ubq('price.test.ts').last], [4, 'pass: 2 tests'])
  /** The summary of a check. */
  const mutate = (...args: string[]) =>
    p
      .ubq('mutate', ...args)
      .out.trimEnd()
      .split('\n')
      .at(-1)
  const r = p.ubq('mutate', 'src/price.ts')
  assert.deepEqual([r.code, r.err], [0, ''])
  assert.deepEqual(r.out.split('\n'), [
    'SURVIVED src/price.ts:2:45',
    "  > if (coupon === 'FIVEOFF') return Math.max(0, cents - 500)",
    '  with 0 changed to 1, no test failed',
    '  tests that run this code (1), the closest first: price.test.ts > five off (price.test.ts:7).',
    '',
    'For each change: add an assertion that the change breaks to the first test, or a new test next to it.',
    'mutate: 1 of 4 changes survived, 2 more are in code that no passing test runs (ubq uncovered)',
    '',
  ])
  assert.equal(mutate('src/price.ts:3'), 'mutate: 0 of 0 changes survived')
  assert.equal(readFileSync(join(p.dir, 'src/price.ts'), 'utf8'), SOURCE)
  // The check does not add runs to the store.
  assert.equal(p.ubq('failures').last, 'pass: 2 tests')

  // A test for the missing case, and the change does not survive.
  writeFileSync(
    join(p.dir, 'price.test.ts'),
    TEST + "test('not below zero', () => {\n  assert.equal(price(300, 'FIVEOFF'), 0)\n})\n",
  )
  p.ubq('price.test.ts')
  assert.equal(
    mutate('src/price.ts'),
    'mutate: 0 of 4 changes survived, 2 more are in code that no passing test runs (ubq uncovered)',
  )

  // The stored lines must be the lines of the file.
  writeFileSync(join(p.dir, 'src/price.ts'), '\n' + SOURCE)
  assert.equal(
    p.ubq('mutate', 'src/price.ts').err,
    'ubq: src/price.ts changed after the last run of its tests. Run them first: ubq --changed\n',
  )
  assert.equal(p.ubq('mutate').code, 4)

  // On Bun, with its own load hook.
  if (spawnSync('bun', ['--version']).status === 0) {
    writeFileSync(join(p.dir, 'src/price.ts'), SOURCE)
    writeFileSync(join(p.dir, 'price.test.ts'), TEST)
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
    const bun = (...args: string[]) => spawnSync('bun', [cli, ...args], { cwd: p.dir, encoding: 'utf8' }).stdout
    bun('price.test.ts', 'pass.ts')
    assert.equal(
      bun('mutate', 'src/price.ts').split('\n').at(-2),
      'mutate: 1 of 4 changes survived, 2 more are in code that no passing test runs (ubq uncovered)',
    )
  }
})

test('mutate with more than one file: the order of the report, a long line, a test that fails, and wrong arguments', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'lib'))
  writeFileSync(
    join(p.dir, 'lib/a.ts'),
    `export const LIMIT = 10
export const over = (n: number): boolean => n > LIMIT
export const label = (n: number): string => (n === 0 ? 'none' : n === 1 ? 'one' : 'many') + ' items in the list of things that the function counts for the caller'
`,
  )
  writeFileSync(
    join(p.dir, 'lib/b.ts'),
    'export const twice = (n: number): number => n * 2\nexport const sign = (n: number): number => {\n  if (n < 0) return -1\n  return 1\n}\n',
  )
  // Assertions that pass for each change, and a test that fails with no change.
  writeFileSync(
    join(p.dir, 'm.test.ts'),
    `import { assert, test } from 'ubqtest'
import { label, over } from './lib/a.ts'
import { sign, twice } from './lib/b.ts'
test('weak', () => {
  assert.equal(typeof over(100), 'boolean')
  assert.match(label(5), /items/)
  assert.equal(typeof twice(2), 'number')
  assert(sign(5) > 0)
})
test('fails with no change', () => {
  assert.equal(sign(-5), 1)
})
`,
  )
  assert.equal(p.ubq('m.test.ts').last, 'fail: 1 failed, 1 passed')
  const lines = p.ubq('mutate', 'lib/b.ts', 'lib/a.ts').out.trimEnd().split('\n')
  // In the order of the files and of the places, not of the arguments.
  assert.deepEqual(
    lines.filter(line => line.startsWith('SURVIVED')),
    [
      'lib/a.ts:2:47',
      'lib/a.ts:3:48',
      'lib/a.ts:3:52',
      'lib/a.ts:3:67',
      'lib/a.ts:3:71',
      'lib/b.ts:1:47',
      'lib/b.ts:1:49',
      'lib/b.ts:3:9',
      'lib/b.ts:3:11',
    ].map(place => `SURVIVED ${place}`),
  )
  // A source line of more than 100 characters is cut.
  assert.equal(
    lines[6],
    "  > export const label = (n: number): string => (n === 0 ? 'none' : n === 1 ? 'one' : 'many') + ' items …",
  )
  assert.equal(
    lines.at(-1),
    'mutate: 9 of 12 changes survived, 1 more are in code that no passing test runs (ubq uncovered)',
  )
  assert.equal(p.ubq('mutate', 'lib/a.ts:99').out, 'mutate: 0 of 0 changes survived\n')
  assert.deepEqual(
    [p.ubq('mutate', 'lib/nope.ts').code, p.ubq('mutate', 'lib/nope.ts').err],
    [4, 'ubq: no test loaded lib/nope.ts. Run the tests first: ubq\n'],
  )
})

test('a change that removes a "!", in code that runs while the test file loads', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'lib'))
  writeFileSync(join(p.dir, 'lib/c.ts'), 'export const ON = !false\n')
  writeFileSync(
    join(p.dir, 'c.test.ts'),
    "import { assert, test } from 'ubqtest'\nimport { ON } from './lib/c.ts'\ntest('t', () => assert(typeof ON === 'boolean'))\n",
  )
  p.ubq('c.test.ts')
  const out = p.ubq('mutate', 'lib/c.ts').out
  // No test is named, so no line says to add to the first test.
  assert(!out.includes('first test'))
  assert.deepEqual(out.split('\n').slice(0, 5), [
    'SURVIVED lib/c.ts:1:19',
    '  > export const ON = !false',
    '  with ! changed to nothing, no test failed',
    '  test files that run this code while they load, outside of a test: c.test.ts. Call it in a test, and assert on the result.',
    '',
  ])
})

test('a change that only a file error kills runs one more time', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'lib'))
  writeFileSync(join(p.dir, 'lib/half.ts'), 'export const half = (n: number): number => n / 2\n')
  // The process ends early one time: when the marker is not there.
  writeFileSync(
    join(p.dir, 'half.test.ts'),
    `import { existsSync, writeFileSync } from 'node:fs'
import { assert, test } from 'ubqtest'
import { half } from './lib/half.ts'
test('half', () => {
  assert.equal(typeof half(4), 'number')
  if (!existsSync('crashed')) {
    writeFileSync('crashed', '')
    process.exit(1)
  }
})
`,
  )
  writeFileSync(join(p.dir, 'crashed'), '')
  assert.equal(p.ubq('half.test.ts').last, 'pass: 1 test')
  rmSync(join(p.dir, 'crashed'))
  // The first change ends the process. The run again passes.
  assert.equal(p.ubq('mutate', 'lib/half.ts').out.trimEnd().split('\n').at(-1), 'mutate: 2 of 2 changes survived')
  // A change that ends the process each time stays killed.
  writeFileSync(
    join(p.dir, 'half.test.ts'),
    "import { assert, test } from 'ubqtest'\nimport { half } from './lib/half.ts'\ntest('half', () => {\n  assert.equal(typeof half(4), 'number')\n  if (half(4) !== 2) process.exit(1)\n})\n",
  )
  assert.equal(p.ubq('half.test.ts').last, 'pass: 1 test')
  assert.equal(p.ubq('mutate', 'lib/half.ts').out.trimEnd().split('\n').at(-1), 'mutate: 0 of 2 changes survived')
})

test('a change that makes a loop that does not end is killed after two runs', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'lib'))
  writeFileSync(
    join(p.dir, 'lib/steps.ts'),
    'export const steps = (n: number): number => {\n  let i = 0\n  while (i < n) i += 2\n  return i\n}\n',
  )
  writeFileSync(
    join(p.dir, 'steps.test.ts'),
    "import { assert, test } from 'ubqtest'\nimport { steps } from './lib/steps.ts'\ntest('steps', () => assert.equal(steps(4), 4))\n",
  )
  assert.equal(p.ubq('steps.test.ts').last, 'pass: 1 test')
  // `2` changed to `0` never ends: a timeout in each run.
  assert.equal(p.ubq('mutate', 'lib/steps.ts').out.trimEnd().split('\n').at(-1), 'mutate: 0 of 3 changes survived')
})

test('the closest tests of a survivor: the test file of the source, then the tests that run the least code', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'src'), { recursive: true })
  writeFileSync(join(p.dir, 'src/price.ts'), SOURCE)
  writeFileSync(
    join(p.dir, 'src/big.ts'),
    'export const big = (n: number): number => {\n  const a = n + 1\n  const b = a * 2\n  return b - a\n}\n',
  )
  // Three tests run the line, and none checks the lower limit.
  const run = (name: string, extra = '') =>
    `test('${name}', () => {\n  ${extra}assert.equal(price(1200, 'FIVEOFF'), 700)\n})\n`
  writeFileSync(
    join(p.dir, 'other.test.ts'),
    "import { assert, test } from 'ubqtest'\nimport { price } from './src/price.ts'\nimport { big } from './src/big.ts'\n" +
      run('wide', 'big(1)\n  ') +
      run('narrow') +
      run('narrow too') +
      run('more'),
  )
  writeFileSync(
    join(p.dir, 'price.test.ts'),
    "import { assert, test } from 'ubqtest'\nimport { price } from './src/price.ts'\nimport { big } from './src/big.ts'\n" +
      run('own', 'big(1)\n  '),
  )
  assert.equal(p.ubq().code, 0)
  const lines = p.ubq('mutate', 'src/price.ts:2').out.split('\n')
  assert.equal(
    lines[3],
    '  tests that run this code (5), the closest first: price.test.ts > own (price.test.ts:4), other.test.ts > more (other.test.ts:14), other.test.ts > narrow (other.test.ts:8). For all of them: ubq covers src/price.ts:2',
  )
})

test('a change of || or && is killed by a test that stops at the left operand', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'either.ts'),
    'export const either = (a: boolean, b: boolean) => a || b\nexport const both = (a: boolean, b: boolean) => a && b\n',
  )
  // Each test that fails with a change does not run the right operand.
  writeFileSync(
    join(p.dir, 'either.test.ts'),
    `import { assert, test } from 'ubqtest'
import { both, either } from './either.ts'
test('true on the left', () => assert.equal(either(true, false), true))
test('both false', () => assert.equal(either(false, false), false))
test('false on the left', () => assert.equal(both(false, true), false))
test('both true', () => assert.equal(both(true, true), true))
`,
  )
  assert.equal(p.ubq('either.test.ts').last, 'pass: 4 tests')
  assert.equal(p.ubq('mutate', 'either.ts').out.trimEnd().split('\n').at(-1), 'mutate: 0 of 2 changes survived')
})

test('mutate runs pretest, the service, and posttest one time for all changes', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'src'), { recursive: true })
  writeFileSync(join(p.dir, 'src/price.ts'), SOURCE)
  // Each test fails with no service.
  writeFileSync(
    join(p.dir, 'price.test.ts'),
    TEST.replace("test('no", "assert.equal(process.env.UBQ_SERVICE_OUTPUT, 'up')\ntest('no"),
  )
  const log = (name: string) => `import { appendFileSync } from 'node:fs'\nappendFileSync('log', '${name}\\n')\n`
  writeFileSync(join(p.dir, 'pre.js'), log('pre'))
  writeFileSync(join(p.dir, 'post.js'), log('post') + 'process.exitCode = +(process.argv[2] ?? 0)\n')
  writeFileSync(join(p.dir, 'service.js'), log('service') + "console.log('up')\nsetInterval(() => {}, 1000)\n")
  p.configure({ pretest: 'node pre.js', service: 'node service.js', posttest: 'node post.js' })
  assert.equal(p.ubq('price.test.ts').last, 'pass: 2 tests')
  rmSync(join(p.dir, 'log'))
  const r = p.ubq('mutate', 'src/price.ts')
  assert.deepEqual(
    [r.code, r.out.trimEnd().split('\n').at(-1)],
    [0, 'mutate: 1 of 4 changes survived, 2 more are in code that no passing test runs (ubq uncovered)'],
  )
  assert.equal(readFileSync(join(p.dir, 'log'), 'utf8'), 'pre\nservice\npost\n')
  p.configure({ pretest: 'node pre.js', service: 'node service.js', posttest: 'node post.js 1' })
  assert.equal(p.ubq('mutate', 'src/price.ts').code, 4)
})

test('mutate runs each test in its entry of the runs key, with the env of the entry', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'src'), { recursive: true })
  writeFileSync(join(p.dir, 'src/sign.ts'), "export const sign = (n: number): string => (n > 0 ? 'pos' : 'neg')\n")
  // Only the entry `check` has an assertion.
  writeFileSync(
    join(p.dir, 'sign.test.ts'),
    `import { assert, test } from 'ubqtest'
import { sign } from './src/sign.ts'
test('sign', () => {
  const s = sign(1)
  assert.equal(typeof s, 'string')
  if (process.env.CHECK) assert.equal(s, 'pos')
})
`,
  )
  p.configure({ runs: [{ name: 'loose' }, { name: 'check', env: { CHECK: '1' } }] })
  assert.equal(p.ubq().code, 0)
  const all = p.ubq('mutate', 'src/sign.ts')
  assert.equal(all.code, 0, all.out + all.err)
  const [, survived, count] = /\nmutate: (\d+) of (\d+) changes? survived\n$/.exec(all.out)!
  assert(+survived! < +count!, all.out)
  // --run: only the entry with no assertion, so each change survives.
  const one = p.ubq('mutate', '--run', 'loose', 'src/sign.ts')
  assert.match(one.out, new RegExp(`\\nmutate: ${count} of ${count} changes survived\\n$`), one.out + one.err)
  const bad = p.ubq('mutate', '--run', 'nope', 'src/sign.ts')
  assert.equal(bad.code, 4)
  assert.match(bad.err, /no entry "nope" in "ubq.runs"/)
  // With no entry that checks, each change survives.
  p.configure({ runs: [{ name: 'loose' }] })
  assert.equal(p.ubq().code, 0)
  const loose = p.ubq('mutate', 'src/sign.ts')
  assert.match(loose.out, new RegExp(`\\nmutate: ${count} of ${count} changes survived\\n$`), loose.out + loose.err)
})
