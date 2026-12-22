// Coverage on Bun, through counters in the source.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assert, cleanup, describe, test } from 'ubqtest'
import { mapper } from '../src/bun-coverage.ts'
import { flatten } from '../src/coverage.ts'
import { COUNTERS, snapshot } from '../src/counters.ts'
import { addBare, addDefine, addJsx, fixtures, project, resetStore } from './setup.ts'

// The load hook of the counters loads the parser with `require`,
// while this file loads. A static import of the same module from
// this file is an error in Node (a cycle of `require` and `import`).
// Deno cannot load this module with `require`.
const { instrument }: typeof import('../src/instrument.ts') = process.versions.deno
  ? await import('../src/instrument.ts')
  : createRequire(import.meta.url)('../src/instrument.ts')

// Plain JavaScript with each construct that gets a counter. The
// value of `out` shows which paths ran.
const SAMPLE = `'use strict'
const out = []
function grade(n) {
  if (n > 90) return 'A'
  else if (n > 50) { return 'pass' }
  return 'fail'
}
const pick = (a, b) => a ?? b
const both = (a, b) => a && b ? 'both' : a || b ? 'one' : 'none'
class Box { constructor(v) { this.v = v } get twice() { return this.v * 2 } static of(v) { return new Box(v) } }
function kind(x) {
  switch (typeof x) {
    case 'number': return 'n'
    case 'string':
      out.push('s')
      break
    default: return 'other'
  }
  return 'string'
}
function loops(n) { let t = 0; for (let i = 0; i < n; i++) t += i; while (t > 5) t -= 5; do t++; while (t < 3); for (const k in { a: 1 }) t += k.length; for (const v of [1]) t += v; return t }
function guarded(f) { try { return f() } catch (e) { return 'caught ' + e.message } finally { out.push('finally') } }
function never() { return 'never' }
out.push(grade(95), grade(60), grade(1), pick(null, 2), pick(1, 2), both(1, 1), both(0, 1), both(0, 0))
out.push(Box.of(4).twice, kind(1), kind('a'), kind(null), loops(5), guarded(() => 1), guarded(() => { throw new Error('x') }))
out.push(((a = 1, { b = a || 2 } = {}) => a + b)(), [1, 2].map(n => n * 2).join())
globalThis.__sampleOut = out
`

// A file outside the project, so that it gets no counters of the
// runner. Bun does not run an import of a `data:` URL.
const runDir = mkdtempSync(join(tmpdir(), 'ubq-sample-'))
cleanup(() => rmSync(runDir, { recursive: true }))
let runs = 0
const run = async (code: string): Promise<unknown> => {
  const file = join(runDir, `${++runs}.mjs`)
  writeFileSync(file, code)
  await import(pathToFileURL(file).href)
  return (globalThis as { __sampleOut?: unknown }).__sampleOut
}

describe('instrument', () => {
  test('the changed code gives the same result, and each line keeps its number', async () => {
    const result = instrument(SAMPLE, 'sample.js')
    assert(result)
    const counts = new Uint32Array(result.regions.length)
    ;(globalThis as Record<symbol, unknown>)[Symbol.for(COUNTERS)] = new Map([['sample.js', counts]])
    const expected = await run(SAMPLE + '// plain')
    assert.deepEqual(await run(result.code), expected)
    assert.equal(result.code.split('\n').length, SAMPLE.split('\n').length)
    // The code that did not run: `never`, and the `|| 2` in `a || 2`
    // (`a` is 1 there). Nothing else.
    const zero: string[] = []
    const flat = flatten([{ ranges: snapshot(result.regions, counts, true) }])
    for (let i = 0; i < flat.length; i += 3) if (!flat[i + 2]) zero.push(SAMPLE.slice(flat[i], flat[i + 1]))
    assert.deepEqual(zero, ["function never() { return 'never' }", ' || 2'])
  })

  test('a snapshot after the first lists only functions that ran', () => {
    const src = 'function a() { return 1 }\nfunction b(x) { return x ? 2 : 3 }\n'
    const result = instrument(src, 'f.js')
    assert(result)
    const counts = new Uint32Array(result.regions.length)
    const names = (all: boolean): number[] => snapshot(result.regions, counts, all).map(r => r.startOffset)
    counts[0] = 1
    assert.equal(names(true).length, result.regions.length)
    // Only `b` ran: its region, and its two branches.
    const b = result.regions.findIndex(r => r.fn && r.start > 10)
    counts[b] = 1
    assert.deepEqual(names(false), [src.indexOf('function b'), src.indexOf(' ? 2'), src.indexOf(' : 3')])
    assert.deepEqual([...counts], [0, 0, 0, 0, 0])
  })

  test('source that the parser cannot read gives undefined', () => {
    assert.equal(instrument('const = 1', 'bad.js'), undefined)
  })

  test('TypeScript syntax stays in place', () => {
    const src = 'export const f = <T,>(x: T): T => x as T\nenum E { A }\n'
    const result = instrument(src, 'f.ts')
    assert(result)
    assert.match(
      result.code,
      /<T,>\(x: T\): T => \(\/\*__ubqc\*\/__ubqc\[1\]\+\+,x as T\/\*__ubqc\*\/\)\nenum E \{ A \}/,
    )
  })
})

const bun = spawnSync('bun', ['--version']).status === 0
const skip = !bun && 'bun is not installed'
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
// A copy of the coverage fixture project. The tests in
// coverage.test.ts use the store of the original at the same time.
const cov = `${fixtures}.tmp-cov-bun/`
const sh = (cmd: string, args: string[], cwd: string) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' })
  return r.stdout
    .replace(/ \(run \d+[^)]*\)\n$/, '\n')
    .trimEnd()
    .split('\n')
}

describe('bun', () => {
  test('coverage with the preload gives the same answers as V8', { skip }, () => {
    rmSync(cov, { recursive: true, force: true })
    // Not the store: coverage.test.ts can remove it during the copy.
    cpSync(`${fixtures}cov/`, cov, { recursive: true, filter: path => !path.endsWith('.ubq') })
    resetStore(cov)
    assert.deepEqual(sh('bun', ['--preload', 'ubqtest/bun-preload', 'test/calc.test.ts'], cov), ['pass: 5 tests'])
    assert.deepEqual(sh('node', [cli, 'uncovered'], cov), [
      "src/calc.ts:8:3  return 'fail'",
      'src/calc.ts:12:17  (): string => { (+2 lines)',
      "src/calc.ts:15:22  : () => 'other'",
      'src/calc.ts:18:8  function never(): number { (+3 lines)',
      '4 uncovered ranges in 1 of the 1 file that tests ran',
    ])
    assert.deepEqual(sh('node', [cli, 'covers', 'src/calc.ts:5'], cov), ['test/calc.test.ts > grade A'])
    assert.deepEqual(sh('node', [cli, 'covers', 'src/calc.ts:23'], cov), ['test/calc.test.ts (while the file loads)'])
    rmSync(cov, { recursive: true })
  })

  test('the runner on bun runs one file and many files with full coverage', { skip }, () => {
    // A project of its own: other test files use the store of the
    // fixtures at the same time.
    const p = project()
    cleanup(() => rmSync(p.dir, { recursive: true }))
    cpSync(`${fixtures}cov/`, join(p.dir, 'cov'), { recursive: true, filter: path => !path.endsWith('.ubq') })
    assert.deepEqual(sh('bun', [cli, 'pass.ts'], p.dir), [
      'skip pass.ts > not on this platform: needs a GPU',
      'pass: 5 tests, 1 skipped',
    ])
    assert.equal(sh('bun', [cli, 'pass.ts', 'cov/test/calc.test.ts'], p.dir).at(-1), 'pass: 10 tests, 1 skipped')
    assert.deepEqual(sh('node', [cli, 'sql', "select coverage from test_file where tfile = 'pass.ts'"], p.dir), [
      '{"coverage":"full"}',
    ])
  })

  // Known gap: on Windows, a mock on Bun does not replace the dependency.
  test('mockImport gives a new module instance with mocked dependencies', { skip }, () => {
    const p = project()
    cleanup(() => rmSync(p.dir, { recursive: true }))
    assert.deepEqual(sh('bun', [cli, 'mock.ts'], p.dir), [
      'FAIL mock.ts > a name that the mock and the real module do not have',
      '  Error: the code under test imports "gone" from src/db.ts. The mock does not have it, and the real module does not have it.',
      '  at mock.ts:29:9',
      "  > await mockImport(() => import('./src/lost.ts'), [[() => import('./src/db.ts'), { table: 'x' }]])",
      '  rerun: ubq mock.ts:28',
      '',
      'FAIL mock.ts > a loader that is not an import',
      "  TypeError: the first argument of mockImport must be an arrow function of the form () => import('...')",
      '  at mock.ts:35:9',
      '  > await mockImport(() => Promise.resolve(real), [])',
      '  rerun: ubq mock.ts:33',
      '',
      'fail: 2 failed, 2 passed',
    ])
    // Code that ran in a mocked instance is coverage of the real file.
    assert.deepEqual(sh('node', [cli, 'covers', 'src/word.ts:3'], p.dir), [
      'mock.ts > a mock reaches the modules that the module imports, and builtins',
      'mock.ts > a mock replaces a dependency in a new instance of the module',
      'mock.ts (while the file loads)',
    ])
    // In a child process.
    assert.equal(sh('bun', [cli, 'mock.ts', 'pass.ts'], p.dir).at(-1), 'fail: 2 failed, 7 passed, 1 skipped')
  })

  test('a mock loader with no extension, and with the name of a folder', { skip }, () => {
    const p = project()
    cleanup(() => rmSync(p.dir, { recursive: true }))
    addBare(p.dir)
    assert.deepEqual(sh('bun', [cli, 'one.ts'], p.dir), ['pass: 2 tests'])
  })

  test('the values of the define key are globals before the source loads', { skip }, () => {
    const p = project()
    cleanup(() => rmSync(p.dir, { recursive: true }))
    addDefine(p)
    assert.deepEqual(sh('bun', [cli, 'flag.ts'], p.dir), ['pass: 1 test'])
  })

  test('doctor on Bun does not ask for erasableSyntaxOnly', { skip }, () => {
    const p = project()
    cleanup(() => rmSync(p.dir, { recursive: true }))
    p.configure({ include: ['*.ts'] })
    writeFileSync(
      join(p.dir, 'tsconfig.json'),
      '{ "compilerOptions": { "noEmit": true, "allowImportingTsExtensions": true } }',
    )
    assert.deepEqual(sh('bun', [cli, 'doctor'], p.dir).slice(-2), ['ok   tsconfig.json', 'doctor: 0 problems'])
    assert.match(
      sh('node', [cli, 'doctor'], p.dir).at(-2)!,
      /^note tsconfig\.json does not set "erasableSyntaxOnly"\. /,
    )
  })

  test('the inspector of a plain program gives places in the source, from a guess', { skip }, () => {
    // Offsets in JavaScript with no types, to offsets in the source.
    const source =
      "// if (a) return\nexport function f(a: number): string {\n  if (a > 1) return 'big'\n  return 'small'\n}\n"
    const made = 'export function f(a) {\n  if (a > 1)\n    return "big";\n  return "small";\n}\n'
    const toSource = mapper(source, made)
    const place = (text: string) => [
      toSource(made.indexOf(text), false),
      toSource(made.indexOf(text) + text.length, true),
    ]
    assert.deepEqual(place('return "big"'), [source.indexOf("return 'big'"), source.indexOf("return 'big'") + 12])
    assert.deepEqual(place('(a) {'), [source.indexOf('(a:'), source.indexOf('{') + 1])

    const p = project()
    cleanup(() => rmSync(p.dir, { recursive: true }))
    writeFileSync(join(p.dir, 'src/size.ts'), source + 'export function never(): number {\n  return 1\n}\n')
    writeFileSync(
      join(p.dir, 'size.ts'),
      "import { assert, test } from 'ubqtest'\nimport { f } from './src/size.ts'\ntest('small', () => {\n  assert.equal(f(1), 'small')\n})\n",
    )
    // The runner gives its test processes a compile cache. Bun gives
    // no ranges for code from a cache, and a plain program has none.
    let note = ''
    const plain = () => {
      // An empty value, and not a missing one: a child of a Deno
      // process keeps each variable that is missing from `env`.
      const env = { ...process.env, NODE_COMPILE_CACHE: '' }
      const r = spawnSync('bun', ['size.ts'], { cwd: p.dir, encoding: 'utf8', env })
      note = r.stderr
      return r.stdout.replace(/ \(run \d+[^)]*\)\n$/, '')
    }
    // Off by default: a plain program on Bun records no coverage.
    assert.equal(plain(), 'pass: 1 test')
    assert.deepEqual(sh('node', [cli, 'covers', 'src/size.ts:4'], p.dir), ['no test ran src/size.ts:4'])
    p.configure({ bunInspectorCoverage: true })
    // The data of the inspector is not the same in each version of
    // Bun, so the places, and the note of code that no test ran,
    // are not a part of this check.
    assert.equal(plain().split('\n').at(-1), 'pass: 1 test')
    // The store must have the file that the test ran.
    assert.deepEqual(sh('node', [cli, 'sql', "select distinct file from coverage where file = 'src/size.ts'"], p.dir), [
      '{"file":"src/size.ts"}',
    ])
    // A Bun that gives no places says so, and the store has only
    // the first character of the file.
    const stored = sh('node', [cli, 'sql', "select distinct ranges from coverage where file = 'src/size.ts'"], p.dir)
    assert.equal(
      /^ubq: the inspector of Bun \S+ gave no places for the coverage of this run\. .*<test file>\n$/.test(note),
      stored.join() === '{"ranges":"[0,1,1]"}',
      note + stored.join(),
    )
    // The runner uses counters, with or without the option.
    assert.deepEqual(sh('bun', [cli, 'size.ts'], p.dir), ['pass: 1 test'])
    assert.deepEqual(sh('node', [cli, 'uncovered', 'src/size.ts'], p.dir), [
      "src/size.ts:3:14  return 'big'",
      'src/size.ts:6:8  function never(): number { (+2 lines)',
      '2 uncovered ranges in src/size.ts',
    ])
  })

  test('a .tsx file gets counters on Bun', { skip }, () => {
    const p = project()
    cleanup(() => rmSync(p.dir, { recursive: true }))
    addJsx(p.dir)
    assert.deepEqual(sh('bun', [cli, 'view.tsx'], p.dir), ['pass: 3 tests'])
    assert.deepEqual(sh('bun', [cli, 'uncovered', 'src/view.tsx'], p.dir), [
      'src/view.tsx:2:32  (type: unknown, props: unknown) => ({ type, props })',
      'src/view.tsx:8:35  ? <b>many</b>',
      'src/view.tsx:17:22  <T,>({ value }: { value: T }) => <i>{String(value)}</i>',
      '3 uncovered ranges in src/view.tsx',
    ])
    assert.deepEqual(sh('bun', [cli, 'covers', 'src/view.tsx:12'], p.dir), [
      'view.tsx > a view of no items',
      'view.tsx > a view of two items',
    ])
    writeFileSync(
      join(p.dir, 'plain.ts'),
      "import { assert, test } from 'ubqtest'\nimport { Plain } from './src/plain.js'\ntest('on', () => {\n  assert.equal(Plain(true).type, 'b')\n})\n",
    )
    assert.deepEqual(sh('bun', [cli, 'plain.ts'], p.dir), ['pass: 1 test'])
    assert.deepEqual(sh('bun', [cli, 'uncovered', 'src/plain.js'], p.dir), [
      'src/plain.js:1:44  : <i>off</i>',
      '1 uncovered range in src/plain.js',
    ])
    // The mutation check makes its changes in the JSX source.
    assert.deepEqual(sh('bun', [cli, 'mutate', 'src/view.tsx:5'], p.dir), ['mutate: 0 of 2 changes survived'])
    // A plain program with inspector coverage: the places of the
    // JavaScript that Bun made go to the JSX source.
    p.configure({ bunInspectorCoverage: true })
    const env = { ...process.env, NODE_COMPILE_CACHE: '' }
    assert.equal(spawnSync('bun', ['view.tsx'], { cwd: p.dir, encoding: 'utf8', env }).status, 0)
    assert.deepEqual(
      sh(
        'node',
        [cli, 'sql', "select distinct file from coverage where test like 'view.tsx%' and file = 'src/view.tsx'"],
        p.dir,
      ),
      ['{"file":"src/view.tsx"}'],
    )
  })
})

test(
  'on Bun, the output of the console is output of its test, also in a run of one file',
  { skip: !bun && 'bun is not installed' },
  () => {
    const p = project()
    cleanup(() => rmSync(p.dir, { recursive: true, force: true }))
    writeFileSync(
      join(p.dir, 'logs.test.ts'),
      `import { assert, test } from 'ubqtest'
test('passes', () => {
  console.log('from a test that passes')
  console.error('to stderr')
  assert(true)
})
test('fails', () => {
  console.warn('from a test that fails')
  assert.equal(1, 2)
})
`,
    )
    // One file runs in the process of the runner. The console of the
    // file shows also for a test that passes.
    const r = spawnSync('bun', [cli, 'logs.test.ts'], { cwd: p.dir, encoding: 'utf8', env: { ...process.env, CI: '' } })
    assert.deepEqual(
      [
        r.stdout.includes('LOG logs.test.ts > passes\n  | from a test that passes\n  | to stderr\n'),
        r.stderr,
        /^ {2}\| from a test that fails$/m.test(r.stdout),
      ],
      [true, '', true],
    )
    const rows = spawnSync('bun', [cli, 'sql', "select test, text from output where text like '%passes%'"], {
      cwd: p.dir,
      encoding: 'utf8',
    }).stdout
    assert.equal(rows, '{"test":"logs.test.ts > passes","text":"from a test that passes\\n"}\n')
  },
)
