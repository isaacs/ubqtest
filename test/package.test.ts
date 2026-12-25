// The package that `npm run build` makes works in a project that
// installs it: as a plain program on each runtime, through the
// `ubq` command, and for the type checker.
import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assert, cleanup, test } from 'ubqtest'
import { addBare, addDefine, addJsx, project, remove } from './setup.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ubq-package-')))
cleanup(() => rmSync(dir, { recursive: true }))
// The package is in the repository, with source maps, and the
// project has a link to it. So the code of the package that these
// tests run is coverage of `src/`: the tests run the runner
// on each runtime, which no other test does.
const built = join(root, '.ubq', `package-test-${process.pid}`)
cleanup(() => remove(built))
const build = spawnSync('node', ['scripts/build.ts', built], {
  cwd: root,
  encoding: 'utf8',
  env: { ...process.env, UBQ_SOURCEMAP: '1' },
})
mkdirSync(join(dir, 'node_modules'))
symlinkSync(built, join(dir, 'node_modules/ubqtest'), 'junction')
const pkg = join(dir, 'node_modules/ubqtest')
// The command runs from its real path. Deno keeps the path of a
// link, and then the file is not a file of this repository.

const files: Record<string, string> = {
  'package.json': '{ "type": "module" }',
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      module: 'nodenext',
      target: 'esnext',
      strict: true,
      noEmit: true,
      allowImportingTsExtensions: true,
      erasableSyntaxOnly: true,
      types: ['node'],
    },
    include: ['src', 'test'],
  }),
  'src/add.ts': `import { sep } from 'node:path'
export const add = (a: number, b: number): number => a + b
export const separator = (): string => sep
export const never = (): number => 0
`,
  'test/add.test.ts': `import { assert, mockImport, test } from 'ubqtest'
import { add } from '../src/add.ts'

test('adds', () => {
  assert.equal(add(1, 2), 3)
})

test('a mock', async () => {
  const mocked = await mockImport(() => import('../src/add.ts'), [
    [() => import('node:path'), { sep: '/' }],
  ])
  assert.equal(mocked.separator(), '/')
})
`,
  'test/bad.ts': `import { test } from 'ubqtest'
test.only('x', () => {})
`,
}
for (const [name, text] of Object.entries(files)) {
  mkdirSync(join(dir, name, '..'), { recursive: true })
  writeFileSync(join(dir, name), text)
}
symlinkSync(join(root, 'node_modules/@types'), join(dir, 'node_modules/@types'), 'junction')

const sh = (cmd: string, ...args: string[]) => {
  const r = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8' })
  return {
    code: r.status,
    err: r.stderr,
    lines: r.stdout
      .replace(/ \(run \d+[^)]*\)\n$/, '')
      .trimEnd()
      .split('\n'),
  }
}
const has = (cmd: string): string | false => spawnSync(cmd, ['--version']).status !== 0 && `${cmd} is not installed`

test('the build has no errors, and the package has no dependencies', async () => {
  assert.equal(build.stderr, '')
  assert.equal(build.status, 0)
  const { default: manifest } = await import(pathToFileURL(join(pkg, 'package.json')).href, { with: { type: 'json' } })
  // The packages that a project can add: the driver of
  // `ubqtest/browser`, and the tool of `ubqtest/workers`.
  assert.deepEqual(
    Object.keys(manifest).filter(key => /dependencies/i.test(key)),
    ['peerDependencies', 'peerDependenciesMeta'],
  )
  assert.deepEqual(
    [manifest.peerDependencies, manifest.peerDependenciesMeta],
    [
      { 'playwright-core': '>=1.49', wrangler: '>=4' },
      { 'playwright-core': { optional: true }, wrangler: { optional: true } },
    ],
  )
})

for (const [cmd, ...args] of [['node'], ['deno', 'run', '-A'], ['bun']] as const)
  test(`a test file is a plain program on ${cmd}`, { skip: has(cmd) }, () => {
    const r = sh(cmd, ...args, 'test/add.test.ts')
    assert.deepEqual([r.lines, r.err], [['pass: 2 tests'], ''])
  })

for (const [cmd, ...args] of [['node'], ['deno', 'run', '-A'], ['bun']] as const)
  test(`the ubq command on ${cmd}, with coverage`, { skip: has(cmd) }, () => {
    const ubq = join(built, 'cli.js')
    // The store keeps the coverage of each runtime. This test
    // is about one runtime.
    remove(join(dir, '.ubq'))
    assert.deepEqual(sh(cmd, ...args, ubq).lines, ['pass: 2 tests'])
    // With a repeat, the runner starts a process for the file. That is
    // the code of the runner for this runtime.
    assert.deepEqual(sh(cmd, ...args, ubq, '--repeat', '2').lines, [
      'repeat 2: 0 failed some times, 0 failed each time, 2 passed each time',
      'pass: 2 tests',
    ])
    assert.deepEqual(sh(cmd, ...args, ubq, 'uncovered').lines, [
      'src/add.ts:4:22  (): number => 0',
      '1 uncovered range in 1 of the 1 file that tests ran',
    ])
  })

test('ubq skill, ubq convert, and ubq review from the package', () => {
  const ubq = join(built, 'cli.js')
  // The folder is not in git.
  const review = sh('node', ubq, 'review')
  assert.deepEqual([review.code, review.err], [4, 'ubq: ubq review needs a git commit. Not a commit here: HEAD\n'])
  assert.deepEqual(sh('node', ubq, 'skill', '.agent/skills').lines, ['wrote .agent/skills/use-ubq/SKILL.md'])
  assert.equal(
    readFileSync(join(dir, '.agent/skills/use-ubq/SKILL.md'), 'utf8'),
    readFileSync(join(root, 'skills/use-ubq/SKILL.md'), 'utf8'),
  )
  writeFileSync(join(dir, 'v.test.ts'), "import { expect, test } from 'vitest'\ntest('x', () => expect(1).toBe(1))\n")
  cleanup(() => remove(join(dir, 'v.test.ts')))
  assert.equal(
    sh('node', ubq, 'convert', '--dry', 'v.test.ts').lines[0],
    'to convert v.test.ts (vitest): 2 changes, 0 TODO',
  )
})

for (const [cmd, ...args] of [['node'], ['deno', 'run', '-A'], ['bun']] as const)
  test(`the tests of a Worker in workerd, with the ubq command on ${cmd}`, { skip: has(cmd), timeout: 120_000 }, () => {
    const worker = realpathSync.native(mkdtempSync(join(tmpdir(), 'ubq-package-workers-')))
    cleanup(() => remove(worker))
    cpSync(join(root, 'test/fixtures/workers'), worker, { recursive: true })
    writeFileSync(
      join(worker, 'package.json'),
      JSON.stringify({
        type: 'module',
        // The first request to a Durable Object takes more than 5 s
        // on a slow machine.
        ubq: { timeout: 30_000, workers: [{ config: 'wrangler.jsonc', include: ['test/**/*.test.ts'] }] },
      }),
    )
    mkdirSync(join(worker, 'node_modules'))
    symlinkSync(pkg, join(worker, 'node_modules/ubqtest'), 'junction')
    symlinkSync(join(root, 'node_modules/wrangler'), join(worker, 'node_modules/wrangler'), 'junction')
    const run = (...more: string[]) => {
      const r = spawnSync(cmd, [...args, join(built, 'cli.js'), ...more], {
        cwd: worker,
        encoding: 'utf8',
        env: { ...process.env, CI: '' },
      })
      return [
        r.stdout
          .replace(/ \(run \d+[^)]*\)\n$/, '')
          .trimEnd()
          .split('\n'),
        r.stderr,
      ]
    }
    assert.deepEqual(run(), [['pass: 7 tests'], ''])
    assert.deepEqual(run('uncovered'), [
      [
        "src/index.ts:33:32  return new Response('this line has no test')",
        '1 uncovered range in 1 of the 2 files that tests ran',
      ],
      '',
    ])
  })

// A stand-in for nvim gives the folder, so the test runs also on a
// system with no Neovim. Windows cannot run the shell script as nvim.
test(
  'ubq nvim from the package',
  { skip: process.platform === 'win32' && 'a shell script is not a program on Windows' },
  () => {
    const config = join(dir, 'xdg')
    cleanup(() => remove(config))
    const bin = join(dir, 'nvim-bin')
    mkdirSync(bin)
    cleanup(() => remove(bin))
    writeFileSync(join(bin, 'nvim'), `#!/bin/sh\nprintf '%s' '${config}'\n`)
    chmodSync(join(bin, 'nvim'), 0o755)
    const r = spawnSync('node', [join(built, 'cli.js'), 'nvim'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
    })
    assert.equal(r.status, 0, r.stderr)
    for (const file of ['lsp/ubq.lua', 'plugin/ubq.lua'])
      assert.equal(readFileSync(join(config, file), 'utf8'), readFileSync(join(root, 'nvim', file), 'utf8'))
  },
)

test('docs/api.md is current', () => {
  const r = spawnSync('node', ['scripts/api-docs.ts', '--check', join(pkg, 'types')], { cwd: root, encoding: 'utf8' })
  assert.deepEqual([r.status, r.stderr], [0, ''])
})

test('the package runs a project with the transform key', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  rmSync(join(p.dir, 'node_modules/ubqtest'))
  symlinkSync(built, join(p.dir, 'node_modules/ubqtest'), 'junction')
  symlinkSync(join(root, 'node_modules/typescript5'), join(p.dir, 'node_modules/typescript'), 'junction')
  writeFileSync(
    join(p.dir, 'package.json'),
    JSON.stringify({
      type: 'module',
      ubq: { transform: 'typescript', include: ['enum.spec.ts'], skipTypecheck: true },
    }),
  )
  writeFileSync(
    join(p.dir, 'enum.spec.ts'),
    "import { assert, test } from 'ubqtest'\nenum Kind {\n  A = 1,\n}\ntest('an enum', () => assert.equal(Kind.A, 1))\n",
  )
  const r = spawnSync('node', [join(built, 'cli.js')], {
    cwd: p.dir,
    encoding: 'utf8',
    env: { ...process.env, CI: '' },
  })
  assert.match(r.stdout, /^pass: 1 test \(run 1\)$/m, r.stdout + r.stderr)
})

test('the guide, the version, and the doctor of the package', () => {
  const ubq = join(built, 'cli.js')
  assert.equal(sh('node', ubq, 'guide').lines[0], '# ubq guide')
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
  assert.deepEqual(sh('node', ubq, '--version').lines, [version])
  assert.equal(sh('node', ubq, 'doctor').lines.at(-1), 'doctor: 0 problems')
})

test('the runner on deno gives the same output as on node', { skip: has('deno'), timeout: 120_000 }, async () => {
  // The fixture project, with the built package in place of the source.
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const f of ['busy.ts', 'hang.ts', 'output.ts']) cpSync(join(root, 'test/fixtures', f), join(p.dir, f))
  // The link to the source. On Windows it is a junction, which is a
  // folder: Node 24.11 does not remove it with `rmSync`.
  if (process.platform === 'win32') rmdirSync(join(p.dir, 'node_modules/ubqtest'))
  else rmSync(join(p.dir, 'node_modules/ubqtest'))
  cpSync(pkg, join(p.dir, 'node_modules/ubqtest'), { recursive: true })
  // As the published package: with no source maps. With a map, Deno
  // gives the places of a stack in the source of ubq, and the report
  // of a failure has frames of the library.
  for (const name of readdirSync(join(p.dir, 'node_modules/ubqtest')))
    if (name.endsWith('.map')) rmSync(join(p.dir, 'node_modules/ubqtest', name))
  const ubq = join(built, 'cli.js')
  const run = (cmd: string[], ...args: string[]): Promise<string[]> =>
    new Promise(done => {
      const child = spawn(cmd[0]!, [...cmd.slice(1), ubq, ...args], { cwd: p.dir, env: { ...process.env, CI: '' } })
      let text = ''
      child.stdout.on('data', data => (text += data))
      child.stderr.on('data', data => (text += data))
      // The run number, the seed, and the port of a server change
      // with each run.
      child.on('close', () => {
        const lines = text
          .split('\n')
          .filter(l => !l.startsWith('For the same test order'))
          .map(l => l.replace(/ \(run \d+[^)]*\)$/, '').replace(/\(port \d+\)/, '(port N)'))
        // Deno has no async tracking for a server, so its hang rerun
        // does not name the line that opened one.
        const server = lines.indexOf('HANG hang.ts > times out with a server open')
        if (server >= 0) lines.splice(server, 4)
        done(lines)
      })
    })
  const deno = ['deno', 'run', '-A']
  // The runs are at the same time: some of them wait for a time limit.
  // They share one store, so the count of the note of uncovered code
  // depends on which runs ended first.
  const compare = (cmd: string[], ...args: string[]) =>
    run(cmd, ...args).then(lines => lines.filter(l => !l.startsWith('note:')))
  const same = async (...files: string[]): Promise<void> =>
    assert.deepEqual(await compare(deno, ...files), await compare(['node'], ...files), files.join(' '))
  // The first test of mock.ts loads the parser, and has the time
  // limit of 5 seconds. On a slow machine, it does not end in that
  // time with the other runs at the same time. These runs do not
  // wait for a time limit, so they are one at a time.
  await same('mock.ts', 'pass.ts')
  // One file runs in the process of the runner.
  await same('mock.ts')
  await Promise.all(
    // On Windows, Node gives no stack for a loop that does not return.
    ['fail.ts', 'output.ts', 'hang.ts', ...(process.platform === 'win32' ? [] : ['busy.ts'])].flatMap(file => [
      same(file, 'pass.ts'),
      file !== 'busy.ts' && same(file),
    ]),
  )
  // The hang rerun on Deno names the line that started a timer.
  assert((await run(deno, 'hang.ts')).includes('  Timeout opened at hang.ts:18:32'))
  // Coverage, also of a mocked instance.
  await run(deno, 'mock.ts', 'pass.ts')
  assert.deepEqual(await run(['node'], 'covers', 'src/word.ts:3'), [
    'mock.ts > a mock reaches the modules that the module imports, and builtins',
    'mock.ts > a mock replaces a dependency in a new instance of the module',
    'mock.ts (while the file loads)',
    '',
  ])
  assert.deepEqual(await run(['node'], 'uncovered', 'src/shape.ts'), await run(deno, 'uncovered', 'src/shape.ts'))
  // An import of `./two.js` finds `./two.ts`, as on Node.
  writeFileSync(
    join(p.dir, 'src/one.ts'),
    "import { two } from './two.js'\nexport const one = (): number => two() - 1\n",
  )
  writeFileSync(join(p.dir, 'src/two.ts'), 'export const two = (): number => 2\n')
  writeFileSync(
    join(p.dir, 'one.ts'),
    "import { assert, test } from 'ubqtest'\nimport { one } from './src/one.js'\ntest('one', () => {\n  assert.equal(one(), 1)\n})\n",
  )
  assert.deepEqual(await run(deno, 'one.ts'), ['pass: 1 test', ''])
  // An import of `./two` finds `./two.ts`, and an import of a folder
  // finds its index file, as on Node.
  addBare(p.dir)
  assert.deepEqual(await run(deno, 'one.ts'), ['pass: 2 tests', ''])
  // Deno compiles JSX before a load hook sees the file. The
  // counters go into its JavaScript, and its source map gives the
  // places in the source.
  addJsx(p.dir)
  // Only the coverage of the run on Deno.
  remove(join(p.dir, '.ubq'))
  assert.deepEqual(await run(deno, 'view.tsx'), ['pass: 3 tests', ''])
  assert.deepEqual(await run(deno, 'uncovered', 'src/view.tsx'), [
    'src/view.tsx:8:37  <b>many',
    'src/view.tsx:17:22  <T,>({ value }: { value: T }) => <i>{String(value',
    '2 uncovered ranges in src/view.tsx',
    '',
  ])
  assert.deepEqual(await run(deno, 'covers', 'src/view.tsx:12'), [
    'view.tsx > a view of no items',
    'view.tsx > a view of two items',
    '',
  ])
  assert.deepEqual(await run(deno, 'mutate', 'src/view.tsx'), [
    'ubq: ubq mutate cannot change src/view.tsx on Deno. Run it on Node or Bun.',
    '',
  ])

  addDefine(p)
  assert.deepEqual(await run(deno, 'flag.ts'), ['pass: 1 test', ''])

  // A command that starts a run: the new process is Deno too.
  writeFileSync(
    join(p.dir, 'keys.test.ts'),
    "import { assert, test } from 'ubqtest'\ntest('keys', () => assert.deepEqual({ a: undefined }, {}))\n",
  )
  assert.equal((await run(deno, 'keys.test.ts')).at(-2), 'fail: 1 failed, 0 passed')
  assert.match(
    (await run(deno, 'convert', '--undefined-keys')).at(-2)!,
    /^convert: 1 key .* with 1 run of the failed tests\. Each of them passes in run \d+\.$/,
  )
})

test('the type declarations of the package', () => {
  const r = sh('node', join(root, 'node_modules/typescript/bin/tsc'), '--pretty', 'false')
  assert.equal(r.lines.length, 2, r.lines.join('\n'))
  assert.match(r.lines[0]!, /^test\/bad\.ts\(2,6\): error TS2349/)
  assert.match(r.lines[1]!, /ubq has no \.only\. Select tests on the command line/)
})

test('the VS Code extension has the version of the package', () => {
  // The `version` script of package.json sets it, in the commit of
  // `npm version`.
  const version = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8')).version
  assert.equal(version('vscode/package.json'), version('package.json'))
  assert.equal(version('vscode/package-lock.json'), version('package.json'))
})
