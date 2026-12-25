// Type checks next to the tests, in each run of a TypeScript project.
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { any, assert, cleanup, test } from 'ubqtest'
import { expectedOf, runConfig } from '../src/typecheck.ts'
import { cli, project } from './setup.ts'

const modules = fileURLToPath(new URL('../node_modules/', import.meta.url))

test('a type error of a test file is its own in a project that the shell reached through a symbolic link', () => {
  const p = project()
  // The link is deeper than the folder: a path from the link is
  // not a path from the folder.
  const links = `${p.dir}-links`
  const link = join(links, 'a', 'link')
  cleanup(() => {
    rmSync(links, { recursive: true, force: true })
    rmSync(p.dir, { recursive: true })
  })
  mkdirSync(join(links, 'a'), { recursive: true })
  symlinkSync(p.dir, link, 'junction')
  writeFileSync(
    join(p.dir, 'typed.test.ts'),
    "import { assert, test } from 'ubqtest'\nconst count: number = 'one'\ntest('a', () => assert(count))\n",
  )
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: ['node'],
      },
      include: ['typed.test.ts'],
    }),
  )
  for (const name of ['typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  // A shell keeps the path with the link in PWD.
  const r = spawnSync('node', [cli, 'typed.test.ts'], {
    cwd: link,
    encoding: 'utf8',
    env: { ...process.env, CI: '', PWD: link },
  })
  assert.deepEqual(
    [r.status, r.stdout.split('\n').filter(line => /^(TYPE|fail|pass)/.test(line))],
    [1, ['TYPE typed.test.ts', 'fail: 0 failed, 1 passed, 1 type error (run 1: ubq failures 1)']],
  )
})

test('a run reports the type errors of the project', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'typed.test.ts'),
    `import { assert, test } from 'ubqtest'
const count: number = 'one'
test('passes at run time', () => {
  assert.ok(count)
})
`,
  )
  // No tsconfig.json: no type check.
  assert.deepEqual([p.ubq().code, p.ubq().last], [1, 'fail: 1 failed, 0 passed'])

  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        target: 'esnext',
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: ['node'],
      },
      include: ['typed.test.ts'],
    }),
  )
  for (const name of ['typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  const all = p.ubq()
  assert.equal(all.code, 1)
  assert.deepEqual(
    all.out
      .replace(/ \(run \d+[^)]*\)\n$/, '')
      .split('\n')
      .slice(-13),
    [
      'TYPE typed.test.ts',
      "  TS2322: Type 'string' is not assignable to type 'number'.",
      '  at typed.test.ts:2:7',
      "  > const count: number = 'one'",
      '',
      'TYPE typed.test.ts',
      '  TS2349: This expression is not callable.',
      `Type 'Hint<"Use assert(value)">' has no call signatures.`.padStart(58),
      '  at typed.test.ts:4:10',
      '  > assert.ok(count)',
      '',
      'set "ubq": { "typecheck": "warn" } in package.json to make type errors a warning instead of a failure.',
      'fail: 1 failed, 0 passed, 2 type errors',
    ],
  )
  // The store has the type errors of the run.
  const again = p.ubq('failures')
  assert.deepEqual(
    [again.code, again.out.includes('\nTYPE typed.test.ts\n'), again.last],
    [1, true, 'fail: 1 failed, 0 passed, 2 type errors'],
  )
  // A run of a selection checks the types too. The second run reads
  // the data of the first one, and reports the same errors.
  assert(existsSync(join(p.dir, '.ubq', 'types', 'tsbuildinfo')))
  // The checker reads only the test files of the run, and what
  // they import.
  const one = p.ubq('pass.ts')
  assert.deepEqual(
    [
      one.code,
      one.out
        .replace(/ \(run \d+[^)]*\)\n$/, '')
        .split('\n')
        .slice(-2),
    ],
    [0, ['skip pass.ts > not on this platform: needs a GPU', 'pass: 5 tests, 1 skipped']],
  )
  const repeat = p.ubq('--repeat', '2', 'pass.ts')
  assert.deepEqual([repeat.code, repeat.out.includes('TS2322')], [0, false])
  // The selected file has the errors: the run fails.
  const own = p.ubq('typed.test.ts')
  assert.deepEqual([own.code, own.last], [1, 'fail: 1 failed, 0 passed, 2 type errors'])

  // More than 20 errors get a count, not a block.
  const consts = Array.from({ length: 22 }, (_, i) => `const n${i}: number = 'x'`).join('\n')
  writeFileSync(join(p.dir, 'typed.test.ts'), `${consts}\n`)
  const many = p.ubq().out
  assert.deepEqual(
    [many.split('\n').filter(l => l.startsWith('TYPE ')).length, many.match(/^and \d+ more.*$/m)?.[0]],
    [20, 'and 2 more type errors.'],
  )
  // ubq failures shows all of them.
  assert.equal(
    p
      .ubq('failures')
      .out.split('\n')
      .filter(l => l.startsWith('TYPE ')).length,
    22,
  )
  // An error with no file.
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { noEmit: true, types: ['no-such-types'] }, include: ['typed.test.ts'] }),
  )
  assert.match(p.ubq().out, /^TYPE \(no file\)\n  TS2688: Cannot find type definition file for 'no-such-types'\./m)
})

test('a folder with its own tsconfig.json is checked for its test files', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const config = (include: string[]) =>
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        target: 'esnext',
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: ['node'],
      },
      include,
    })
  const source = (name: string) => `import { assert, test } from 'ubqtest'
const count: number = '${name}'
test('${name}', () => {
  assert(count)
})
`
  for (const name of ['typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  mkdirSync(join(p.dir, 'second'))
  writeFileSync(join(p.dir, 'tsconfig.json'), config(['first.test.ts']))
  writeFileSync(join(p.dir, 'first.test.ts'), source('first'))
  // The config of the root does not have this file.
  writeFileSync(join(p.dir, 'second/tsconfig.json'), config(['*.ts']))
  // The test file imports only a type of this file: no test runs it.
  writeFileSync(join(p.dir, 'second/shape.ts'), "export type Shape = { n: number }\nexport const bad: number = 'x'\n")
  // No test file imports this file: the checker does not read it.
  writeFileSync(join(p.dir, 'second/alone.ts'), "export const bad: number = 'x'\n")
  writeFileSync(
    join(p.dir, 'second/second.test.ts'),
    source('second') + "import type { Shape } from './shape.ts'\nexport const shape: Shape = { n: 1 }\n",
  )
  const all = p.ubq()
  assert.deepEqual(
    [
      all.code,
      all.last,
      all.out.includes('at first.test.ts:2:7'),
      all.out.includes('at second/second.test.ts:2:7'),
      all.out.includes('at second/shape.ts:2:14'),
      all.out.includes('alone.ts'),
    ],
    [1, 'fail: 0 failed, 2 passed, 3 type errors', true, true, true, false],
  )
  const one = p.ubq('second/second.test.ts')
  assert.deepEqual(
    [one.code, one.out.includes('first.test.ts') || one.out.includes('shape.ts'), one.last],
    [1, false, 'fail: 0 failed, 1 passed, 1 type error, 1 type error in other files'],
  )
  // The run does not print the error of the other file. The store
  // has it, and `ubq failures` prints it.
  const stored = p.ubq('failures')
  assert.deepEqual(
    [stored.out.includes('at second/second.test.ts:2:7'), stored.out.includes('at second/shape.ts:2:14'), stored.last],
    [true, true, 'fail: 0 failed, 1 passed, 1 type error, 1 type error in other files'],
  )
})

test('the checker reads the test files of the run, what they import, declaration files, and type tests', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const name of ['typescript', '@typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  const options = {
    module: 'nodenext',
    target: 'esnext',
    strict: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    types: ['node'],
  }
  mkdirSync(join(p.dir, 'base'))
  mkdirSync(join(p.dir, 'src/deep'), { recursive: true })
  // The lists are those of a config that the tsconfig.json extends.
  writeFileSync(
    join(p.dir, 'base/tsconfig.json'),
    JSON.stringify({ compilerOptions: options, include: ['../src/**/*', '../*.test.ts', '../*.mjs'] }),
  )
  writeFileSync(join(p.dir, 'tsconfig.json'), JSON.stringify({ extends: './base/tsconfig.json' }))
  // A global that a declaration file gives, which no file imports.
  writeFileSync(join(p.dir, 'src/deep/globals.d.ts'), 'declare const BUILD: string\n')
  writeFileSync(join(p.dir, 'src/used.ts'), 'export const used = (): string => BUILD\n')
  writeFileSync(join(p.dir, 'src/alone.ts'), "export const alone: number = 'x'\n")
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    "import { assert, test } from 'ubqtest'\nimport { used } from './src/used.ts'\ntest('a', () => assert.equal(typeof used, 'function'))\n",
  )
  // The config has no allowJs: the checker does not get this file.
  writeFileSync(join(p.dir, 'b.test.mjs'), "import { assert, test } from 'ubqtest'\ntest('b', () => assert(true))\n")
  p.configure({ include: ['*.test.ts', '*.test.mjs'] })
  const fine = p.ubq()
  assert.equal(fine.last, 'pass: 2 tests', fine.out + fine.err)
  // The config that ubq made for the checker is not there after the run.
  assert.deepEqual(
    readdirSync(join(p.dir, '.ubq/types')).filter(name => name.endsWith('.json')),
    [],
  )
  // A new declaration file gives a name that was an error: the
  // checker starts with no data of the run before.
  writeFileSync(join(p.dir, 'src/used.ts'), 'export const used = (): string => BUILD + MORE\n')
  assert.equal(p.ubq().last, 'fail: 0 failed, 2 passed, 1 type error')
  writeFileSync(join(p.dir, 'src/deep/more.d.ts'), 'declare const MORE: string\n')
  const more = p.ubq()
  assert.equal(more.last, 'pass: 2 tests', more.out + more.err)
  // A file of type tests is not a test file of the run.
  writeFileSync(join(p.dir, 'src/shape.test-d.ts'), "export const shape: number = 'x'\n")
  const types = p.ubq()
  assert.deepEqual(
    [types.last, types.out.includes('at src/shape.test-d.ts:1:14')],
    ['fail: 0 failed, 2 passed, 1 type error', true],
  )
  rmSync(join(p.dir, 'src/shape.test-d.ts'))
  // A run of a selection keeps its data in a different file.
  assert.equal(p.ubq('a.test.ts').last, 'pass: 1 test')
  assert.deepEqual(readdirSync(join(p.dir, '.ubq/types')).sort(), [
    'tsbuildinfo',
    'tsbuildinfo-part',
    'tsbuildinfo-part.files',
    'tsbuildinfo.files',
  ])
  // A base config that ubq cannot read: the checker reads each file of the config.
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    JSON.stringify({
      extends: ['./base/tsconfig.json', 'no-such-package/tsconfig.json'],
      compilerOptions: options,
      include: ['src', '*.test.ts'],
    }),
  )
  const whole = p.ubq()
  assert.deepEqual([whole.out.includes('at src/alone.ts:1:14'), whole.out.includes('TS6053')], [true, true], whole.out)
})

test('runConfig: the config of a run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ubq-runconfig-'))
  cleanup(() => rmSync(dir, { recursive: true }))
  const at = (name: string): string => join(dir, name).split(sep).join('/')
  const write = (json: object): void => writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(json))
  const made = (...files: string[]): unknown => JSON.parse(runConfig(join(dir, 'tsconfig.json'), files.map(at))!)
  // No lists: each file below the config.
  write({})
  const all = made('a.test.ts', 'b.test.js') as { include: string[] }
  assert.matchOnly(all, { extends: at('tsconfig.json'), files: [at('a.test.ts')], include: any.array })
  assert.deepEqual(
    [all.include.length, all.include.slice(0, 4)],
    [11, [at('**/*.d.ts'), at('**/*.d.mts'), at('**/*.d.cts'), at('**/*.test-d.ts')]],
  )
  // `files` and no `include`: no pattern. JavaScript with allowJs.
  write({ compilerOptions: { allowJs: true }, files: ['env.d.ts', 'main.ts', 'b.test.js'], exclude: ['c.test.ts'] })
  assert.matchOnly(made('a.test.ts', 'b.test.js', 'c.test.ts'), {
    extends: at('tsconfig.json'),
    files: [at('env.d.ts'), at('b.test.js')],
    include: [],
  })
  // Each form of an `include` pattern.
  write({
    include: ['src', 'lib/**', 'test/*.ts', '${configDir}/types/env.d.ts', 'x/*.test.ts', 'main.ts'],
    references: [{ path: './lib' }],
  })
  const config = made('test/a.test.ts', 'other/b.test.ts') as {
    files: string[]
    include: string[]
    references: unknown
  }
  assert.deepEqual(
    [config.files, config.references, config.include.filter(name => name.endsWith('.d.ts'))],
    [
      [at('test/a.test.ts')],
      [{ path: at('lib') }],
      [at('src/**/*.d.ts'), at('lib/**/*.d.ts'), at('test/*.d.ts'), at('types/env.d.ts')],
    ],
  )
  // A config that is not there.
  assert.equal(runConfig(join(dir, 'none/tsconfig.json'), []), undefined)
})

test('a TypeScript with no native program, and a native program that does not start', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true, force: true }))
  writeFileSync(join(p.dir, 'tsconfig.json'), JSON.stringify({ include: ['pass.ts'] }))
  // A package with only the JavaScript program, which prints one error.
  const ts = join(p.dir, 'node_modules/typescript')
  mkdirSync(join(ts, 'bin'), { recursive: true })
  writeFileSync(join(ts, 'package.json'), JSON.stringify({ name: 'typescript', bin: { tsc: './bin/tsc' } }))
  writeFileSync(join(ts, 'bin/tsc'), "console.log('pass.ts(1,1): error TS1000: from the program of the package')\n")
  const old = p.ubq('pass.ts')
  assert.deepEqual(
    [old.code, old.out.split('\n').slice(0, 2)],
    [1, ['TYPE pass.ts', '  TS1000: from the program of the package']],
  )
  // A program that fails with no error list, and one that the
  // system stops, have no result.
  writeFileSync(join(ts, 'bin/tsc'), "console.error('out of memory')\nprocess.exit(3)\n")
  const failed = p.ubq('pass.ts')
  assert.deepEqual(
    [failed.code, failed.out.split('\n').slice(0, 3)],
    [
      1,
      [
        'TYPE (no file)',
        '  ubq: the type checker of tsconfig.json stopped with exit code 3, and its result is not complete. Run again.',
        '  out of memory',
      ],
    ],
  )
  // Windows has no signals: a program that is stopped there ends
  // with exit code 1, as a checker with errors does. ubq can only
  // see it if the program wrote no error.
  writeFileSync(
    join(ts, 'bin/tsc'),
    `${process.platform === 'win32' ? '' : "console.log('pass.ts(1,1): error TS1000: one')\n"}process.kill(process.pid, 'SIGKILL')\nsetTimeout(() => {}, 9999)\n`,
  )
  const killed = p.ubq('pass.ts')
  assert.equal(killed.code, 1)
  assert.match(killed.out, /^  ubq: the type checker of tsconfig\.json stopped with (SIGKILL|exit code 1), and/m)
  // A native program that is not a program.
  const native = join(p.dir, `node_modules/@typescript/typescript-${process.platform}-${process.arch}`)
  mkdirSync(join(native, 'lib'), { recursive: true })
  writeFileSync(join(native, 'package.json'), '{}')
  writeFileSync(join(native, 'lib', process.platform === 'win32' ? 'tsc.exe' : 'tsc'), 'not a program')
  const broken = p.ubq('pass.ts')
  assert.deepEqual([broken.code, broken.out.split('\n')[0]], [1, 'TYPE (no file)'])
  assert.match(broken.out, /^  ubq: the type checker did not start: /m)
})

test('the place of a type error in the expected value of an assertion', () => {
  // The place is the character after `^`.
  const at = (code: string): string | undefined => expectedOf(code.replace('^', ''), code.indexOf('^'))
  assert.equal(at('assert.equal(a, ^b)'), 'equal')
  assert.equal(at('assert.deepEqual<{ a: 1 }>(f(a, b), { k: [1, { j: 2 }], v: ^b })'), 'deepEqual')
  assert.equal(at('assert.notEqual(a, [1, ^b])'), 'notEqual')
  // The actual value, an argument of an other call, and code that is not in a call.
  assert.equal(at('assert.equal(^a, b)'), undefined)
  assert.equal(at('assert.equal(a, f(x, ^y))'), undefined)
  assert.equal(at('other(a, ^b)'), undefined)
  assert.equal(at('const a: number = ^b'), undefined)
})

test('a type error in the expected value of an assertion has a hint', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const name of ['typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: ['node'] }, include: ['hint.test.ts'] }),
  )
  writeFileSync(
    join(p.dir, 'hint.test.ts'),
    `import { assert, isMatch, test } from 'ubqtest'
const f = (a: string | null, b: string | undefined): void => {
  assert.equal(a, b)
  assert.deepEqual({ v: a }, { v: b })
}
type Json = string | number | null | Json[] | { [key: string]: Json }
interface Row {
  a: number
}
const g = (body: Json, row: Row, n: { v: number }): void => {
  assert.match(body, { xs: [row] })
  assert(isMatch(n, { v: 'one' }))
  assert.match(n, { v: any.number })
}
test('t', () => {
  f('x', 'x')
  assert(g)
})
`,
  )
  const { out } = p.ubq('hint.test.ts')
  const hints = out.split('\n').filter(line => line.startsWith('  hint: ') || line.startsWith('  at '))
  assert.deepEqual(
    hints,
    [
      '  hint: this is the expected value of assert.equal. It must have the type of the actual value. To compare two different types on purpose: assert.equal<unknown>(a, b)',
      '  at hint.test.ts:3:19',
      '  hint: this is the expected value of assert.deepEqual. It must have the type of the actual value. To compare two different types on purpose: assert.deepEqual<unknown>(a, b)',
      '  at hint.test.ts:4:32',
      '  hint: this is the pattern of assert.match. It must fit the type of the actual value: its keys, and the types of their values. A value of an interface type does not fit a type with an index signature, such as a JSON type. For a pattern that does not fit on purpose: assert.match<unknown>(value, pattern)',
      '  at hint.test.ts:11:22',
      '  hint: this is the pattern of isMatch. It must fit the type of the actual value: its keys, and the types of their values. A value of an interface type does not fit a type with an index signature, such as a JSON type. For a pattern that does not fit on purpose: isMatch<unknown>(value, pattern)',
      '  at hint.test.ts:12:23',
      "  hint: any.number and the other functions for a pattern are in the object any of ubqtest. Import it: import { any } from 'ubqtest'",
      '  at hint.test.ts:13:24',
    ],
    out,
  )
})

test('a type error for syntax that Node cannot run has a hint', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const name of ['typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, erasableSyntaxOnly: true, types: ['node'] },
      include: ['enum.test.ts'],
    }),
  )
  writeFileSync(
    join(p.dir, 'enum.test.ts'),
    "import { assert, test } from 'ubqtest'\nenum E {\n  A,\n}\ntest('t', () => assert.equal(E.A, 0))\n",
  )
  const { out } = p.ubq('enum.test.ts')
  const lines = out.split('\n')
  const at = lines.indexOf('TYPE enum.test.ts')
  assert.deepEqual(
    lines.slice(at, at + 5),
    [
      'TYPE enum.test.ts',
      "  TS1294: This syntax is not allowed when 'erasableSyntaxOnly' is enabled.",
      '  hint: Node cannot run this syntax with only its types removed. Change this syntax, or run `ubq doctor`: it has the other choices for the person who owns the project.',
      '  at enum.test.ts:2:6',
      '  > enum E {',
    ],
    out,
  )
})

test('a tsconfig.json with only references: ubq makes tsconfig.ubq.json, one time, and reads it', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const name of ['typescript', '@typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  // A monorepo as Nx makes it: the base config at the root, and in
  // each project a config with only references.
  const write = (file: string, value: unknown): void =>
    writeFileSync(join(p.dir, file), typeof value === 'string' ? value : JSON.stringify(value))
  for (const dir of ['libs/common/src', 'apps/app/src']) mkdirSync(join(p.dir, dir), { recursive: true })
  write('tsconfig.base.json', {
    compilerOptions: {
      module: 'nodenext',
      target: 'esnext',
      strict: true,
      composite: true,
      declaration: true,
      emitDeclarationOnly: true,
      allowImportingTsExtensions: true,
      skipLibCheck: true,
      types: ['node'],
      paths: { '@x/common': ['./libs/common/src/index.ts'] },
    },
  })
  for (const dir of ['libs/common', 'apps/app']) {
    // With a comment and a last comma, as a tsconfig file can have.
    write(
      `${dir}/tsconfig.json`,
      '{\n  // the projects\n  "extends": "../../tsconfig.base.json", "files": [], "include": [],\n  "references": [{ "path": "./tsconfig.lib.json" }, { "path": "./tsconfig.spec.json" }, { "path": "../other" },],\n}',
    )
    write(`${dir}/tsconfig.lib.json`, {
      extends: './tsconfig.json',
      compilerOptions: { outDir: '../../dist/lib' },
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts'],
    })
    write(`${dir}/tsconfig.spec.json`, {
      extends: ['./tsconfig'],
      include: ['src/**/*.spec.ts'],
      references: [{ path: './tsconfig.lib.json' }, { path: '../../libs/common/tsconfig.lib.json' }],
    })
  }
  write('libs/common/src/index.ts', 'export const add = (a: number, b: number): number => a + b\n')
  // The source of a different project, by a path of `paths`.
  write(
    'apps/app/src/three.spec.ts',
    "import { assert, test } from 'ubqtest'\nimport type * as common from '@x/common'\nconst text: string = 0 as unknown as typeof common.add\ntest('three', () => assert.equal<unknown>(text, 0))\n",
  )
  p.configure({ include: ['**/src/**/*.spec.ts'] })
  const first = p.ubq('apps/app/src/three.spec.ts')
  assert.equal(
    first.err,
    'note: ubq wrote apps/app/tsconfig.ubq.json for its type check. apps/app/tsconfig.json has only "references", and "tsc -p" of it reads no file. The new file extends apps/app/tsconfig.spec.json. Commit it.\n',
  )
  // The one error is the error of the test file: no TS6305 for the
  // project that is not built, and no TS6059 for a file out of the
  // folder.
  assert.deepEqual(first.out.split('\n').slice(0, 4), [
    'TYPE apps/app/src/three.spec.ts',
    "  TS2322: Type '(a: number, b: number) => number' is not assignable to type 'string'.",
    '  at apps/app/src/three.spec.ts:3:7',
    '  > const text: string = 0 as unknown as typeof common.add',
  ])
  assert.match(first.last!, /^fail: 0 failed, 1 passed, 1 type error$/)
  const made = join(p.dir, 'apps/app/tsconfig.ubq.json')
  assert.deepEqual(JSON.parse(readFileSync(made, 'utf8').replace(/^\/\/.*\n/gm, '')), {
    extends: './tsconfig.spec.json',
    compilerOptions: { composite: false, noEmit: true, rootDir: '../..' },
  })
  // No config for a folder with no test file of the run.
  assert(!existsSync(join(p.dir, 'libs/common/tsconfig.ubq.json')))
  // The file is of the project now: ubq reads it, and does not write it.
  writeFileSync(made, readFileSync(made, 'utf8').replace('"noEmit": true', '"noEmit": true, "noImplicitAny": false'))
  write(
    'apps/app/src/three.spec.ts',
    "import { assert, test } from 'ubqtest'\nconst f = (a) => a\ntest('three', () => assert.equal(f(1), 1))\n",
  )
  const second = p.ubq('apps/app/src/three.spec.ts')
  assert.deepEqual([second.err, second.last], ['', 'pass: 1 test'])
  assert.match(readFileSync(made, 'utf8'), /"noImplicitAny": false/)
  // `ubq doctor` reads the options of the same file.
  assert.match(p.ubq('doctor').out, /^note apps\/app\/tsconfig\.ubq\.json does not set "erasableSyntaxOnly"/m)
})

test('a referenced project that is not built has a hint', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const name of ['typescript', '@typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  mkdirSync(join(p.dir, 'lib'))
  const options = {
    module: 'nodenext',
    target: 'esnext',
    strict: true,
    allowImportingTsExtensions: true,
    types: ['node'],
  }
  writeFileSync(
    join(p.dir, 'lib/tsconfig.json'),
    JSON.stringify({ compilerOptions: { ...options, composite: true, emitDeclarationOnly: true, outDir: 'out' } }),
  )
  writeFileSync(join(p.dir, 'lib/one.ts'), 'export const one = 1\n')
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { ...options, noEmit: true },
      include: ['ref.test.ts'],
      references: [{ path: './lib' }],
    }),
  )
  writeFileSync(
    join(p.dir, 'ref.test.ts'),
    "import { assert, test } from 'ubqtest'\nimport { one } from './lib/one.ts'\ntest('one', () => assert.equal(one, 1))\n",
  )
  const lines = p.ubq('ref.test.ts').out.split('\n')
  const at = lines.findIndex(line => line.startsWith('  TS6305: '))
  assert.equal(
    lines[at + 1],
    '  hint: the tsconfig has "references", and the checker reads a referenced project from its build output, which is not there or is old. Build the referenced projects (tsc -b), in CI too, before the tests.',
  )
})

test('the typecheck key: no check, or type errors that are warnings', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const name of ['typescript', '@typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        target: 'esnext',
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: ['node'],
      },
      include: ['wrong.test.ts'],
    }),
  )
  writeFileSync(
    join(p.dir, 'wrong.test.ts'),
    "import { assert, test } from 'ubqtest'\nconst n: number = 'x' as never as string\ntest('runs', () => assert(n))\n",
  )
  const hint =
    'set "ubq": { "typecheck": "warn" } in package.json to make type errors a warning instead of a failure.\n'
  const strict = p.ubq('wrong.test.ts')
  assert.equal(strict.last, 'fail: 0 failed, 1 passed, 1 type error')
  assert(strict.out.includes(hint), strict.out)
  for (const key of [{ typecheck: false }, { skipTypecheck: true }]) {
    p.configure(key)
    assert.equal(p.ubq('wrong.test.ts').last, 'pass: 1 test')
    assert.equal(p.ubq('wrong.test.ts', 'pass.ts').last, 'pass: 6 tests, 1 skipped')
  }

  p.configure({ typecheck: 'warn' })
  // One file runs in the process of the command. Two do not.
  for (const [files, last] of [
    [['wrong.test.ts'], 'pass: 1 test, 1 type error'],
    [['wrong.test.ts', 'pass.ts'], 'pass: 6 tests, 1 skipped, 1 type error'],
  ] as const) {
    const r = p.ubq(...files)
    assert.deepEqual([r.code, r.last, r.out.includes('TYPE'), r.out.includes(hint)], [0, last, false, false])
    assert.match(r.err, /^TYPE wrong\.test\.ts\n  TS2322: /m)
  }
  // The command that shows the failures of a run has them on stdout.
  const stored = p.ubq('failures')
  assert.deepEqual([stored.code, stored.err], [0, ''])
  assert.match(stored.out, /^TYPE wrong\.test\.ts$/m)
  assert(!/type error/.test(p.ubq('check').out))

  // More than 20: the last line of a pass does not name the
  // command, so the count does.
  const consts = Array.from({ length: 22 }, (_, i) => `const n${i}: number = 'x'`).join('\n')
  writeFileSync(
    join(p.dir, 'wrong.test.ts'),
    `import { assert, test } from 'ubqtest'\n${consts}\ntest('runs', () => assert(true))\n`,
  )
  const many = p.ubq('wrong.test.ts')
  assert.deepEqual([many.code, many.last], [0, 'pass: 1 test, 22 type errors'])
  assert.match(many.err, /^and 2 more type errors\. See them: ubq failures \d+$/m)

  // A file of type tests checks only types: its error fails the
  // run, with no hint to set the key.
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    readFileSync(join(p.dir, 'tsconfig.json'), 'utf8').replace('"wrong.test.ts"', '"wrong.test.ts", "shape.test-d.ts"'),
  )
  writeFileSync(
    join(p.dir, 'shape.test-d.ts'),
    "import { assert, test } from 'ubqtest'\ntest('the type', () => assert.type<string, number>())\n",
  )
  const typed = p.ubq('wrong.test.ts', 'shape.test-d.ts')
  assert.deepEqual([typed.code, typed.last], [1, 'fail: 0 failed, 2 passed, 23 type errors'])
  assert.match(typed.out, /^TYPE shape\.test-d\.ts\n  TS2344: /m)
  assert(!typed.out.includes(hint), typed.out)
  assert.match(typed.err, /^TYPE wrong\.test\.ts\n/m)
  assert.match(p.ubq('check').out, /1 type error/)
})

test('a type error in a folder that is a different project is not an error of this project', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const name of ['typescript', '@typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        target: 'esnext',
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: ['node'],
      },
      exclude: ['*.ts', 'src'],
    }),
  )
  mkdirSync(join(p.dir, 'other/deep'), { recursive: true })
  writeFileSync(join(p.dir, 'other/package.json'), '{}')
  writeFileSync(join(p.dir, 'other/deep/bad.ts'), "export const n: number = 'x'\n")
  mkdirSync(join(p.dir, 'own'))
  writeFileSync(
    join(p.dir, 'own/fine.test.ts'),
    "import { assert, test } from 'ubqtest'\nimport { n } from '../other/deep/bad.ts'\ntest('fine', () => assert(n))\n",
  )
  assert.equal(p.ubq().last, 'pass: 1 test')
  // With no package.json there, the folder is of this project.
  rmSync(join(p.dir, 'other/package.json'))
  assert.equal(p.ubq().last, 'fail: 0 failed, 1 passed, 1 type error')
})

test('a line of a type error that is too long shows its start and its end', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const name of ['typescript', '@typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        noErrorTruncation: true,
        types: ['node'],
      },
      include: ['long.test.ts'],
    }),
  )
  const name = 'x'.repeat(2000)
  writeFileSync(
    join(p.dir, 'long.test.ts'),
    `import { assert, test } from 'ubqtest'
const made: { inner: { id: '${name}' } } = { inner: { id: 1 } }
test('passes at run time', () => assert(made))
`,
  )
  const r = p.ubq()
  const lines = r.out.split('\n')
  assert.deepEqual(
    lines.filter(line => line.length > 700),
    [],
  )
  assert.match(
    r.out,
    /TS2322: Type 'number' is not assignable to type '"x{300,} \.\.\. \(1\d\d\d characters not shown\) \.\.\. x+"'\./,
  )
})

test('assert.type is one assertion at run time, and a type error if the types differ', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'types.test.ts'),
    `import { assert, test } from 'ubqtest'
const shape = { kind: 'circle', radius: 1 }
test('same', () => assert.type<typeof shape, { kind: string; radius: number }>())
test('differs', () => assert.type<typeof shape, { kind: 'circle'; radius: number }>())
`,
  )
  // No tsconfig.json: no type check, and each test has its assertion.
  assert.equal(p.ubq().last, 'pass: 2 tests')
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        target: 'esnext',
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: ['node'],
      },
    }),
  )
  for (const name of ['typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  const r = p.ubq()
  assert.equal(r.last, 'fail: 0 failed, 2 passed, 1 type error')
  // The error names both types.
  assert.match(
    r.out,
    /TYPE types\.test\.ts\n {2}TS\d+: .*'the types differ': \{ actual: \{ kind: string; radius: number; \}; expected: \{ kind: "circle"; radius: number; \}; \}.*\n {2}at types\.test\.ts:4:/,
  )
})
