// Wrong uses of mockImport, a mock with a default export, and a
// module under test that throws when it loads.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { assert, cleanup, mockImport, test } from 'ubqtest'
import { loadParser, parseImports, scanImports } from '../src/mock.ts'
import { cli, project, remove } from './setup.ts'

const bun = spawnSync('bun', ['--version']).status === 0
const deno = spawnSync('deno', ['--version']).status === 0

/** The exit text of a test file of project `p` on each runtime that the machine has. */
const onEach = (p: ReturnType<typeof project>, file: string): string[] => [
  p.ubq(file).out,
  ...(bun ? [spawnSync('bun', [cli, file], { cwd: p.dir, encoding: 'utf8' })] : []).map(r => r.stdout + r.stderr),
  ...(deno ? [spawnSync('deno', ['run', '-A', cli, file], { cwd: p.dir, encoding: 'utf8' })] : []).map(
    r => r.stdout + r.stderr,
  ),
]

const SHAPE = "must be an arrow function of the form () => import('...')"

test('a mock loader of the wrong form', async () => {
  const subject = () => import('./fixtures/src/greet.ts')
  await assert.rejects(mockImport(subject, [['./fixtures/src/db.ts' as never, {}]]), {
    name: 'TypeError',
    message: `a mock loader ${SHAPE}`,
  })
  await assert.rejects(mockImport(subject, [[() => import('./fixtures/src/db.ts'), null as never]]), {
    name: 'TypeError',
    message: 'the second item of a mock must be an object with the exports that replace the module',
  })
  await assert.rejects(mockImport(subject, [[() => Promise.resolve({}) as never, {}]]), {
    name: 'TypeError',
    message: `a mock loader ${SHAPE}`,
  })
})

test('a mock with a default export', async () => {
  const mocked = await mockImport(
    () => import('./fixtures/src/greet.ts'),
    [[() => import('./fixtures/src/word.ts'), { default: 'unused', word: () => 'hey' } as never]],
  )
  assert.equal(await mocked.greet(7), 'hey user 7')
})

test('a mock with exports of a module under test', async () => {
  await assert.rejects(
    mockImport(
      () => import('./fixtures/src/greet.ts'),
      [[() => import('./fixtures/src/greet.ts'), { greet: async () => 'x' }]],
    ),
    {
      name: 'TypeError',
      message:
        'test/fixtures/src/greet.ts is a module under test, and its mock has exports. A mock replaces the imports of the modules under test, not a module under test. For a new instance of the module, give it an empty mock: {}.',
    },
  )
})

test('two mockImport calls share one list of mocks, which is readonly', async () => {
  const mocks = [
    [() => import('./fixtures/src/db.ts'), { fetchUser: async (id: number) => ({ id, name: 'ann' }), table: 't' }],
  ] as const
  const one = await mockImport(() => import('./fixtures/src/greet.ts'), mocks)
  const two = await mockImport(() => import('./fixtures/src/greet.ts'), mocks)
  assert.match(await one.greet(1), / ann$/)
  assert.notEqual(one.greet, two.greet)
})

test('the error of a module under test that throws when it loads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ubq-mock-'))
  cleanup(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'throws.mjs'), "throw new Error('at load')\n")
  const url = pathToFileURL(join(dir, 'throws.mjs')).href
  await assert.rejects(
    mockImport(() => import(url), []),
    { message: 'at load' },
  )
})

test('an import in the new instance that names no file: the place is the import', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  writeFileSync(
    join(p.dir, 'src/missing.ts'),
    "import { fetchUser } from './db.ts'\nimport './nope.ts'\nexport const x = fetchUser\n",
  )
  writeFileSync(
    join(p.dir, 'lost.test.ts'),
    `import { assert, mockImport, test } from 'ubqtest'
test('lost', async () => {
  assert(await mockImport(() => import('./src/missing.ts'), [[() => import('./src/db.ts'), {}]]))
})
`,
  )
  assert.deepEqual(p.ubq('lost.test.ts').out.split('\n').slice(0, 5), [
    'FAIL lost.test.ts > lost',
    "  Error: Cannot find module 'src/nope.ts' imported from src/missing.ts",
    '  at src/missing.ts:2:11',
    "  > import './nope.ts'",
    '  rerun: ubq lost.test.ts:2',
  ])
})

test('a new instance that imports ubqtest gets the library of the test, also with a link to the package', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  // A second copy of the library would report the failure again.
  writeFileSync(
    join(p.dir, 'src/checks.ts'),
    "import { assert } from 'ubqtest'\nimport { fetchUser } from './db.ts'\nexport const check = (): void => assert.equal(fetchUser, undefined)\n",
  )
  writeFileSync(
    join(p.dir, 'check.test.ts'),
    `import { mockImport, test } from 'ubqtest'
test('check', async () => {
  const { check } = await mockImport(() => import('./src/checks.ts'), [
    [() => import('./src/db.ts'), { fetchUser: (() => 'x') as never }],
  ])
  check()
})
`,
  )
  const r = p.ubq('check.test.ts')
  assert.deepEqual(
    [r.out.split('\n').filter(line => line.startsWith('FAIL ')).length, r.out.split('\n')[1], r.last],
    [1, '  expected values to be equal', 'fail: 1 failed, 0 passed'],
  )
})

test('a mock that no import of the instance gets, and the form for a dependency of a package', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  mkdirSync(join(p.dir, 'node_modules/reader'))
  writeFileSync(
    join(p.dir, 'node_modules/reader/package.json'),
    '{ "name": "reader", "type": "module", "main": "index.js" }',
  )
  // The package imports the module of the runtime, and the project does not.
  writeFileSync(
    join(p.dir, 'node_modules/reader/index.js'),
    "import { existsSync } from 'node:fs'\nexport const has = path => existsSync(path)\n",
  )
  // A minified package: no space after the keyword.
  mkdirSync(join(p.dir, 'node_modules/mini'))
  writeFileSync(
    join(p.dir, 'node_modules/mini/package.json'),
    '{ "name": "mini", "type": "module", "main": "index.js" }',
  )
  writeFileSync(
    join(p.dir, 'node_modules/mini/index.js'),
    'import{existsSync as a}from"node:fs";const b=p=>a(p);export{b as has};',
  )
  writeFileSync(
    join(p.dir, 'src/find.ts'),
    "import { has } from 'reader'\nexport const find = (): boolean => has('/no/such/file')\n",
  )
  // The import is in a function that the test does not call.
  writeFileSync(
    join(p.dir, 'src/later.ts'),
    "export const later = async (): Promise<unknown> => (await import('mini')).has\n",
  )
  writeFileSync(
    join(p.dir, 'unused.ts'),
    `import { assert, mockImport, test } from 'ubqtest'
const fs = { existsSync: () => true }
// The message of a mock at the top level is the error of the file.
await mockImport(() => import('./src/find.ts'), [[() => import('mini'), {}]])
test('the mock does not get to the package', async () => {
  const { find } = await mockImport(() => import('./src/find.ts'), [[() => import('fs'), fs as never]])
  assert.equal(find(), false)
})
test('a failure of the test gets the cause', async () => {
  const { find } = await mockImport(() => import('./src/find.ts'), [[() => import('node:fs'), fs as never]])
  assert.equal(find(), true)
})
test('two mocks of project files that the instance does not import', async () => {
  await mockImport(() => import('./src/find.ts'), [
    [() => import('./pass.ts'), {}],
    [() => import('./fix.ts'), {}],
  ])
  assert(true)
})
test('a package and a name that the runtime cannot resolve have the name of the loader', async () => {
  await mockImport(() => import('./src/later.ts'), [
    [() => import('mini'), {}],
    [() => import('reader'), {}],
    [() => import('virtual:none'), {}],
  ])
  assert(true)
})
test('an instance of the package with the mock, as the mock of the package', async () => {
  const reader = await mockImport(() => import('reader'), [[() => import('node:fs'), fs as never]])
  const { find } = await mockImport(() => import('./src/find.ts'), [[() => import('reader'), reader]])
  assert.equal(find(), true)
})
test('an instance of a minified package', async () => {
  const { has } = await mockImport(() => import('mini'), [[() => import('node:fs'), fs as never]])
  assert.equal(has('/no/such/file'), true)
})
`,
  )
  const hint =
    'the mock of node:fs replaced no import. No project module of the new instance imports it. A mock does not go into a package of node_modules: if a package imports the module, make an instance of the package with the mock, and give that instance as the mock of the package. See "A dependency of a dependency" in ubq guide mock.'
  const blocks = p.ubq('unused.ts').out.split('\n\n')
  assert.deepEqual(
    blocks.map(block => block.split('\n').slice(0, 2)),
    [
      // 'fs' and 'node:fs' are one module.
      ['FAIL unused.ts > the mock does not get to the package', `  ${hint}`],
      ['FAIL unused.ts > a failure of the test gets the cause', '  expected values to be equal'],
      [
        'FAIL unused.ts > two mocks of project files that the instance does not import',
        `  ${hint.replace('node:fs', 'pass.ts, fix.ts').replace('imports it', 'imports them')}`,
      ],
      [
        'FAIL unused.ts > a package and a name that the runtime cannot resolve have the name of the loader',
        `  the mock of mini, reader, virtual:none replaced no import. src/later.ts names mini, and the import got no mock. The import is in code that did not run, or the runtime did not give it to the mock. ${hint.slice(hint.indexOf('No project')).replace('imports it', 'imports reader, virtual:none')} The runtime cannot resolve or load virtual:none: make sure that the name is correct.`,
      ],
      ['ERROR unused.ts', `  ${hint.replace('node:fs', 'mini')}`],
      ['fail: 1 error, 4 failed, 2 passed (run 1: ubq failures 1)', ''],
    ],
  )
  assert(blocks[1]!.includes(`\n  hint: ${hint}\n`), blocks[1])
  // Bun gives the URL of a mock that no import got as a path. The
  // message has the path from the root of the project.
  if (bun) {
    const r = spawnSync('bun', [cli, 'unused.ts'], { cwd: p.dir, encoding: 'utf8' })
    assert.match(r.stdout, /the mock of pass\.ts, fix\.ts replaced no import/)
  }
})

test('scanImports gives the names that a file uses from each module', () => {
  const found = scanImports(`import a, { b, c as d, type T, type as e } from './one.ts'
import * as all from './two.ts'
import type { U } from './types.ts'
import { type V } from './inline.ts'
import './effect.ts'
export { f as g } from './three.ts'
export * from './four.ts'
export const later = () => import('./five.ts')
const old = require('./six.cjs')
const x = 1; export const y = x
`)
  assert.deepEqual(
    found.map(i => [i.specifier, i.names === '*' ? '*' : [...i.names].sort().join(',')]),
    [
      ['./one.ts', 'b,c,default,type'],
      ['./two.ts', '*'],
      // The import stays with no names: it loads the module.
      ['./inline.ts', ''],
      ['./three.ts', 'f'],
      ['./four.ts', '*'],
      ['./effect.ts', ''],
      ['./five.ts', '*'],
      ['./six.cjs', '*'],
    ],
  )
})

test('scanImports reads minified code, which has no space after the keyword', () => {
  const found = scanImports(
    'import{a as b,c}from"./one.js";import*as d from"./two.js";import e,{f}from"./three.js";import"./effect.js";export{g}from"./four.js";export*from"./five.js";const importer={a};exports={from:"./none.js"}',
  )
  assert.deepEqual(
    found.map(i => [i.specifier, i.names === '*' ? '*' : [...i.names].sort().join(',')]),
    [
      ['./one.js', 'a,c'],
      ['./two.js', '*'],
      ['./three.js', 'default,f'],
      ['./four.js', 'g'],
      ['./five.js', '*'],
      ['./effect.js', ''],
    ],
  )
})

test('parseImports gives the imports of the code, and no text of a string or a comment', async () => {
  await loadParser()
  const source = `import a, { b, c as d, type T, type as e } from './one.ts'
import * as all from './two.ts'
import type { U } from './types.ts'
import { type V } from './inline.ts'
import './effect.ts'
export { f as g, type W } from './three.ts'
export * from './four.ts'
export type * from './types.ts'
export const later = () => import('./five.ts')
const old = require('./six.cjs')
import { "a name" as eight } from './eight.ts'
require()
import seven = require('./seven.cjs')
// import { no } from './comment.ts'
export const text = "import { no } from './string.ts'"
export const more = \`from './template.ts' and require('./template.cjs')\`
`
  const found = parseImports(source, 'a.ts')!
  assert.deepEqual(
    found.map(i => [
      i.specifier,
      i.names === '*' ? '*' : [...i.names].sort().join(','),
      source.slice(...i.at!).slice(1, -1),
    ]),
    [
      ['./one.ts', 'b,c,default,type', './one.ts'],
      ['./two.ts', '*', './two.ts'],
      ['./inline.ts', '', './inline.ts'],
      ['./effect.ts', '', './effect.ts'],
      ['./three.ts', 'f', './three.ts'],
      ['./four.ts', '*', './four.ts'],
      ['./five.ts', '*', './five.ts'],
      ['./six.cjs', '*', './six.cjs'],
      ['./eight.ts', 'a name', './eight.ts'],
      ['./seven.cjs', '*', './seven.cjs'],
    ],
  )
  // Source that the parser cannot read.
  assert.equal(parseImports('import {', 'a.ts'), undefined)
})

test('a string that looks like an import of a mock stays as it is', async () => {
  const { greet, text, note } = await mockImport(
    () => import('./fixtures/strings/greet.ts'),
    [[() => import('./fixtures/strings/db.ts'), { fetchUser: () => 'a mock' }]],
  )
  assert.deepEqual([greet(1), text, note], ['hello, a mock', "import { other } from './db.ts'", "see: from './db.ts'"])
})

test('text in a type or a comment that looks like an import of a mock makes no second instance, on Node, Bun, and Deno', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  for (const [file, source] of Object.entries({
    // The type and the comment name the mocked module. Only an
    // import that loads the module makes shared.ts a new instance.
    'src/shared.ts': `let calls = 0
export const fake = (): number => ++calls
export const count = (): number => calls
export type Dep = typeof import('./dep.ts').dep
// See import('./dep.ts'), and:
  // import { dep } from './dep.ts'
`,
    'src/dep.ts': 'export const dep = (): number => 0\n',
    'src/uses.ts': "import { dep } from './dep.ts'\nexport const run = (): number => dep()\n",
    'src/helper.ts':
      "import { count } from './shared.ts'\nimport { run } from './uses.ts'\nexport const both = (): number[] => [run(), count()]\n",
    // A real import that does not start a line.
    'src/lazy.ts': "export const run = async (): Promise<number> =>\n  (await import('./dep.ts')).dep()\n",
    'shared.test.ts': `import { assert, mockImport, test } from 'ubqtest'
import { count, fake } from './src/shared.ts'
const mocks = [[() => import('./src/dep.ts'), { dep: fake }]] as const
test('one instance of the helper', async () => {
  const { both } = await mockImport(() => import('./src/helper.ts'), mocks)
  assert.deepEqual(both(), [1, 1])
  assert.equal(count(), 1)
})
test('an import in a function', async () => {
  const { run } = await mockImport(() => import('./src/lazy.ts'), mocks)
  assert.equal(await run(), 2)
})
`,
  }))
    writeFileSync(join(p.dir, file), source)
  for (const out of onEach(p, 'shared.test.ts')) assert.match(out, /^pass: 2 tests /, out)
})

/** Source for the tests of a partial mock, of the modules that stay, and of a mock that changes. */
const PARTIAL: Record<string, string> = {
  'src/state.ts': 'export let n = 0\nexport const bump = (): number => ++n\nexport class Thing {}\n',
  'src/bad.ts': "throw new Error('the real module loaded')\nexport const value = 0\n",
  'src/dep.ts':
    "export const a = (): string => 'real a'\nexport const b = (): string => 'real b'\nexport default { a, b }\n",
  'src/mid.ts': "import { a } from './dep.ts'\nexport const viaMid = (): string => a()\n",
  'src/subject.ts': `import { bump, Thing } from './state.ts'
import { a, b } from './dep.ts'
import { viaMid } from './mid.ts'
import { value } from './bad.ts'
export const run = (): unknown[] => [a(), b(), viaMid(), value, bump()]
export const make = (): Thing => new Thing()
`,
  'src/whole.ts': `import d from './dep.ts'
import * as all from './dep.ts'
export const run = (): string[] => [d.a(), d.b(), all.a(), all.b()]
`,
  'src/counts.ts': "import { bump } from './state.ts'\nexport const next = (): number => bump()\n",
  'src/own.ts': 'let n = 0\nexport const next = (): number => ++n\n',
  'src/both.ts':
    "import { next } from './own.ts'\nimport { a } from './dep'\nexport const both = (): unknown[] => [next(), a()]\n",
  'src/object.ts': "import s from './state.ts'\nexport const next = (): number => s.bump()\n",
  'src/set.ts': 'export default new Set([1, 2])\n',
  'src/map.ts': 'export const named = new Set([3])\nexport default new Map([[1, 2]])\n',
  'src/date.ts': 'export default new Date(0)\n',
  'src/private.ts': 'class A {\n  #x = 1\n  x(): number {\n    return this.#x\n  }\n}\nexport default new A()\n',
  'src/state-uses.ts': `import set from './set.ts'
import map, { named } from './map.ts'
import date from './date.ts'
import a from './private.ts'
export const all = (): unknown[] => [[...set], [...map], [...named], date.getTime(), a.x()]
`,
  'partial.test.ts': `import { assert, mockImport, spy, spyOn, stub, test } from 'ubqtest'
import * as state from './src/state.ts'

// One instance for the file. The mock of dep.ts has one of its two
// exports. The mock of bad.ts has each export that the code uses,
// so the real module, which throws, does not load.
const dep = { a: spy(() => 'mock a') }
const bad = { value: 1 }
const subject = await mockImport(() => import('./src/subject.ts'), [
  [() => import('./src/dep.ts'), dep],
  [() => import('./src/bad.ts'), bad],
])

test('an export that the mock does not have is the real one, also in a module between', () => {
  assert.deepEqual(subject.run(), ['mock a', 'real b', 'mock a', 1, 1])
})

test('a module that imports no mock is the module of the test file', () => {
  assert.equal(state.n, 1)
  assert(subject.make() instanceof state.Thing)
})

test('spyOn and stub on the mock object change the instance for one test', () => {
  const other = spyOn(dep, 'a', () => 'other a')
  stub(bad, 'value', 2)
  assert.deepEqual(subject.run().slice(0, 4), ['other a', 'real b', 'other a', 2])
  assert.equal(other.calls.length, 2)
})

test('the old values are back in the next test', () => {
  assert.deepEqual(subject.run().slice(0, 4), ['mock a', 'real b', 'mock a', 1])
})

test('a default import and a namespace import of a partial mock', async () => {
  const whole = await mockImport(() => import('./src/whole.ts'), [[() => import('./src/dep.ts'), dep]])
  assert.deepEqual(whole.run(), ['mock a', 'real b', 'mock a', 'real b'])
  // The real module has no default export: the mock object is the default.
  const object = await mockImport(() => import('./src/object.ts'), [[() => import('./src/state.ts'), { bump: () => 7 }]])
  assert.equal(object.next(), 7)
})

test('an empty mock gives a new instance of a module', async () => {
  const before = state.n
  const counts = await mockImport(() => import('./src/counts.ts'), [[() => import('./src/state.ts'), {}]])
  assert.equal(counts.next(), 1)
  assert.equal(state.n, before)
  // With no mock, the module under test is the one of the test file.
  const shared = await mockImport(() => import('./src/counts.ts'), [])
  assert.equal(shared, await import('./src/counts.ts'))
  assert.equal(shared.next(), before + 1)
  // An empty mock of the module under test gives a new instance of it.
  const own = await mockImport(() => import('./src/own.ts'), [[() => import('./src/own.ts'), {}]])
  assert.notEqual(own, await import('./src/own.ts'))
})

test('an empty mock of a module whose export has internal state', async () => {
  const { all } = await mockImport(() => import('./src/state-uses.ts'), [
    [() => import('./src/set.ts'), {}],
    [() => import('./src/map.ts'), {}],
    [() => import('./src/date.ts'), {}],
    [() => import('./src/private.ts'), {}],
  ])
  assert.deepEqual(all(), [[1, 2], [[1, 2]], [3], 0, 1])
  // A mock of a named export does not change the default export.
  const other = await mockImport(() => import('./src/state-uses.ts'), [
    [() => import('./src/map.ts'), { named: new Set([5]) }],
  ])
  assert.deepEqual(other.all().slice(1, 3), [[[1, 2]], [5]])
})

test('a list of modules under test is one instance', async () => {
  // own.ts imports no mock. It is the module of the test file, and
  // both.ts, which imports a mock, is new and imports that one.
  const [{ both }, own] = await mockImport(
    [() => import('./src/both.ts'), () => import('./src/own.ts')],
    [[() => import('./src/dep.ts'), dep]],
  )
  assert.equal(own, await import('./src/own.ts'))
  const n = own.next()
  assert.deepEqual(both(), [n + 1, 'mock a'])
})
`,
}

test('a partial mock, modules that stay, and a mock that changes in a test, on Node, Bun, and Deno', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  for (const [file, source] of Object.entries(PARTIAL)) writeFileSync(join(p.dir, file), source)
  const r = p.ubq('partial.test.ts')
  assert.equal(r.out, 'pass: 8 tests (run 1)\n', r.out)
  if (bun) {
    const onBun = spawnSync('bun', [cli, 'partial.test.ts'], { cwd: p.dir, encoding: 'utf8' })
    assert.equal(onBun.stdout, 'pass: 8 tests (run 2)\n', onBun.stdout + onBun.stderr)
  }
  if (deno) {
    const onDeno = spawnSync('deno', ['run', '-A', cli, 'partial.test.ts'], { cwd: p.dir, encoding: 'utf8' })
    assert.match(onDeno.stdout, /^pass: 8 tests /, onDeno.stdout + onDeno.stderr)
  }
})

test('paths with no extension, and a module that uses many exports of a mocked module, on Node, Bun, and Deno', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  // The names are long: the list is more than the length limit of a
  // module name on Bun.
  const names = Array.from({ length: 80 }, (_, i) => `aLongNameOfAnExportOfTheDependency${i}`)
  mkdirSync(join(p.dir, 'lib'))
  writeFileSync(join(p.dir, 'lib/dep.ts'), names.map((name, i) => `export const ${name} = ${i}\n`).join(''))
  writeFileSync(
    join(p.dir, 'lib/index.ts'),
    `import { ${names.join(', ')} } from './dep'\nexport const sum = () => ${names.join(' + ')}\n`,
  )
  writeFileSync(
    join(p.dir, 'long.test.ts'),
    `import { assert, mockImport, test } from 'ubqtest'
const { sum } = await mockImport(() => import('./lib'), [[() => import('./lib/dep'), { ${names[0]}: 1000 }]])
test('sum', () => assert.equal(sum(), 1000 + (79 * 80) / 2))
`,
  )
  const r = p.ubq('long.test.ts')
  assert.equal(r.out, 'pass: 1 test (run 1)\n', r.out)
  if (bun) {
    const onBun = spawnSync('bun', [cli, 'long.test.ts'], { cwd: p.dir, encoding: 'utf8' })
    assert.equal(onBun.stdout, 'pass: 1 test (run 2)\n', onBun.stdout + onBun.stderr)
  }
  if (deno) {
    const onDeno = spawnSync('deno', ['run', '-A', cli, 'long.test.ts'], { cwd: p.dir, encoding: 'utf8' })
    assert.match(onDeno.stdout, /^pass: 1 test /, onDeno.stdout + onDeno.stderr)
  }
})

test('a mock of a name that the runtime cannot resolve or load is the full module, on Node, Bun, and Deno', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  for (const [file, source] of Object.entries({
    'src/named.ts': "import { env } from 'cloudflare:workers'\nexport const dsn = () => env.DSN\n",
    'src/ns.ts':
      "import * as cf from 'cloudflare:workers'\nexport const dsn = () => [cf.env.DSN, cf.other, Object.keys(cf).sort()]\n",
    'src/stores.ts':
      "import stores, { page } from '$app/stores'\nexport const read = () => [page(), stores.page === page]\n",
    'src/lazy.ts': "export const read = async () => (await import('$app/stores')).page()\n",
    'src/more.ts':
      "import { page, navigating, updated } from '$app/stores'\nexport const all = [page, navigating, updated]\n",
    'src/one.ts': "import { page, navigating } from '$app/stores'\nexport const all = [page, navigating]\n",
    'src/config.ts': "import config from 'virtual:config'\nexport const read = () => config\n",
    'src/typo.ts': "import { x } from './nope.ts'\nexport const y = x\n",
    'none.test.ts': `import { assert, mockImport, spyOn, stub, test } from 'ubqtest'
const workers = [() => import('cloudflare:workers'), { env: { DSN: 'x' } }] as const
const app = { page: () => 'a page' }
const stores = [() => import('$app/stores'), app] as const
test('a named import', async () => {
  const { dsn } = await mockImport(() => import('./src/named.ts'), [workers])
  assert.equal(dsn(), 'x')
})
test('a namespace import has only the exports of the mock', async () => {
  const { dsn } = await mockImport(() => import('./src/ns.ts'), [workers])
  assert.deepEqual(dsn(), ['x', undefined, ['default', 'env']])
})
test('a name that does not resolve, with a default import, and spyOn on the mock', async () => {
  const { read } = await mockImport(() => import('./src/stores.ts'), [stores])
  assert.deepEqual(read(), ['a page', true])
  spyOn(app, 'page', () => 'other')
  assert.deepEqual(read(), ['other', true])
})
test('an import in a function', async () => {
  const { read } = await mockImport(() => import('./src/lazy.ts'), [stores])
  assert.equal(await read(), 'a page')
})
test('a mock with a default export, and stub on the mock', async () => {
  const config = { default: 1 }
  const { read } = await mockImport(() => import('./src/config.ts'), [[() => import('virtual:config'), config]])
  stub(config, 'default', 2)
  assert.equal(read(), 2)
})
test('a path with no file is not such a name', async () => {
  await assert.rejects(mockImport(() => import('./src/typo.ts'), [[() => import('./src/nope.ts'), {}]]), /nope/)
})
test('names that the mock does not have', async () => {
  await assert.rejects(mockImport(() => import('./src/more.ts'), [stores]), {
    message:
      'the code under test imports "navigating", "updated" from $app/stores. The mock does not have them, and no real module has them: the runtime cannot resolve or load $app/stores, so the mock is the full module.',
  })
  await assert.rejects(mockImport(() => import('./src/one.ts'), [stores]), {
    message:
      'the code under test imports "navigating" from $app/stores. The mock does not have it, and no real module has it: the runtime cannot resolve or load $app/stores, so the mock is the full module.',
  })
})
`,
  }))
    writeFileSync(join(p.dir, file), source)
  for (const out of onEach(p, 'none.test.ts')) assert.match(out, /^pass: 7 tests /, out)
})

test(
  'on Deno, the message of a mock that a require did not get names the cause',
  { skip: !deno && 'needs Deno' },
  () => {
    const p = project()
    cleanup(() => remove(p.dir))
    mkdirSync(join(p.dir, 'node_modules/dual'))
    for (const [file, source] of Object.entries({
      'node_modules/dual/package.json':
        '{ "name": "dual", "exports": { "import": "./index.mjs", "require": "./index.cjs" } }',
      'node_modules/dual/index.mjs': "export const who = () => 'the file for import'\n",
      'node_modules/dual/index.cjs': "exports.who = () => 'the file for require'\n",
      'src/dual.cjs': "const dual = require('dual')\nexports.who = () => dual.who()\n",
      'dual.test.ts': `import { assert, mockImport, test } from 'ubqtest'
test('require', async () => {
  // @ts-expect-error: the package has no types
  await mockImport(() => import('./src/dual.cjs'), [[() => import('dual'), { who: () => 'mock' }]])
  assert(true)
})
`,
    }))
      writeFileSync(join(p.dir, file), source)
    const r = spawnSync('deno', ['run', '-A', cli, 'dual.test.ts'], { cwd: p.dir, encoding: 'utf8' })
    assert.equal(
      r.stdout.split('\n')[1],
      '  the mock of dual replaced no import. src/dual.cjs names dual, and the import got no mock. On Deno, a mock does not replace a module that the code loads with require: see "require" in ubq guide mock.',
    )
  },
)

/** A runtime that does not give a CommonJS module to an instance. */
const noCjs = (process.versions.bun || process.versions.deno) && 'mockImport of a CommonJS module is for Node'

test('an empty mock of a CommonJS module whose export is a Set or a function', { skip: noCjs || false }, () => {
  const p = project()
  cleanup(() => remove(p.dir))
  mkdirSync(join(p.dir, 'old'))
  mkdirSync(join(p.dir, 'node_modules/dual'))
  mkdirSync(join(p.dir, 'node_modules/only'))
  for (const [file, source] of Object.entries({
    // A package with a file for `import` and a different file for `require`.
    'node_modules/dual/package.json':
      '{ "name": "dual", "exports": { "import": "./index.mjs", "require": "./index.cjs" } }',
    'node_modules/dual/index.mjs': "export const who = () => 'the file for import'\n",
    'node_modules/dual/index.cjs': "exports.who = () => 'the file for require'\n",
    // A package with no file for `require`.
    'node_modules/only/package.json': '{ "name": "only", "exports": { "import": "./index.mjs" } }',
    'node_modules/only/index.mjs': "export const who = () => 'real'\n",
    'src/dual.cjs': "const dual = require('dual')\nexports.who = () => dual.who()\n",
    'src/dual.mjs':
      "import { who as a } from 'dual'\nimport { who as b } from 'only'\nexport const who = () => [a(), b()]\n",
    // A package with no "type": Node finds the format of a `.js`
    // file from its syntax.
    'old/package.json': '{}',
    'old/has.js': "const fs = require('fs')\nexports.has = () => fs.existsSync('/no/such/file')\n",
    'old/esm.js': "import { basename } from 'node:path'\nexport const real = basename('a/b')\n",
    'old/top.js': "const { has } = require('./has.js')\nexports.all = () => [has(), require('./esm.js').real]\n",
    'src/set.cjs': 'module.exports = new Set([4])\n',
    'src/fn.cjs': 'module.exports = () => 5\n',
    'src/two.cjs': 'exports.a = 1\nexports.b = 2\n',
    'src/sum.cjs': "const two = require('./two.cjs')\nexports.sum = () => two.a + two.b\n",
    'src/uses.cjs':
      "const set = require('./set.cjs')\nconst fn = require('./fn.cjs')\nconst posix = require('node:path/posix')\nexports.all = () => [...set, fn(), posix.sep]\n",
    'src/none.cjs': "const two = require('./two.cjs')\nexports.all = () => [two.a, require('virtual:x').b]\n",
    'src/uses.mjs': "import set from './set.cjs'\nimport fn from './fn.cjs'\nexport const all = () => [...set, fn()]\n",
    'cjs.test.ts': `import { assert, mockImport, test } from 'ubqtest'
const mocks = [[() => import('./src/set.cjs'), {}], [() => import('./src/fn.cjs'), {}]] as const
test('require', async () => {
  const { all } = await mockImport(() => import('./src/uses.cjs'), [
    ...mocks,
    [() => import('node:path/posix'), {}],
  ])
  assert.deepEqual(all(), [4, 5, '/'])
})
test('require of a partial mock', async () => {
  const { sum } = await mockImport(() => import('./src/sum.cjs'), [[() => import('./src/two.cjs'), { a: 5 }]])
  assert.equal(sum(), 7)
})
test('require in a .js file of a package with no "type"', async () => {
  const mocks = [[() => import('node:fs'), { existsSync: () => true }]] as const
  const { has } = await mockImport(() => import('./old/has.js'), mocks)
  assert.equal(has(), true)
  const { all } = await mockImport(() => import('./old/top.js'), mocks)
  assert.deepEqual(all(), [true, 'b'])
})
test('a package with a different file for require', async () => {
  const mocks = [
    // @ts-expect-error: the packages have no types
    [() => import('dual'), { who: () => 'mock' }],
    // @ts-expect-error: the packages have no types
    [() => import('only'), { who: () => 'mock 2' }],
  ] as const
  const [cjs, esm] = await mockImport([() => import('./src/dual.cjs'), () => import('./src/dual.mjs')], mocks)
  assert.deepEqual([cjs.who(), esm.who()], ['mock', ['mock', 'mock 2']])
})
test('require of a name that the runtime cannot resolve', async () => {
  const { all } = await mockImport(() => import('./src/none.cjs'), [
    [() => import('./src/two.cjs'), { a: 5 }],
    // @ts-expect-error: no module has the name
    [() => import('virtual:x'), { b: 6 }],
  ])
  assert.deepEqual(all(), [5, 6])
})
test('import', async () => {
  const { all } = await mockImport(() => import('./src/uses.mjs'), mocks)
  assert.deepEqual(all(), [4, 5])
})
`,
  }))
    writeFileSync(join(p.dir, file), source)
  const r = p.ubq('cjs.test.ts')
  assert.equal(r.out, 'pass: 6 tests (run 1)\n', r.out)
})

test('a mock key that is not an export of the real module is an error, on Node, Bun, and Deno', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  writeFileSync(join(p.dir, 'src/dep.ts'), "export const helper = (): string => 'real'\nexport const other = 1\n")
  writeFileSync(
    join(p.dir, 'src/use.ts'),
    "import { helper } from './dep.ts'\nexport const use = (): string => helper()\n",
  )
  writeFileSync(
    join(p.dir, 'src/only.ts'),
    "import { other } from './dep.ts'\nexport const only = (): number => other\n",
  )
  // CommonJS: the runtime does not find each export in the text.
  writeFileSync(
    join(p.dir, 'src/old.cjs'),
    "const names = ['made']\nfor (const n of names) module.exports[n] = () => n\n",
  )
  writeFileSync(
    join(p.dir, 'src/uses-old.ts'),
    "import old from './old.cjs'\nexport const made = (): string => old.made()\n",
  )
  // An import that the code permits to fail.
  writeFileSync(
    join(p.dir, 'src/optional.ts'),
    "export const load = async (): Promise<string> => {\n  try {\n    return (await import('./dep.ts')).helper()\n  } catch {\n    return 'none'\n  }\n}\n",
  )
  writeFileSync(
    join(p.dir, 'key.test.ts'),
    `import { assert, mockImport, test } from 'ubqtest'
test('a key with a mistake in its name', async () => {
  const error = await assert.rejects(
    mockImport(() => import('./src/use.ts'), [[() => import('./src/dep.ts'), { helpr: () => 'fake', othr: 2 } as never]]),
    Error,
  )
  assert.equal(
    error.message,
    'the mock of src/dep.ts has the keys "helpr", "othr", which are not exports of the module. A mock replaces exports of the real module: a key that is not one replaces nothing.',
  )
  await assert.rejects(
    mockImport(() => import('./src/use.ts'), [[() => import('./src/dep.ts'), { helpr: 1 } as never]]),
    /has the key "helpr", which is not an export of the module/,
  )
})
test('the keys default and __esModule, and a mock with each name that the code imports', async () => {
  const mock = { __esModule: true, default: 1, other: 7, more: 1 }
  const { only } = await mockImport(() => import('./src/only.ts'), [[() => import('./src/dep.ts'), mock as never]])
  assert.equal(only(), 7)
})
test('a getter that throws makes the import fail', async () => {
  const mock = {
    get helper(): never {
      throw new Error('not there')
    },
  }
  const { load } = await mockImport(() => import('./src/optional.ts'), [[() => import('./src/dep.ts'), mock]])
  assert.equal(await load(), 'none')
})
test('a key of a CommonJS module that is only on its exports object', async () => {
  const { made } = await mockImport(() => import('./src/uses-old.ts'), [
    [() => import('./src/old.cjs'), { made: () => 'fake' } as never],
  ])
  assert.equal(made(), 'fake')
})
`,
  )
  for (const out of onEach(p, 'key.test.ts')) assert.match(out, /^pass: 4 tests /, out)
})

test('a failure gets a hint if the test file imports a linked package that is new in the instance', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  // Links in node_modules to packages of the workspace.
  mkdirSync(join(p.dir, 'node_modules/@acme'))
  for (const [name, source] of [
    ['core', "export const tag = () => 'real'\n"],
    [
      'utils',
      "import { tag } from '@acme/core'\nconst handlers = []\nexport const addHandler = h => handlers.push(h)\nexport const run = () => handlers.map(h => h(tag()))\n",
    ],
  ] as const) {
    mkdirSync(join(p.dir, 'pkgs', name), { recursive: true })
    writeFileSync(
      join(p.dir, 'pkgs', name, 'package.json'),
      `{ "name": "@acme/${name}", "type": "module", "main": "index.js" }`,
    )
    writeFileSync(join(p.dir, 'pkgs', name, 'index.js'), source)
    symlinkSync(join(p.dir, 'pkgs', name), join(p.dir, 'node_modules/@acme', name), 'junction')
  }
  writeFileSync(
    join(p.dir, 'src/run.ts'),
    "import { run } from '@acme/utils'\nexport const go = (): unknown[] => run()\n",
  )
  const core = "[[() => import('@acme/core'), { tag: () => 'fake' }]]"
  writeFileSync(
    join(p.dir, 'top.test.ts'),
    `import { assert, mockImport, test } from 'ubqtest'
import { addHandler } from '@acme/utils'
const { go } = await mockImport(() => import('./src/run.ts'), ${core})
test('the handler of the test file', () => {
  addHandler((t: string) => t)
  assert.deepEqual(go(), ['fake'])
})
test('a pass', () => assert.deepEqual(go(), []))
`,
  )
  writeFileSync(
    join(p.dir, 'in.test.ts'),
    `import { assert, mockImport, test } from 'ubqtest'
import { addHandler } from '@acme/utils'
test('the handler of the test file', async () => {
  const { go } = await mockImport(() => import('./src/run.ts'), ${core})
  addHandler((t: string) => t)
  assert.deepEqual(go(), ['fake'])
})
test('a failure with no mock', () => assert.equal(1, 2))
test('the package as a module under test', async () => {
  const [{ go }, utils] = await mockImport([() => import('./src/run.ts'), () => import('@acme/utils')], ${core})
  utils.addHandler((t: string) => t)
  assert.deepEqual(go(), ['fake'])
})
`,
  )
  const hint = (file: string): string =>
    `hint: ${file} has an import statement for @acme/utils. mockImport made a new instance of each such package: a link to a package of the workspace is project code. The code under test has the new instance, with its own state. To use the same instance in the test, put the package in the list of modules under test. See "A package of the workspace" in ubq guide mock.`
  for (const out of onEach(p, 'top.test.ts')) {
    assert.match(out, /^fail: 1 failed, 1 passed/m, out)
    assert.contains(out, hint('top.test.ts'))
  }
  for (const out of onEach(p, 'in.test.ts')) {
    assert.match(out, /^fail: 2 failed, 1 passed/m, out)
    // Only the test with the mock has the hint.
    assert.equal(out.split(hint('in.test.ts')).length, 2, out)
  }
})

test('fresh: true gives a new instance of each module of the project', async () => {
  const load = () => import('./fixtures/fresh/uses.ts')
  const shared = await load()
  assert.equal(shared.take(), 1)
  // With no option and no mock, the module is the one of the test file.
  const same = await mockImport(load, [])
  assert.equal(same.take(), 2)
  const a = await mockImport(load, [], { fresh: true })
  const b = await mockImport(load, [], { fresh: true })
  assert.deepEqual([a.take(), a.take(), b.take(), shared.take()], [1, 2, 1, 3])
  // An import() with a name from a variable: Bun gives it the
  // module of the test file.
  assert.equal(await shared.late(), 1)
  assert.equal(await a.late(), process.versions.bun ? 2 : 1)
})
