// The check of the "ubq" key of package.json. Each process loads
// config.ts before it counts coverage, so this test loads a new
// instance with counters.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, cleanup, env, mockImport, test } from 'ubqtest'

const load = () => import('../src/config.ts')
const { checkConfig, entryConfig, typecheckMode } = await mockImport(load, [[load, {}]])

test('each key takes its correct forms', () => {
  const good: Record<string, unknown[]> = {
    include: [['a/**']],
    exclude: [['b/**']],
    helpers: [[], ['h/**']],
    build: [[], ['build/**']],
    timeout: [5000],
    retries: [0, 3],
    hangRerun: [true],
    bunInspectorCoverage: [false],
    browser: [
      { url: 'http://localhost:5173' },
      { url: 'http://localhost:5173', command: 'npm run dev' },
      { url: 'http://localhost:5173', command: ['a', 'b'] },
      { type: 'firefox' },
      { type: 'webkit', url: 'http://localhost:5173' },
      { type: 'chromium', launch: { channel: 'chromium' } },
    ],
    parallel: [true, false, 1, 40, '50%', '12.5%', '200%'],
    baseline: ['npm run build'],
    workers: [[{ config: 'wrangler.jsonc', include: ['t/**'] }], [{ config: 'w.json', include: ['t/**'], vars: {} }]],
    define: [{ __DEBUG_BUILD__: true }],
    transform: ['typescript', 'swc'],
    compile: ['./test/compile.ts'],
    decoratorVersion: ['2022-03', '2023-11'],
    env: [{ MODE: 'dev' }],
    conditions: [['browser'], ['workerd', 'worker']],
    alias: [{}, { 'solid-js': 'solid-js-2', '$lib/*': './src/lib/*', '@/*.css': './empty.ts' }],
    restoreEnv: [['NODE_ENV']],
    typecheck: [true, false, 'warn'],
    skipTypecheck: [true],
    coverage: ['full'],
    dom: [{ package: 'jsdom' }, { package: 'happy-dom', include: ['x/**'], url: 'http://localhost/' }],
    junit: ['results.xml'],
    pretest: ['docker compose up -d --wait'],
    posttest: ['docker compose down'],
    service: ['node test/server.ts'],
    runs: [
      [{ name: 'a' }],
      [{ name: 'firefox', browser: { type: 'firefox' } }],
      [
        {
          name: 'bun-1.2',
          include: ['t/**'],
          exclude: ['t/x/**'],
          env: { RUNTIME: 'bun' },
          conditions: ['browser'],
          timeout: 10000,
          retries: 2,
        },
        { name: 'node_2' },
      ],
    ],
  }
  for (const [key, values] of Object.entries(good))
    for (const value of values) assert.deepEqual(checkConfig({ [key]: value }), { [key]: value })
})

test('a value that is not correct is an error that names the key', () => {
  const bad: Record<string, unknown[]> = {
    include: [[], [''], 'a'],
    exclude: [[1]],
    helpers: [[''], 'h'],
    build: [[''], 'b'],
    timeout: [0, '5'],
    retries: [-1, 1.5, '2'],
    hangRerun: ['yes'],
    bunInspectorCoverage: [1],
    browser: [
      1,
      null,
      [],
      {},
      { url: 'not a url' },
      { url: 'http://x/', command: '' },
      { url: 'http://x/', command: [] },
      { url: 'http://x/', more: 1 },
      { command: 'x' },
      { type: 'safari' },
      { launch: [] },
      { launch: null },
    ],
    parallel: ['true', 0, 1.5, -1, '4', '0%', '%', '-5%', null],
    baseline: [''],
    workers: [
      [],
      [1],
      [null],
      [[]],
      [{ config: '', include: ['t'] }],
      [{ config: 'w', include: [] }],
      [{ config: 'w', include: ['t'], vars: [] }],
      [{ config: 'w', include: ['t'], vars: null }],
      [{ config: 'w', include: ['t'], more: 1 }],
    ],
    define: [null, [], { 'a.b': 1 }],
    transform: ['babel'],
    compile: ['', 1],
    decoratorVersion: ['2021-12', 2023],
    env: [null, [], { MODE: 1 }],
    conditions: ['browser', [], [1]],
    alias: [null, ['a'], { a: 1 }, { a: '' }, { '': 'a' }, { 'a/*/*': './b/*' }, { a: './b/*' }, { 'a/*': './*/*' }],
    restoreEnv: ['NODE_ENV', []],
    typecheck: ['error', 1],
    skipTypecheck: ['no'],
    coverage: ['some'],
    dom: [
      null,
      [],
      { package: 'other' },
      { package: 'jsdom', include: [] },
      { package: 'jsdom', url: 'not a url' },
      { package: 'jsdom', more: 1 },
    ],
    junit: [''],
    pretest: [''],
    posttest: [1],
    service: [''],
    runs: [
      {},
      [],
      [null],
      [[]],
      [{}],
      [{ name: '' }],
      [{ name: 'a b' }],
      [{ name: 'a' }, { name: 'a' }],
      [{ name: 'a', include: [] }],
      [{ name: 'a', conditions: 'browser' }],
      '',
      [{ name: 'a', exclude: [1] }],
      [{ name: 'a', env: { A: 1 } }],
      [{ name: 'a', timeout: 0 }],
      [{ name: 'a', retries: -1 }],
      [{ name: 'a', browser: {} }],
      [{ name: 'a', helpers: ['h'] }],
    ],
  }
  for (const [key, values] of Object.entries(bad))
    for (const value of values)
      assert.throws(() => checkConfig({ [key]: value }), new RegExp(`^"ubq\\.${key}" in package\\.json must be `))
})

test('"ubq" must be an object with known keys', () => {
  for (const raw of [null, [], 'x']) assert.throws(() => checkConfig(raw), /^"ubq" in package\.json must be an object$/)
  assert.throws(
    () => checkConfig({ other: 1 }),
    /^unknown key "other" in "ubq" in package\.json\. The keys are: include, /,
  )
})

test('typecheckMode: true with no key, and the typecheck key is before the old skipTypecheck key', () => {
  assert.equal(typecheckMode({}), true)
  assert.equal(typecheckMode({ typecheck: false }), false)
  assert.equal(typecheckMode({ typecheck: 'warn' }), 'warn')
  assert.equal(typecheckMode({ skipTypecheck: true }), false)
  assert.equal(typecheckMode({ typecheck: 'warn', skipTypecheck: true }), 'warn')
})

test('the browser of an entry of runs adds to the top-level browser', () => {
  const url = 'http://localhost:5173'
  const all = checkConfig({
    browser: { url, type: 'chromium' },
    runs: [{ name: 'a' }, { name: 'b', browser: { type: 'firefox' } }],
  })
  assert.deepEqual(entryConfig(all, 'a').browser, { url, type: 'chromium' })
  assert.deepEqual(entryConfig(all, 'b').browser, { url, type: 'firefox' })
})

test('the command of the browser of an entry of runs uses the top-level url', () => {
  const url = 'http://localhost:5173'
  const all = checkConfig({ browser: { url }, runs: [{ name: 'a', browser: { command: 'node server.js' } }] })
  assert.deepEqual(entryConfig(all, 'a').browser, { url, command: 'node server.js' })
  assert.throws(
    () => checkConfig({ runs: [{ name: 'a', browser: { command: 'node server.js' } }] }),
    /^the entry "a" of "ubq\.runs" in package\.json has a "browser" with "command" and no "url", and the top-level "browser" has no "url"\. Add "url" to one of them: ubq waits for that address$/,
  )
})

test('an entry of runs replaces the top-level keys, and adds to env', () => {
  const all = checkConfig({
    include: ['a/**'],
    timeout: 100,
    env: { A: '1', B: '1' },
    runs: [{ name: 'x', include: ['b/**'], env: { B: '2' } }, { name: 'y' }],
  })
  assert.equal(entryConfig(all, ''), all)
  assert.match(entryConfig(all, 'x'), { include: ['b/**'], timeout: 100, env: { A: '1', B: '2' } })
  assert.match(entryConfig(all, 'y'), { include: ['a/**'], timeout: 100, env: { A: '1', B: '1' } })
  assert.throws(() => entryConfig(all, 'z'), /^no entry "z" in "ubq\.runs" in package\.json\. The names are: x, y$/)
  assert.throws(() => entryConfig({}, 'z'), /^no "ubq\.runs" key in package\.json for the run "z"$/)
})

test('eachEntry runs a function with each entry set, and then the entry of before', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ubq-config-'))
  cleanup(() => rmSync(dir, { recursive: true }))
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ ubq: { runs: [{ name: 'x' }, { name: 'y', timeout: 9 }] } }),
  )
  const { config, eachEntry, runName } = await mockImport(load, [
    [() => import('../src/project.ts'), { projectRoot: () => dir }],
  ])
  const before = process.env.UBQ_RUN
  cleanup(() => {
    if (before === undefined) delete process.env.UBQ_RUN
    else process.env.UBQ_RUN = before
  })
  delete process.env.UBQ_RUN
  assert.deepEqual(
    eachEntry(() => [runName(), config().timeout]),
    [
      ['x', undefined],
      ['y', 9],
    ],
  )
  assert.equal(runName(), '')
  assert.equal(process.env.UBQ_RUN, undefined)
  // In the process of one entry: only that entry.
  process.env.UBQ_RUN = 'y'
  assert.deepEqual(
    eachEntry(() => runName()),
    ['y'],
  )
  assert.equal(process.env.UBQ_RUN, 'y')
  // A project with no runs key: one result.
  delete process.env.UBQ_RUN
  writeFileSync(join(dir, 'package.json'), '{}')
  assert.deepEqual(
    eachEntry(() => runName()),
    [''],
  )
})

test('a variable of the environment replaces a key, conditions go to NODE_OPTIONS, and a module gives the runs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ubq-config-'))
  cleanup(() => rmSync(dir, { recursive: true }))
  const write = (ubq: unknown): void =>
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module', ubq }))
  const { config, setRun } = await mockImport(load, [[() => import('../src/project.ts'), { projectRoot: () => dir }]])
  /** The configuration of the file, read again. */
  const read = (name = '') => {
    setRun(name)
    cleanup(() => setRun(''))
    return config()
  }
  write({
    typecheck: 'warn',
    coverage: 'full',
    timeout: 100,
    conditions: ['browser'],
    env: { NODE_OPTIONS: '--no-warnings' },
  })
  env({
    UBQ_RUN: undefined,
    UBQ_TYPECHECK: 'false',
    UBQ_COVERAGE: 'null',
    UBQ_TIMEOUT: '',
    UBQ_HANG_RERUN: 'false',
    UBQ_JUNIT: 'results.xml',
    UBQ_DECORATOR_VERSION: '2022-03',
  })
  assert.deepEqual(read(), {
    typecheck: false,
    timeout: 100,
    hangRerun: false,
    junit: 'results.xml',
    decoratorVersion: '2022-03',
    conditions: ['browser'],
    env: { NODE_OPTIONS: '--no-warnings --conditions=browser' },
  })
  env({ UBQ_TIMEOUT: 'long' })
  assert.throws(
    () => read(),
    /^UBQ_TIMEOUT must be a number of milliseconds, such as 5000, or null for no value, not "long"$/,
  )
  env({ UBQ_TIMEOUT: undefined, UBQ_TYPECHECK: undefined, UBQ_HANG_RERUN: undefined, UBQ_JUNIT: undefined })
  env({ UBQ_DECORATOR_VERSION: undefined })
  // The path of a module: its default export is the list.
  writeFileSync(
    join(dir, 'runs.ts'),
    "const names: string[] = ['x', 'y']\nexport default names.map(name => ({ name, conditions: [name] }))\n",
  )
  write({ conditions: ['browser'], runs: './runs.ts' })
  assert.deepEqual(read().runs, [
    { name: 'x', conditions: ['x'] },
    { name: 'y', conditions: ['y'] },
  ])
  // The conditions of an entry replace the top-level ones.
  assert.deepEqual(read('y').env, { NODE_OPTIONS: '--conditions=y' })
  writeFileSync(join(dir, 'bad.ts'), 'export default [{}]\n')
  write({ runs: './bad.ts' })
  assert.throws(
    () => read(),
    /^the default export of \.\/bad\.ts, which "ubq\.runs" in package\.json names, must be a list of objects, each with a unique "name"/,
  )
  write({ runs: './gone.ts' })
  assert.throws(() => read(), /^"ubq\.runs" in package\.json names the module \.\/gone\.ts, which did not load: /)
})

test('compileHook gives the function of the module of the compile key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ubq-config-'))
  cleanup(() => rmSync(dir, { recursive: true }))
  env({ UBQ_RUN: undefined, UBQ_COMPILE: undefined })
  /** The function of a new instance of the module, for the value of the key. */
  const hook = async (compile?: string) => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module', ubq: { compile } }))
    const { compileHook } = await mockImport(load, [[() => import('../src/project.ts'), { projectRoot: () => dir }]])
    return compileHook
  }
  assert.equal((await hook())(), undefined)
  writeFileSync(join(dir, 'made.ts'), 'export default (source: string, file: string): string => `${file}: ${source}`\n')
  const made = await hook('./made.ts')
  assert.equal(made()?.('x', 'a.ts'), 'a.ts: x')
  // The second call gives the same function.
  assert.equal(made(), made())
  writeFileSync(join(dir, 'none.ts'), 'export default 1\n')
  assert.throws(
    await hook('./none.ts'),
    /^the default export of \.\/none\.ts, which "ubq\.compile" in package\.json names, must be a function \(source, file\)/,
  )
  assert.throws(
    await hook('./gone.ts'),
    /^"ubq\.compile" in package\.json names the module \.\/gone\.ts, which did not load: /,
  )
})

test('aliasOf gives the target of an import name, and withAlias writes it into source', async () => {
  const dir = join(tmpdir(), 'ubq-alias')
  const { aliasOf, withAlias } = await mockImport(load, [
    [() => import('../src/project.ts'), { projectRoot: () => dir }],
  ])
  const all = { 'solid-js': 'solid-js-2', '$lib/*': './src/lib/*', '*.css': './empty.ts', 'solid-js/*': 'never' }
  assert.equal(aliasOf('solid-js', all), 'solid-js-2')
  assert.equal(aliasOf('$lib/a/b', all), join(dir, 'src/lib/a/b'))
  assert.equal(aliasOf('./x.css', all), join(dir, 'empty.ts'))
  assert.equal(aliasOf('solid-js/web', all), 'never')
  for (const name of ['solid', '$lib', 'css', 'node:fs']) assert.equal(aliasOf(name, all), undefined)
  assert.equal(aliasOf('solid-js', undefined), undefined)
  const source =
    "import a from 'solid-js'\nexport * from \"x\"\nconst b = await import('$lib/b')\nrequire('solid-js')\n"
  const path = join(dir, 'src/lib/b').replaceAll('\\', '\\\\')
  assert.equal(
    withAlias(source, all),
    `import a from 'solid-js-2'\nexport * from "x"\nconst b = await import('${path}')\nrequire('solid-js-2')\n`,
  )
  assert.equal(withAlias(source, undefined), source)
})

test('coverageRoots: the root, and the package of each include pattern with ../', async () => {
  const top = mkdtempSync(join(tmpdir(), 'ubq-config-'))
  cleanup(() => rmSync(top, { recursive: true }))
  const dir = join(top, 'a')
  for (const sub of ['a', 'b/suites/x', 'c', 'd']) mkdirSync(join(top, sub), { recursive: true })
  for (const sub of ['', 'a', 'b', 'c']) writeFileSync(join(top, sub, 'package.json'), '{}')
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      ubq: {
        include: [
          'test/**',
          // The package b, for each form of the pattern.
          '../b/suites/**/*.test.ts',
          '../b/suites/x/a.test.ts',
          // A file of the package c, with no glob.
          '../c/a.test.ts',
          // No package.json up to the top: d is in top, which has
          // the root in it.
          '../d/**',
          // The folder that has the root: not a package of its own.
          '../**',
        ],
      },
    }),
  )
  const { coverageRoots, hasCoverageRoot } = await mockImport(load, [
    [() => import('../src/project.ts'), { projectRoot: () => dir }],
  ])
  assert.deepEqual(coverageRoots(), [dir, join(top, 'b'), join(top, 'c')])
  // The same list for the same config.
  assert.equal(coverageRoots(), coverageRoots())
  assert(hasCoverageRoot(join(top, 'b/src/x.ts')))
  assert(!hasCoverageRoot(join(top, 'b/node_modules/x/a.js')))
  assert(!hasCoverageRoot(join(top, 'd/x.ts')))
})

test('takeRun reads --run <name> and sets the entry', async () => {
  const { runName, setRun, takeRun } = await mockImport(load, [[load, {}]])
  const before = runName()
  cleanup(() => setRun(before))
  assert.deepEqual(takeRun(['a.ts']), ['a.ts'])
  assert.deepEqual(takeRun(['a.ts', '--run', 'bun', 'b.ts']), ['a.ts', 'b.ts'])
  assert.equal(runName(), 'bun')
  for (const args of [['--run'], ['--run', '--failed']])
    assert.throws(() => takeRun(args), /^--run needs the name of an entry of the "runs" key/)
})
