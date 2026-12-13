// The check of the "ubq" key of package.json. Each process loads
// config.ts before it counts coverage, so this test loads a new
// instance with counters.
import { assert, mockImport, test } from 'ubqtest'

const load = () => import('../src/config.ts')
const { checkConfig } = await mockImport(load, [[load, {}]])

test('each key takes its correct forms', () => {
  const good: Record<string, unknown[]> = {
    include: [['a/**']],
    exclude: [['b/**']],
    helpers: [[], ['h/**']],
    build: [[], ['build/**']],
    timeout: [5000],
    hangRerun: [true],
    bunInspectorCoverage: [false],
    browser: [
      { url: 'http://localhost:5173' },
      { url: 'http://localhost:5173', command: 'npm run dev' },
      { url: 'http://localhost:5173', command: ['a', 'b'] },
    ],
    parallel: [true],
    baseline: ['npm run build'],
    workers: [[{ config: 'wrangler.jsonc', include: ['t/**'] }], [{ config: 'w.json', include: ['t/**'], vars: {} }]],
    define: [{ __DEBUG_BUILD__: true }],
    transform: ['typescript', 'swc'],
    env: [{ MODE: 'dev' }],
    skipTypecheck: [true],
    coverage: ['full'],
    dom: [{ package: 'jsdom' }, { package: 'happy-dom', include: ['x/**'], url: 'http://localhost/' }],
    junit: ['results.xml'],
    pretest: ['docker compose up -d --wait'],
    posttest: ['docker compose down'],
    service: ['node test/server.ts'],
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
    ],
    parallel: ['true'],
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
    env: [null, [], { MODE: 1 }],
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
