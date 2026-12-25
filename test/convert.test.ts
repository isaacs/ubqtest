// `ubq convert`: test files of a different test tool, as ubq tests.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, cleanup, test } from 'ubqtest'
import { reachesMock } from '../src/convert-restore.ts'
import { convertSource, todoComment } from '../src/convert.ts'
import { project } from './setup.ts'
import { fullTodos } from './todos.ts'

// The load hook of the counters loads the parser with `require`,
// while this file loads. A static import of the same module from
// this file is an error in Node (a cycle of `require` and `import`).
// Deno cannot load this module with `require`.
const { parse, children }: typeof import('../src/instrument.ts') = process.versions.deno
  ? await import('../src/instrument.ts')
  : createRequire(import.meta.url)('../src/instrument.ts')

/** The TODO text for a matcher of expect. */
const MATCHER =
  'ubq has no expect. In a pattern, a partial object does the work of objectContaining, a RegExp does the work of stringContaining and stringMatching, and the object any of ubqtest does the work of the other matchers: any.number, any.instanceOf(URL), any.defined, any.arrayWith(a, b). A pattern is the second argument of assert.match, and of assert.matchOnly, which permits no key that the pattern does not have. assert.deepEqual compares a function as a value: change it to assert.matchOnly. An array in a pattern must have the length of the value: for some elements, any.arrayWith. For a call of a spy with arguments of a shape: assert.wasCalledWith(s, [pattern]), by the rules of assert.matchOnly. In a pattern of assert.matchOnly, any.objectWith({ ... }) is an object that can have other keys.'

/** The lines of a TODO comment. */
const todo = (text: string, indent = ''): string[] => todoComment(indent, text).trimEnd().split('\n')

const convert = (source: string, file = 'a.ts') => {
  const r = fullTodos(convertSource(source, file, parse, children))
  return r && { ...r, code: r.code.trimEnd().split('\n') }
}

test('tap: tests, assertions, messages, end and plan, subtests, mockImport', () => {
  const r = convert(`import t from 'tap'
import { parse, load } from '../src/shape.js'

t.test('basic', t => {
  t.equal(parse('c')?.kind, 'circle', 'the kind')
  t.strictSame(parse('s'), { kind: 'square', side: 2 })
  t.notOk(parse('x') || false)
  t.throws(() => parse('?'), 'throws')
  t.type(parse('c'), 'object')
  t.end()
})
t.test('async', async t => {
  t.plan(1)
  t.rejects(load('x'), /no shape/)
  t.teardown(() => {})
})
t.test('group', t => {
  t.test('one', async t => {
    const m = await t.mockImport<typeof import('../src/a.js')>('../src/a.js', { '../src/b.js': { f: () => 1 } })
    t.ok(m)
  })
  t.end()
})
t.beforeEach(() => {})
t.equal(1, 1)
`)
  assert(r)
  assert.deepEqual(r.code, [
    "import { assert, beforeEach, cleanup, describe, mockImport, test } from 'ubqtest'",
    "import { parse, load } from '../src/shape.js'",
    '',
    "test('basic', () => {",
    "  assert.equal(parse('c')?.kind, 'circle', 'the kind')",
    "  assert.deepEqual(parse('s'), { kind: 'square', side: 2 })",
    "  assert(!(parse('x') || false))",
    "  assert.throws(() => parse('?'), Error, 'throws')",
    "  assert.equal(typeof parse('c'), 'object')",
    '})',
    "test('async', async () => {",
    "  await assert.rejects(load('x'), /no shape/)",
    '  cleanup(() => {})',
    '})',
    "describe('group', () => {",
    "  test('one', async () => {",
    "    const m = await mockImport(() => import('../src/a.js'), [[() => import('../src/b.js'), { f: () => 1 }]])",
    '    assert(m)',
    '  })',
    '})',
    'beforeEach(() => {})',
    '// TODO(ubq): This assertion is in no test. It runs when the file loads,',
    '// and a failure is an error of the file, not of a test. If it is a check',
    '// of the code under test, put it in a test().',
    'assert.equal(1, 1)',
  ])
  assert.deepEqual([r.framework, r.todos.map(t => t.line)], ['tap', [22]])
})

test('a test that must fail: test.fails, test.failing, and test.fail of Playwright', () => {
  const vitest = convert(`import { it, expect } from 'vitest'
it.fails('a', () => {
  expect(1).toBe(2)
})
`)
  const fails = [
    "import { assert, test } from 'ubqtest'",
    "// TODO(ubq): Give the reason: { fails: 'the reason' }.",
    "test('a', { fails: 'TODO(ubq): the reason' }, () => {",
    '  assert.equal(1, 2)',
    '})',
  ]
  assert.deepEqual(vitest?.code, fails)
  const jest = convert(`import { test, expect } from '@jest/globals'
test.failing('a', () => {
  expect(1).toBe(2)
})
`)
  assert.deepEqual(jest?.code, fails)
  const playwright = convert(`import { test, expect } from '@playwright/test'
test.fail('a', async ({ page }) => {
  expect(await page.title()).toBe('x')
})
test('b', async () => {
  test.fail(process.platform === 'win32', 'no links')
  expect(1).toBe(1)
})
`)
  assert.deepEqual(playwright?.code, [
    "import { assert, test } from 'ubqtest'",
    "import { browser } from 'ubqtest/browser'",
    "// TODO(ubq): Give the reason: { fails: 'the reason' }.",
    "test('a', { fails: 'TODO(ubq): the reason' }, async () => {",
    '  const page = await browser()',
    "  assert.equal(await page.title(), 'x')",
    '})',
    "test('b', async () => {",
    ...todo(
      "ubq cannot mark a test as one that must fail while it runs. Use the option of test(): test(name, { fails: condition && 'the reason' }, fn).",
      '  ',
    ),
    "  test.fail(process.platform === 'win32', 'no links')",
    '  assert.equal(1, 1)',
    '})',
  ])
})

test('vitest: expect, not, promises, spies, skip, a time limit', () => {
  const r = convert(`import { describe, it, expect, vi } from 'vitest'
describe('g', () => {
  it('a', async () => {
    expect(f()).toEqual({ a: 1 })
    expect(f().a).not.toBe(2)
    expect(a || b).toBeFalsy()
    expect([1]).not.toContain(2)
    expect(() => f()).toThrow('bad (x)')
    await expect(p).rejects.toThrow(TypeError)
    expect(p).resolves.toBe(1)
    const s = vi.fn(() => 1)
    expect(s).toHaveBeenCalledWith(1, 2)
    expect(f()).toSatisfy(ok)
  })
  it.skip('b', () => {})
  it('c', () => {}, 100)
})
`)
  assert(r)
  assert.deepEqual(r.code, [
    "import { assert, describe, spy, test } from 'ubqtest'",
    "import { expect } from 'vitest'",
    "describe('g', () => {",
    "  test('a', async () => {",
    '    assert.deepEqual(f(), { a: 1 })',
    '    assert.notEqual(f().a, 2)',
    '    assert(!(a || b))',
    '    assert.notContains([1], 2)',
    '    assert.throws(() => f(), /bad \\(x\\)/)',
    '    await assert.rejects(p, TypeError)',
    '    assert.equal(await p, 1)',
    '    const s = spy(() => 1)',
    '    assert.wasCalledWith(s, [1, 2])',
    '    // TODO(ubq): ubq has no toSatisfy. Write an assertion with assert,',
    '    // assert.equal, assert.deepEqual, or assert.match.',
    '    expect(f()).toSatisfy(ok)',
    '  })',
    "  // TODO(ubq): Give the reason: { skip: 'the reason' }.",
    "  test('b', { skip: 'TODO(ubq): the reason' }, () => {})",
    "  test('c', { timeout: 100 }, () => {})",
    '})',
  ])
})

test('node:test with require, jest with globals, and a file of no known tool', () => {
  const node = convert(
    `const { test, it } = require('node:test')
const assert = require('node:assert/strict')
it('a', (t) => {
  assert.strictEqual(1, 1, 'one')
  assert.ok(x)
  assert.rejects(p)
})
`,
    'a.cjs',
  )
  assert.deepEqual(node?.code, [
    "const { assert, test } = require('ubqtest')",
    "test('a', async () => {",
    "  assert.equal(1, 1, 'one')",
    '  assert(x)',
    '  await assert.rejects(p, Error)',
    '})',
  ])
  const jest = convert("describe('g', () => {\n  it('a', () => {\n    expect(1).toBe(1)\n  })\n})\n")
  assert.deepEqual(
    [jest?.framework, jest?.code[0], jest?.code[3]],
    ['jest', "import { assert, describe, test } from 'ubqtest'", '    assert.equal(1, 1)'],
  )
  assert.equal(convert("import { x } from './x.ts'\nx()\n"), undefined)
  assert.equal(
    convert("import { expect } from 'chai'\ndescribe('g', () => { it('a', () => { expect(1).to.equal(1) }) })\n"),
    undefined,
  )
})

test('the command changes the files, and the converted tests pass', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const file = join(p.dir, 'old.ts')
  writeFileSync(
    file,
    `import t from 'tap'
import { parse, load } from './src/shape.js'

t.test('parse', t => {
  t.equal(parse('c')?.kind, 'circle')
  t.same(parse('s'), { kind: 'square', side: 2 }, 'a square')
  t.throws(() => parse('?'), RangeError)
  t.end()
})
t.test('load', async t => {
  t.rejects(load('x'), /no shape/)
  t.match(await load('s'), { kind: 'square' })
})
`,
  )
  const dry = p.ubq('convert', '--dry', 'old.ts')
  assert.deepEqual(dry.out.split('\n').slice(0, 2), [
    'to convert old.ts (tap): 9 changes, 0 TODO',
    'convert: 1 file to change, 0 TODO comments',
  ])
  assert.match(readFileSync(file, 'utf8'), /from 'tap'/)
  assert.deepEqual(p.ubq('convert', 'old.ts').out.split('\n'), [
    'converted old.ts (tap): 9 changes, 0 TODO',
    'convert: 1 file changed, 0 TODO comments',
    'note: 1 of these files has tests, and does not have a name that ubq runs (*.test.ts): old.ts. Rename them, or add to package.json: "ubq": { "include": ["old.ts"] }. Use "exclude" for files in that folder that are not test files.',
    'next: read `ubq guide convert`, do each TODO(ubq), then run: ubq',
    '',
  ])
  assert.equal(p.ubq('old.ts').last, 'pass: 2 tests')
  // A file of type tests with no assertion needs no name that ubq
  // runs: the type check reads it.
  writeFileSync(
    join(p.dir, 'types.test-d.ts'),
    "import { it } from 'vitest'\nit('a', () => {\n  const n: number = 1\n  void n\n})\n",
  )
  assert.deepEqual(p.ubq('convert', 'types.test-d.ts').out.split('\n').slice(0, 3), [
    'converted types.test-d.ts (vitest): 2 changes, 0 TODO',
    'convert: 1 file changed, 0 TODO comments',
    'next: read `ubq guide convert`, do each TODO(ubq), then run: ubq',
  ])
  rmSync(join(p.dir, 'types.test-d.ts'))
  // A second conversion finds nothing to do.
  assert.equal(
    p.ubq('convert', 'old.ts').out,
    'convert: 0 files changed, 0 TODO comments, 1 file with no known test tool (old.ts)\n',
  )
  assert.deepEqual([p.ubq('convert').code, p.ubq('convert', 'nope').code], [4, 4])
  // A folder: not the files that git ignores, and not a link to a
  // folder, which can make a loop.
  spawnSync('git', ['init', '-q'], { cwd: p.dir })
  writeFileSync(join(p.dir, '.gitignore'), 'build\nout.js\n')
  mkdirSync(join(p.dir, 'pkg/build/types'), { recursive: true })
  writeFileSync(join(p.dir, 'pkg/build/types/a.js'), '')
  writeFileSync(join(p.dir, 'pkg/out.js'), '')
  writeFileSync(join(p.dir, 'pkg/plain.js'), '')
  writeFileSync(join(p.dir, 'pkg/plain.test.js'), '')
  symlinkSync(p.dir, join(p.dir, 'pkg/loop'), 'junction')
  assert.contains(p.ubq('convert', 'pkg').out, '1 file with no known test tool (pkg/plain.test.js)\n')
  assert.match(p.ubq('guide', 'convert').out, /^# ubq guide: convert\n/)
  // A TypeScript file in a folder.
  mkdirSync(join(p.dir, 'spec'))
  writeFileSync(join(p.dir, 'spec/a.ts'), "import { expect, it } from 'vitest'\nit('a', () => expect(1).toBe(1))\n")
  assert.match(p.ubq('convert', '--dry', 'spec/a.ts').out, /"include": \["spec\/\*\*\/\*\.ts"\]/)
  // Files with a name such as a.spec.ts: the glob has that end, so
  // that a source file in the folder is not a test file.
  for (const name of ['spec/b.spec.ts', 'spec/c.spec.tsx'])
    writeFileSync(join(p.dir, name), "import { expect, it } from 'vitest'\nit('a', () => expect(1).toBe(1))\n")
  assert.match(
    p.ubq('convert', '--dry', 'spec/b.spec.ts', 'spec/c.spec.tsx').out,
    /"include": \["spec\/\*\*\/\*\.spec\.ts","spec\/\*\*\/\*\.spec\.tsx"\]/,
  )
  // Tests of Playwright Test: the notes from the config of that tool.
  writeFileSync(
    join(p.dir, 'spec/page.ts'),
    "import { test, expect } from '@playwright/test'\ntest('title', async ({ page }) => {\n  await expect(page).toHaveTitle('x')\n})\n",
  )
  writeFileSync(join(p.dir, 'playwright.config.ts'), "export default { use: { baseURL: 'http://localhost:4173' } }")
  const pages = p.ubq('convert', '--dry', 'spec/page.ts').out
  assert.match(pages, /^to convert spec\/page\.ts \(playwright\): 3 changes, 0 TODO$/m)
  assert.match(
    pages,
    /^note: ubq does not read playwright\.config\.ts\. For the address of the pages and the server of the tests, add to "ubq" in package\.json: "browser": \{"url":"http:\/\/localhost:4173"\}$/m,
  )
  p.configure({ browser: { url: 'http://localhost:4173' } })
  assert(!p.ubq('convert', '--dry', 'spec/page.ts').out.includes('playwright.config.ts'))
})

test('vitest: spy chains, calls of a spy, restore calls, and hooks that run one time', () => {
  const r = convert(`import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.restoreAllMocks())
afterEach(() => {
  vi.restoreAllMocks()
})
beforeAll(async () => { await migrate() })
afterAll(() => close())

describe('group', () => {
  beforeAll(async () => { await row() })
  it('a', () => {
    const f = vi.spyOn(globalThis, 'fetch').mockImplementation(impl)
    vi.spyOn(o, 'k').mockResolvedValue({ a: 1 })
    const g = vi.fn().mockRejectedValue(new Error('no'))
    expect(f.mock.calls[0]![0]).toBe('u')
    expect(f.mock.calls[1]?.[0]).toBe('u')
    expect(f.mock.calls.length).toBe(2)
    expect(f.mock.calls[0]).toEqual(['u'])
    expect(1.234).toBeCloseTo(1.23)
    expect(ratio / plain).toBeCloseTo(1 + bonus, 6)
    expect(staff).toBeGreaterThan(5)
    expect(a + b).toBeLessThan(c)
    expect(staff).not.toBeLessThan(5)
    expect(staff).toBeGreaterThanOrEqual(5)
    expect(staff).toBeLessThanOrEqual(5)
    expect(staff).not.toBeLessThanOrEqual(5)
    expect(staff).not.toBeCloseTo(5)
    expect(o).not.toHaveProperty('k')
    expect(f()).toHaveProperty('a.b')
    vi.restoreAllMocks()
    expect(g.mock.calls.length).toBe(0)
    f.mockRestore()
  })
})
`)
  assert(r)
  // ubq has no vi, and a spy of ubq has no mockRestore: no call stays.
  const restored = (indent: string): string[] =>
    todo(
      'The convert command removed a call here that put spies back. A spyOn spy goes back when its test ends, and a second spyOn on a key replaces the first. If the code after this place needs the real method, call s.restore() here for each spyOn spy: const s = spyOn(object, key). A spy of spy() has no restore.',
      indent,
    )
  assert.deepEqual(r.code, [
    "import { afterAll, assert, beforeAll, describe, spy, spyOn, test } from 'ubqtest'",
    "import { expect } from 'vitest'",
    '',
    'beforeAll(async () => { await migrate() })',
    'afterAll(() => close())',
    '',
    "describe('group', () => {",
    '  beforeAll(async () => { await row() })',
    "  test('a', () => {",
    "    const f = spyOn(globalThis, 'fetch', impl)",
    "    spyOn(o, 'k', async () => ({ a: 1 }))",
    "    const g = spy(async (..._args: any[]) => { throw new Error('no') })",
    "    assert.equal(f.calls[0]!.args[0], 'u')",
    "    assert.equal(f.calls[1]?.args?.[0], 'u')",
    '    assert.equal(f.calls.length, 2)',
    "    assert.deepEqual(f.calls[0]!.args, ['u'])",
    '    assert.close(1.234, 1.23)',
    '    assert.close(ratio / plain, 1 + bonus, 6)',
    '    assert.greaterThan(staff, 5)',
    '    assert.lessThan(a + b, c)',
    '    assert(!(staff < 5))',
    '    assert.greaterThanOrEqual(staff, 5)',
    '    assert.lessThanOrEqual(staff, 5)',
    '    assert(!(staff <= 5))',
    '    assert(!(Math.abs(staff - 5) < 0.005))',
    "    assert(!Reflect.has(Object(o), 'k'))",
    ...todo(
      "toHaveProperty('a.b') passes for one key with the name 'a.b', and for the key b of the object at the key a. Look at the value to see which one it has. For one key with a dot in its name: assert('a.b' in x). For a path of keys: assert('b' in x.a). Use assert(!(...)) for not.",
      '    ',
    ),
    "    expect(f()).toHaveProperty('a.b')",
    ...restored('    '),
    '    assert.equal(g.calls.length, 0)',
    '  })',
    '})',
  ])
})

test('vitest: a wrapped subject stays wrapped, and a spy body that moves keeps its indent', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'

it('a', async () => {
  const spy = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input, init) => {
      const req = new Request(input, init)
      return new Response(\`a
    b\`)
    })
  spy.mockRestore()
  expect(
    parsePatch('x'),
  ).toMatchObject([
    { path: 'e' },
  ])
  expect(
    await page.text(),
  ).toContain('hello')
})
`)
  assert(r)
  assert.deepEqual(r.code.slice(2), [
    "test('a', async () => {",
    "  const spy = spyOn(globalThis, 'fetch', async (input, init) => {",
    '    const req = new Request(input, init)',
    '    return new Response(`a',
    '    b`)',
    '  })',
    '  spy.restore()',
    '  assert.match(',
    "    parsePatch('x'),",
    '    [',
    "      { path: 'e' },",
    '    ],',
    '  )',
    '  assert.contains(',
    '    await page.text(),',
    "    'hello',",
    '  )',
    '})',
  ])
})

/** The lines after the first one of the TODO for a name of `cloudflare:test` that ubq does not have. */
const WORKERS_TODO = [
  '// executionContext, scheduledController, and migrate. For',
  '// SELF.fetch(request), use exports.default.fetch(request), with exports',
  "// from 'cloudflare:workers'. Write the test without the other names.",
]

test('vitest for Workers: SELF.fetch is exports.default.fetch of cloudflare:workers', () => {
  const file = (use: string): string[] =>
    convert(`import { env, SELF } from 'cloudflare:test'
import { expect, it } from 'vitest'
it('responds', async () => {
  ${use}
  expect(env.MODE).toBe('test')
})
`)!.code
  assert.deepEqual(file("expect((await SELF.fetch('http://x/', { method: 'POST' })).status).toBe(200)").slice(0, 4), [
    "import { env, exports } from 'cloudflare:workers'",
    "import { assert, test } from 'ubqtest'",
    "test('responds', async () => {",
    "  assert.equal((await exports.default.fetch('http://x/', { method: 'POST' })).status, 200)",
  ])
  // The name as a value, and a file that has the name `exports`: no change.
  for (const use of ['await call(SELF)', "await SELF.fetch('http://x/'); module.exports = 1"])
    assert.deepEqual(file(use).slice(0, 6), [
      "// TODO(ubq): ubq has no 'cloudflare:test'. 'ubqtest/workers' has",
      ...WORKERS_TODO,
      "import { env } from 'cloudflare:workers'",
      "import { SELF } from 'cloudflare:test'",
    ])
  // A name with no use goes away.
  assert.equal(file('await 1')[0], "import { env } from 'cloudflare:workers'")
})

test('vitest for Workers: the names of cloudflare:test', () => {
  const r =
    convert(`import { env, createExecutionContext, waitOnExecutionContext, createScheduledController, applyD1Migrations, fetchMock } from 'cloudflare:test'
import { expect, it } from 'vitest'
import worker from '../src/index'

it('responds', async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request('http://x/'), env, ctx)
  await waitOnExecutionContext(ctx)
  expect(res.status).toBe(200)
  await worker.scheduled(createScheduledController({ cron: '* * * * *' }), env, createExecutionContext())
})
`)
  assert(r)
  assert.deepEqual(r.code, [
    "// TODO(ubq): ubq has no 'cloudflare:test'. 'ubqtest/workers' has",
    ...WORKERS_TODO,
    "import { env } from 'cloudflare:workers'",
    "import { executionContext, migrate, scheduledController } from 'ubqtest/workers'",
    "import { fetchMock } from 'cloudflare:test'",
    "import { assert, test } from 'ubqtest'",
    "import worker from '../src/index'",
    '',
    "test('responds', async () => {",
    "  await migrate('DB')",
    '  const ctx = executionContext()',
    "  const res = await worker.fetch(new Request('http://x/'), env, ctx)",
    '  await ctx.settled()',
    '  assert.equal(res.status, 200)',
    "  await worker.scheduled(scheduledController({ cron: '* * * * *' }), env, executionContext())",
    '})',
  ])
})

test('vitest: not.toMatch, expect.* matchers, toContain, and toThrow with a value', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', () => {
  expect(text).not.toMatch(/re/)
  expect(row.tags).toContain('x')
  expect(rows[0]).toContain('x')
  expect(a?.b).toContain('x')
  expect(res.json()).toEqual({ count: expect.any(Number) })
  expect(last).toMatchObject({ content: expect.stringContaining('a.b') })
  expect(last).toMatchObject({ content: expect.not.arrayContaining(['c']) })
  expect(() => f()).toThrow(message)
  expect(() => f()).toThrow(TypeError)
})
`)
  assert(r)
  assert.deepEqual(r.code, [
    "import { any, assert, test } from 'ubqtest'",
    "import { expect } from 'vitest'",
    "test('a', () => {",
    '  assert(!text.match(/re/))',
    "  assert.contains(row.tags, 'x')",
    "  assert.contains(rows[0], 'x')",
    "  assert.contains(a?.b, 'x')",
    // An exact comparison with a matcher: a pattern with no other keys.
    '  assert.matchOnly(res.json(), { count: any.number })',
    '  assert.match(last, { content: /a\\.b/ })',
    ...todo(MATCHER, '  '),
    "  assert.match(last, { content: expect.not.arrayContaining(['c']) })",
    '  // TODO(ubq): vitest and jest accept a string or an Error here.',
    '  // assert.throws needs an Error class, a RegExp, or a partial object. If',
    '  // this value is a string, make a RegExp from it. If it is an Error, use',
    '  // { message: error.message }.',
    '  assert.throws(() => f(), message)',
    '  assert.throws(() => f(), TypeError)',
    '})',
  ])
})

test('vitest: any and anything in a pattern become the functions of the object any', () => {
  const source = `import { expect, it } from 'vitest'
it('a', () => {
  expect(x).toMatchObject({
    a: expect.any(Number),
    b: [expect.any(String), expect.any(Boolean), expect.any(Function), expect.any(BigInt), expect.any(Symbol)],
    c: { d: expect.any(Object), e: expect.any(Array), f: expect.any(URL), g: expect.any(ns.Thing) },
    h: expect.anything(),
  })
  expect(() => f()).toThrow({ code: expect.any(Number) })
  expect(() => f()).toThrow(expect.any(Error))
  expect(x).toMatchObject(expect.any(Object))
  expect(x).toMatchObject({ a: expect.any(v), b: expect.any(), c: expect.any('text'), d: expect.anything(1) })
  expect(x).toEqual({ a: expect.any(Number), b: expect.anything() })
})
`
  const r = convert(source)
  assert(r)
  assert.deepEqual(r.code, [
    "import { any, assert, test } from 'ubqtest'",
    "import { expect } from 'vitest'",
    "test('a', () => {",
    '  assert.match(x, {',
    '    a: any.number,',
    '    b: [any.string, any.boolean, any.function, any.bigint, any.symbol],',
    '    c: { d: any.object, e: any.array, f: any.instanceOf(URL), g: any.instanceOf(ns.Thing) },',
    '    h: any.defined,',
    '  })',
    '  assert.throws(() => f(), { code: any.number })',
    // At the top level of the expected value, a function is a class.
    ...todo(MATCHER, '  '),
    '  assert.throws(() => f(), expect.any(Error))',
    ...todo(MATCHER, '  '),
    '  assert.match(x, expect.any(Object))',
    // A class with the name of the parameter, and wrong arguments.
    ...todo(MATCHER, '  '),
    "  assert.match(x, { a: any.instanceOf(v), b: expect.any(), c: expect.any('text'), d: expect.anything(1) })",
    // An exact comparison: no other keys.
    '  assert.matchOnly(x, { a: any.number, b: any.defined })',
    '})',
  ])
  // A JavaScript file has the same form.
  assert.deepEqual(convert(source, 'a.test.js')?.code.slice(3, 5), ['  assert.match(x, {', '    a: any.number,'])
})

test('vitest: code that an ES module on Node cannot run', () => {
  const r = convert(`/** @vitest-environment jsdom */
import { beforeAll, expect, it, vi } from 'vitest'
const enum A { X }
declare enum B { Y }
class C { constructor(public v: string) {} }
const d = __dirname, o = { __filename, __dirname: 1, x: o.__dirname }, r = require('x'), q = require.resolve('y')
const s = vi.fn(() => 1) as Foo
const u = vi.fn() as unknown as Bar
call(vi.fn() as Foo)
beforeAll(() => {
  start()
});
it('a', () => { expect(s).toHaveBeenCalled() })
`)
  assert(r)
  assert.deepEqual(r.code, [
    // The comment for the environment goes away: the dom key has the file.
    "import { assert, beforeAll, spy, test } from 'ubqtest'",
    ...todo(
      'Node runs TypeScript with the types removed, and it cannot run an enum. Make it an object: const Name = { A: 0, B: 1 } as const.',
    ),
    'const enum A { X }',
    'declare enum B { Y }',
    ...todo(
      'Node runs TypeScript with the types removed, and it cannot run a parameter property. Declare the field in the class, and assign it in the constructor.',
    ),
    'class C { constructor(public v: string) {} }',
    ...todo(
      "An ES module has no require. Use an import statement, await import('name'), or createRequire(import.meta.url) of node:module.",
    ),
    "const d = import.meta.dirname, o = { __filename: import.meta.filename, __dirname: 1, x: o.__dirname }, r = require('x'), q = require.resolve('y')",
    // A cast of a spy in a declaration hides its type.
    'const s = spy(() => 1)',
    'const u = spy()',
    'call(spy() as Foo)',
    'beforeAll(() => {',
    '  start()',
    '});',
    "test('a', () => { assert(s.calls.length > 0) })",
  ])
  // A file that makes its own values keeps them.
  const own = convert(`import { createRequire } from 'node:module'
import { expect, it } from 'vitest'
const require = createRequire(import.meta.url)
const __dirname = '.'
it('a', () => { expect(require('x')).toBe(__dirname) })
`)
  assert.deepEqual(own?.code.slice(2), [
    'const require = createRequire(import.meta.url)',
    "const __dirname = '.'",
    "test('a', () => { assert.equal(require('x'), __dirname) })",
  ])
})

test('vitest: an Error instance as the expected error is a pattern for its message', () => {
  const r = convert(`import { expect, it } from 'vitest'
const error = new TypeError('x')
it('a', async () => {
  expect(() => f()).toThrow(error)
  expect(() => f()).toThrow(new Error('boom'))
  expect(() => f()).toThrow(new RangeError(\`a \${b}\`))
  expect(() => f()).toThrow(new MyError(code, 'x'))
  expect(() => f()).toThrow(new Error(text))
  await expect(p).rejects.toThrow(error)
  await expect(p).rejects.toThrowError(new Error('boom'))
})
`)
  assert.deepEqual(r?.code.slice(3, -1), [
    '  assert.throws(() => f(), { message: error.message })',
    "  assert.throws(() => f(), { message: 'boom' })",
    '  assert.throws(() => f(), { message: `a ${b}` })',
    "  assert.throws(() => f(), { message: new MyError(code, 'x').message })",
    '  assert.throws(() => f(), { message: new Error(text).message })',
    '  await assert.rejects(p, { message: error.message })',
    "  await assert.rejects(p, { message: 'boom' })",
  ])
})

test('vitest: a hook is the hook of ubq with that name, with a TODO for a form that ubq does not have', () => {
  const r = convert(`import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
beforeAll(async () => {
  await start()
})
afterAll(() => stop())
describe('a', () => {
  let client
  beforeEach(() => {
    client = make()
  })
  afterEach(async () => {
    await client.close()
  })
  it('one', () => {
    expect(client).toBe(1)
  })
})
`)
  assert.deepEqual(r?.code, [
    "import { afterAll, afterEach, assert, beforeAll, beforeEach, describe, test } from 'ubqtest'",
    'beforeAll(async () => {',
    '  await start()',
    '})',
    'afterAll(() => stop())',
    "describe('a', () => {",
    '  let client',
    '  beforeEach(() => {',
    '    client = make()',
    '  })',
    '  afterEach(async () => {',
    '    await client.close()',
    '  })',
    "  test('one', () => {",
    '    assert.equal(client, 1)',
    '  })',
    '})',
  ])
  for (const [hook, text] of [
    ['beforeEach(ctx => {\n  reset(ctx)\n})', 'The function of a beforeEach or an afterEach hook of ubq gets'],
    ['beforeEach(() => {\n  reset()\n}, 1000)', 'A hook of ubq takes one argument, the function'],
    [
      'beforeEach(() => {\n  const s = listen()\n  return () => s.close()\n})',
      'vitest runs a function that a hook returns',
    ],
    ['beforeAll(() => () => stop())', 'vitest runs a function that a hook returns'],
  ] as const) {
    const kept = convert(`import { beforeAll, beforeEach, expect, it } from 'vitest'\n${hook}\nit('a', () => {})\n`)
    assert.deepEqual(
      kept?.todos.map(t => [t.line, t.text.slice(0, text.length)]),
      [[2, text]],
      hook,
    )
    assert.deepEqual(kept?.code.slice(-1 - hook.split('\n').length, -1), hook.split('\n'), hook)
  }
})

test('vitest: the hooks of a converted file run in the order of vitest', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'old.ts'),
    `import { afterEach, beforeEach, describe, expect, it } from 'vitest'
const log: string[] = []
beforeEach(() => {
  log.push('top')
})
afterEach(async () => {
  await null
  log.push('top end')
})
it('first', () => {
  expect(log).toEqual(['top'])
})
describe('group', () => {
  beforeEach(async () => {
    await null
    log.push('group')
  })
  afterEach(() => {
    log.push('group end')
  })
  it('second', () => {
    expect(log).toEqual(['top', 'top end', 'top', 'group'])
  })
  it('third', () => {
    expect(log.slice(4)).toEqual(['group end', 'top end', 'top', 'group'])
  })
})
`,
  )
  assert.equal(p.ubq('convert', 'old.ts').out.split('\n')[0], 'converted old.ts (vitest): 11 changes, 0 TODO')
  assert.equal(p.ubq('old.ts').last, 'pass: 3 tests')
})

test('vitest: rejects with a value compares the value that assert.rejects(p) gives', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', async () => {
  await expect(p).rejects.toBe(error)
  await expect(load()).rejects.toEqual({ code: 1 })
  expect(p).rejects.toStrictEqual('text')
  await expect(p).rejects.toEqual(expect.objectContaining({ code: 1 }))
  await expect(p).rejects.toEqual({ code: expect.any(Number) })
  await expect(p).rejects.toMatchObject({ code: 1 })
  await expect(p).rejects.toThrow()
  return expect(p).rejects.toBe(1)
})
it('b', () => expect(p).rejects.toBe(error))
it('c', async () => {
  await expect(p).rejects.not.toBe(error)
  await expect(p).rejects.toEqual(expect.anything(), 2)
  await expect(p).rejects.toEqual(new Set([expect.any(Number)]))
})
`)
  assert.deepEqual(r?.code.slice(2, 13), [
    "test('a', async () => {",
    '  assert.equal(await assert.rejects(p), error)',
    '  assert.deepEqual(await assert.rejects(load()), { code: 1 })',
    "  assert.deepEqual(await assert.rejects(p), 'text')",
    // With a matcher of expect, the value is a pattern.
    '  assert.match(await assert.rejects(p), { code: 1 })',
    '  assert.matchOnly(await assert.rejects(p), { code: any.number })',
    // These forms have an expected error.
    '  await assert.rejects(p, { code: 1 })',
    '  await assert.rejects(p, Error)',
    '  return assert.equal(await assert.rejects(p), 1)',
    '})',
    "test('b', async () => assert.equal(await assert.rejects(p), error))",
  ])
  // `not`, two arguments, and a matcher with no pattern stay.
  assert.equal(r?.code.filter(line => line.startsWith('  await expect(p).rejects.')).length, 3)
})

test('vitest: rejects, checks of many calls of one spy, optional chains, and stringContaining', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
it('a', async () => {
  const fn = vi.fn()
  expect(fn).toHaveBeenCalledWith('a')
  expect(fn).not.toHaveBeenCalledWith('b', call)
  expect(fn).toHaveBeenLastCalledWith('b')
  expect(a ?? b).not.toHaveBeenCalledWith()
  expect(a ?? b).toHaveBeenCalledWith(1)
  expect(other).toHaveBeenCalledWith('a')
  await expect(p).rejects.toBe(error)
  await expect(p).rejects.toBeInstanceOf(TypeError)
  expect(p).rejects.toMatchObject({ message: expect.stringContaining('x') })
  await expect(p).rejects.not.toBeInstanceOf(TypeError)
  expect(event.exception?.values).toHaveLength(2)
  expect(event.exception?.values).toContainEqual({ a: 1 })
  expect(event.values).toContainEqual({ a: 1 })
  expect(fn).toHaveBeenLastCalledWith(expect.stringContaining('x'))
  expect(() => f()).toThrow(expect.stringContaining('x'))
  const made = vi.fn().mockReturnValue({ a: 1 } as T)
  expect((list[0]?.fn as Mock).mock.calls.length).toBe(1)
  expect(made).not.toHaveBeenCalledWith(call, entry, one)
  expect(made).toHaveBeenCalledWith(2)
})
it('b', () => {
  expect(fn).toHaveBeenCalledWith('a')
})
const part = expect.stringContaining('x')
expect(fn).toHaveBeenCalledWith('a')
`)
  assert(r)
  const rejects = todoComment(
    '  ',
    'assert.rejects gives the value that the promise rejects with: const error = await assert.rejects(promise). Then assert on it: assert.equal(error, expected). With a second argument, the value must also match it: an error class, a RegExp for the message, or a partial object.',
  )
    .trimEnd()
    .split('\n')
  assert.deepEqual(r.code, [
    "import { assert, isDeepEqual, spy, test } from 'ubqtest'",
    "import { expect } from 'vitest'",
    "test('a', async () => {",
    '  const fn = spy()',
    // Two checks of one spy in one function: any call, as in vitest.
    "  assert.wasCalledWith(fn, ['a'])",
    // A name can hold a function, so the check compares values. The
    // arguments use the name `call`.
    "  assert(!fn.calls.some(entry => isDeepEqual(entry.args, ['b', call])))",
    "  assert.deepEqual(fn.calls.at(-1)?.args, ['b'])",
    '  assert(!(a ?? b).calls.some(call => isDeepEqual(call.args, [])))',
    '  assert.wasCalledWith(a ?? b, [1])',
    // One check: the last call.
    "  assert.wasCalledWith(other, ['a'])",
    '  assert.equal(await assert.rejects(p), error)',
    '  await assert.rejects(p, TypeError)',
    '  await assert.rejects(p, { message: /x/ })',
    ...rejects,
    '  await expect(p).rejects.not.toBeInstanceOf(TypeError)',
    // Parentheses end an optional chain. The value of the chain can
    // be undefined, so the new property has `?.` too.
    '  assert.equal(event.exception?.values?.length, 2)',
    '  assert(event.exception?.values?.some((item: unknown) => isDeepEqual(item, { a: 1 })))',
    '  assert(event.values?.some((item: unknown) => isDeepEqual(item, { a: 1 })))',
    // With a matcher, the arguments of the call are a pattern.
    '  assert.match(fn.calls.at(-1)?.args, [/x/])',
    '  assert.throws(() => f(), /x/)',
    // An object with a cast is an object, not a block.
    '  const made = spy((..._args: any[]) => ({ a: 1 } as T))',
    // The `)` of a cast stays.
    '  assert.equal((list[0]?.fn as Mock).calls.length, 1)',
    // The arguments use each name for the call.
    '  assert(!made.calls.some(_call => isDeepEqual(_call.args, [call, entry, one])))',
    '  assert.wasCalledWith(made, [2])',
    '})',
    "test('b', () => {",
    "  assert.wasCalledWith(fn, ['a'])",
    '})',
    // Outside an expect() call, with no use that the file shows.
    'const part = /x/',
    // Code that is in no function: the checks of the whole file count.
    "assert.wasCalledWith(fn, ['a'])",
  ])
})

test('vitest: the converted checks of rejects, of many calls, and of an optional chain pass', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'old.ts'),
    `import { expect, it, vi } from 'vitest'
it('a', async () => {
  const fn = vi.fn()
  fn('a')
  fn('b')
  expect(fn).toHaveBeenCalledWith('a')
  expect(fn).toHaveBeenCalledWith('b')
  const fail = () => Promise.reject(new TypeError('no x'))
  await expect(fail()).rejects.toBeInstanceOf(TypeError)
  await expect(fail()).rejects.toMatchObject({ message: expect.stringContaining('x') })
  const event: { list?: number[] } = { list: [1, 2] }
  expect(event?.list).toHaveLength(2)
  expect({ id: 1, at: new Date(), tags: ['a'], more: 1 }).toMatchObject({
    id: expect.any(Number),
    at: expect.any(Date),
    tags: [expect.any(String)],
    more: expect.anything(),
  })
})
`,
  )
  assert.equal(p.ubq('convert', 'old.ts').out.split('\n')[0], 'converted old.ts (vitest): 14 changes, 0 TODO')
  assert.equal(p.ubq('old.ts').last, 'pass: 1 test')
})

test('vitest: the converted setup call, pattern checks of a spy, and rows of each pass, with their types', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'old.ts'),
    `import { beforeEach, describe, expect, it, vi } from 'vitest'
const box: { n?: number; list?: number[] } = {}
describe('g', () => {
  beforeEach(() => {
    box.list = [1]
  })
  it('a', () => {
    (box as { n?: number }).n = 1
    const fn = vi.fn()
    fn({ id: 1, more: 2 }, 'c')
    expect(fn).toHaveBeenCalledWith(expect.objectContaining({ id: expect.any(Number) }), 'c')
    expect(fn).not.toHaveBeenCalledWith(expect.any(String))
    expect(fn).toHaveBeenLastCalledWith(expect.anything(), expect.stringContaining('c'))
    expect(box).toEqual(expect.objectContaining({ n: 1 }))
    expect(box).toEqual({ n: 1, list: [expect.any(Number)] })
    expect(fn).toHaveBeenCalledWith({ id: 1, more: expect.any(Number) }, 'c')
    expect(box).not.toBeInstanceOf(Map)
    expect(box?.list).toHaveLength(1)
  })
  it.each([
    ['a', { n: 1 }, 1],
    ['b', { n: 2 }, 2],
  ])('each %s', (name, value, n) => {
    expect(value.n).toBe(n)
    expect(name.length).toBe(1)
  })
})
`,
  )
  assert.match(p.ubq('convert', 'old.ts').out.split('\n')[0], /^converted old\.ts \(vitest\): \d+ changes, 0 TODO$/)
  // With the type check: each name of the loop has the type of its place.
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
      include: ['old.ts'],
    }),
  )
  const modules = fileURLToPath(new URL('../node_modules/', import.meta.url))
  for (const name of ['typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  const run = p.ubq('old.ts')
  assert.equal(run.last, 'pass: 3 tests', run.out)
})

test('vitest: a strict type check passes after the conversion, with a cast at each form that has an error', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        target: 'esnext',
        strict: true,
        noUncheckedIndexedAccess: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: ['node'],
      },
      include: ['old.test.ts', 'clean.test.ts'],
    }),
  )
  const modules = fileURLToPath(new URL('../node_modules/', import.meta.url))
  for (const name of ['typescript', '@types'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  writeFileSync(
    join(p.dir, 'old.test.ts'),
    `import { describe, expect, it, vi, type Mock } from 'vitest'

interface Client {
  send(to: string): Promise<{ id: number; name: string }>
  name: string
}
const run = (c: Client) => c.send('ann')
const size = (s: string) => s.length
const old: number = 'one'

describe('forms', () => {
  it('spies', async () => {
    const send = vi.fn().mockResolvedValue({ id: 1 })
    await send('ann', 2)
    const client: Client = { send, name: 'n' }
    await run(client)
    await run({ send: vi.fn().mockResolvedValue({ id: 2 }), name: 'm' })
    expect(send.mock.calls[0][0]).toBe('ann')
    const first = send.mock.calls[0][0]
    expect(first.length).toBe(3)
    expect(send.mock.calls[1][0].length).toBe(3)
    const [to] = send.mock.calls[1]
    expect(size(to)).toBe(3)
    const all = send.mock.calls
    expect(size(all[0]![0])).toBe(3)
    expect(size(send.mock.lastCall?.[0])).toBe(3)
    const [, again = 'x', ...more] = send.mock.calls[1]
    expect(size(again) + more.length).toBe(1)
    const last = send.mock.lastCall?.[0]
    expect(size(last)).toBe(3)
    expect(send.mock.calls[0][0].length + send.mock.calls[1][0].length).toBe(6)
    const { length, ...others } = send.mock.calls
    expect(length + Object.keys(others).length).toBe(4)
    const o = { f: (n: number) => n }
    o.f = vi.fn()
    const text = vi.fn().mockReturnValue('x')
    o.f = text
    expect(send).toHaveBeenCalledWith('ann', 2)
    const count = vi.fn().mockReturnValue(5)
    expect(count(1, 2)).toBe(5)
    const make = vi.fn().mockImplementation(() => 'x')
    expect(make('a')).toBe('x')
    const typed = vi.fn<(to: string) => number>().mockReturnValue(1)
    expect(typed('a')).toBe(1)
    typed(2 as never)
    expect(typed).toHaveBeenCalledWith(2)
    const cast = vi.fn() as Mock<(to: string) => number>
    cast('a')
    expect(cast.mock.calls[0][0]).toBe('a')
    expect(send.mock.calls).toHaveLength(2)
    const [[head]] = send.mock.calls
    expect(size(head)).toBe(3)
    const fetcher = vi.fn() as unknown as typeof fetch
    await fetcher('x')
    expect(fetcher).toHaveBeenCalledWith('x')
    expect(size(String(old))).toBe(3)
  })
  it('stubs', () => {
    vi.stubGlobal('navigator', { userAgent: 'x' })
    expect(navigator.userAgent).toBe('x')
    vi.stubGlobal('btoa', () => 1)
  })
})
`,
  )
  // A file with only an old type error stays as the conversion
  // wrote it.
  writeFileSync(
    join(p.dir, 'clean.test.ts'),
    "import { expect, it } from 'vitest'\nconst n: number = 'one'\nit('a', () => expect(n).toBe(n))\n",
  )
  const r = p.ubq('convert', 'old.test.ts', 'clean.test.ts')
  assert(
    r.out.includes(
      'note: the type check found errors at 16 places where the old tool gave the type any. Each has a type cast now. The count of TODO comments above does not have the 15 comments of these casts: // TODO(ubq): ubq convert added a type cast. The old tool gave the type any here.\n',
    ),
    r.out,
  )
  const cast = '    // TODO(ubq): ubq convert added a type cast. The old tool gave the type any here.'
  assert.deepEqual(readFileSync(join(p.dir, 'old.test.ts'), 'utf8').split('\n').slice(10), [
    "describe('forms', () => {",
    "  test('spies', async () => {",
    '    const send = spy(async (..._args: any[]) => ({ id: 1 }))',
    "    await send('ann', 2)",
    cast,
    "    const client: Client = { send: send as any, name: 'n' }",
    '    await run(client)',
    cast,
    "    await run({ send: spy(async (..._args: any[]) => ({ id: 2 })) as any, name: 'm' })",
    "    assert.equal(send.calls[0]!.args[0], 'ann')",
    cast,
    '    const first = (send.calls[0]!.args as any[])[0]',
    '    assert.equal(first.length, 3)',
    cast,
    '    assert.equal((send.calls[1]!.args as any[])[0].length, 3)',
    cast,
    '    const [to] = (send.calls[1]!.args as any[])',
    '    assert.equal(size(to), 3)',
    cast,
    '    const all = (send.calls.map(call => call.args) as any[][])',
    '    assert.equal(size(all[0]![0]), 3)',
    cast,
    '    assert.equal(size((send.calls.at(-1)?.args as any[])?.[0]), 3)',
    cast,
    "    const [, again = 'x', ...more] = (send.calls[1]!.args as any[])",
    '    assert.equal(size(again) + more.length, 1)',
    cast,
    '    const last = (send.calls.at(-1)?.args as any[])?.[0]',
    '    assert.equal(size(last), 3)',
    cast,
    '    assert.equal((send.calls[0]!.args as any[])[0].length + (send.calls[1]!.args as any[])[0].length, 6)',
    '    const { length, ...others } = send.calls.map(call => call.args)',
    '    assert.equal(length + Object.keys(others).length, 4)',
    '    const o = { f: (n: number) => n }',
    '    o.f = spy()',
    "    const text = spy((..._args: any[]) => 'x')",
    cast,
    '    o.f = text as any',
    "    assert.wasCalledWith(send, ['ann', 2])",
    '    const count = spy((..._args: any[]) => 5)',
    '    assert.equal(count(1, 2), 5)',
    "    const make = spy((..._args: any[]) => 'x')",
    "    assert.equal(make('a'), 'x')",
    '    const typed = spy<(to: string) => number>(() => 1)',
    "    assert.equal(typed('a'), 1)",
    '    typed(2 as never)',
    cast,
    '    assert.wasCalledWith(typed, [2] as any)',
    '    const cast = spy<(to: string) => number>()',
    "    cast('a')",
    "    assert.equal(cast.calls[0]!.args[0], 'a')",
    '    assert.equal(send.calls.map(call => call.args)?.length, 2)',
    cast,
    '    const [[head]] = (send.calls.map(call => call.args) as any)',
    '    assert.equal(size(head), 3)',
    '    const fetcher = spy<typeof fetch>()',
    "    await fetcher('x')",
    "    assert.wasCalledWith(fetcher, ['x'])",
    '    assert.equal(size(String(old)), 3)',
    '  })',
    "  test('stubs', () => {",
    cast,
    "    stub(globalThis, 'navigator', { userAgent: 'x' } as any)",
    "    assert.equal(navigator.userAgent, 'x')",
    cast,
    "    stub(globalThis, 'btoa', (() => 1) as any)",
    '  })',
    '})',
    '',
  ])
  assert.equal(
    readFileSync(join(p.dir, 'clean.test.ts'), 'utf8'),
    "import { assert, test } from 'ubqtest'\nconst n: number = 'one'\ntest('a', () => assert.equal(n, n))\n",
  )
  // The old type errors stay, with no cast.
  const after = p.ubq('old.test.ts')
  assert.match(after.out, /^TYPE old\.test\.ts\n.*TS2322.*'string' is not assignable to type 'number'/m)
  assert.equal(after.last, 'fail: 0 failed, 2 passed, 1 type error', after.out)
  assert(!/ubq\.typecheck/.test(r.out))

  // More than 5 errors that are left: they become warnings.
  const many = (n: number) =>
    writeFileSync(
      join(p.dir, 'clean.test.ts'),
      `import { expect, it } from 'vitest'\n${Array.from({ length: n }, (_, i) => `const n${i}: number = 'one'\n`).join('')}it('a', () => expect(n0).toBe(n0))\n`,
    )
  const key = () => (JSON.parse(readFileSync(join(p.dir, 'package.json'), 'utf8')) as { ubq?: unknown }).ubq
  // The count is of the files of the command: 5, then 6.
  many(5)
  const five = p.ubq('convert', 'clean.test.ts')
  // The errors were there before the conversion, and one more:
  // the fixture project does not have the vitest package.
  assert.match(
    five.out,
    /^note: the type check finds 5 errors in the converted files and in what they import\. Before the conversion, it found 6\.$/m,
  )
  assert.equal(key(), undefined)
  many(6)
  // The dry run writes nothing.
  p.ubq('convert', '--dry', 'clean.test.ts')
  assert.equal(key(), undefined)
  const warned = p.ubq('convert', 'clean.test.ts')
  assert.match(
    warned.out,
    /^wrote "ubq\.typecheck" to package\.json: "typecheck": "warn"\. The type check found 6 errors\./m,
  )
  assert.deepEqual(key(), { typecheck: 'warn' })
  assert.equal(p.ubq('clean.test.ts').code, 0)
  // A project that has the key keeps it.
  p.configure({ typecheck: true })
  many(6)
  assert(!/ubq\.typecheck/.test(p.ubq('convert', 'clean.test.ts').out))
  assert.deepEqual(key(), { typecheck: true })
  // No package.json: the output has the key to add.
  rmSync(join(p.dir, 'package.json'))
  many(6)
  assert.match(p.ubq('convert', 'clean.test.ts').out, /^add to "ubq" in package\.json: "typecheck": "warn"\./m)
})

test('vitest: other names of matchers, the nth call, exactly one call, typeof, and the hints', () => {
  const r = convert(`import { describe, expect, it, vi } from 'vitest'
it('a', () => {
  expect(s).toBeCalled()
  expect(s).toBeCalledTimes(2)
  expect(s).lastCalledWith(1)
  expect(s).toHaveBeenNthCalledWith(2, 'b', 3)
  expect(s).nthCalledWith(1)
  expect(s).toHaveBeenNthCalledWith(f(), 1)
  expect(s).toHaveBeenCalledExactlyOnceWith('a')
  expect(s()).toHaveBeenCalledExactlyOnceWith('a')
  expect(s).not.toHaveBeenCalled()
  expect(s).not.toBeCalledWith(1, 2)
  expect(x).toBeTypeOf('string')
  expect(x).not.toBeTypeOf('number')
  expect(() => f()).not.toThrow()
  expect(x).toMatchInlineSnapshot('1')
  expect.assertions(2)
  s.mockClear()
  vi.clearAllMocks()
  vi.useRealTimers()
  vi.waitFor(() => 1)
  vi.stubEnv('A', '1')
  vi.stubEnv(name, '1')
  vi.stubGlobal('navigator', { userAgent: 'x' })
  vi.unstubAllGlobals()
  vi.getTimerCount()
})
describe.each([1])('g %s', n => {})
describe.each(rows)('h %s', n => {})
it.skipIf(a)('b', () => {})
describe.runIf(a)('c', () => {})
`)
  assert(r)
  assert.deepEqual(r.code, [
    "import { assert, describe, env, isDeepEqual, spy, stub, test } from 'ubqtest'",
    "import { expect, vi } from 'vitest'",
    "test('a', () => {",
    '  assert(s.calls.length > 0)',
    '  assert.wasCalledTimes(s, 2)',
    '  assert.deepEqual(s.calls.at(-1)?.args, [1])',
    "  assert.deepEqual(s.calls[1]?.args, ['b', 3])",
    '  assert.deepEqual(s.calls[0]?.args, [])',
    // The index is not a number in the code.
    ...todo(
      'ubq has no toHaveBeenNthCalledWith. Write an assertion with assert, assert.equal, assert.deepEqual, or assert.match.',
      '  ',
    ),
    '  expect(s).toHaveBeenNthCalledWith(f(), 1)',
    '  assert.wasCalledTimes(s, 1)',
    "  assert.wasCalledWith(s, ['a'])",
    // The subject would run two times.
    ...todo(
      'ubq has no toHaveBeenCalledExactlyOnceWith. Write an assertion with assert, assert.equal, assert.deepEqual, or assert.match.',
      '  ',
    ),
    "  expect(s()).toHaveBeenCalledExactlyOnceWith('a')",
    '  assert.wasCalledTimes(s, 0)',
    '  assert(!s.calls.some(call => isDeepEqual(call.args, [1, 2])))',
    "  assert.equal(typeof x, 'string')",
    "  assert.notEqual(typeof x, 'number')",
    '  f()',
    '  assert.snapshot(x)',
    ...todo(
      'Delete this call. A test with no assertion fails in ubq, but ubq does not count the assertions of a test. This test expected more than one. If one of them is in a callback, the test can pass when the callback never runs. Make the test wait for the callback: await a promise, then assert on the values that the callback got. Or count the calls: make the callback a spy, and use assert.wasCalledTimes(s, n).',
      '  ',
    ),
    '  expect.assertions(2)',
    '  s.calls.length = 0',
    '  spy.clear()',
    ...todo(
      'Use clock.restore(), with the clock of fakeClock(). It ends the clock and drops each timer that waits. A test that ends with a timer that waits on its clock fails. If no clock runs at this place, delete this call: the clock of a test ends with the test, and the next test starts with the real timers.',
      '  ',
    ),
    '  vi.useRealTimers()',
    ...todo(
      'Use await assert.eventually(() => value, pattern). It calls the function until its value matches the pattern, for 2000 ms at most.',
      '  ',
    ),
    '  vi.waitFor(() => 1)',
    "  env({ A: '1' })",
    "  env({ [name]: '1' })",
    "  stub(globalThis, 'navigator', { userAgent: 'x' })",
    ...todo('Delete this call. stub() puts back each value when the test ends.', '  '),
    '  vi.unstubAllGlobals()',
    ...todo(
      'Use fakeClock: const clock = fakeClock(), then clock.tickSync(ms), or await clock.tick(ms), which also runs promise callbacks. The clock ends when its test ends.',
      '  ',
    ),
    '  vi.getTimerCount()',
    '})',
    'for (const n of [1]) describe(`g ${n}`, () => {})',
    ...todo(
      'Use a for loop around describe(). Each name must be different: put the value or the index in the name. Use JSON.stringify for an object. Here: the command cannot see if each row of the table is an array. If each row is an array: for (const [n] of table). If not: for (const n of table).',
    ),
    "describe.each(rows)('h %s', n => {})",
    "test('b', { skip: a ? 'a' : false }, () => {})",
    "describe('c', { skip: a ? false : 'not a' }, () => {})",
  ])
})

test('vitest: runIf and skipIf with a condition that is not a name, and a form with no rule', () => {
  const r = convert(`import { it } from 'vitest'
it.runIf(a > 1)('b', () => {})
it.skipIf(a === 'x')('c', () => {})
it.runIf(a)('d', { retry: 1 }, () => {})
const run = it.skipIf(a)
`)
  assert(r)
  assert.deepEqual(r.code.slice(2), [
    "test('b', { skip: (a > 1) ? false : 'not a > 1' }, () => {})",
    "test('c', { skip: (a === 'x') ? 'a === \\'x\\'' : false }, () => {})",
    ...todo("Use an option of test(): { skip: !condition && 'the reason' }."),
    "it.runIf(a)('d', { retry: 1 }, () => {})",
    ...todo("Use an option of test(): { skip: condition && 'the reason' }."),
    'const run = it.skipIf(a)',
  ])
})

test('vitest: not.toThrow() in a test with a different assertion, and calls that ubq does at the end of a test', () => {
  const r = convert(`import { afterEach, expect, it, vi } from 'vitest'
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
afterEach(() => {
  reset()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
it('a', () => {
  expect(() => f(1)).not.toThrow()
  expect(g).not.toThrow()
  expect(() => {
    f(2)
  }).not.toThrow()
  expect(make()).not.toThrow()
  expect(f(3)).toBe(1)
  vi.unstubAllEnvs()
})
it('b', () => {
  expect(() => f(1)).not.toThrow()
  expect(g).not.toThrow()
})
`)
  assert(r)
  const notThrow = todo(
    'Call the function, then assert on its result. For a function with no result, assert on what it changed, or on the calls of a spy.',
    '  ',
  )
  assert.deepEqual(r.code, [
    "import { afterEach, assert, test } from 'ubqtest'",
    "import { expect } from 'vitest'",
    'afterEach(() => {',
    '  reset()',
    '})',
    "test('a', () => {",
    '  f(1)',
    '  g()',
    ...notThrow,
    '  expect(() => {',
    '    f(2)',
    '  }).not.toThrow()',
    ...notThrow,
    '  expect(make()).not.toThrow()',
    '  assert.equal(f(3), 1)',
    '})',
    "test('b', () => {",
    ...notThrow,
    '  expect(() => f(1)).not.toThrow()',
    ...notThrow,
    '  expect(g).not.toThrow()',
    '})',
  ])
})

test('vitest: the converted forms of the calls of a spy, of stubGlobal, and of stubEnv pass', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'old.ts'),
    `import { expect, it, vi } from 'vitest'
it('a', () => {
  const s = vi.fn()
  const never = vi.fn()
  s('a', 1)
  s('b')
  expect(s).toBeCalled()
  expect(s).toBeCalledTimes(2)
  expect(s).toHaveBeenNthCalledWith(1, 'a', 1)
  expect(s).nthCalledWith(2, 'b')
  expect(s).not.toBeCalledWith('c')
  expect(never).not.toHaveBeenCalled()
  never('x')
  expect(never).toHaveBeenCalledExactlyOnceWith('x')
  const one = vi.fn()
  one()
  expect(one).toHaveBeenCalledExactlyOnceWith()
  expect('t').toBeTypeOf('string')
  expect(1).not.toBeTypeOf('string')
  vi.stubGlobal('ubqConverted', 1)
  vi.stubEnv('UBQ_CONVERTED', 'yes')
  expect((globalThis as { ubqConverted?: number }).ubqConverted).toBe(1)
  expect(process.env.UBQ_CONVERTED).toBe('yes')
})
it('b', () => {
  expect((globalThis as { ubqConverted?: number }).ubqConverted).toBe(undefined)
  expect(process.env.UBQ_CONVERTED).toBe(undefined)
})
`,
  )
  assert.equal(p.ubq('convert', 'old.ts').out.split('\n')[0], 'converted old.ts (vitest): 22 changes, 0 TODO')
  assert.equal(p.ubq('old.ts').last, 'pass: 2 tests')
})

test('vitest: a spy of a module namespace, and a spy assertion on a real import', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
import * as time from '../src/time'
import { now } from '../src/time'
import { send } from '../src/send'
import { read } from '../src/read'
import { helper } from './helper'
import { debug } from '../src/debug'

vi.mock('../src/send')
it('a', () => {
  vi.spyOn(time, 'now').mockReturnValue(1)
  const s = vi.spyOn(time, key)
  vi.spyOn(debug, 'error')
  expect(now).toHaveBeenCalledTimes(1)
  expect(time.now).toHaveBeenCalledWith(2)
  expect(send).toHaveBeenCalled()
  expect(read).toHaveBeenCalled()
  expect(helper.fn).toHaveBeenCalled()
  expect(s).toHaveBeenCalled()
  expect(now).toBe(time.now)
})
`)
  assert(r)
  const real = (name: string): string[] =>
    todoComment(
      '  ',
      `${name} is the real export of its module, not a spy. Make a spy, give it to mockImport in place of the export, and assert on that spy.`,
    )
      .trimEnd()
      .split('\n')
  const namespace = (key: string): string[] =>
    todoComment(
      '  ',
      `spyOn cannot replace an export of a module: time is the module '../src/time', and the code under test has its own import of it. Use mockImport: const subject = await mockImport(() => import('<the module under test>'), [[() => import('../src/time'), { ${key}: spy(impl) }]]). The other exports of the module are the real ones. Then call the code of subject, not of the import at the top of the file, and assert on the spy.`,
    )
      .trimEnd()
      .split('\n')
  assert.deepEqual(r.code.slice(r.code.indexOf("test('a', () => {") + 1, -1), [
    // The call stays as it is: the name `vi` has no import now.
    ...namespace('now'),
    "  vi.spyOn(time, 'now').mockReturnValue(1)",
    ...namespace('name'),
    '  const s = vi.spyOn(time, key)',
    // An object that is not a module.
    "  spyOn(debug, 'error')",
    ...real('now'),
    '  assert.wasCalledTimes(now, 1)',
    ...real('time.now'),
    '  assert.wasCalledWith(time.now, [2])',
    // The file replaces the module with vi.mock.
    ...real('send'),
    '  assert(send.calls.length > 0)',
    // A module that the file does not replace can export a spy.
    '  assert(read.calls.length > 0)',
    '  assert(helper.fn.calls.length > 0)',
    '  assert(s.calls.length > 0)',
    '  assert.equal(now, time.now)',
  ])
  assert.equal(r.code[0], "import { assert, spyOn, test } from 'ubqtest'")
})

test('vitest: hooks at the top level, a restore hook, and resolves', () => {
  const r = convert(`import { afterEach, beforeAll, expect, it } from 'vitest'

let restore = () => {}
afterEach(() => restore())
beforeAll(async () => {
  await insert(repo)
})
beforeAll(() => {
  const local = [1].map(n => { return n })
  use(local)
})
const repo = 'a/b'

it('a', async () => {
  await expect(load()).resolves.toBeDefined()
  expect(value).toBeDefined()
})
`)
  assert(r)
  assert.deepEqual(r.code, [
    "import { afterEach, assert, beforeAll, test } from 'ubqtest'",
    '',
    'let restore = () => {}',
    '// TODO(ubq): If this only puts spies back, delete it, each assignment to',
    '// restore, and each call of restore() or of the function that was',
    '// assigned. Then remove that function from the helper that gives it. A',
    '// spyOn spy goes back when its test ends, and a second spyOn on a key',
    '// replaces the first.',
    'afterEach(() => restore())',
    'beforeAll(async () => {',
    '  await insert(repo)',
    '})',
    'beforeAll(() => {',
    '  const local = [1].map(n => { return n })',
    '  use(local)',
    '})',
    "const repo = 'a/b'",
    '',
    "test('a', async () => {",
    '  assert((await load()) !== undefined)',
    '  assert(value !== undefined)',
    '})',
  ])
})

test('a project of the vitest plugin for Workers: the workers key and the migrations', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'worker/test'), { recursive: true })
  mkdirSync(join(p.dir, 'second/test'), { recursive: true })
  writeFileSync(
    join(p.dir, 'vitest.config.ts'),
    `import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: './worker/wrangler.jsonc' },
            miniflare: {
              bindings: { APP_ID: '12345', LIMIT: 3, FLAGS: { a: true }, TEST_MIGRATIONS: await readD1Migrations('migrations'), SECRET: process.env.X },
            },
          }),
        ],
        test: { include: ['worker/test/**/*.test.ts'], setupFiles: ['./worker/test/setup.ts'] },
      },
      {
        plugins: [cloudflareTest({ wrangler: { configPath: './second/wrangler.test.jsonc' } })],
        test: { include: ['second/test/**/*.test.ts'], setupFiles: './second/test/setup.ts' },
      },
    ],
  },
})
`,
  )
  writeFileSync(
    join(p.dir, 'worker/test/setup.ts'),
    "import { applyD1Migrations, env } from 'cloudflare:test'\n\n// Before each test file.\nawait applyD1Migrations(env.DB, env.TEST_MIGRATIONS)\n",
  )
  writeFileSync(join(p.dir, 'second/test/setup.ts'), 'globalThis.x = 1\n')
  const old = "import { expect, it } from 'vitest'\n\nit('a', () => {\n  expect(1).toBe(1)\n})\n"
  writeFileSync(join(p.dir, 'worker/test/a.test.ts'), old)
  writeFileSync(join(p.dir, 'second/test/b.test.ts'), old)
  const workers = [
    {
      config: 'worker/wrangler.jsonc',
      include: ['worker/test/**/*.test.ts'],
      vars: { APP_ID: '12345', LIMIT: 3, FLAGS: { a: true } },
    },
    { config: 'second/wrangler.test.jsonc', include: ['second/test/**/*.test.ts'] },
  ]
  // doctor says that the conversion writes the key. It is a note,
  // not a problem.
  writeFileSync(join(p.dir, 'worker/test/a.test.ts'), "import { env } from 'cloudflare:test'\n" + old)
  const doctor = p.ubq('doctor')
  assert.match(
    doctor.out,
    /\nnote this project has tests of a Cloudflare Worker .* Do not add it by hand: "ubq convert" writes it to package\.json, from vitest\.config\.ts\.\n/,
  )
  assert.notContains(doctor.out, 'FIX  this project has tests of a Cloudflare Worker')
  writeFileSync(join(p.dir, 'worker/test/a.test.ts'), old)

  assert.deepEqual(p.ubq('convert', 'worker', 'second').out.split('\n').slice(2, -2), [
    'convert: 2 files changed, 0 TODO comments',
    'note: second/test/setup.ts is a setup file of vitest.config.ts. ubq has no setup files. Export its work as a function, and await that function at the top level of each test file. See "A Cloudflare Worker" in: ubq guide convert',
    'note: each test file now applies the D1 migrations (await migrate(...)). The setup file is not necessary: remove worker/test/setup.ts.',
    `wrote "ubq.workers" to package.json, from vitest.config.ts: "workers": ${JSON.stringify(workers)}`,
    'note: the binding SECRET of miniflare.bindings in vitest.config.ts is not a plain value. Add it to "vars" by hand.',
    'note: second/wrangler.test.jsonc has "test" in its name. If it is a copy of the wrangler config of the Worker that exists only to leave out "containers" or a service binding, it is not necessary: ubq loads a config with them. Then give the config of the Worker in "config", and remove the copy.',
  ])
  assert.deepEqual(JSON.parse(readFileSync(join(p.dir, 'package.json'), 'utf8')).ubq, { workers })
  assert.deepEqual(readFileSync(join(p.dir, 'worker/test/a.test.ts'), 'utf8').split('\n').slice(0, 4), [
    "import { assert, test } from 'ubqtest'",
    "import { migrate } from 'ubqtest/workers'",
    '',
    "await migrate('DB')",
  ])
  assert.equal(
    readFileSync(join(p.dir, 'second/test/b.test.ts'), 'utf8').split('\n')[0],
    "import { assert, test } from 'ubqtest'",
  )
  assert(!readFileSync(join(p.dir, 'second/test/b.test.ts'), 'utf8').includes('migrate'))
})

test('vitest: toContainEqual', () => {
  const source = `import { expect, it } from 'vitest'
it('a', () => {
  expect(list).toContainEqual({ contents: 'write' })
  expect(list).not.toContainEqual(item)
})
`
  const r = convert(source)
  assert(r)
  assert.deepEqual(r.code, [
    "import { assert, isDeepEqual, test } from 'ubqtest'",
    "test('a', () => {",
    "  assert(list.some((item: unknown) => isDeepEqual(item, { contents: 'write' })))",
    '  assert(!(list.some((element: unknown) => isDeepEqual(element, item))))',
    '})',
  ])
  // In JavaScript, the parameter has no type.
  assert.equal(
    convert(source, 'a.js')?.code[2],
    "  assert(list.some(item => isDeepEqual(item, { contents: 'write' })))",
  )
  // A matcher of expect in a promise gets a TODO.
  const promise = convert(`import { expect, it } from 'vitest'
it('a', async () => {
  await expect(p).resolves.toContainEqual(expect.objectContaining({ id: 7 }))
})
`)
  assert.deepEqual(promise?.code.slice(3), [
    ...todo(MATCHER, '  '),
    '  await expect(p).resolves.toContainEqual(expect.objectContaining({ id: 7 }))',
    '})',
  ])
})

test('the report of the command: a number for each hint, and the text of a hint one time', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'old'))
  writeFileSync(
    join(p.dir, 'old/a.test.ts'),
    `import { afterEach, beforeEach, expect, it } from 'vitest'
it.skip('a', () => {})
beforeEach(() => reset(), 1000)
it.skip('b', () => {})
// A hook that calls a name that the file does not declare.
afterEach(() => reset())
`,
  )
  // A helper with no tests: its name is not a problem.
  writeFileSync(join(p.dir, 'old/helper.ts'), "import { vi } from 'vitest'\nexport const fake = () => vi.fn()\n")
  assert.deepEqual(p.ubq('convert', '--dry', 'old').out.split('\n'), [
    'to convert old/a.test.ts (vitest): 5 changes, 3 TODO',
    '  old/a.test.ts:2  [1] Give the reason:',
    '  old/a.test.ts:4  [2] A hook of ubq takes one argument, the function.',
    '  old/a.test.ts:9  [1] Give the reason:',
    'to convert old/helper.ts (vitest): 2 changes, 0 TODO',
    'hints:',
    "  [1] Give the reason: { skip: 'the reason' }.",
    '  [2] A hook of ubq takes one argument, the function. A beforeEach or an afterEach hook has the time limit of its test. A beforeAll or an afterAll hook has the timeout option of its group, or its own: beforeAll({ timeout: ms }, fn). Delete the other argument.',
    'convert: 2 files to change, 3 TODO comments',
    'note: this command makes only the changes that are correct in each case. A TODO can be easy to do by hand: the command leaves it if the change is not safe for each program that has that form.',
    'next: read `ubq guide convert`, do each TODO(ubq), then run: ubq',
    '',
  ])
})

test('the report counts the toEqual calls that became deepEqual', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'old'))
  writeFileSync(
    join(p.dir, 'old/a.test.ts'),
    `import { expect, it } from 'vitest'
it('a', () => {
  expect(a).toEqual(b)
  expect(a).toEqual(c)
  expect(a).not.toEqual(d)
  expect(a).toStrictEqual(e)
})
it.skip('b', () => {})
`,
  )
  assert.deepEqual(
    p
      .ubq('convert', '--dry', 'old')
      .out.split('\n')
      .filter(line => line.startsWith('note:')),
    [
      'note: 2 toEqual calls became assert.deepEqual. assert.deepEqual fails for a key with the value undefined that the expected value does not have, and toEqual passes. The failure has a hint.',
      'note: other than toEqual, this command makes only the changes that are correct in each case. A TODO can be easy to do by hand: the command leaves it if the change is not safe for each program that has that form.',
    ],
  )
})

test('the report counts the matchers outside an expect() call that got the form of a pattern', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'old'))
  for (const name of ['a', 'b', 'c', 'd', 'e', 'f'])
    writeFileSync(
      join(p.dir, `old/${name}.test.ts`),
      `import { expect, it } from 'vitest'
import { check } from './check.ts'
it('a', () => {
  check({ id: expect.any(String), at: expect.anything() })
  expect(1).toEqual(1)
})
it.skip('b', () => {})
`,
    )
  assert.deepEqual(
    p
      .ubq('convert', '--dry', 'old')
      .out.split('\n')
      .filter(line => line.startsWith('note:'))
      .map(line => line.replace(/^(note: 6 toEqual calls) .*/, '$1')),
    [
      'note: 6 toEqual calls',
      'note: 12 matchers of expect outside an expect() call got the form of a pattern, in old/a.test.ts, old/b.test.ts, old/c.test.ts, old/d.test.ts, old/e.test.ts, and 1 more. A pattern is correct in assert.match and in assert.matchOnly: the code that gets the value must compare with one of them. assert.deepEqual fails for a pattern, with a hint. For a typed parameter that gets the value, use the type Pattern<T> of ubqtest.',
      'note: other than toEqual and the matchers outside expect(), this command makes only the changes that are correct in each case. A TODO can be easy to do by hand: the command leaves it if the change is not safe for each program that has that form.',
    ],
  )
  // Five files at most: each name is in the note.
  rmSync(join(p.dir, 'old/f.test.ts'))
  assert.contains(p.ubq('convert', '--dry', 'old').out, 'old/d.test.ts, old/e.test.ts. A pattern is correct')
})

test('the report names the files that still name the old tool, and the command of the formatter', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'old'))
  writeFileSync(join(p.dir, 'old/a.test.ts'), "import { expect, it } from 'vitest'\nit('a', () => expect(1).toBe(1))\n")
  writeFileSync(
    join(p.dir, 'old/env.d.ts'),
    "import type { D1Migration } from '@cloudflare/vitest-pool-workers'\nexport type M = D1Migration\n",
  )
  writeFileSync(join(p.dir, 'old/setup.ts'), "import 'jest'\n")
  writeFileSync(join(p.dir, 'old/other.d.ts'), 'export type N = number\n')
  // ubq has no SELF: the import stays, with a TODO.
  writeFileSync(
    join(p.dir, 'old/w.test.ts'),
    "import { SELF } from 'cloudflare:test'\nimport { it } from 'vitest'\nit('a', () => SELF)\n",
  )
  // The command does not look in node_modules.
  mkdirSync(join(p.dir, 'old/node_modules/x'), { recursive: true })
  writeFileSync(join(p.dir, 'old/node_modules/x/index.d.ts'), "import 'vitest'\n")
  writeFileSync(join(p.dir, 'package.json'), JSON.stringify({ type: 'module', devDependencies: { prettier: '3' } }))
  const notes = (...args: string[]): string[] =>
    p
      .ubq('convert', ...args)
      .out.split('\n')
      .filter(line => /^note: (these|this command did not|formatted)/.test(line))
  const old =
    'note: these files still name the old test tool: old/env.d.ts, old/setup.ts, old/w.test.ts. Change them before you remove that tool.'
  // With --dry, no file changes: there is nothing to format.
  assert.deepEqual(notes('--dry', 'old'), [old])
  assert.deepEqual(notes('old'), [
    old,
    'note: this command did not format the code: prettier is not installed. To format the changed files: npx prettier --write old/a.test.ts old/w.test.ts',
  ])
  // The formatter of the project runs on the files that changed.
  const bin = join(p.dir, 'node_modules/.bin')
  mkdirSync(bin, { recursive: true })
  const formatter = (code: string): void => {
    writeFileSync(join(bin, 'prettier.mjs'), `import { appendFileSync } from 'node:fs'\n${code}\n`)
    writeFileSync(join(bin, 'prettier'), `#!/bin/sh\nexec node "${join(bin, 'prettier.mjs')}" "$@"\n`, { mode: 0o755 })
    writeFileSync(join(bin, 'prettier.cmd'), `@node "${join(bin, 'prettier.mjs')}" %*\r\n`)
  }
  const again = (): void =>
    writeFileSync(
      join(p.dir, 'old/a.test.ts'),
      "import { expect, it } from 'vitest'\nit('a', () => expect(1).toBe(1))\n",
    )
  formatter('for (const file of process.argv.slice(3)) appendFileSync(file, `// ${process.argv[2]}\\n`)')
  again()
  assert.deepEqual(notes('old/a.test.ts'), ['note: formatted the changed files with prettier.'])
  assert.match(readFileSync(join(p.dir, 'old/a.test.ts'), 'utf8'), /assert\.equal\(1, 1\)\)\n\/\/ --write\n$/)
  formatter("console.error('no config\\nmore'); process.exit(2)")
  again()
  assert.deepEqual(notes('old/a.test.ts'), [
    'note: this command did not format the code: prettier failed (no config). To format the changed files: npx prettier --write old/a.test.ts',
  ])
  formatter('process.exit(3)')
  again()
  assert.deepEqual(notes('old/a.test.ts'), [
    'note: this command did not format the code: prettier failed (exit code 3). To format the changed files: npx prettier --write old/a.test.ts',
  ])
  // A workspace: the formatter is in a folder around the project.
  mkdirSync(join(p.dir, 'pkg/test'), { recursive: true })
  writeFileSync(join(p.dir, 'pkg/package.json'), '{ "type": "module" }')
  writeFileSync(
    join(p.dir, 'pkg/test/a.test.ts'),
    "import { expect, it } from 'vitest'\nit('a', () => expect(1).toBe(1))\n",
  )
  formatter("for (const file of process.argv.slice(3)) appendFileSync(file, '// done\\n')")
  const inner = spawnSync('node', [join(p.dir, 'node_modules/ubqtest/src/cli.ts'), 'convert', 'test'], {
    cwd: join(p.dir, 'pkg'),
    encoding: 'utf8',
  })
  assert.match(inner.stdout, /^note: formatted the changed files with prettier\.$/m)
  assert.match(readFileSync(join(p.dir, 'pkg/test/a.test.ts'), 'utf8'), /\/\/ done\n$/)
})

test('the report names c8 and istanbul comments, and a file with only top-level assertions', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  spawnSync('git', ['init', '-q'], { cwd: p.dir })
  mkdirSync(join(p.dir, 'src'), { recursive: true })
  mkdirSync(join(p.dir, 'old'))
  mkdirSync(join(p.dir, 'dist'))
  writeFileSync(
    join(p.dir, 'src/a.ts'),
    [
      '/* c8 ignore start */',
      'a()',
      '/* c8 ignore stop */',
      '// istanbul ignore next',
      'b()',
      '/* v8 ignore next */',
      '/* c8 ignore next */',
      '/* istanbul ignore else */',
      '/* c8 ignore next 2 */',
      '',
    ].join('\n'),
  )
  // git ignores dist, and does not have the file that is gone.
  writeFileSync(join(p.dir, '.gitignore'), 'dist\n')
  writeFileSync(join(p.dir, 'dist/a.js'), '/* c8 ignore next */\n')
  writeFileSync(join(p.dir, 'src/gone.ts'), '/* c8 ignore next */\n')
  spawnSync('git', ['add', 'src/gone.ts'], { cwd: p.dir })
  rmSync(join(p.dir, 'src/gone.ts'))
  writeFileSync(join(p.dir, 'old/top.ts'), "import t from 'tap'\n\nt.equal(1, 1)\n")
  assert.deepEqual(
    p
      .ubq('convert', '--dry', 'old')
      .out.split('\n')
      .filter(line => line.startsWith('note: 1 of') || line.startsWith('note: ubq does not')),
    [
      'note: 1 of these files has tests, and does not have a name that ubq runs (*.test.ts): old/top.ts. Rename them, or add to package.json: "ubq": { "include": ["old/**/*.ts"] }. Use "exclude" for files in that folder that are not test files.',
      'note: ubq does not read c8 or istanbul ignore comments: src/a.ts:1, src/a.ts:4, src/a.ts:6, src/a.ts:7, src/a.ts:8, and 1 more. At each range that no test can run, write: // ubq: not measured: <reason>',
    ],
  )
})

test(
  'the parser reads type syntax that it does not know, with the types removed',
  { skip: !!process.versions.bun && 'Bun has no function that removes types' },
  () => {
    // An import type with attributes is an error for the parser.
    const source =
      "type A = import('./a.ts', { with: { 'resolution-mode': 'import' } }).B\nexport const f = (a: number): number => a + 1\n"
    const tree = parse(source, 'a.ts')
    // The positions are those of the source.
    const last = (tree.body as { start: number; end: number }[]).at(-1)!
    assert.equal(source.slice(last.start, last.end), 'export const f = (a: number): number => a + 1')
    assert.throws(() => parse('const = 1', 'a.ts'), SyntaxError)
  },
)

test('a file with no line end at its end, and a file of one line', () => {
  assert.deepEqual(
    convert(
      "import assert from 'node:assert'\nimport { test } from 'node:test'\ntest('a', () => {\n  assert.ok(1)\n})\nassert.ok(2, 'last')",
    )?.code,
    [
      "import { assert, test } from 'ubqtest'",
      "test('a', () => {",
      '  assert(1)',
      '})',
      '// TODO(ubq): This assertion is in no test. It runs when the file loads,',
      '// and a failure is an error of the file, not of a test. If it is a check',
      '// of the code under test, put it in a test().',
      "assert(2, 'last')",
    ],
  )
  assert.deepEqual(convert("import t from 'tap'\nt.test('a', t => {\n  t.pass()\n})\nt.end()")?.code, [
    "import { assert, test } from 'ubqtest'",
    "test('a', () => {",
    '  assert(true)',
    '})',
  ])
  assert.deepEqual(convert("import { it, expect } from 'vitest'; it('a', () => { expect(1).toBe(1) })")?.code, [
    "import { assert, test } from 'ubqtest'; test('a', () => { assert.equal(1, 1) })",
  ])
})

test('the report of the command for files that it cannot change, and for many files', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const dir of ['old', 'old/deep', 'plain']) mkdirSync(join(p.dir, dir))
  // The parser cannot read this file.
  writeFileSync(join(p.dir, 'old/bad.test.js'), "import { it } from 'vitest'\nit('a', () => {\n")
  // Tests in files with a name that ubq does not run.
  for (const n of [1, 2, 3, 4, 5, 6])
    writeFileSync(
      join(p.dir, `old/deep/spec${n}.js`),
      "import { it, expect } from 'vitest'\nit('a', () => {\n  expect(1).toBe(1)\n})\n",
    )
  // Files with no test tool.
  for (let n = 0; n < 11; n++)
    writeFileSync(join(p.dir, `plain/file${String(n).padStart(2, '0')}.test.js`), 'export const x = 1\n')
  const lines = p.ubq('convert', '--dry', 'old', 'plain').out.split('\n')
  assert.match(lines[0]!, /^not converted old\/bad\.test\.js: /)
  assert.deepEqual(lines.slice(-4), [
    'convert: 6 files to change, 0 TODO comments, 1 file not converted (see the lines above), 11 files with no known test tool (plain/file00.test.js, plain/file01.test.js, plain/file02.test.js, plain/file03.test.js, plain/file04.test.js, plain/file05.test.js, plain/file06.test.js, plain/file07.test.js, plain/file08.test.js, plain/file09.test.js, and 1 more)',
    'note: 6 of these files have tests, and do not have a name that ubq runs (*.test.ts): old/deep/spec1.js, old/deep/spec2.js, old/deep/spec3.js, old/deep/spec4.js, old/deep/spec5.js, .... Rename them, or add to package.json: "ubq": { "include": ["old/**/*.js"] }. Use "exclude" for files in that folder that are not test files.',
    'next: read `ubq guide convert`, do each TODO(ubq), then run: ubq',
    '',
  ])
})

test('a Workers project with no vitest config, and one whose package.json is not JSON', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const old =
    "import { env } from 'cloudflare:test'\nimport { expect, it } from 'vitest'\nit('a', () => {\n  expect(env).toBeTruthy()\n})\n"
  writeFileSync(join(p.dir, 'w.test.ts'), old)
  // A file with no test in it is not in the count.
  writeFileSync(
    join(p.dir, 'w.types.ts'),
    "import { env } from 'cloudflare:test'\nimport { expect } from 'vitest'\nexport const check = () => expect(env).toBeTruthy()\n",
  )
  assert.match(
    p.ubq('convert', '--dry', 'w.test.ts', 'w.types.ts').out,
    /\nnote: 1 of these files is tests of a Cloudflare Worker \(w\.test\.ts\)\. Such a file must run/,
  )
  // The note names five files at most.
  mkdirSync(join(p.dir, 'many'))
  for (const n of [1, 2, 3, 4, 5, 6]) writeFileSync(join(p.dir, `many/w${n}.test.ts`), old)
  assert.match(
    p.ubq('convert', '--dry', 'many').out,
    /\nnote: 6 of these files are tests of a Cloudflare Worker \(many\/w1\.test\.ts, .*many\/w5\.test\.ts, \.\.\.\)\. Such a file must run in the Workers runtime\. Add to package\.json: "ubq": \{ "workers": /,
  )
  // A vitest config whose setup file is not there, and a package.json that the command cannot write.
  writeFileSync(
    join(p.dir, 'vitest.config.ts'),
    "export default { plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })], test: { include: ['*.test.ts'], setupFiles: ['./gone.ts'] } }\n",
  )
  writeFileSync(join(p.dir, 'package.json'), '{ "type": "module", // a comment\n}')
  const key = '"workers": [{"config":"wrangler.jsonc","include":["*.test.ts"]}]'
  assert(p.ubq('convert', 'w.test.ts').out.includes(`\nadd to "ubq" in package.json, from vitest.config.ts: ${key}\n`))
})

test('tap: the scripts test and snap of package.json become ubq and ubq --update', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'test'))
  writeFileSync(join(p.dir, 'test/a.test.ts'), "import t from 'tap'\nt.equal(1, 1)\n")
  const pkg = (scripts: Record<string, string>) =>
    writeFileSync(join(p.dir, 'package.json'), JSON.stringify({ type: 'module', scripts }, null, 2) + '\n')
  const scripts = () =>
    (JSON.parse(readFileSync(join(p.dir, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts
  const line = 'changed the scripts of package.json: "test": "ubq", "snap": "ubq --update"'

  // --dry changes no file.
  pkg({ lint: 'eslint', test: 'tap', snap: 'tap' })
  assert(
    p
      .ubq('convert', '--dry', 'test')
      .out.includes(`\nto change the scripts of package.json: "test": "ubq", "snap": "ubq --update"\n`),
  )
  assert.deepEqual(scripts(), { lint: 'eslint', test: 'tap', snap: 'tap' })
  assert(p.ubq('convert', 'test').out.includes(`\n${line}\n`))
  assert.deepEqual(Object.entries(scripts()), [
    ['lint', 'eslint'],
    ['test', 'ubq'],
    ['snap', 'ubq --update'],
  ])
  // The name snapshot, and both names.
  writeFileSync(join(p.dir, 'test/a.test.ts'), "import t from 'tap'\nt.equal(1, 1)\n")
  pkg({ test: 'tap', snapshot: 'tap', snap: 'tap' })
  assert(
    p
      .ubq('convert', 'test')
      .out.includes(
        '\nchanged the scripts of package.json: "test": "ubq", "snap": "ubq --update", "snapshot": "ubq --update"\n',
      ),
  )
  assert.deepEqual(scripts(), { test: 'ubq', snapshot: 'ubq --update', snap: 'ubq --update' })
  // Scripts with other commands do not change.
  writeFileSync(join(p.dir, 'test/a.test.ts'), "import t from 'tap'\nt.equal(1, 1)\n")
  pkg({ test: 'tap --coverage-report=text', snap: 'tap' })
  assert(!p.ubq('convert', 'test').out.includes('package.json'))
  assert.deepEqual(scripts(), { test: 'tap --coverage-report=text', snap: 'tap' })
  // A package.json on one line gets an indent of 2.
  writeFileSync(join(p.dir, 'test/a.test.ts'), "import t from 'tap'\nt.equal(1, 1)\n")
  writeFileSync(join(p.dir, 'package.json'), JSON.stringify({ scripts: { test: 'tap', snap: 'tap' } }))
  assert(p.ubq('convert', 'test').out.includes(`\n${line}\n`))
  assert.equal(
    readFileSync(join(p.dir, 'package.json'), 'utf8'),
    '{\n  "scripts": {\n    "test": "ubq",\n    "snap": "ubq --update"\n  }\n}\n',
  )
  // A package.json that is not JSON.
  writeFileSync(join(p.dir, 'test/a.test.ts'), "import t from 'tap'\nt.equal(1, 1)\n")
  writeFileSync(join(p.dir, 'package.json'), '{ not json')
  assert.equal(p.ubq('convert', 'test').code, 0)
})

test('tap: resolveMatch awaits the promise, not the assertion', () => {
  const r = convert(
    "import t from 'tap'\nt.test('x', async t => {\n  await t.resolveMatch(p, { a: 1 })\n  t.resolveMatch(q, /b/)\n})\nt.test('y', t => t.resolveMatch(r, 'c'))\n",
  )
  assert.deepEqual(r?.code, [
    "import { assert, test } from 'ubqtest'",
    "test('x', async () => {",
    '  assert.match(await p, { a: 1 })',
    '  assert.match(await q, /b/)',
    '})',
    "test('y', async () => assert.match(await r, 'c'))",
  ])
})

test('tap: the before script is not a test file, and it gets a TODO', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'test'))
  const setup = "import t from 'tap'\nt.test('fixtures', { bail: true }, t => t.end())\n"
  writeFileSync(join(p.dir, 'test/00-setup.ts'), setup)
  writeFileSync(join(p.dir, 'test/a.test.ts'), "import t from 'tap'\nt.equal(1, 1)\n")
  writeFileSync(join(p.dir, '.taprc'), "jobs: 1\nbefore: './test/00-setup.ts'\n")
  const out = p.ubq('convert', 'test').out
  assert(
    out.startsWith(
      'converted test/00-setup.ts (tap): 0 changes, 1 TODO\n  test/00-setup.ts:1  [1] This file was the before script of tap, which ran it one time before all test files.\n',
    ),
  )
  const head = readFileSync(join(p.dir, 'test/00-setup.ts'), 'utf8')
  assert(head.startsWith('// TODO(ubq): This file was the before script of tap,'))
  assert(head.endsWith(`\n${setup}`))
  // A second run adds no second TODO.
  p.ubq('convert', 'test/00-setup.ts')
  assert.equal(readFileSync(join(p.dir, 'test/00-setup.ts'), 'utf8'), head)
  // The key of package.json.
  rmSync(join(p.dir, '.taprc'))
  writeFileSync(join(p.dir, 'test/00-setup.ts'), setup)
  writeFileSync(join(p.dir, 'package.json'), JSON.stringify({ type: 'module', tap: { before: 'test/00-setup.ts' } }))
  p.ubq('convert', 'test/00-setup.ts')
  assert.equal(readFileSync(join(p.dir, 'test/00-setup.ts'), 'utf8'), head)
})

test('a helper that gives a restore function: the hook, the variable, and the assignments go', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'old'))
  const write = (file: string, lines: string[]): void =>
    writeFileSync(join(p.dir, 'old', file), lines.join('\n') + '\n')
  const read = (file: string): string[] =>
    readFileSync(join(p.dir, 'old', file), 'utf8')
      .split('\n')
      .slice(0, -1)
  write('helper.ts', [
    "import { vi } from 'vitest'",
    'export const mockFetch = (fn: any) => {',
    '  const calls: unknown[] = []',
    "  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(fn)",
    '  return {',
    '    calls,',
    '    restore: () => spy.mockRestore(),',
    '    size: () => calls.length,',
    '    reset: () => {},',
    '  }',
    '}',
    'export type Calls = unknown[]',
    'export function mockLog() {',
    "  const spy = vi.spyOn(console, 'log')",
    '  return { restore: () => { spy.mockRestore() }, spy }',
    '}',
    "export const mockWarn = () => ({ restore: () => vi.spyOn(console, 'warn').mockRestore(), n: 1 })",
    "export const mockError = () => ({ n: 2, restore: () => vi.spyOn(console, 'error').mockRestore() })",
  ])
  // A file that exports a helper again: code outside the run can use it.
  write('helper2.ts', [
    "import { vi } from 'vitest'",
    "export const mockTime = () => ({ restore: () => vi.spyOn(Date, 'now').mockRestore() })",
  ])
  write('index.ts', ["export * from './helper2.ts'"])
  // A test file that only assigns the functions: all of it goes.
  write('a.test.ts', [
    "import { afterEach, expect, it } from 'vitest'",
    "import { mockError, mockFetch, mockLog, mockWarn } from './helper.js'",
    "import { mockTime } from './helper2.ts'",
    'let restore = () => {}',
    'afterEach(() => restore())',
    "it('a', async () => {",
    "  const m = mockFetch(() => new Response('ok'))",
    '  restore = m.restore',
    '  expect(m.calls).toEqual([])',
    '})',
    "it('b', async () => {",
    '  const l = await mockLog()',
    '  restore = l.restore',
    '  const w = mockWarn()',
    '  restore = w.restore',
    '  const e = mockError()',
    '  restore = e.restore',
    '  const t = mockTime()',
    '  restore = t.restore',
    '})',
  ])
  // A call in a test: the function of mockLog stays.
  write('b.test.ts', [
    "import { afterEach, it } from 'vitest'",
    "import { mockLog } from './helper.ts'",
    'let undo: (() => void) | undefined',
    'afterEach(() => undo?.())',
    "it('c', () => {",
    '  const l = mockLog()',
    '  undo = l.restore',
    '  l.restore()',
    '  mockLog()',
    '  const f = mockLog',
    '  use(l)',
    '})',
  ])
  // A name that is also an other value: the hook stays.
  write('d.test.ts', [
    "import { afterEach, it } from 'vitest'",
    "import { mockLog } from './helper.ts'",
    'let restore = () => {}',
    'afterEach(() => restore())',
    "it('e', () => {",
    '  const l = mockLog()',
    '  restore = l.restore',
    '})',
    "it('f', () => {",
    '  const l = 2',
    '})',
  ])
  // A function that does other work: the hook stays, with a TODO.
  write('c.test.ts', [
    "import { afterEach, it } from 'vitest'",
    'let restore = () => {}',
    'afterEach(() => restore())',
    'afterEach(cleanupAll)',
    'afterEach(() => { x = 1 })',
    'afterEach(() => spy.mockRestore())',
    "it('d', () => {",
    '  restore = () => server.close()',
    '  restore = a.b.restore',
    '})',
  ])
  p.ubq('convert', 'old')
  assert.deepEqual(read('helper.ts'), [
    "import { spyOn } from 'ubqtest'",
    'export const mockFetch = (fn: any) => {',
    '  const calls: unknown[] = []',
    "  const spy = spyOn(globalThis, 'fetch', fn)",
    '  return {',
    '    calls,',
    '    size: () => calls.length,',
    '    reset: () => {},',
    '  }',
    '}',
    'export type Calls = unknown[]',
    'export function mockLog() {',
    "  const spy = spyOn(console, 'log')",
    '  return { restore: () => { spy.restore() }, spy }',
    '}',
    'export const mockWarn = () => ({ n: 1 })',
    'export const mockError = () => ({ n: 2 })',
  ])
  assert.deepEqual(read('helper2.ts').slice(1, 2), [
    '// TODO(ubq): A spyOn spy goes back when its test ends. Remove this call,',
  ])
  assert.deepEqual(read('a.test.ts'), [
    "import { assert, test } from 'ubqtest'",
    "import { mockError, mockFetch, mockLog, mockWarn } from './helper.js'",
    "import { mockTime } from './helper2.ts'",
    "test('a', async () => {",
    "  const m = mockFetch(() => new Response('ok'))",
    '  assert.deepEqual(m.calls, [])',
    '})',
    "test('b', async () => {",
    '  const l = await mockLog()',
    '  const w = mockWarn()',
    '  const e = mockError()',
    '  const t = mockTime()',
    '})',
  ])
  assert.deepEqual(read('b.test.ts'), [
    "import { test } from 'ubqtest'",
    "import { mockLog } from './helper.ts'",
    "test('c', () => {",
    '  const l = mockLog()',
    '  l.restore()',
    '  mockLog()',
    '  const f = mockLog',
    '  use(l)',
    '})',
  ])
  assert.deepEqual(read('d.test.ts').slice(2, 4), [
    'let restore = () => {}',
    '// TODO(ubq): If this only puts spies back, delete it, each assignment to',
  ])
  assert.deepEqual(read('c.test.ts').slice(0, 3), [
    "import { afterEach, test } from 'ubqtest'",
    'let restore = () => {}',
    '// TODO(ubq): If this only puts spies back, delete it, each assignment to',
  ])
})

test('vitest: convert writes the define values of the vite config, and the tests then run', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'vite.config.ts'),
    "export default { define: { __DEBUG_BUILD__: 'true', WINDOW: 'window' } }\n",
  )
  writeFileSync(
    join(p.dir, 'src/debug.ts'),
    'declare const __DEBUG_BUILD__: boolean\nexport const debug = __DEBUG_BUILD__\n',
  )
  writeFileSync(
    join(p.dir, 'old.ts'),
    "import { expect, it } from 'vitest'\nimport { debug } from './src/debug.ts'\nit('a', () => {\n  expect(debug).toBe(true)\n})\n",
  )
  const lines = (r: { out: string }) => r.out.split('\n').filter(l => /define/.test(l))
  const note =
    'note: the value of WINDOW in the define of vite.config.ts is not a plain value. Add it to "define" by hand.'
  assert.deepEqual(lines(p.ubq('convert', '--dry', 'old.ts')), [
    'add to "ubq" in package.json: "define": {"__DEBUG_BUILD__":true}',
    note,
  ])
  assert.deepEqual(lines(p.ubq('convert', 'old.ts')), [
    'wrote "ubq.define" to package.json: "define": {"__DEBUG_BUILD__":true}',
    note,
  ])
  assert.deepEqual(JSON.parse(readFileSync(join(p.dir, 'package.json'), 'utf8')).ubq, {
    define: { __DEBUG_BUILD__: true },
  })
  assert.equal(p.ubq('old.ts').last, 'pass: 1 test')
  // The key is there: only the note.
  assert.deepEqual(lines(p.ubq('convert', 'old.ts')), [note])
  // A package.json that is not JSON: the command prints the key.
  writeFileSync(join(p.dir, 'package.json'), '{')
  assert.deepEqual(lines(p.ubq('convert', 'old.ts')), [
    'add to "ubq" in package.json: "define": {"__DEBUG_BUILD__":true}',
    note,
  ])
})

test('vitest: a table of each becomes a for loop, if each name is certain', () => {
  const r = convert(`import { describe, expect, it } from 'vitest'
it.each([[1, 2, 3], [2, 3, 5]])('%i + %i is %d', (a, b, sum) => {
  expect(a + b).toBe(sum)
})
it.each([{ a: 'x', n: 1 }, { a: 'y', n: 2 }])('$a is $n, %%', ({ a, n }) => {
  expect(a).toBeTruthy()
})
it.each([{ a: 'x' }, { a: 'x' }])('row $a', row => {
  expect(row.a).toBe('x')
})
it.each([1, 2])('no value', async n => {
  expect(n).toBeTruthy()
})
it.each(['a\`b', null, undefined, -1])(\`%s #%# $x \\\${y}\`, value => {
  expect(value).not.toBe(2)
})
it.each([[1, 'a']])('typed %j', (n: number, s?: string) => {
  expect(s).toBe('a')
})
it.each([1])('one %s', (n?: number) => {
  expect(s).toBe('a')
})
it.each([{ n: 1 }, { n: 1 }])('typed', ({ n }: { n: number }) => {
  expect(n).toBe(1)
})
describe.each\`a\n\${1}\`('$a', ({ a }) => {})
describe.each([[1], [2]])('group %s', n => {
  it('in', () => {
    expect(n).toBeTruthy()
  })
})
it.each([[x]])('%s', x => {})
it.each([[1]])('%s %s', a => {})
it.each([[1, {}]])('%s %s', (a, b) => {})
it.each([{ a: 1 }])('%s', row => {})
it.each([{ a: { b: 1 } }])('$a.b', row => {})
it.each([{ a: 1 }])('$a', ({ a: b }) => {})
it.each([[1], 2])('%s', a => {})
it.each([[1]])('%o', a => {})
it.each([[1, 2]])('%s', (a, b: number) => {})
it.each([[1]])('%s', ([a]) => {})
it.each([1, 1])('%s', i => {})
it.each([1])(name, a => {})
it.each([1])('%s', () => {})
it.each\`a\n\${1}\`('$a', ({ a }) => {})
it.each([1])('x', a => {}, 1000)
it.each([1])('%s %s', a => {})
it.each([1])('x', (a = 1) => {})
tag\`x\`
it.each([[o.a], [o['b']]])('a\`b %#', c => {})
it.each([{ 'k': 1 }])('$k', row => {})
`)
  assert(r)
  const each =
    'Use a for loop around test(). Each name must be different: put the value or the index in the name. Use JSON.stringify for an object: %s of an object is [object Object].'
  assert.deepEqual(r.code, [
    "import { assert, describe, test } from 'ubqtest'",
    "import { it } from 'vitest'",
    'for (const [a, b, sum] of [[1, 2, 3], [2, 3, 5]] as const) test(`${a} + ${b} is ${sum}`, () => {',
    '  assert.equal(a + b, sum)',
    '})',
    "for (const { a, n } of [{ a: 'x', n: 1 }, { a: 'y', n: 2 }]) test(`${a} is ${n}, %`, () => {",
    '  assert(a)',
    '})',
    "for (const [i, row] of [{ a: 'x' }, { a: 'x' }].entries()) test(`row ${row.a} (${i})`, () => {",
    "  assert.equal(row.a, 'x')",
    '})',
    'for (const [i, n] of [1, 2].entries()) test(`no value (${i})`, async () => {',
    '  assert(n)',
    '})',
    "for (const [i, value] of ['a`b', null, undefined, -1].entries()) test(`${value} #${i} \\$x \\${y}`, () => {",
    '  assert.notEqual(value, 2)',
    '})',
    "for (const [n, s] of [[1, 'a']] as [number, string?][]) test(`typed ${JSON.stringify(n)}`, () => {",
    "  assert.equal(s, 'a')",
    '})',
    'for (const n of [1] as (number | undefined)[]) test(`one ${n}`, () => {',
    "  assert.equal(s, 'a')",
    '})',
    'for (const [i, { n }] of ([{ n: 1 }, { n: 1 }] as { n: number }[]).entries()) test(`typed (${i})`, () => {',
    '  assert.equal(n, 1)',
    '})',
    'for (const { a } of [',
    '  { a: 1 },',
    ']) describe(`${a}`, () => {})',
    'for (const [n] of [[1], [2]] as const) describe(`group ${n}`, () => {',
    "  test('in', () => {",
    '    assert(n)',
    '  })',
    '})',
    // The table reads a name of the loop: it goes above the loop.
    'const cases = [[x]]',
    'for (const [i, [x]] of cases.entries()) test(`${i}`, () => {})',
    // A value with no name in the test: the index is in its place.
    'for (const [i, [a]] of ([[1]] as const).entries()) test(`${a} ${i}`, () => {})',
    // A value that is not a literal: the index is in its place.
    'for (const [i, [a, b]] of ([[1, {}]] satisfies [unknown, unknown][]).entries()) test(`${a} ${i}`, () => {})',
    'for (const [i, row] of [{ a: 1 }].entries()) test(`${i}`, () => {})',
    'for (const [i, row] of [{ a: { b: 1 } }].entries()) test(`${i}`, () => {})',
    'for (const { a: b } of [{ a: 1 }]) test(`${b}`, () => {})',
    // A row that is not an array: the row is the argument.
    'for (const [i, a] of [[1], 2].entries()) test(`${i}`, () => {})',
    'for (const [a] of [[1]] as const) test(`${JSON.stringify(a)}`, () => {})',
    'for (const [a, b] of [[1, 2]] as [unknown, number][]) test(`${a}`, () => {})',
    'for (const [i, [[a]]] of ([[1]] as const).entries()) test(`${i}`, () => {})',
    // The test reads the name i: the index has an other name.
    'for (const [index, i] of [1, 1].entries()) test(`${i} (${index})`, () => {})',
    ...todo(`${each} Here: the command cannot read the name of the test.`),
    'it.each([1])(name, a => {})',
    ...todo(each),
    "it.each([1])('%s', () => {})",
    'for (const { a } of [',
    '  { a: 1 },',
    ']) test(`${a}`, () => {})',
    'for (const a of [1]) test(`x`, { timeout: 1000 }, () => {})',
    'for (const [i, a] of [1].entries()) test(`${a} ${i}`, () => {})',
    ...todo(each),
    "it.each([1])('x', (a = 1) => {})",
    'tag`x`',
    "for (const [i, [c]] of [[o.a], [o['b']]].entries()) test(`a\\`b ${i}`, () => {})",
    "for (const row of [{ 'k': 1 }]) test(`${row.k}`, () => {})",
  ])
})

test('vitest: the loops from each run, with a different name for each row', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'old.ts'),
    `import { describe, expect, it } from 'vitest'
it.each([[1, 2, 3], [2, 3, 5]])('%i + %i is %d', (a, b, sum) => {
  expect(a + b).toBe(sum)
})
it.each([{ a: 'x' }, { a: 'x' }])('row $a', ({ a }) => {
  expect(a).toBe('x')
})
it.each([1, 2])('%# no value', n => {
  expect(n).toBeTruthy()
})
describe.each([['a'], ['b']])('group %s', s => {
  it('in', () => {
    expect(s.length).toBe(1)
  })
})
it.for([[1, 2]])('%s for %s', ([a, b], { signal }) => {
  expect(signal.aborted).toBe(false)
  expect(a + 1).toBe(b)
})
it.each\`
  a    | b
  \${1} | \${2}
  \${2} | \${3}
\`('tagged $a', ({ a, b }) => {
  expect(a + 1).toBe(b)
})
it.each([['x', 'y']])('rest %s', (...all) => {
  expect(all.length).toBe(2)
})
it.each([['p', 1], ['q', 2]])('typed %s', (name, n: number, more = 1) => {
  expect(name.length).toBe(more)
  expect(n).toBeTruthy()
})
const first = 'r'
it.each([[first]])('own %s', first => {
  expect(first).toBe('r')
}, 5000)
`,
  )
  assert.equal(p.ubq('convert', 'old.ts').out.split('\n')[0], 'converted old.ts (vitest): 22 changes, 0 TODO')
  assert.equal(p.ubq('old.ts').last, 'pass: 15 tests')
  assert.deepEqual(
    p
      .ubq('sql', 'select id from test order by line, id')
      .out.trim()
      .split('\n')
      .map(line => JSON.parse(line).id),
    [
      'old.ts > 1 + 2 is 3',
      'old.ts > 2 + 3 is 5',
      'old.ts > row x (0)',
      'old.ts > row x (1)',
      'old.ts > 0 no value',
      'old.ts > 1 no value',
      'old.ts > group a > in',
      'old.ts > group b > in',
      'old.ts > 1 for 2',
      'old.ts > tagged 1',
      'old.ts > tagged 2',
      'old.ts > rest 0',
      'old.ts > typed p',
      'old.ts > typed q',
      'old.ts > own 0',
    ],
  )
})

test('a name with the mark of a test ID in it has no TODO', () => {
  assert.deepEqual(
    convert("import { describe, it } from 'vitest'\nit('a > b', () => {})\ndescribe(`c > ${d}`, () => {})\n")?.todos
      .length,
    0,
  )
})

test('the new import has the semicolon and the quotes of the import that it replaces', () => {
  assert.deepEqual(
    convert(
      'import { it, expect } from "vitest";\nimport { f } from "./f.ts";\nit("a", () => {\n  expect(f()).toBe(1);\n});\n',
    )?.code,
    [
      'import { assert, test } from "ubqtest";',
      'import { f } from "./f.ts";',
      'test("a", () => {',
      '  assert.equal(f(), 1);',
      '});',
    ],
  )
  // jest has no import. The first import of the file is the model.
  assert.equal(
    convert('import { f } from "./f.ts";\nit("a", () => {\n  expect(f()).toBe(1);\n});\n')?.code[0],
    'import { assert, test } from "ubqtest";',
  )
})

test('ava: tests, modifiers, hooks, assertions, throws, and the context', () => {
  const r = convert(
    `import anyTest, { type TestFn } from 'ava'
import { parse } from '../src/parse.ts'

const test = anyTest as TestFn<{ db: Db }>

test.beforeEach(t => {
  t.context.db = open()
})
test.after.always(() => close())

test('basic', t => {
  t.is(parse('a'), 1, 'one')
  t.not(parse('a'), 2)
  t.deepEqual(parse('b'), { a: 1 })
  t.notDeepEqual(parse('b'), { a: 2 })
  t.like(parse('b'), { a: 1 })
  t.true(parse('c') === 3)
  t.false(isBad())
  t.truthy(parse('c'))
  t.falsy(parse('d') || x)
  t.regex(text, /a/)
  t.notRegex(a + b, /a/)
  t.throws(() => parse('?'))
  t.throws(() => parse('?'), { instanceOf: TypeError })
  t.throws(() => parse('?'), { message: /bad/, code: 'E' }, 'the message')
  const error = t.throws(() => parse('?'), { instanceOf: TypeError, message: 'x' })
  t.notThrows(() => parse('a'))
  t.notThrows(() => { parse('a') })
  t.snapshot(parse('z'))
  t.log('hello')
  t.pass()
  t.teardown(() => close())
  t.timeout(100)
  t.plan(3)
})

test.serial('async', async t => {
  await t.throwsAsync(load('x'), { instanceOf: Error })
  await t.throwsAsync(() => load('x'))
  await t.notThrowsAsync(load('y'))
  await t.notThrowsAsync(async () => load('y'))
  t.is(t.context.db.count, 1)
})

test.serial.only('only', t => {
  t.plan(1)
  t.assert(true)
})
test.skip('skipped', t => {
  t.fail('no')
})
test.todo('later')
test.failing('fails', t => { t.fail() })
test('macro', macro, 1, 2)
test('more', t => {
  t.throws(() => parse('?'), undefined, 'a message')
  t.throws(() => parse('?'), expectation)
  const value = t.notThrows(() => parse('a'))
  t.notThrowsAsync(load('z'))
  t.notThrows(check)
  t.throws(() => parse('?'), { ...shape })
  t.is(t.title, 'more')
})
`,
    'a.ts',
  )
  assert.deepEqual(
    [r?.framework, r?.todos.length, r?.code.join('\n')],
    [
      'ava',
      15,
      `import { afterAll, assert, beforeEach, cleanup, isDeepEqual, test } from 'ubqtest'
import { parse } from '../src/parse.ts'


// TODO(ubq): The function of a beforeEach or an afterEach hook of ubq gets
// the argument of the test function, { signal, skip }, and the function of
// a beforeAll or an afterAll hook gets none. ubq has no done callback, no
// context, and no test object: return a promise, and share a value through
// a variable of the file or of the group.
beforeEach(t => {
  // TODO(ubq): ubq has no t.context. Keep the values in a variable of the
  // file, and assign it in a beforeEach hook: let db: Db; beforeEach(() =>
  // { db = open() }).
  t.context.db = open()
})
afterAll(() => close())

test('basic', () => {
  assert.equal(parse('a'), 1, 'one')
  assert.notEqual(parse('a'), 2)
  assert.deepEqual(parse('b'), { a: 1 })
  assert(!isDeepEqual(parse('b'), { a: 2 }))
  assert.match(parse('b'), { a: 1 })
  assert.equal(parse('c') === 3, true)
  assert.equal(isBad(), false)
  assert(parse('c'))
  assert(!(parse('d') || x))
  assert.match(text, /a/)
  assert.equal((a + b).match(/a/), null)
  assert.throws(() => parse('?'), Error)
  assert.throws(() => parse('?'), TypeError)
  assert.throws(() => parse('?'), { message: /bad/, code: 'E' }) // the message
  // TODO(ubq): The second argument is an Error class, a RegExp for the
  // message, or a partial object: assert.throws(fn, { message: 'text',
  // code: 'E' }). assert.throws and assert.rejects return the error:
  // assert(error instanceof X).
  const error = t.throws(() => parse('?'), { instanceOf: TypeError, message: 'x' })
  parse('a')
  // TODO(ubq): ubq has no assertion for code that does not throw. Call the
  // function, with await for a promise: a test fails if its code throws.
  t.notThrows(() => { parse('a') })
  assert.snapshot(parse('z'))
  console.log('hello')
  assert(true)
  cleanup(() => close())
  // TODO(ubq): Use the option of test(): test(name, { timeout: ms }, fn).
  t.timeout(100)
})

test('async', async () => {
  await assert.rejects(load('x'), Error)
  await assert.rejects(() => load('x'), Error)
  await load('y')
  await load('y')
  // TODO(ubq): ubq has no t.context. Keep the values in a variable of the
  // file, and assign it in a beforeEach hook: let db: Db; beforeEach(() =>
  // { db = open() }).
  assert.equal(t.context.db.count, 1)
})

// TODO(ubq): ubq has no .only. Run one test with: ubq <file>:<line>.
test('only', () => {
  assert(true)
})
// TODO(ubq): Give the reason: { skip: 'the reason' }.
test('skipped', { skip: 'TODO(ubq): the reason' }, () => {
  assert.fail('no')
})
test('later', { skip: 'todo' }, () => {})
// TODO(ubq): Give the reason: { fails: 'the reason' }.
test('fails', { fails: 'TODO(ubq): the reason' }, () => { assert.fail('fail') })
// TODO(ubq): ubq has no macros. Give test() a function that calls the
// macro function, with assert of ubqtest in it.
test('macro', macro, 1, 2)
test('more', async () => {
  assert.throws(() => parse('?'), Error) // a message
  // TODO(ubq): The second argument is an Error class, a RegExp for the
  // message, or a partial object: assert.throws(fn, { message: 'text',
  // code: 'E' }). assert.throws and assert.rejects return the error:
  // assert(error instanceof X).
  t.throws(() => parse('?'), expectation)
  // TODO(ubq): ubq has no assertion for code that does not throw. Call the
  // function, with await for a promise: a test fails if its code throws.
  const value = t.notThrows(() => parse('a'))
  await load('z')
  // TODO(ubq): ubq has no assertion for code that does not throw. Call the
  // function, with await for a promise: a test fails if its code throws.
  t.notThrows(check)
  // TODO(ubq): The second argument is an Error class, a RegExp for the
  // message, or a partial object: assert.throws(fn, { message: 'text',
  // code: 'E' }). assert.throws and assert.rejects return the error:
  // assert(error instanceof X).
  t.throws(() => parse('?'), { ...shape })
  // TODO(ubq): This statement uses t of ava, and the command has no rule
  // for this form. Write it with the functions of ubqtest: ubq guide
  // convert has the forms.
  assert.equal(t.title, 'more')
})`,
    ],
  )
})

test('tape: assertions, subtests, and a test that ends in a callback', () => {
  const r = convert(
    `const test = require('tape')
const fs = require('fs')

test('sync', t => {
  t.plan(2)
  t.equal(1, 1, 'same')
  t.notDeepEqual({ a: 1 }, { a: 2 })
  t.doesNotThrow(() => f())
  t.doesNotMatch('abc', /x/)
  t.match('abc', /a/)
  t.notok(false)
  t.iferror(null)
  t.throws(() => f(), /bad/, 'throws bad')
  t.comment('hi')
  t.end()
})

test('callback', function (t) {
  fs.readFile('x', (err, data) => {
    t.error(err)
    t.equal(String(data), 'x')
    t.end()
  })
})

test('planned', t => {
  t.plan(1)
  setTimeout(() => t.ok(true), 10)
})

test('nested', t => {
  t.test('inner', st => {
    st.ok(1)
    st.end()
  })
  t.end()
})

test.skip('skipped', t => { t.fail() })
test.onFinish(() => done())
test('opts', { timeout: 500 }, t => {
  t.timeoutAfter(100)
  t.pass('ok')
  t.end()
})
test('promise', t => {
  load().then(() => t.end())
  t.throws(() => f(), 'a message')
})
t.end()
test('loop', t => {
  t.plan(2)
  ;[1, 2].forEach(n => t.ok(n))
})
test('both', function (t) {
  t.plan(1)
  if (skip) return t.end()
  run(function (t) { t.end() })
  run(() => { t.ok(1); t.end() })
})
test('async', async t => {
  await load()
  run(() => t.end())
})
`,
    'a.js',
  )
  assert.deepEqual(
    [r?.framework, r?.todos.length, r?.code.join('\n')],
    [
      'tape',
      6,
      `const { assert, describe, isDeepEqual, test } = require('ubqtest')
const fs = require('fs')

test('sync', () => {
  assert.equal(1, 1, 'same')
  assert(!isDeepEqual({ a: 1 }, { a: 2 }))
  f()
  assert.equal('abc'.match(/x/), null)
  assert.match('abc', /a/)
  assert(!false)
  assert(!null)
  assert.throws(() => f(), /bad/, 'throws bad')
  console.log('hi')
})

test('callback', () => new Promise(end => {
  fs.readFile('x', (err, data) => {
    assert(!err)
    assert.equal(String(data), 'x')
    end()
  })
}))

test('planned', () => {
  // TODO(ubq): ubq has no t.plan. A test ends when its function ends. If
  // an assertion of this test runs in a callback, make the test function
  // return a promise, and resolve it after the last assertion: test(name,
  // () => new Promise(end => { ... end() })). If not, delete this line.
  t.plan(1)
  setTimeout(() => assert(true), 10)
})

describe('nested', () => {
  test('inner', () => {
    assert(1)
  })
})

// TODO(ubq): Give the reason: { skip: 'the reason' }.
test('skipped', { skip: 'TODO(ubq): the reason' }, () => { assert.fail('fail') })
// TODO(ubq): ubq has no test.onFinish.
test.onFinish(() => done())
test('opts', { timeout: 500 }, () => {
  // TODO(ubq): Use the option of test(): test(name, { timeout: ms }, fn).
  t.timeoutAfter(100)
  assert(true, 'ok')
})
test('promise', () => new Promise(end => {
  load().then(() => end())
  assert.throws(() => f(), Error, 'a message')
}))
test('loop', () => {
  [1, 2].forEach(n => assert(n))
})
test('both', () => new Promise(end => {
  if (skip) return end()
  // TODO(ubq): ubq has no t.end. A test ends when its function ends. This
  // call is in a callback: make the test function return a promise that
  // the callback resolves.
  run(function (t) { t.end() })
  run(() => { assert(1); end() })
}))
test('async', async () => {
  await load()
  // TODO(ubq): ubq has no t.end. A test ends when its function ends. This
  // call is in a callback: make the test function return a promise that
  // the callback resolves.
  run(() => t.end())
})`,
    ],
  )
})

test('tape: the promise of a test that ends in a callback has a type in TypeScript, and a name that the file does not use', () => {
  const r = convert(
    `import test from 'tape'
const [end, done, ended] = names
test('typed', t => {
  later(() => t.end())
})
`,
    'a.ts',
  )
  assert.deepEqual(
    [r?.framework, r?.todos.length, r?.code.join('\n')],
    [
      'tape',
      0,
      `import { test } from 'ubqtest'
const [end, done, ended] = names
test('typed', () => new Promise<void>(endTest => {
  later(() => endTest())
}))`,
    ],
  )
})

test('Playwright Test: the page of a test, groups, checks that wait, and what has no certain form', () => {
  const r = convert(
    `import { test, expect, type Page, devices } from '@playwright/test';

test.use({ locale: 'fr-FR' });

test.describe('the counter', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/count.html');
  });

  test('counts', async ({ page }) => {
    await page.goto('/count.html');
    await page.getByRole('button', { name: 'Add' }).click();
    await expect(page.locator('#total')).toHaveText('1');
    await expect(page.locator('#total')).toHaveText(/^\\d$/);
    await expect(page.locator('li')).toHaveText(['a', 'b']);
    await expect(page.locator('#note')).toContainText('one (1)');
    await expect(page).toHaveTitle(/Count/);
    await expect(page).toHaveURL('https://example.com/count.html');
    await expect(page).toHaveURL('/count.html');
    await expect(page.getByRole('button')).toBeVisible();
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await expect(page.locator('input')).toBeDisabled();
    await expect(page.locator('li')).toHaveCount(3);
    await expect(page.locator('input')).toHaveValue('x');
    await expect(page.locator('a')).toHaveAttribute('href', /count/);
    await expect(page.locator('a')).toHaveClass(/active/);
    await expect(page.locator('#total')).toHaveText('2', { timeout: 10_000 });
    await expect(page.locator('li')).not.toHaveCount(3);
    expect(await page.title()).toBe('Count');
    expect.soft(await page.title()).toContain('Count');
    await expect.poll(() => page.locator('li').count()).toBe(3);
    await expect.poll(async () => rows(page)).toEqual({ a: 1 });
    expect(a || b).toBeVisible();
    await expect(page.locator('a')).toHaveAttribute('href');
    await expect(page.locator('#note')).toContainText(note);
  });

  test('context and a name', async ({ page: tab, context }) => {
    await context.addCookies([]);
    expect(tab.url()).toBe('about:blank');
  });

  test('request', async ({ request }) => {
    expect((await request.get('/api')).ok()).toBeTruthy();
  });

  test('no fixture', () => {
    expect(1).toBe(1);
  });

  test.skip('later', async ({ page }) => {});
  test.fixme('broken', async ({ page }) => {});

  test('steps', async ({ page }) => {
    test.skip(process.platform === 'win32', 'no links');
    test.setTimeout(60_000);
    await test.step('open', async () => {
      await page.goto('/');
    });
  });
});

test.describe.serial('in order', () => {
  test('one', async ({}) => {
    expect(1).toBe(1);
  });
});

const helper = async (page: Page) => page.title();

test('a function with no block', async ({ page }) => page.goto('/'));
test('a second argument', async ({ page }, info) => {
  expect(info.title).toBe('a second argument');
});
test('no statement', async ({ page }) => {});
test('not async', ({ context }) => {
  expect(context.pages().length).toBe(1);
});
test.describe.parallel('at the same time', () => {
  test('other names', async ({ page, ...rest }) => {
    expect(rest).toBeTruthy();
  });
});
`,
    'a.spec.ts',
  )
  assert.deepEqual(
    [r?.framework, r?.todos.length, r?.code.join('\n')],
    [
      'playwright',
      13,
      `import { assert, describe, isDeepEqual, test } from 'ubqtest';
import { apiRequest, browser } from 'ubqtest/browser';
import type { Page } from 'playwright-core';
import { devices } from 'playwright-core';
import { expect } from '@playwright/test';

// TODO(ubq): ubq has no test.use. browser(options) takes the options of a
// context, such as viewport and locale: const page = await browser({
// locale: 'fr-FR' }). The address of the pages is "browser": { "url": ...
// } in the ubq configuration.
test.use({ locale: 'fr-FR' });

describe('the counter', () => {
  // TODO(ubq): A hook of ubq gets no page. Make a function that opens the
  // page, and call it in each test: const open = async () => { const page
  // = await browser(); await page.goto('/'); return page }. The page
  // closes when its test ends.
  test.beforeEach(async ({ page }) => {
    await page.goto('/count.html');
  });

  test('counts', async () => {
    const page = await browser();
    await page.goto('/count.html');
    await page.getByRole('button', { name: 'Add' }).click();
    await assert.eventually(() => page.locator('#total').textContent(), '1', { timeout: 5000 });
    await assert.eventually(() => page.locator('#total').textContent(), /^\\d$/, { timeout: 5000 });
    await assert.eventually(() => page.locator('li').allTextContents(), ['a', 'b'], { timeout: 5000 });
    await assert.eventually(() => page.locator('#note').textContent(), /one \\(1\\)/, { timeout: 5000 });
    await assert.eventually(() => page.title(), /Count/, { timeout: 5000 });
    await assert.eventually(() => page.url(), 'https://example.com/count.html', { timeout: 5000 });
    // TODO(ubq): ubq has no expect. Read the value from the page, and wait
    // for it: await assert.eventually(() => locator.getAttribute('class'),
    // /active/). The options are { timeout: ms, interval: ms }. A check
    // with a different option, or with not, has no certain form.
    await expect(page).toHaveURL('/count.html');
    await assert.eventually(() => page.getByRole('button').isVisible(), true, { timeout: 5000 });
    await assert.eventually(() => page.getByRole('dialog').isVisible(), false, { timeout: 5000 });
    await assert.eventually(() => page.locator('input').isDisabled(), true, { timeout: 5000 });
    await assert.eventually(() => page.locator('li').count(), 3, { timeout: 5000 });
    await assert.eventually(() => page.locator('input').inputValue(), 'x', { timeout: 5000 });
    await assert.eventually(() => page.locator('a').getAttribute('href'), /count/, { timeout: 5000 });
    // TODO(ubq): ubq has no expect. Read the value from the page, and wait
    // for it: await assert.eventually(() => locator.getAttribute('class'),
    // /active/). The options are { timeout: ms, interval: ms }. A check
    // with a different option, or with not, has no certain form.
    await expect(page.locator('a')).toHaveClass(/active/);
    await assert.eventually(() => page.locator('#total').textContent(), '2', { timeout: 10_000 });
    // TODO(ubq): ubq has no expect. Read the value from the page, and wait
    // for it: await assert.eventually(() => locator.getAttribute('class'),
    // /active/). The options are { timeout: ms, interval: ms }. A check
    // with a different option, or with not, has no certain form.
    await expect(page.locator('li')).not.toHaveCount(3);
    assert.equal(await page.title(), 'Count');
    assert.contains(await page.title(), 'Count');
    await assert.eventually(() => page.locator('li').count(), 3, { timeout: 5000 });
    await assert.eventually(async () => rows(page), value => isDeepEqual(value, { a: 1 }), { timeout: 5000 });
    await assert.eventually(() => (a || b).isVisible(), true, { timeout: 5000 });
    // TODO(ubq): ubq has no expect. Read the value from the page, and wait
    // for it: await assert.eventually(() => locator.getAttribute('class'),
    // /active/). The options are { timeout: ms, interval: ms }. A check
    // with a different option, or with not, has no certain form.
    await expect(page.locator('a')).toHaveAttribute('href');
    // TODO(ubq): ubq has no expect. Read the value from the page, and wait
    // for it: await assert.eventually(() => locator.getAttribute('class'),
    // /active/). The options are { timeout: ms, interval: ms }. A check
    // with a different option, or with not, has no certain form.
    await expect(page.locator('#note')).toContainText(note);
  });

  test('context and a name', async () => {
    const tab = await browser();
    const context = tab.context();
    await context.addCookies([]);
    assert.equal(tab.url(), 'about:blank');
  });

  test('request', async () => {
    const request = await apiRequest();
    assert((await request.get('/api')).ok());
  });

  test('no fixture', () => {
    assert.equal(1, 1);
  });

  // TODO(ubq): Give the reason: { skip: 'the reason' }.
  test('later', { skip: 'TODO(ubq): the reason' }, async () => {
    const page = await browser();
  });
  // TODO(ubq): Give the reason: { skip: 'the reason' }.
  test('broken', { skip: 'TODO(ubq): the reason' }, async () => {
    const page = await browser();
  });

  test('steps', { timeout: 60_000 }, async ({ skip }) => {
    const page = await browser();
    if (process.platform === 'win32') skip('no links');
    // open
    {
      await page.goto('/');
    }
  });
});

describe('in order', () => {
  test('one', async () => {
    assert.equal(1, 1);
  });
});

const helper = async (page: Page) => page.title();

// TODO(ubq): ubq has no fixtures. The page is: const page = await
// browser(), from 'ubqtest/browser'. The context is page.context(), the
// request is page.request, and baseURL is an export of 'ubqtest/browser'.
// For a fixture of the project, call a function in the test.
test('a function with no block', async ({ page }) => page.goto('/'));
// TODO(ubq): ubq has no test object. For a unique ID in place of
// testInfo.testId: crypto.randomUUID(). For testInfo.title, use the text
// of the name. For a file of the test: testdir(). Then remove the
// parameter.
// TODO(ubq): ubq has no fixtures. The page is: const page = await
// browser(), from 'ubqtest/browser'. The context is page.context(), the
// request is page.request, and baseURL is an export of 'ubqtest/browser'.
// For a fixture of the project, call a function in the test.
test('a second argument', async ({ page }, info) => {
  assert.equal(info.title, 'a second argument');
});
test('no statement', async () => {
  const page = await browser();
});
test('not async', async () => {
  const context = (await browser()).context();
  assert.equal(context.pages().length, 1);
});
describe('at the same time', () => {
  // TODO(ubq): ubq has no fixtures. The page is: const page = await
  // browser(), from 'ubqtest/browser'. The context is page.context(), the
  // request is page.request, and baseURL is an export of
  // 'ubqtest/browser'. For a fixture of the project, call a function in
  // the test.
  test('other names', async ({ page, ...rest }) => {
    assert(rest);
  });
});`,
    ],
  )
})

test('Playwright Test in a CommonJS file', () => {
  const r = convert(
    `const { test, expect } = require('@playwright/test')
test('title', async ({ page }) => {
  await expect(page).toHaveTitle('x')
})
`,
    'c.spec.cjs',
  )
  assert.deepEqual(
    [r?.framework, r?.todos.length, r?.code.join('\n')],
    [
      'playwright',
      0,
      `const { assert, test } = require('ubqtest')
const { browser } = require('ubqtest/browser')
test('title', async () => {
  const page = await browser()
  await assert.eventually(() => page.title(), 'x', { timeout: 5000 })
})`,
    ],
  )
})

test('Playwright Test: a file with its own name browser keeps the fixture, with a TODO', () => {
  const r = convert(
    `import { test, expect } from '@playwright/test'
const browser = 1
test('a name of the file', async ({ page }) => {
  await expect(page).toHaveTitle('x')
})
`,
    'd.spec.ts',
  )
  assert.deepEqual(
    [r?.framework, r?.todos.length, r?.code.join('\n')],
    [
      'playwright',
      1,
      `import { assert, test } from 'ubqtest'
const browser = 1
// TODO(ubq): ubq has no fixtures. The page is: const page = await
// browser(), from 'ubqtest/browser'. The context is page.context(), the
// request is page.request, and baseURL is an export of 'ubqtest/browser'.
// For a fixture of the project, call a function in the test.
test('a name of the file', async ({ page }) => {
  await assert.eventually(() => page.title(), 'x', { timeout: 5000 })
})`,
    ],
  )
})

test('the Playwright library with a different test tool: a TODO at the launch of the browser', () => {
  const r = convert(
    `import { test, expect, beforeAll } from 'vitest'
import { chromium, type Browser } from 'playwright'
let browser: Browser
beforeAll(async () => {
  browser = await chromium.launch()
})
test('title', async () => {
  const page = await browser.newPage()
  expect(await page.title()).toBe('')
})
`,
    'b.test.ts',
  )
  assert.deepEqual(
    [r?.framework, r?.todos.length, r?.code.join('\n')],
    [
      'vitest',
      1,
      `import { assert, beforeAll, test } from 'ubqtest'
import { chromium, type Browser } from 'playwright'
let browser: Browser
beforeAll(async () => {
  // TODO(ubq): ubq starts the browser, and closes the page when the test
  // ends: const page = await browser(), from 'ubqtest/browser'. Remove the
  // launch, the new page, and the close.
  browser = await chromium.launch()
})
test('title', async () => {
  const page = await browser.newPage()
  assert.equal(await page.title(), '')
})`,
    ],
  )
})

test('jest: jest-dom checks, a DOM library, types of jest, fail, a constant as the expected error, and a text that the file has two times', () => {
  // Not through fullTodos: a text that the file has two times has
  // its short form the second time.
  const r = convertSource(
    `/** @jest-environment node */
process.env.API_URL = 'http://localhost';
import { screen, render } from '@testing-library/react';
import { Service } from './service';
import { z } from 'zod';

const NOT_FOUND = 'not found';
let svc: jest.Mocked<Service>;
let spied: jest.SpiedFunction<typeof fetch>;

describe('service', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    [1, 'one'],
    [2, 'two'],
  ])('maps %p to %p', (n, word) => {
    expect(map(n)).toBe(word);
  });

  it('rejects', async () => {
    await expect(svc.load()).rejects.toThrow(NOT_FOUND);
    await expect(svc.load()).rejects.toBeInstanceOf(Response);
    expect(list).toContainEqual(expect.stringContaining('warn'));
    if (!svc) fail('no service');
  });

  it('dom', () => {
    render(<div />);
    expect(screen.getByText('Hi')).toBeInTheDocument();
    expect(screen.queryByText('Bye')).not.toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/a');
    expect(screen.getByRole('link')).toHaveAttribute('download');
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
    expect(screen.getByRole('status')).toHaveTextContent(/saved/i);
    expect(screen.getByRole('button')).toBeDisabled();
    expect(screen.getByRole('button')).toBeEnabled();
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByRole('textbox')).toHaveValue('x');
    expect(screen.getByRole('status')).toHaveClass('ok');
    expect(screen.getByRole('status')).toBeVisible();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('a > b', () => {
    expect(1).toBe(1);
  });
});
`,
    'a.spec.tsx',
    parse,
    children,
  )
  assert.deepEqual(
    [r?.framework, r?.todos.length, r?.code.trimEnd()],
    [
      'jest',
      6,
      `import { assert, describe, test } from 'ubqtest';
// TODO(ubq): The imports of an ES module run before this line, also the
// imports below it. If a module reads this value while it loads, load that
// module after this line: const { name } = await import(path). If no
// module reads it while it loads, this line is correct.
process.env.API_URL = 'http://localhost';
import { screen, render } from '@testing-library/react';
import { Service } from './service';
import { z } from 'zod';

const NOT_FOUND = 'not found';
// TODO(ubq): ubq has no types of jest or vitest. A spy has the type Spy<F>
// of 'ubqtest': import { type Spy } from 'ubqtest'. For an object of
// spies, give each key its type: { load: Spy<Service['load']> }. A
// function that returns the object gives the types with no annotation:
// const make = () => ({ load: spy(async () => user) }).
let svc: jest.Mocked<Service>;
// TODO(ubq): ubq has no types of jest or vitest. The full text is at the
// first TODO of this file with this sentence.
let spied: jest.SpiedFunction<typeof fetch>;

describe('service', () => {

  for (const [n, word] of [
    [1, 'one'],
    [2, 'two'],
  ] as const) test(\`maps \${JSON.stringify(n)} to \${JSON.stringify(word)}\`, () => {
    assert.equal(map(n), word);
  });

  test('rejects', async () => {
    await assert.rejects(svc.load(), /not found/);
    await assert.rejects(svc.load(), Response);
    assert.containsMatch(list, /warn/);
    if (!svc) assert.fail('no service');
  });

  test('dom', () => {
    render(<div />);
    assert(screen.getByText('Hi').isConnected);
    assert(!screen.queryByText('Bye')?.isConnected);
    assert.equal(screen.getByRole('link').getAttribute('href'), '/a');
    assert(screen.getByRole('link').hasAttribute('download'));
    assert.contains(screen.getByRole('status').textContent, 'Saved');
    assert.match(screen.getByRole('status').textContent, /saved/i);
    assert(screen.getByRole('button').matches(':disabled'));
    assert(!screen.getByRole('button').matches(':disabled'));
    assert(screen.getByRole('checkbox').matches(':checked'));
    // TODO(ubq): ubq has no toHaveValue. Write an assertion with assert,
    // assert.equal, assert.deepEqual, or assert.match.
    expect(screen.getByRole('textbox')).toHaveValue('x');
    assert(screen.getByRole('status').classList.contains('ok'));
    // TODO(ubq): ubq has no toBeVisible. Write an assertion with assert,
    // assert.equal, assert.deepEqual, or assert.match.
    expect(screen.getByRole('status')).toBeVisible();
    // TODO(ubq): ubq has no toBeEmptyDOMElement. Write an assertion with
    // assert, assert.equal, assert.deepEqual, or assert.match.
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  test('a > b', () => {
    assert.equal(1, 1);
  });
});`,
    ],
  )
})

test('jest: other forms of the jest-dom checks, of fail, and of a table of each', () => {
  const r = convert(
    `const TEXT = \`a\`
for (const el of list) {
  it('checks', async () => {
    await expect(load()).rejects.toThrow(NO_SUCH_NAME)
    expect(el).toHaveTextContent(text)
    expect(el).not.toHaveTextContent(/x/)
    expect(el).not.toHaveTextContent('x')
    expect(el).toHaveClass('a b')
    expect(el).toHaveClass('a', 'b')
    expect(screen.getByRole('status')).not.toBeInTheDocument()
    if (!el) fail()
  })
}
it.each([['a', -1]])('row %p %s', (a, b) => {
  expect(a).toBe(b)
})
`,
    'a.spec.ts',
  )
  const code = r!.code.filter(line => !line.trim().startsWith('//'))
  assert.deepEqual(code.slice(4, 12), [
    // With a TODO: the name is a constant, and the file does not have its text.
    '    await assert.rejects(load(), NO_SUCH_NAME)',
    '    expect(el).toHaveTextContent(text)',
    '    assert(!el.textContent?.match(/x/))',
    "    assert.notContains(el.textContent, 'x')",
    "    expect(el).toHaveClass('a b')",
    "    expect(el).toHaveClass('a', 'b')",
    "    assert(!screen.getByRole('status').isConnected)",
    "    if (!el) assert.fail('fail')",
  ])
  assert.equal(code.at(-3), "for (const [a, b] of [['a', -1]] as const) test(`row ${JSON.stringify(a)} ${b}`, () => {")
  assert.equal(r!.todos.length, 4)
})

test('vitest: toHaveBeenLastCalledWith is a check of the last call, and toHaveBeenCalledWith of any call', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
it('a', () => {
  const s = vi.fn()
  s(1)
  s()
  expect(s).toHaveBeenCalledWith(1)
  expect(s).toHaveBeenLastCalledWith()
})
`)
  assert.deepEqual(r!.code.slice(5, 7), [
    '  assert.wasCalledWith(s, [1])',
    '  assert.deepEqual(s.calls.at(-1)?.args, [])',
  ])
})

test('vitest: wasCalledWith compares a part that can be a function or a RegExp as a value', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
it('a', () => {
  const s = vi.fn()
  expect(s).toHaveBeenCalledWith(-1, \`t\${x}\`, a + 1, null, undefined, 2n, { a: [true] } as const, expect.any(Foo), expect.stringMatching(/a/))
  expect(s).toHaveBeenCalledWith(/re/, user.id)
  expect(s).toHaveBeenCalledWith({ f() {} })
  expect(s).toHaveBeenCalledWith([...list])
  expect(s).toHaveBeenCalledWith({ [k]: 1 }, s)
  expect(s).toHaveBeenCalledWith({ h, id: 1 }, expect.objectContaining({ h }))
  expect(s).toHaveBeenCalledExactlyOnceWith(handler)
  expect(s).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ a: h }), expect.arrayContaining([h]))
  expect(s).toHaveBeenCalledWith(expect.objectContaining(h))
  expect(s).toHaveBeenCalledWith({ ...h, id: expect.any(Number) })
  expect(s).toHaveBeenCalledWith([{ ...h, id: expect.any(Number) }])
  expect(s).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(h))
})
`)
  assert.deepEqual(r!.code.slice(3, -1), [
    '  assert.wasCalledWith(s, [-1, `t${x}`, a + 1, null, undefined, 2n, { a: [true] } as const, any.instanceOf(Foo), /a/])',
    // A RegExp, a name, a call, or a function in an argument: the
    // part is a value to compare.
    '  assert.wasCalledWith(s, [any.deepEqual(/re/), any.deepEqual(user.id)])',
    '  assert.wasCalledWith(s, [any.deepEqual({ f() {} })])',
    '  assert.wasCalledWith(s, [any.deepEqual([...list])])',
    '  assert.wasCalledWith(s, [any.deepEqual({ [k]: 1 }), any.deepEqual(s)])',
    // A shorthand property gets its key.
    '  assert.wasCalledWith(s, [{ h: any.deepEqual(h), id: 1 }, any.objectWith({ h: any.deepEqual(h) })])',
    '  assert.wasCalledTimes(s, 1)',
    '  assert.wasCalledWith(s, [any.deepEqual(handler)])',
    '  assert.wasCalledTimes(s, 1)',
    '  assert.wasCalledWith(s, [any.objectWith({ a: any.deepEqual(h) }), any.arrayWith((item: unknown) => isMatchOnly(item, any.deepEqual(h)))])',
    // A matcher in a part that cannot be a pattern: the old form.
    '  assert(s.calls.some(call => isMatchOnly(call.args, [any.objectWith(h)])))',
    '  assert(s.calls.some(call => isMatchOnly(call.args, [{ ...h, id: any.number }])))',
    '  assert(s.calls.some(call => isMatchOnly(call.args, [[{ ...h, id: any.number }]])))',
    '  assert.wasCalledTimes(s, 1)',
    '  assert.matchOnly(s.calls[0]?.args, [any.objectWith(h)])',
  ])
  // A matcher with no pattern form stays, with a TODO.
  const other = convert(`import { expect, it, vi } from 'vitest'
it('a', () => {
  const s = vi.fn()
  expect(s).toHaveBeenCalledExactlyOnceWith(expect.any())
})
`)
  assert.contains(other!.code, '  assert.deepEqual(s.calls[0]?.args, [expect.any()])')
})

test('vitest: expect.fail, and stringMatching with a RegExp as the expected error', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('x', () => {
  expect.fail('no')
  expect.fail()
  expect(() => load()).toThrow(expect.stringMatching(/x/))
  expect(v).toEqual({ a: expect.stringMatching(/y/i) })
})
`)
  assert.deepEqual(r!.code.filter(line => !line.trim().startsWith('//')).slice(2, 6), [
    "  assert.fail('no')",
    "  assert.fail('fail')",
    '  assert.throws(() => load(), /x/)',
    // An exact comparison with a matcher is a pattern with no other keys.
    '  assert.matchOnly(v, { a: /y/i })',
  ])
  assert.equal(r!.todos.length, 0)
})

test('vitest: convert writes the env values of the vitest config, and the tests then run', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'vitest.config.ts'),
    "export default { test: { env: { UBQ_TEST_MODE: 'dev', UBQ_TEST_KEY: process.env.KEY } } }\n",
  )
  writeFileSync(
    join(p.dir, 'old.ts'),
    "import { expect, it } from 'vitest'\nconst mode = process.env.UBQ_TEST_MODE\nit('a', () => {\n  expect(mode).toBe('dev')\n})\n",
  )
  assert.deepEqual(
    p
      .ubq('convert', 'old.ts')
      .out.split('\n')
      .filter(line => /env/.test(line)),
    [
      'wrote "ubq.env" to package.json: "env": {"UBQ_TEST_MODE":"dev"}',
      'note: vitest.config.ts has values in test.env that are not plain text (UBQ_TEST_KEY). Add them to "env" in "ubq" in package.json by hand.',
    ],
  )
  assert.equal(p.ubq('old.ts').last, 'pass: 1 test')
})

test('vitest: convert writes the runs key from the projects of the vitest config', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'vitest.config.ts'),
    `export default {
  test: {
    env: { TOP: '1' },
    retry: 2,
    fileParallelism: false,
    projects: [
      { test: { name: 'node', include: ['test/**/*.test.ts'], env: { RUNTIME: 'node', N: 2 } } },
      { test: { name: { label: 'bun' }, root: 'b', exclude: ['x/**'], testTimeout: 9000, retry: 0 } },
      { extends: true, test: { name: 'deno', env: { RUNTIME: 'deno' } } },
      'packages/*',
      { test: { name: 'computed', include: files } },
      { root: 'c', test: { name: 'c', include: ['*.test.ts'] } },
      { test: { name: 'a b' } },
      { test: { name: 'i', include: [1] } },
      { test: { name: 'e', env: [] } },
      { test: { name: 't', testTimeout: '1' } },
      { test: { name: 'r', retry: -1 } },
      { test: { name: 'workers' }, plugins: [cloudflareTest({ wrangler: { configPath: 'wrangler.jsonc' } })] },
    ],
  },
}
`,
  )
  writeFileSync(
    join(p.dir, 'old.ts'),
    "import { expect, it } from 'vitest'\nit('a', () => {\n  expect(1).toBe(1)\n})\n",
  )
  const out = p.ubq('convert', 'old.ts').out.split('\n')
  assert.deepEqual(
    out.filter(line => /"runs"|test\.projects|ubq\.(env|retries|parallel)/.test(line)),
    [
      'wrote "ubq.env" to package.json: "env": {"TOP":"1"}',
      'wrote "ubq.retries" to package.json: "retries": 2',
      'wrote "ubq.parallel" to package.json: "parallel": false',
      'wrote "ubq.runs" to package.json: "runs": [{"name":"node","include":["test/**/*.test.ts"],"env":{"RUNTIME":"node","N":"2"}},{"name":"bun","exclude":["b/x/**"],"timeout":9000,"retries":0},{"name":"deno","env":{"RUNTIME":"deno"}},{"name":"c","include":["c/*.test.ts"]}]',
      ...Array(7).fill(
        'note: a project of test.projects in vitest.config.ts is not a plain object with a name, or it has a value that is not plain. Add it to "runs" in "ubq" in package.json by hand: { "name": ..., "include": [...], "exclude": [...], "env": {...}, "timeout": ..., "retries": ... }.',
      ),
    ],
  )
  // No note of the time limit of the top-level config.
  assert(!out.some(line => /testTimeout/.test(line)))
})

test('ava: the message of notThrows is a comment, or a TODO if it is not text', () => {
  const r = convert(`import test from 'ava'
test('a', t => {
  t.notThrows(() => parse('a'), 'text')
  t.notThrows(() => parse('b'), \`plain\`)
  t.notThrows(() => parse('c'), name)
  t.is(parse('d'), 1, name)
})
`)
  const code = r!.code.filter(line => !line.trim().startsWith('//'))
  assert.deepEqual(code.slice(2, 6), [
    "  parse('a') // text",
    "  parse('b') // plain",
    "  parse('c')",
    "  assert.equal(parse('d'), 1, name)",
  ])
  assert.deepEqual(
    r!.todos.map(todo => todo.text.slice(0, 37)),
    ['This call is not an assertion now, so'],
  )
})

test('tap: a skip of the file, options of an assertion and of a test, a setting, a type, and code of a parent test', () => {
  const r = convert(
    `import t from 'tap'
import type { Test } from 'tap'
import type { Other } from 'tap'
import { glob } from '../src/index.js'

if (process.platform === 'win32') {
  t.plan(0, 'skip on windows')
  process.exit(0)
}
t.jobs = 64
const check = (t: Test, file: string) => {
  t.equal(file, 'a')
}
t.test('a parent with work', async t => {
  process.chdir('/')
  for await (const p of list) {
    t.test(p, async t => {
      t.same(await glob(p), [], 'msg', { todo: 'broken' })
      t.ok(p, { skip: false })
    })
  }
  for (const p of ['x']) t.test(p, { bail: true, timeout: 100 }, async t => t.pass('n/a', { skip: 'not here' }))
  t.end()
})
t.test('a parent with a loop of subtests', async t => {
  const names = ['x']
  for (const p of names) {
    t.test(p, async t => {
      const er = new Error('x')
      await t.rejects(glob(p), er)
      t.fixture('symlink', 'target')
    })
  }
})
t.equal(1, 1)
t.equal(2, 2)
`,
    'a.ts',
  )
  const code = r!.code.filter(line => !line.trim().startsWith('//'))
  assert.deepEqual(code, [
    "import { assert, describe, test } from 'ubqtest'",
    // The type of the parameter that went away goes away too.
    "import t from 'tap'",
    "import { glob } from '../src/index.js'",
    '',
    "if (process.platform === 'win32') {",
    "  t.plan(0, 'skip on windows')",
    '  process.exit(0)',
    '}',
    't.jobs = 64',
    'const check = (file: string) => {',
    "  assert.equal(file, 'a')",
    '}',
    // With an await of its own, the function stays async until the TODO is done.
    "describe('a parent with work', async () => {",
    "  process.chdir('/')",
    '  for await (const p of list) {',
    '    test(p, async () => {',
    "      assert.deepEqual(await glob(p), [], 'msg')",
    '      assert(p)',
    '    })',
    '  }',
    "  for (const p of ['x']) test(p, { bail: true, timeout: 100 }, async () => assert(true, 'n/a'))",
    '})',
    // A loop of subtests, and a declaration: no TODO.
    "describe('a parent with a loop of subtests', () => {",
    "  const names = ['x']",
    '  for (const p of names) {',
    '    test(p, async () => {',
    "      const er = new Error('x')",
    '      await assert.rejects(glob(p), { message: er.message })',
    "      t.fixture('symlink', 'target')",
    '    })',
    '  }',
    '})',
    'assert.equal(1, 1)',
    'assert.equal(2, 2)',
  ])
  assert.deepEqual(
    r!.todos.map(todo => todo.text.replace(/[.:] [^]*$/, '')),
    [
      't.plan(0, reason) of tap skips the file',
      'ubq has no settings on a test object',
      'This code was in a test of tap, and ran after the tests before it',
      'The function of describe() must not be async',
      'tap does not count this assertion as a failure',
      'ubq has the options skip, fails, and timeout',
      'tap does not count this assertion as a failure',
      'ubq has no form of t.fixture',
      // One for the file.
      'This assertion is in no test',
    ],
  )
  // Code with no await in a parent that has only subtests: it runs when the file loads now.
  const effects = convert(
    "import t from 'tap'\nt.test('p', async t => {\n  process.chdir('/')\n  t.test('c', async t => t.pass())\n})\n",
  )
  assert.deepEqual(
    effects!.todos.map(todo => todo.text.slice(0, 66)),
    ['This code was in a test of tap, and ran after the tests before it.'],
  )
})

test('vitest: a hook in a group, a pattern for a check with a matcher, and forms with a TODO', () => {
  const r = convert(`// @vitest-environment node
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
const cjs = { require }
export const maybe = (old: boolean) => (old ? it.skip : it)
let state: number
describe('g', () => {
  beforeEach(() => {
    reset()
  })
  it('a', () => {
    (globalThis as any).ids = 1
    expect(x).not.toBeInstanceOf(Foo)
    const m = fn as Mock
    expect(listener.mock.instances[0]).toBe(1)
    expect(s).toHaveBeenCalledWith(expect.objectContaining({ a: 1, b: expect.any(Number) }), 'c')
    expect(s).not.toHaveBeenCalledWith(expect.anything())
    expect(s).toHaveBeenCalledWith({ a: 1 }, expect.anything())
    expect(s).toHaveBeenCalledWith(expect.objectContaining({ a: { b: 1 } }))
    expect(s).toHaveBeenNthCalledWith(2, expect.stringMatching(/x/))
    expect(s).toHaveBeenCalledExactlyOnceWith(expect.any(Foo))
    expect(x).toEqual(expect.objectContaining({ a: [1, expect.anything()] }))
    expect(x).not.toEqual(expect.any(String))
    expect(x).toMatchObject({ a: expect.objectContaining({ b: undefined }) })
    expect(s).toHaveBeenCalledWith(-1, expect.any(Number))
    expect(s).toHaveBeenCalledWith(expect.any(), 1)
    expect(s).toHaveBeenCalledWith([, 1], expect.anything())
    expect(s.mock.invocationCallOrder[0]).toBe(1)
    vi.advanceTimersByTime(0)
  })
  it.each([
    ['a', { n: 1 }, undefined],
    [undefined, { n: 2 }, 3],
  ])('each %#', (a, b, c) => {
    expect(f(a, b)).toBe(c)
  })
  it.each([
    ['a', undefined],
    ['b', 1],
  ])('plain %s', (a, b) => {
    expect(f(a)).toBe(b)
  })
})
`)
  assert(r)
  assert.deepEqual(r.code, [
    "import { any, assert, beforeEach, describe, isDeepEqual, isMatch, test, type Spy } from 'ubqtest'",
    "import { expect, vi } from 'vitest'",
    '// TODO(ubq): An ES module has no require. Use an import statement, await',
    "// import('name'), or createRequire(import.meta.url) of node:module.",
    'const cjs = { require }',
    '// TODO(ubq): ubq has no test.skip and no test.only. For a function that',
    "// skips a test: (name: string, fn: () => void) => test(name, { skip: 'the",
    "// reason' }, fn).",
    'export const maybe = (old: boolean) => (old ? test.skip : test)',
    'let state: number',
    "describe('g', () => {",
    '  beforeEach(() => {',
    '    reset()',
    '  })',
    "  test('a', () => {",
    '    (globalThis as any).ids = 1',
    '    assert.equal(x instanceof Foo, false)',
    '    const m = fn as Spy',
    '    assert.equal(listener.calls.map(call => call.this)[0], 1)',
    "    assert.wasCalledWith(s, [any.objectWith({ a: 1, b: any.number }), 'c'])",
    '    assert(!s.calls.some(call => isMatch(call.args, [any.defined])))',
    '    assert.wasCalledWith(s, [{ a: 1 }, any.defined])',
    '    assert.wasCalledWith(s, [any.objectWith({ a: { b: 1 } })])',
    '    assert.match(s.calls[1]?.args, [/x/])',
    '    assert.wasCalledTimes(s, 1)',
    '    assert.wasCalledWith(s, [any.instanceOf(Foo)])',
    '    assert.match(x, { a: [1, any.defined] })',
    '    assert(!isMatch(x, any.string))',
    '    assert.match(x, { a: { b: undefined } })',
    '    assert.wasCalledWith(s, [-1, any.number])',
    '    // TODO(ubq): ubq has no expect. In a pattern, a partial object does',
    '    // the work of objectContaining, a RegExp does the work of',
    '    // stringContaining and stringMatching, and the object any of ubqtest',
    '    // does the work of the other matchers: any.number,',
    '    // any.instanceOf(URL), any.defined, any.arrayWith(a, b). A pattern is',
    '    // the second argument of assert.match, and of assert.matchOnly, which',
    '    // permits no key that the pattern does not have. assert.deepEqual',
    '    // compares a function as a value: change it to assert.matchOnly. An',
    '    // array in a pattern must have the length of the value: for some',
    '    // elements, any.arrayWith. For a call of a spy with arguments of a',
    '    // shape: assert.wasCalledWith(s, [pattern]), by the rules of',
    '    // assert.matchOnly. In a pattern of assert.matchOnly, any.objectWith({',
    '    // ... }) is an object that can have other keys.',
    '    assert(s.calls.some(call => isDeepEqual(call.args, [expect.any(), 1])))',
    '    // TODO(ubq): ubq has no expect. In a pattern, a partial object does',
    '    // the work of objectContaining, a RegExp does the work of',
    '    // stringContaining and stringMatching, and the object any of ubqtest',
    '    // does the work of the other matchers: any.number,',
    '    // any.instanceOf(URL), any.defined, any.arrayWith(a, b). A pattern is',
    '    // the second argument of assert.match, and of assert.matchOnly, which',
    '    // permits no key that the pattern does not have. assert.deepEqual',
    '    // compares a function as a value: change it to assert.matchOnly. An',
    '    // array in a pattern must have the length of the value: for some',
    '    // elements, any.arrayWith. For a call of a spy with arguments of a',
    '    // shape: assert.wasCalledWith(s, [pattern]), by the rules of',
    '    // assert.matchOnly. In a pattern of assert.matchOnly, any.objectWith({',
    '    // ... }) is an object that can have other keys.',
    '    assert(s.calls.some(call => isDeepEqual(call.args, [[, 1], expect.anything()])))',
    '    // TODO(ubq): ubq gives a call of a spy no order number. To test the',
    '    // order of the calls of two spies, give each spy an implementation',
    '    // that adds a name to one list: spy(() => order.push("a")). Then',
    '    // assert on the list.',
    '    assert.equal(s.mock.invocationCallOrder[0], 1)',
    ...todo(
      'Use clock.tickSync(ms), with the clock of fakeClock(). It runs no promise callback: if a timer of the test starts in a promise callback, use await clock.tick(ms). A timer of 0 ms runs after 1 ms, as in Node: for a time of 0, make the clock with fakeClock({ runZeroSync: true }), which runs a setTimeout of 0 ms at the current time, as vitest and jest do. Or use clock.runPendingSync(), which runs each timer that waits, or a tick of 1.',
      '    ',
    ),
    '    vi.advanceTimersByTime(0)',
    '  })',
    '  for (const [i, [a, b, c]] of ([',
    "    ['a', { n: 1 }, undefined],",
    '    [undefined, { n: 2 }, 3],',
    '  ] satisfies [unknown, unknown, unknown][]).entries()) test(`each ${i}`, () => {',
    '    assert.equal(f(a, b), c)',
    '  })',
    '  for (const [a, b] of [',
    "    ['a', undefined],",
    "    ['b', 1],",
    '  ] as const) test(`plain ${a}`, () => {',
    '    assert.equal(f(a), b)',
    '  })',
    '})',
  ])
})

test('vitest: an exact comparison with a matcher is matchOnly, the this value of a call, and a tick in a callback', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
it('a', () => {
  expect(e).toEqual({ id: 1, time: expect.any(Number), user: { name: expect.stringContaining('a') } })
  expect(e).not.toEqual({ id: expect.anything() })
  expect(e).toEqual({ ...base, list: [expect.any(String), other] as unknown[] })
  expect(e).toEqual({ id: 1, part: expect.objectContaining({ a: 1 }) })
  expect(e).toEqual({ id: 1, not: expect.not.arrayContaining(['a']) })
  expect(e).toEqual(make(expect.any(Number)))
  expect(s).toHaveBeenCalledWith({ id: 1 }, expect.anything())
  expect(s).toHaveBeenLastCalledWith({ id: expect.any(Number) })
  expect(s).toHaveBeenNthCalledWith(1, [{ id: expect.any(Number) }])
  expect(s.mock.contexts[0]).toBe(self)
  expect(s.mock.instances).toEqual([self])
  run(() => {
    vi.advanceTimersByTimeAsync(10)
  })
  vi.advanceTimersByTime(10)
  run(async () => {
    vi.runAllTimers()
  })
  emitter.on('x', () => {
    vi.runOnlyPendingTimersAsync()
  })
  expect(e).toEqual({ list: [...rest, expect.any(Number)] })
  expect(e).toEqual({ list: [...expect.arrayContaining([1])] })
})
it.each([1])('each %s', () => {
  vi.runAllTimers()
})
`)
  assert(r)
  assert.deepEqual(r.code, [
    "import { any, assert, isMatchOnly, test } from 'ubqtest'",
    "import { expect, it, vi } from 'vitest'",
    "test('a', () => {",
    '  assert.matchOnly(e, { id: 1, time: any.number, user: { name: /a/ } })',
    '  assert(!isMatchOnly(e, { id: any.defined }))',
    '  assert.matchOnly(e, { ...base, list: [any.string, other] as unknown[] })',
    '  assert.matchOnly(e, { id: 1, part: any.objectWith({ a: 1 }) })',
    '  // TODO(ubq): ubq has no expect. In a pattern, a partial object does the',
    '  // work of objectContaining, a RegExp does the work of stringContaining',
    '  // and stringMatching, and the object any of ubqtest does the work of the',
    '  // other matchers: any.number, any.instanceOf(URL), any.defined,',
    '  // any.arrayWith(a, b). A pattern is the second argument of assert.match,',
    '  // and of assert.matchOnly, which permits no key that the pattern does',
    '  // not have. assert.deepEqual compares a function as a value: change it',
    '  // to assert.matchOnly. An array in a pattern must have the length of the',
    '  // value: for some elements, any.arrayWith. For a call of a spy with',
    '  // arguments of a shape: assert.wasCalledWith(s, [pattern]), by the rules',
    '  // of assert.matchOnly. In a pattern of assert.matchOnly,',
    '  // any.objectWith({ ... }) is an object that can have other keys.',
    "  assert.deepEqual(e, { id: 1, not: expect.not.arrayContaining(['a']) })",
    '  // TODO(ubq): ubq has no expect. In a pattern, a partial object does the',
    '  // work of objectContaining, a RegExp does the work of stringContaining',
    '  // and stringMatching, and the object any of ubqtest does the work of the',
    '  // other matchers: any.number, any.instanceOf(URL), any.defined,',
    '  // any.arrayWith(a, b). A pattern is the second argument of assert.match,',
    '  // and of assert.matchOnly, which permits no key that the pattern does',
    '  // not have. assert.deepEqual compares a function as a value: change it',
    '  // to assert.matchOnly. An array in a pattern must have the length of the',
    '  // value: for some elements, any.arrayWith. For a call of a spy with',
    '  // arguments of a shape: assert.wasCalledWith(s, [pattern]), by the rules',
    '  // of assert.matchOnly. In a pattern of assert.matchOnly,',
    '  // any.objectWith({ ... }) is an object that can have other keys.',
    '  assert.deepEqual(e, make(expect.any(Number)))',
    '  assert.wasCalledWith(s, [{ id: 1 }, any.defined])',
    '  assert.matchOnly(s.calls.at(-1)?.args, [{ id: any.number }])',
    '  assert.matchOnly(s.calls[0]?.args, [[{ id: any.number }]])',
    '  assert.equal(s.calls.map(call => call.this)[0], self)',
    '  assert.deepEqual(s.calls.map(call => call.this), [self])',
    '  run(() => {',
    ...todo(
      'Use await clock.tick(ms), with the clock of fakeClock(). A timer of 0 ms runs after 1 ms, as in Node: for a time of 0, make the clock with fakeClock({ runZeroSync: true }), which runs a setTimeout of 0 ms at the current time, as vitest and jest do. Or use await clock.runPending(), which runs each timer that waits, or a tick of 1. This call is in a callback that is not async. tick(), next(), runAll(), and runPending() of the clock return a promise, and a callback with await is async: the code that calls it then gets a promise. If you can, move this call and the code after it out of the callback, into the test, and return from the callback the values that this code needs. If the code must run in the callback, make the callback async only if the code under test awaits its callback.',
      '    ',
    ),
    '    vi.advanceTimersByTimeAsync(10)',
    '  })',
    ...todo(
      'Use clock.tickSync(ms), with the clock of fakeClock(). It runs no promise callback: if a timer of the test starts in a promise callback, use await clock.tick(ms). A timer of 0 ms runs after 1 ms, as in Node: for a time of 0, make the clock with fakeClock({ runZeroSync: true }), which runs a setTimeout of 0 ms at the current time, as vitest and jest do. Or use clock.runPendingSync(), which runs each timer that waits, or a tick of 1.',
      '  ',
    ),
    '  vi.advanceTimersByTime(10)',
    '  run(async () => {',
    ...todo(
      'Use clock.runAllSync(), with the clock of fakeClock(). It runs no promise callback: if a timer of the test starts in a promise callback, use await clock.runAll().',
      '    ',
    ),
    '    vi.runAllTimers()',
    '  })',
    "  emitter.on('x', () => {",
    ...todo(
      'Use await clock.runPending(), with the clock of fakeClock(). This call is in a callback that is not async. tick(), next(), runAll(), and runPending() of the clock return a promise, and a callback with await is async: the code that calls it then gets a promise. If you can, move this call and the code after it out of the callback, into the test, and return from the callback the values that this code needs. If the code must run in the callback, make the callback async only if the code under test awaits its callback.',
      '    ',
    ),
    '    vi.runOnlyPendingTimersAsync()',
    '  })',
    '  assert.matchOnly(e, { list: [...rest, any.number] })',
    '  // TODO(ubq): ubq has no expect. In a pattern, a partial object does the',
    '  // work of objectContaining, a RegExp does the work of stringContaining',
    '  // and stringMatching, and the object any of ubqtest does the work of the',
    '  // other matchers: any.number, any.instanceOf(URL), any.defined,',
    '  // any.arrayWith(a, b). A pattern is the second argument of assert.match,',
    '  // and of assert.matchOnly, which permits no key that the pattern does',
    '  // not have. assert.deepEqual compares a function as a value: change it',
    '  // to assert.matchOnly. An array in a pattern must have the length of the',
    '  // value: for some elements, any.arrayWith. For a call of a spy with',
    '  // arguments of a shape: assert.wasCalledWith(s, [pattern]), by the rules',
    '  // of assert.matchOnly. In a pattern of assert.matchOnly,',
    '  // any.objectWith({ ... }) is an object that can have other keys.',
    '  assert.deepEqual(e, { list: [...expect.arrayContaining([1])] })',
    '})',
    '// TODO(ubq): Use a for loop around test(). Each name must be different:',
    '// put the value or the index in the name. Use JSON.stringify for an',
    '// object: %s of an object is [object Object].',
    "it.each([1])('each %s', () => {",
    ...todo(
      'Use clock.runAllSync(), with the clock of fakeClock(). It runs no promise callback: if a timer of the test starts in a promise callback, use await clock.runAll().',
      '  ',
    ),
    '  vi.runAllTimers()',
    '})',
  ])
})

test('bun:test: spyOn and mock with no object, a function with no rule, the list of calls, and text with values as the expected error', () => {
  const r = convert(`import { expect, expectTypeOf, mock, setDefaultTimeout, spyOn, test } from "bun:test";
import * as ns from "../src/ns";
setDefaultTimeout(30_000);
test("a", async () => {
  const reads = spyOn(ws, "read");
  const m = mock(() => 1);
  const paths = reads.mock.calls.map(([path]) => path);
  expect(reads.mock.lastCall).toEqual(["a"]);
  await expect(p).rejects.toThrow(\`crash after \${x} write\`);
  await expect(p).rejects.toThrow(\`plain text\`);
  expect(() => f()).toThrow(\`crash \${x}\`);
  expect(JSON.parse(text)).toContainEqual({ a: 1 });
  expect(x).toMatchObject({ a: expect.any(String) });
  const all = spyOn(ns, "read").mockReturnValue(1);
  spyOn(ws, "write").mockImplementation(() => 2);
  expect(typeof setDefaultTimeout).toBe("function");
  const one = mock().mockReturnValue(1);
  expectTypeOf(one).toBeFunction();
});
`)
  assert(r)
  assert.deepEqual(r.code, [
    'import { any, assert, isDeepEqual, spy, spyOn, test } from "ubqtest";',
    'import { expectTypeOf, setDefaultTimeout } from "bun:test";',
    'import * as ns from "../src/ns";',
    '// TODO(ubq): ubq has no time limit for one file. Remove this call. Give',
    '// the limit to a group or to a test: describe(name, { timeout: ms }, fn),',
    '// test(name, { timeout: ms }, fn). For each test of the project: "timeout"',
    '// in "ubq" in package.json.',
    'setDefaultTimeout(30_000);',
    'test("a", async () => {',
    '  const reads = spyOn(ws, "read");',
    '  const m = spy(() => 1);',
    '  const paths = reads.calls.map(call => call.args).map(([path]) => path);',
    '  assert.deepEqual(reads.calls.at(-1)?.args, ["a"]);',
    '  await assert.rejects(p, { message: (v: unknown) => String(v).includes(`crash after ${x} write`) });',
    '  await assert.rejects(p, { message: (v: unknown) => String(v).includes(`plain text`) });',
    '  assert.throws(() => f(), { message: (v: unknown) => String(v).includes(`crash ${x}`) });',
    '  assert(JSON.parse(text).some((item: unknown) => isDeepEqual(item, { a: 1 })));',
    '  assert.match(x, { a: any.string });',
    ...todo(
      "spyOn cannot replace an export of a module: ns is the module '../src/ns', and the code under test has its own import of it. Use mockImport: const subject = await mockImport(() => import('<the module under test>'), [[() => import('../src/ns'), { read: spy(impl) }]]). The other exports of the module are the real ones. Then call the code of subject, not of the import at the top of the file, and assert on the spy.",
      '  ',
    ),
    '  const all = spyOn(ns, "read").mockReturnValue(1);',
    '  spyOn(ws, "write", () => 2);',
    '  // TODO(ubq): ubq has no time limit for one file. Remove this call. Give',
    '  // the limit to a group or to a test: describe(name, { timeout: ms },',
    '  // fn), test(name, { timeout: ms }, fn). For each test of the project:',
    '  // "timeout" in "ubq" in package.json.',
    '  assert.equal(typeof setDefaultTimeout, "function");',
    '  const one = spy((..._args: any[]) => 1);',
    '  // TODO(ubq): Use assert.type<Actual, Expected>(): the type check fails',
    '  // if the type Actual is not exactly Expected. For the type of a value:',
    '  // assert.type<typeof value, Expected>(). For the type of an expression',
    '  // that is not a name, put it in a const first: const value = make().',
    '  expectTypeOf(one).toBeFunction();',
    '});',
  ])
})

test('vitest: matchers become the functions of the object any, and arrayContaining becomes any.arrayWith', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', () => {
  expect(x).toMatchObject({ a: expect.any(Number), b: expect.anything(), c: expect.any(URL), d: expect.any(Array), e: expect.any(Object) })
  expect(x).toEqual({ list: expect.arrayContaining([1, expect.objectContaining({ id: 7 })]), n: expect.any(Number) })
  expect(x).toEqual({ list: expect.arrayContaining([{ id: 7 }]) })
  expect(list).toEqual(expect.arrayContaining([expect.objectContaining({ id: 7 })]))
  expect(list).toEqual(expect.arrayContaining([]))
  expect(list).toContainEqual(expect.objectContaining({ id: 7 }))
  expect(list).not.toContainEqual(expect.objectContaining({ id: expect.any(String) }))
  expect(list).toContainEqual({ id: expect.any(String) })
  expect(s).toHaveBeenCalledWith(expect.arrayContaining(['a']), expect.any(Function))
})
`)
  assert(r)
  assert.deepEqual(r.code, [
    "import { any, assert, isMatch, isMatchOnly, test } from 'ubqtest'",
    "test('a', () => {",
    '  assert.match(x, { a: any.number, b: any.defined, c: any.instanceOf(URL), d: any.array, e: any.object })',
    '  assert.matchOnly(x, { list: any.arrayWith(1, { id: 7 }), n: any.number })',
    // A whole object in arrayContaining: a function compares its keys.
    '  assert.matchOnly(x, { list: any.arrayWith((item: unknown) => isMatchOnly(item, { id: 7 })) })',
    '  assert.match(list, any.arrayWith({ id: 7 }))',
    '  assert.match(list, any.array)',
    '  assert.containsMatch(list, { id: 7 })',
    '  assert(!list.some((item: unknown) => isMatch(item, { id: any.string })))',
    '  assert(list.some((item: unknown) => isMatchOnly(item, { id: any.string })))',
    "  assert.wasCalledWith(s, [any.arrayWith('a'), any.function])",
    '})',
  ])
})

test('vitest: a file with its own value any keeps the matchers, with a TODO', () => {
  const r = convert(`import { expect, it } from 'vitest'
const any = 1
it('a', () => {
  expect(x).toMatchObject({ a: expect.any(Number), b: any })
})
`)
  assert(r)
  assert.deepEqual(
    r.code.filter(line => !/^\s*\/\/ (?!TODO)/.test(line)),
    [
      "import { assert, test } from 'ubqtest'",
      "import { expect } from 'vitest'",
      'const any = 1',
      "test('a', () => {",
      '  // TODO(ubq): ubq has no expect. In a pattern, a partial object does the',
      '  assert.match(x, { a: expect.any(Number), b: any })',
      '})',
    ],
  )
})

test('a type annotation of any is not a value any of the file', () => {
  const r = convert(`import { expect, it } from 'vitest'
const a: any = 1
it('a', () => {
  expect(x).toMatchObject({ a: expect.any(Number) })
})
`)
  assert.deepEqual(r?.code, [
    "import { any, assert, test } from 'ubqtest'",
    'const a: any = 1',
    "test('a', () => {",
    '  assert.match(x, { a: any.number })',
    '})',
  ])
})

test('a file with globals and require stays CommonJS', () => {
  const source = `const { add } = require('../src/add')
it('a', () => {
  expect(add(1, 2)).toBe(3)
  expect(__dirname).toBe(require('node:path').resolve('test'))
})
`
  // A folder with no package.json above it.
  assert.deepEqual(convert(source, join(tmpdir(), 'a.test.js'))?.code, [
    "const { assert, test } = require('ubqtest')",
    "const { add } = require('../src/add')",
    "test('a', () => {",
    '  assert.equal(add(1, 2), 3)',
    "  assert.equal(__dirname, require('node:path').resolve('test'))",
    '})',
  ])
  // Node loads these as ES modules: a .mjs file, and a file of a
  // package that is "type": "module". A file with globals and no
  // require gets an import too.
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  assert.equal(JSON.parse(readFileSync(join(p.dir, 'package.json'), 'utf8')).type, 'module')
  for (const file of ['a.test.mjs', join(p.dir, 'a.test.js')]) {
    const r = convert(source, file)
    assert.deepEqual(
      r?.code.filter(line => !/^\s*\/\/ (?!TODO)/.test(line)),
      [
        "import { assert, test } from 'ubqtest'",
        '// TODO(ubq): An ES module has no require. Use an import statement, await',
        "const { add } = require('../src/add')",
        "test('a', () => {",
        '  assert.equal(add(1, 2), 3)',
        '  // TODO(ubq): An ES module has no require. Use an import statement, await',
        "  assert.equal(import.meta.dirname, require('node:path').resolve('test'))",
        '})',
      ],
    )
  }
  assert.deepEqual(convert("it('a', () => { expect(__dirname).toBe('x') })\n")?.code, [
    "import { assert, test } from 'ubqtest'",
    "test('a', () => { assert.equal(import.meta.dirname, 'x') })",
  ])
})

test('convert adds .ubq to the ignore files of formatters and linters', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'old'))
  const source = "import { expect, it } from 'vitest'\nit('a', () => expect(1).toBe(1))\n"
  writeFileSync(join(p.dir, 'old/a.test.ts'), source)
  writeFileSync(join(p.dir, '.prettierignore'), 'dist')
  writeFileSync(join(p.dir, '.eslintignore'), 'dist\n')
  writeFileSync(join(p.dir, '.oxfmtrc.json'), '{ "printWidth": 100 }')
  // A pattern that already leaves it out.
  writeFileSync(join(p.dir, '.oxlintrc.json'), '{ "ignorePatterns": ["/.ubq/"] }')
  // A config with a comment, a list that is not a list, and a config that is code.
  writeFileSync(join(p.dir, '.oxfmtrc.jsonc'), '{ // a comment\n}\n')
  writeFileSync(join(p.dir, 'eslint.config.js'), 'export default []\n')
  const lines = (...args: string[]): string[] =>
    p
      .ubq('convert', ...args)
      .out.split('\n')
      .filter(line => /\.ubq/.test(line))
  const note =
    'note: add .ubq to the files that .oxfmtrc.jsonc, eslint.config.js leave out. It has the store and the test folders of ubq.'
  assert.deepEqual(lines('--dry', 'old'), ['to add .ubq to .prettierignore, .eslintignore, .oxfmtrc.json', note])
  assert.equal(readFileSync(join(p.dir, '.prettierignore'), 'utf8'), 'dist')
  assert.deepEqual(lines('old'), ['added .ubq to .prettierignore, .eslintignore, .oxfmtrc.json', note])
  assert.equal(readFileSync(join(p.dir, '.prettierignore'), 'utf8'), 'dist\n.ubq\n')
  assert.equal(readFileSync(join(p.dir, '.eslintignore'), 'utf8'), 'dist\n.ubq\n')
  assert.equal(readFileSync(join(p.dir, '.oxfmtrc.json'), 'utf8'), '{ "printWidth": 100, "ignorePatterns": [".ubq"] }')
  assert.equal(readFileSync(join(p.dir, '.oxlintrc.json'), 'utf8'), '{ "ignorePatterns": ["/.ubq/"] }')
  // A list in the config keeps its layout, on one line or on many.
  const layouts = [
    ['{\n  "plugins": ["a", "b"],\n  "ignorePatterns": ["dist"]\n}\n', '"ignorePatterns": ["dist", ".ubq"]\n}\n'],
    [
      '{\n  "ignorePatterns": [\n    "dist"\n  ],\n  "plugins": ["a", "b"]\n}\n',
      '[\n    "dist",\n    ".ubq"\n  ],\n  "plugins": ["a", "b"]\n}\n',
    ],
    // No list: a new one goes before the last `}`.
    ['{}', '{ "ignorePatterns": [".ubq"]}'],
    [
      '{\n  "extends": ["../a.json"],\n  "rules": { "no-console": "off" }\n}\n',
      '{\n  "extends": ["../a.json"],\n  "rules": { "no-console": "off" },\n  "ignorePatterns": [".ubq"]\n}\n',
    ],
    [
      '{\n  "plugins": ["a", "b"],\n  "ignorePatterns": []\n}\n',
      '{\n  "plugins": ["a", "b"],\n  "ignorePatterns": [".ubq"]\n}\n',
    ],
    // The first list of the text is not the list of the config,
    // or a pattern has `]`: the whole config is written again.
    [
      '{ "overrides": [{ "ignorePatterns": [] }], "ignorePatterns": ["dist"] }',
      '  "ignorePatterns": [\n    "dist",\n    ".ubq"\n  ]\n}\n',
    ],
    ['{ "ignorePatterns": ["[ab]"] }', '{\n  "ignorePatterns": [\n    "[ab]",\n    ".ubq"\n  ]\n}\n'],
  ]
  for (const [before, after] of layouts) {
    writeFileSync(join(p.dir, 'old/a.test.ts'), source)
    writeFileSync(join(p.dir, '.oxlintrc.json'), before!)
    assert.deepEqual(lines('old'), ['added .ubq to .oxlintrc.json', note])
    const text = readFileSync(join(p.dir, '.oxlintrc.json'), 'utf8')
    assert(text.endsWith(after!), text)
  }
  writeFileSync(join(p.dir, '.oxlintrc.json'), '{ "ignorePatterns": ["/.ubq/"] }')
  // A second run: each file has it.
  writeFileSync(join(p.dir, 'old/a.test.ts'), source)
  writeFileSync(join(p.dir, '.oxfmtrc.jsonc'), '{ "ignorePatterns": "dist" }')
  assert.deepEqual(lines('old'), [note])
  // One file to change by hand.
  writeFileSync(join(p.dir, 'old/a.test.ts'), source)
  rmSync(join(p.dir, 'eslint.config.js'))
  assert.deepEqual(lines('old'), [
    'note: add .ubq to the files that .oxfmtrc.jsonc leaves out. It has the store and the test folders of ubq.',
  ])
})

test('convert works when the compiler of the transform key is not there', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  p.configure({ transform: 'swc' })
  mkdirSync(join(p.dir, 'old'))
  writeFileSync(join(p.dir, 'old/a.test.ts'), "import { expect, it } from 'vitest'\nit('a', () => expect(1).toBe(1))\n")
  assert.equal(p.ubq('convert', 'old').code, 0)
  assert.equal(
    readFileSync(join(p.dir, 'old/a.test.ts'), 'utf8'),
    "import { assert, test } from 'ubqtest'\ntest('a', () => assert.equal(1, 1))\n",
  )
})

test('the message of an assertion is a comment only at the end of a statement', () => {
  // The message of a declaration goes away.
  const ava = convert(`import test from 'ava'
test('a', t => {
  const error = t.throws(() => f(), undefined, 'a message')
})
`)
  assert.equal(ava?.code[2], '  const error = assert.throws(() => f(), Error)')
  // The last line of the file, with no newline.
  assert.deepEqual(convert("import t from 'tap'\nt.doesNotThrow(() => f(), 'a message')")?.code, ['f() // a message'])
})

test('a name of the file that hides a name of ubqtest gets a new name', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
const tests = [{ name: 'a', run: () => {} }]
for (const test of tests) it(test.name, test.run)
it('b', () => {
  const spy = vi.fn()
  spy(1)
  expect(spy).toHaveBeenCalled()
  const { test } = { test: 1 }
  const o = { test }
  expect(o.test).toBe(1)
})
const testCase = 2
`)
  assert.deepEqual(r?.code, [
    "import { assert, spy, test } from 'ubqtest'",
    "const tests = [{ name: 'a', run: () => {} }]",
    // testCase is a name of the file too.
    'for (const testCase_ of tests) test(testCase_.name, testCase_.run)',
    "test('b', () => {",
    '  const spyFn = spy()',
    '  spyFn(1)',
    '  assert(spyFn.calls.length > 0)',
    // A key keeps its name.
    '  const { test: testCase_ } = { test: 1 }',
    '  const o = { test: testCase_ }',
    '  assert.equal(o.test, 1)',
    '})',
    'const testCase = 2',
  ])
  // A name with no word of its own in the map gets a _.
  assert.deepEqual(
    convert(`import { expect, it } from 'vitest'
it('a', () => {
  const f = (any: number) => any
  expect(f(1)).toEqual(expect.any(Number))
})
`)?.code,
    [
      "import { any, assert, test } from 'ubqtest'",
      "test('a', () => {",
      '  const f = (any_: number) => any_',
      '  assert.match(f(1), any.number)',
      '})',
    ],
  )
  // In a file that has the name from the old tool, a name of the
  // code with the same name gets a TODO.
  const todo = convert(`import { expect, test } from 'vitest'
for (const test of [1]) {
  expect(test).toBe(1)
}
test('a', () => {})
`)
  assert.deepEqual(todo?.code, [
    "import { assert, test } from 'ubqtest'",
    '// TODO(ubq): The name test of this code hides the test of ubqtest. Give it',
    '// a different name, in each place that uses it.',
    'for (const test of [1]) {',
    '  assert.equal(test, 1)',
    '}',
    "test('a', () => {})",
  ])
  // A rest parameter hides the name too: test[1] is not the test
  // function as a value.
  const rest = convert(`import { expect, test } from 'vitest'
const f = (...test: number[]) => expect(test[1]).toBe(2)
test('a', () => {})
`)
  assert.deepEqual(rest?.code, [
    "import { assert, test } from 'ubqtest'",
    '// TODO(ubq): The name test of this code hides the test of ubqtest. Give it',
    '// a different name, in each place that uses it.',
    'const f = (...test: number[]) => assert.equal(test[1], 2)',
    "test('a', () => {})",
  ])
})

test('an export with a name of ubqtest keeps it, and the import keeps the old name', () => {
  const r = convert(`import { test as vitestTest, expect } from 'vitest'
export function test(name: string, fn: () => void) {
  vitestTest(name, () => fn())
  vitestTest.skip(name, () => fn())
}
vitestTest('a', () => { expect(1).toBe(1) })
`)
  assert.deepEqual(r?.code, [
    "import { assert, test as vitestTest } from 'ubqtest'",
    'export function test(name: string, fn: () => void) {',
    '  vitestTest(name, () => fn())',
    "  // TODO(ubq): Give the reason: { skip: 'the reason' }.",
    "  vitestTest(name, { skip: 'TODO(ubq): the reason' }, () => fn())",
    '}',
    "vitestTest('a', () => { assert.equal(1, 1) })",
  ])
  // The name in a longer text of a change: the file does not change.
  assert.throws(
    () =>
      convert(`import { test as vitestTest } from 'vitest'
export function test() {
  vitestTest.each([1])('n %s', n => {})
}
`),
    /Identifier 'test' has already been declared/,
  )
})

test('the import of the old tool keeps the names that the code under a TODO uses', () => {
  const r = convert(`import { expect, expectTypeOf, it } from 'vitest'
it.each(rows)('row %s', row => expect(row).toBeTruthy())
it('t', () => {
  expectTypeOf(1).toBeNumber()
})
`)
  assert.deepEqual(
    r?.code.filter(line => !line.startsWith('//')),
    [
      "import { assert, test } from 'ubqtest'",
      "import { expectTypeOf, it } from 'vitest'",
      "it.each(rows)('row %s', row => assert(row))",
      "test('t', () => {",
      '  // TODO(ubq): Use assert.type<Actual, Expected>(): the type check fails',
      '  // if the type Actual is not exactly Expected. For the type of a value:',
      '  // assert.type<typeof value, Expected>(). For the type of an expression',
      '  // that is not a name, put it in a const first: const value = make().',
      '  expectTypeOf(1).toBeNumber()',
      '})',
    ],
  )
  // A require of CommonJS.
  const cjs = convert(
    `const { expect, expectTypeOf, it } = require('vitest')
it('a', () => {
  expectTypeOf(1).toBeNumber()
})
`,
    'a.test.cjs',
  )
  assert.deepEqual(cjs?.code.slice(0, 2), [
    "const { test } = require('ubqtest')",
    "const { expectTypeOf } = require('vitest')",
  ])
  // A name that has the value of the import, and code under a TODO
  // that uses it.
  const ava = convert(`import anyTest, { type TestFn } from 'ava'
const avaTest = anyTest as TestFn<{ n: number }>
const macro = avaTest.macro((t, n: number) => t.is(n, 1))
avaTest('a', macro, 1)
`)
  assert.deepEqual(ava?.code.slice(0, 5), [
    "import { assert, test } from 'ubqtest'",
    "import anyTest, { type TestFn } from 'ava'",
    '// TODO(ubq): This statement uses TestFn, anyTest of ava, and the command',
    '// has no rule for this form. Write it with the functions of ubqtest: ubq',
    '// guide convert has the forms.',
  ])
})

test('a hook given as a value is the hook of ubq', () => {
  const r = convert(`import { RuleTester } from 'eslint'
import { after, describe, it } from 'node:test'
RuleTester.afterAll = after
RuleTester.describe = describe
RuleTester.it = it
`)
  assert.deepEqual(r?.code, [
    "import { RuleTester } from 'eslint'",
    "import { afterAll, describe, test } from 'ubqtest'",
    'RuleTester.afterAll = afterAll',
    'RuleTester.describe = describe',
    'RuleTester.it = test',
  ])
})

test('toEqualTypeOf of expectTypeOf becomes assert.type', () => {
  const r = convert(`import { assertType, expectTypeOf, it } from 'vitest'
it('types', () => {
  expectTypeOf(shape).toEqualTypeOf<Shape>()
  expectTypeOf(a.b).toEqualTypeOf(c)
  expectTypeOf<Row[]>().toEqualTypeOf<Row[]>()
  // Other forms keep the TODO.
  expectTypeOf(make()).toEqualTypeOf<Shape>()
  expectTypeOf(shape).not.toEqualTypeOf<Row>()
  assertType<Shape>(shape)
})
`)
  assert.deepEqual(
    r?.code.filter(line => !line.startsWith('//')),
    [
      "import { assert, test } from 'ubqtest'",
      "import { assertType, expectTypeOf } from 'vitest'",
      "test('types', () => {",
      '  assert.type<typeof shape, Shape>()',
      '  assert.type<typeof a.b, typeof c>()',
      '  assert.type<Row[], Row[]>()',
      '  // Other forms keep the TODO.',
      '  // TODO(ubq): Use assert.type<Actual, Expected>(): the type check fails',
      '  // if the type Actual is not exactly Expected. For the type of a value:',
      '  // assert.type<typeof value, Expected>(). For the type of an expression',
      '  // that is not a name, put it in a const first: const value = make().',
      '  expectTypeOf(make()).toEqualTypeOf<Shape>()',
      '  // TODO(ubq): Use assert.type<Actual, Expected>(): the type check fails',
      '  // if the type Actual is not exactly Expected. For the type of a value:',
      '  // assert.type<typeof value, Expected>(). For the type of an expression',
      '  // that is not a name, put it in a const first: const value = make().',
      '  expectTypeOf(shape).not.toEqualTypeOf<Row>()',
      '  // TODO(ubq): ubq has no assertType.',
      '  assertType<Shape>(shape)',
      '})',
    ],
  )
  // With no other use, the import of the old tool goes away.
  const all = convert(`import { expectTypeOf, it } from 'vitest'
it('types', () => expectTypeOf(shape).toEqualTypeOf<Shape>())
`)
  assert.deepEqual(
    all?.code.filter(line => !line.startsWith('//')),
    ["import { assert, test } from 'ubqtest'", "test('types', () => assert.type<typeof shape, Shape>())"],
  )
})

test('a name of the old tool that no rule changed gets a TODO', () => {
  const r = convert(`describe('g', () => {
  let m: jest.Mocked<Foo>
  xit('b', () => { expect(1).toBe(1) })
  it('c', () => {
    const run = () => { pending() }
    expect(run).toBeDefined()
  })
})
`)
  assert.deepEqual(
    r?.todos.map(t => [t.line, t.text.split('.')[0]]),
    [
      // The rule for a type of jest wrote this one: the statement gets no second TODO.
      [3, 'ubq has no types of jest or vitest'],
      [9, 'This statement uses xit of jest, and the command has no rule for this form'],
      [14, 'This statement uses pending of jest, and the command has no rule for this form'],
    ],
  )
  assert.equal(r?.code[16], '    const run = () => { pending() }')
  // A name that the file declares is not a name of the old tool.
  const own = convert(`const pending = () => 1
it('a', () => { expect(pending()).toBe(1) })
`)
  assert.equal(own?.todos.length, 0)
})

test('the tool of a file that imports no test tool is the tool of the project', () => {
  const p = project()
  const write = (name: string, text: string): void => {
    mkdirSync(join(p.dir, name, '..'), { recursive: true })
    writeFileSync(join(p.dir, name), text)
  }
  const pkg = (dir: string, more: object): void => write(`${dir}/package.json`, JSON.stringify({ name: 'x', ...more }))
  const file = "beforeEach(() => () => {})\nit('a', () => { expect(1).toBe(1) })\n"
  const lines = (...args: string[]): string[] => p.ubq('convert', '--dry', ...args).out.split('\n')
  write('t/a.test.ts', file)
  // Nothing shows the tool: a guess, and a note.
  const guess = lines('t')
  assert.contains(guess[0], 't/a.test.ts (jest)')
  assert.contains(
    guess,
    'note: 1 file imports no test tool, and the project has no config file and no dependency of jest, vitest, or mocha. The tool of each one is a guess from its text: t/a.test.ts (jest). To give the tool: ubq convert --from <jest, vitest, or mocha> <files>',
  )
  // The note names five files at most. A file with no expect
  // call is a guess of mocha.
  for (const n of [1, 2, 3, 4, 5, 6]) write(`g/${n}.test.ts`, "import assert from 'node:assert'\nit('a', () => {})\n")
  assert.contains(lines('g').join('\n'), 'g/4.test.ts (mocha), g/5.test.ts (mocha), .... To give the tool')
  // The command gives the tool. A hook of vitest that returns a
  // function gets a TODO.
  const from = lines('--from', 'vitest', 't')
  assert.contains(from[0], 't/a.test.ts (vitest): 3 changes, 1 TODO')
  assert(!from.some(line => line.includes('is a guess')))
  assert.equal(p.ubq('convert', '--from', 'tap', 't').code, 4)
  assert.equal(p.ubq('convert', 't', '--from').code, 4)
  // A dependency, a config file, and a config file with a test key.
  const real = JSON.parse(readFileSync(join(p.dir, 'package.json'), 'utf8'))
  const deps = (devDependencies: object): void =>
    writeFileSync(join(p.dir, 'package.json'), JSON.stringify({ ...real, devDependencies }))
  deps({ vitest: '4' })
  assert.contains(lines('t')[0], '(vitest)')
  deps({ 'react-scripts': '5' })
  assert.contains(lines('t')[0], '(jest)')
  deps({ mocha: '11' })
  assert.contains(lines('t')[0], '(mocha)')
  // Two tools: a guess, and the note names them.
  deps({ vitest: '4', jest: '30' })
  const both = lines('t')
  assert.contains(both.join('\n'), 'no test tool, and the project has jest and vitest. The tool of each one is a guess')
  // A config file is before the dependencies.
  write('vite.config.ts', 'export default { plugins: [] }\n')
  assert.contains(lines('t').join('\n'), 'is a guess')
  write('vite.config.ts', 'export default { test: { globals: true } }\n')
  assert.deepEqual([lines('t')[0]?.includes('(vitest)'), lines('t').some(l => l.includes('is a guess'))], [true, false])
  // The folder that is nearest to the file is first.
  pkg('t/jest', { jest: {} })
  pkg('g', { mocha: {} })
  assert.contains(lines('g/1.test.ts').join('\n'), '(mocha)')
  assert(!lines('g/1.test.ts').some(l => l.includes('is a guess')))
  write('t/jest/b.test.ts', file)
  write('t/mocha/.mocharc.json', '{}')
  write('t/mocha/c.test.ts', file)
  write('t/config/jest.config.js', 'module.exports = {}\n')
  write('t/config/d.test.ts', file)
  assert.deepEqual(
    lines('t')
      .filter(line => line.startsWith('to convert'))
      .map(line => /^to convert (\S+) \((\w+)\)/.exec(line)?.slice(1).join(' ')),
    ['t/a.test.ts vitest', 't/config/d.test.ts jest', 't/jest/b.test.ts jest', 't/mocha/c.test.ts mocha'],
  )
  // A file that imports its tool keeps it.
  write('t/e.test.ts', `import { it, expect } from '@jest/globals'\n${file}`)
  assert.contains(lines('t/e.test.ts')[0], '(jest)')
  // A file with chai is a file of mocha only if the project or
  // the command shows mocha. The report counts the TODO of the
  // import.
  write('c/a.test.ts', "import { expect } from 'chai'\nit('a', () => { expect(1).to.equal(1) })\n")
  assert.equal(
    lines('c').at(-2),
    'convert: 0 files to change, 0 TODO comments, 1 file with no known test tool (c/a.test.ts)',
  )
  const chai = lines('--from', 'mocha', 'c')
  assert.contains(chai[0], 'c/a.test.ts (mocha): 1 change, 1 TODO')
  assert.contains(chai.join('\n'), '\nconvert: 1 file to change, 1 TODO comment\n')
  pkg('c', { mocha: {} })
  assert.contains(lines('c')[0], 'c/a.test.ts (mocha): 1 change, 1 TODO')
})

test('the tool of a workspace is that of the root of the workspaces', () => {
  const p = project()
  const write = (name: string, text: string): void => {
    mkdirSync(join(p.dir, name, '..'), { recursive: true })
    writeFileSync(join(p.dir, name), text)
  }
  const real = JSON.parse(readFileSync(join(p.dir, 'package.json'), 'utf8'))
  const root = (more: object): void => writeFileSync(join(p.dir, 'package.json'), JSON.stringify({ ...real, ...more }))
  write('packages/a/package.json', JSON.stringify({ name: 'a', type: 'module' }))
  write('packages/a/a.test.ts', "it('a', () => { expect(1).toBe(1) })\n")
  const first = (): string | undefined => {
    const run = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../src/cli.ts', import.meta.url)), 'convert', '--dry', '.'],
      {
        cwd: join(p.dir, 'packages/a'),
        encoding: 'utf8',
      },
    )
    return /\((\w+)\)/.exec(run.stdout.split('\n')[0]!)?.[1] + (run.stdout.includes('is a guess') ? ' guess' : '')
  }
  root({ workspaces: ['packages/*'], devDependencies: { vitest: '4' } })
  assert.equal(first(), 'vitest')
  // A package.json above that has no workspaces is a different project.
  root({ devDependencies: { vitest: '4' } })
  assert.equal(first(), 'jest guess')
})

test('vitest: fake timers of a test or of a before hook become a clock', () => {
  const r = convert(`import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
describe('each', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  it('a', async () => {
    vi.advanceTimersByTime(99)
    await vi.advanceTimersByTimeAsync(ms)
    vi.runAllTimers()
    await vi.runAllTimersAsync()
    vi.setSystemTime(new Date(5))
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
    expect(1).toBe(1)
  })
  it('not the same work', () => {
    vi.advanceTimersByTime(0)
    vi.setSystemTime('2020-01-01')
    vi.runOnlyPendingTimers()
    expect(1).toBe(1)
  })
})
describe('all', () => {
  beforeAll(() => {
    vi.useFakeTimers()
  })
  it('b', () => {
    vi.advanceTimersByTime(1)
    expect(1).toBe(1)
  })
})
it('c', () => {
  vi.setSystemTime(3)
  vi.useFakeTimers()
  vi.advanceTimersByTime(5)
  expect(1).toBe(1)
  vi.useRealTimers()
})
it('no clock', () => {
  vi.advanceTimersByTime(5)
  vi.useFakeTimers({ toFake: ['Date'] })
  expect(1).toBe(1)
})
`)
  assert.deepEqual(
    r?.code.filter(line => !line.trimStart().startsWith('//')),
    [
      "import { afterEach, assert, beforeAll, beforeEach, describe, fakeClock, test, type FakeClock } from 'ubqtest'",
      "import { vi } from 'vitest'",
      "describe('each', () => {",
      '  let clock: FakeClock',
      '  beforeEach(() => {',
      '    clock = fakeClock({ runZeroSync: true })',
      '  })',
      '  afterEach(() => {',
      '    clock.restore()',
      '  })',
      "  test('a', async () => {",
      '    clock.tickSync(99)',
      '    await clock.tick(ms)',
      '    clock.runAllSync()',
      '    await clock.runAll()',
      '    clock.set(new Date(5))',
      '    assert.equal(clock.timers, 0)',
      '    clock.restore()',
      '    assert.equal(1, 1)',
      '  })',
      "  test('not the same work', () => {",
      '    clock.tickSync(0)',
      "    vi.setSystemTime('2020-01-01')",
      '    clock.runPendingSync()',
      '    assert.equal(1, 1)',
      '  })',
      '})',
      "describe('all', () => {",
      '  let clock: FakeClock',
      '  beforeAll(() => {',
      '    clock = fakeClock()',
      '  })',
      "  test('b', () => {",
      '    clock.tickSync(1)',
      '    assert.equal(1, 1)',
      '  })',
      '})',
      "test('c', () => {",
      '  vi.setSystemTime(3)',
      '  const clock = fakeClock()',
      '  clock.tickSync(5)',
      '  assert.equal(1, 1)',
      '  clock.restore()',
      '})',
      "test('no clock', () => {",
      '  vi.advanceTimersByTime(5)',
      "  vi.useFakeTimers({ toFake: ['Date'] })",
      '  assert.equal(1, 1)',
      '})',
    ],
  )
  assert.equal(r?.todos.length, 4)
  // A timer of 0 ms in the test: only the clock of that test gets the option.
  const clocks = convert(`import { expect, it, vi } from 'vitest'
it('a', () => {
  vi.useFakeTimers()
  setTimeout(f)
  vi.advanceTimersToNextTimer()
  expect(Date.now()).toBe(start)
})
it('b', () => {
  vi.useFakeTimers()
  setTimeout(f, 0)
  vi.runAllTimers()
  expect(1).toBe(1)
})
it('c', async () => {
  vi.useFakeTimers()
  setTimeout(f, 10)
  await vi.advanceTimersByTimeAsync(0)
  expect(1).toBe(1)
})
it('d', () => {
  vi.useFakeTimers()
  setTimeout(f, 10)
  vi.advanceTimersByTime(10)
  expect(1).toBe(1)
})
it('e', async () => {
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(1).toBe(1)
})
`)
  assert.deepEqual(clocks?.todos, [])
  assert.deepEqual(
    clocks?.code.filter(line => line.includes('clock')),
    [
      '  const clock = fakeClock({ runZeroSync: true })',
      '  clock.nextSync()',
      '  const clock = fakeClock({ runZeroSync: true })',
      '  clock.runAllSync()',
      '  const clock = fakeClock({ runZeroSync: true })',
      '  await clock.tick(0)',
      '  const clock = fakeClock()',
      '  clock.tickSync(10)',
    ],
  )
  // A file with the name clock, and a file with no types.
  const own = convert(`import { expect, it, vi } from 'vitest'
const clock = 1
it('c', () => {
  vi.useFakeTimers()
  expect(clock).toBe(1)
})
`)
  assert(own?.code.includes('  vi.useFakeTimers()'))
  // A test function of a table.
  const skip = convert(`import { expect, it, vi } from 'vitest'
it.skip.each([1])('c %i', () => {
  vi.useFakeTimers()
  vi.advanceTimersByTime(1)
  expect(1).toBe(1)
})
`)
  assert(skip?.code.includes('  clock.tickSync(1)'))
  const js = convert(
    `import { beforeEach, expect, it, vi } from 'vitest'
beforeEach(() => {
  vi.useFakeTimers()
})
it('c', () => {
  vi.advanceTimersByTime(5)
  expect(1).toBe(1)
})
`,
    'a.js',
  )
  assert.deepEqual(js?.code.slice(0, 5), [
    "import { assert, beforeEach, fakeClock, test } from 'ubqtest'",
    'let clock',
    'beforeEach(() => {',
    '  clock = fakeClock()',
    '})',
  ])
})

test('vitest: a spy on a namespace becomes a mock object of mockImport', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
import run, { read as get } from '../src/a'
import * as dep from '../src/dep'

it('a', () => {
  const s = vi.spyOn(dep, 'load').mockReturnValue(1)
  vi.spyOn(dep, 'save')
  expect(get()).toBe(run())
  expect(s).toHaveBeenCalledTimes(1)
  expect(dep.save).not.toHaveBeenCalled()
})
`)
  assert.deepEqual(r?.code, [
    "import { assert, mockImport, spy, spyOn, test } from 'ubqtest'",
    "import * as depReal from '../src/dep'",
    '',
    'const dep = { load: spy(depReal.load), save: spy(depReal.save) }',
    "const { default: run, read: get } = await mockImport(() => import('../src/a'), [[() => import('../src/dep'), dep]])",
    '',
    "test('a', () => {",
    "  const s = spyOn(dep, 'load', () => 1)",
    "  spyOn(dep, 'save')",
    '  assert.equal(get(), run())',
    '  assert.wasCalledTimes(s, 1)',
    '  assert.wasCalledTimes(dep.save, 0)',
    '})',
  ])
  assert.equal(r?.todos.length, 0)
  // The module under test is the last import.
  const last = convert(`import { expect, it, vi } from 'vitest'
import * as dep from 'dep'
import { read } from '../src/a'
it('a', () => {
  vi.spyOn(dep, 'load')
  expect(read()).toBe(1)
})
`)
  assert.deepEqual(last?.code.slice(1, 4), [
    "import * as depReal from 'dep'",
    'const dep = { load: spy(depReal.load) }',
    "const { read } = await mockImport(() => import('../src/a'), [[() => import('dep'), dep]])",
  ])
  // Each import of a project module is in the one instance.
  const list = convert(`import { expect, it, vi } from 'vitest'
import { read } from '../src/a'
import * as dep from '../src/dep'
import * as b from "./b"
import * as path from 'node:path'
it('a', () => {
  vi.spyOn(dep, 'load')
  expect(read(b.one, path)).toBe(1)
})
`)
  assert.deepEqual(list?.code.slice(1, 6), [
    "import * as depReal from '../src/dep'",
    "import * as path from 'node:path'",
    '',
    'const dep = { load: spy(depReal.load) }',
    `const [{ read }, b] = await mockImport([() => import('../src/a'), () => import("./b")], [[() => import('../src/dep'), dep]])`,
  ])
  // A name that is only a type stays an import, and a type of the
  // namespace is a type of the real module.
  const typed = convert(`import { expect, it, vi } from 'vitest'
import { read, Kind, type Other } from '../src/a'
import * as dep from '../src/dep'
import { save } from '../src/b'
it('a', () => {
  const s: typeof dep.load = vi.spyOn(dep, 'load')
  expect(read({} as Kind, save as dep.Save)).toBe(1 as Other)
})
`)
  assert.deepEqual(typed?.code.slice(1, 7), [
    "import type { Kind, Other } from '../src/a'",
    "import * as depReal from '../src/dep'",
    'const dep = { load: spy(depReal.load) }',
    "const [{ read }, { save }] = await mockImport([() => import('../src/a'), () => import('../src/b')], [[() => import('../src/dep'), dep]])",
    "test('a', () => {",
    "  const s: typeof depReal.load = spyOn(dep, 'load')",
  ])
  assert(typed?.code.includes('  assert.equal(read({} as Kind, save as depReal.Save), 1 as Other)'))
  const lastTyped = convert(`import { expect, it, vi } from 'vitest'
import * as dep from '../src/dep'
import { read, Kind } from '../src/a'
it('a', () => {
  vi.spyOn(dep, 'load')
  ;(dep.load as Mock<typeof dep.load>).mockClear()
  expect(read({} as Kind, {} as typeof dep)).toBe(1)
})
`)
  assert(lastTyped?.code.includes('  ;dep.load.calls.length = 0'))
  assert.deepEqual(lastTyped?.code.slice(2, 5), [
    "import type { Kind } from '../src/a'",
    'const dep = { load: spy(depReal.load) }',
    "const { read } = await mockImport(() => import('../src/a'), [[() => import('../src/dep'), dep]])",
  ])
  assert(lastTyped?.code.includes('  assert.equal(read({} as Kind, {} as typeof depReal), 1)'))
  // A key with no spy, and a different use of the namespace: the
  // mock object has each real export too.
  for (const use of ['read(dep.save)', 'read(dep)']) {
    const entire = convert(`import { expect, it, vi } from 'vitest'
import { read } from '../src/a'
import * as dep from '../src/dep'
it('a', () => {
  vi.spyOn(dep, 'load')
  expect(${use}).toBe(1)
})
`)
    assert.deepEqual(entire?.code.slice(1, 5), [
      "import * as depReal from '../src/dep'",
      '',
      'const dep = { ...depReal, load: spy(depReal.load) }',
      "const { read } = await mockImport(() => import('../src/a'), [[() => import('../src/dep'), dep]])",
    ])
  }
  // A name that is a type and a value: the type has the name, from
  // an import of the type with an other name.
  const dual = convert(`import { expect, it, vi } from 'vitest'
import Base, { read, Kind } from '../src/a'
import * as dep from '../src/dep'
it('a', () => {
  vi.spyOn(dep, 'load')
  expect(read(Kind, {} as Kind, Base, {} as Base)).toBe(1)
})
`)
  assert.deepEqual(dual?.code.slice(1, 8), [
    "import type { default as BaseType, Kind as KindType } from '../src/a'",
    "import * as depReal from '../src/dep'",
    '',
    'const dep = { load: spy(depReal.load) }',
    "const { default: Base, read, Kind } = await mockImport(() => import('../src/a'), [[() => import('../src/dep'), dep]])",
    'type Base = BaseType',
    'type Kind = KindType',
  ])
  // The spy stays, with a TODO: a name of a type that the file has,
  // a second import of the mocked module, and no module under test.
  for (const [imports, use] of [
    ["import { read, Kind } from '../src/a'\ntype KindType = 1", 'read(Kind, {} as Kind)'],
    ["import { read } from '../src/a'\nimport { save } from '../src/dep'", 'read(save)'],
    ["import { read } from 'a'", 'read()'],
    ["import a, * as all from '../src/a'", 'a(all.b)'],
    ["import * as a from '../src/a'", 'a.read({} as a.Kind)'],
  ]) {
    const kept = convert(`import { expect, it, vi } from 'vitest'
${imports}
import * as dep from '../src/dep'
it('a', () => {
  vi.spyOn(dep, 'load')
  expect(${use}).toBe(1)
})
`)
    assert(kept?.code.includes("  vi.spyOn(dep, 'load')"), use)
    assert.equal(kept?.todos.length, 1)
  }
})

test('vitest: mockClear as a statement forgets the calls', () => {
  const r = convert(`import { beforeEach, expect, it, vi } from 'vitest'
const o = { a: { b: vi.fn() } }
const s = vi.fn()
const made = vi.fn(() => 1)
beforeEach(() => {
  o.a.b.mockClear()
  o.a.b.mockReset()
  const same = o.a.b.mockClear()
  s.mockReset()
  made.mockReset()
})
it('a', () => {
  expect(o.a.b).not.toHaveBeenCalled()
})
`)
  assert.deepEqual(r?.code.slice(5, 6), ['  o.a.b.calls.length = 0'])
  // A spy with no implementation has none after the reset.
  assert(r?.code.join('\n').includes('  s.calls.length = 0\n  s.impl = undefined\n'))
  // A spy with an implementation has that one after the reset.
  assert(r?.code.join('\n').includes('  made.calls.length = 0\n  made.impl = () => 1\n'))
  assert(r?.code.includes('  o.a.b.mockReset()'))
  assert(r?.code.includes('  const same = o.a.b.mockClear()'))
  assert.equal(r?.todos.length, 2)
})

test('vitest: an implementation on a later line becomes an assignment to impl', () => {
  const r = convert(`import { beforeEach, expect, it, vi } from 'vitest'
const s = vi.fn()
const o = { a: { b: vi.fn() } }
beforeEach(() => {
  s.mockReturnValue({ a: 1 })
  o.a.b.mockResolvedValue(2)
  s.mockRejectedValue(new Error('x'))
  s.mockImplementation(() => 1)
  s.mockReturnValueOnce(1)
  s.mockReturnValueOnce({ a: 1 }).mockResolvedValueOnce(2)
  s.mockImplementationOnce(() => 2).mockReturnValue(3)
  vi.spyOn(o.a, 'b').mockReturnValueOnce(5).mockRejectedValueOnce(6)
  vi.spyOn(o.a, 'b').mockReturnValueOnce(5).mockReturnValue(6)
  make().mockReturnValueOnce(1)
  s.mockResolvedValue()
  const same = s.mockReturnValue(1)
  s.mockReset()
})
it('a', () => {
  expect(s).not.toHaveBeenCalled()
})
`)
  assert.deepEqual(r?.code.slice(4, 16), [
    '  s.impl = () => ({ a: 1 })',
    '  o.a.b.impl = async () => 2',
    "  s.impl = async () => { throw new Error('x') }",
    '  s.impl = () => 1',
    // A `Once` call adds a function to `next` of the spy.
    '  s.next.push(() => 1)',
    '  s.next.push(() => ({ a: 1 }), async () => 2)',
    '  s.next.push(() => 2)',
    '  s.impl = () => 3',
    "  spyOn(o.a, 'b').next.push(() => 5, async () => { throw 6 })",
    // A new spy with a `Once` call and one more: not certain.
    '  // TODO(ubq): A spy gets its implementation as an argument: spy(impl),',
    '  // spyOn(object, key, impl). To change it later: s.impl = () => value.',
    '  // For a different result in each call: spy.results(a, b), or for an',
  ])
  for (const kept of [
    "  spyOn(o.a, 'b').mockReturnValueOnce(5).mockReturnValue(6)",
    '  make().mockReturnValueOnce(1)',
    '  s.mockResolvedValue()',
    '  const same = s.mockReturnValue(1)',
    // The reset of a spy in a file with `Once` calls.
    '  s.next.length = 0',
  ])
    assert(r?.code.includes(kept), kept)
  assert.equal(r?.todos.length, 4)
})

test('mockImport lists only the imports that reach a mocked module', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const files: Record<string, string> = {
    'logger.ts': 'export const debug = { error: (..._args: unknown[]): void => {} }\n',
    'safe.ts': "import { debug } from './logger'\nexport const safe = (fn: () => void): void => fn()\n",
    'dep.ts': "export const start = (): string => 'real'\n",
    'subject.ts': "import { start } from './dep'\nimport { safe } from './safe.js'\nexport const run = () => start()\n",
    'two.test.ts': `import { expect, test, vi } from 'vitest'
import * as dep from './dep'
import { run } from './subject'
import { debug } from './logger'

test('a', () => {
  vi.spyOn(dep, 'start')
  run()
  expect(dep.start).toHaveBeenCalled()
  expect(debug).toBeTruthy()
})
`,
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(p.dir, name), text)
  p.ubq('convert', 'two.test.ts')
  assert.deepEqual(readFileSync(join(p.dir, 'two.test.ts'), 'utf8').split('\n').slice(0, 6), [
    "import { assert, mockImport, spy, spyOn, test } from 'ubqtest'",
    "import * as depReal from './dep'",
    "import { debug } from './logger'",
    '',
    'const dep = { start: spy(depReal.start) }',
    "const { run } = await mockImport(() => import('./subject'), [[() => import('./dep'), dep]])",
  ])

  // Each import that the command cannot follow reaches the mock.
  const from = join(p.dir, 'two.test.ts')
  mkdirSync(join(p.dir, 'node_modules/pkg'))
  mkdirSync(join(p.dir, 'linked'))
  symlinkSync(join(p.dir, 'linked'), join(p.dir, 'node_modules/linked'), 'junction')
  mkdirSync(join(p.dir, 'lib'))
  writeFileSync(join(p.dir, 'lib/index.ts'), "import './cycle.ts'\n")
  writeFileSync(join(p.dir, 'lib/cycle.ts'), "import '../lib'\nimport 'node:fs'\nimport 'pkg'\n")
  writeFileSync(join(p.dir, 'uses.ts'), "import 'fs'\nimport('@scope/none/x')\n")
  writeFileSync(join(p.dir, 'link.ts'), "require('linked')\n")
  const lists = new Map<string, string[]>()
  const reaches = (specifier: string, mocks: string[]) => reachesMock(from, specifier, mocks, lists)
  assert.deepEqual(
    [
      reaches('./lib', ['./dep']),
      reaches('./lib', ['./none']),
      reaches('./lib', ['pkg']),
      reaches('./uses', ['node:fs']),
      reaches('./uses', ['./dep']),
      reaches('./link', ['./dep']),
      reaches('./none', ['./dep']),
      reaches('./logger.js', ['./dep']),
      reachesMock(from, './lib', ['./dep']),
    ],
    [false, true, true, true, true, true, true, false, false],
  )
})

test('a test file that imports test from a local module converts as the tool of that module', () => {
  const p = project()
  const files: Record<string, string> = {
    // The local module of Playwright Test, and a module that gives
    // its names again.
    'fixtures.ts': `import { test as base } from '@playwright/test';
export { expect } from '@playwright/test';
export const test = base.extend<{ n: number }>({ n: async ({}, use) => { await use(1); } });
`,
    'deep.ts': "export * from './fixtures';\n",
    'one.test.ts': `import { test, expect } from './fixtures';
test('x', async ({ n }) => {
  expect(n).toBe(1);
});
`,
    'two.test.ts': "import { test, expect } from './deep';\ntest('x', () => {\n  expect(1).toBe(1);\n});\n",
    // Two modules that import each other, with a tool and with none.
    'cycle.ts': "import './loop';\nexport { expect, it } from 'vitest';\n",
    'loop.ts': "import './cycle';\n",
    'cycle.test.ts': "import { expect, it } from './loop';\nit('x', () => {\n  expect(1).toBe(1);\n});\n",
    'none.ts': "import './empty';\nimport 'node:path';\nexport const test = (name: string, fn: () => void) => fn();\n",
    'empty.ts': "import './none';\n",
    'none.test.ts': "import { test } from './none';\ntest('x', () => {\n  expect(1).toBe(1);\n});\n",
    // A name that is not of a test tool: the command does not read
    // the module.
    'other.test.ts':
      "import { test, check } from './fixtures';\nimport type { describe } from './fixtures';\nimport it from './fixtures';\ntest('x', () => {\n  expect(check).toBe(1);\n});\n",
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(p.dir, name), text)
  const out = p.ubq('convert', 'one.test.ts', 'two.test.ts', 'cycle.test.ts', 'none.test.ts', 'other.test.ts').out
  assert.contains(out, 'converted one.test.ts (playwright)')
  assert.contains(out, 'converted two.test.ts (playwright)')
  assert.contains(out, 'converted cycle.test.ts (vitest)')
  assert.contains(out, 'none.test.ts (jest), other.test.ts (jest)')
  const read = (name: string) => readFileSync(join(p.dir, name), 'utf8').split('\n')
  assert.deepEqual(read('one.test.ts'), [
    "import { assert, test } from 'ubqtest';",
    '// TODO(ubq): ubq has no fixtures. The page is: const page = await',
    "// browser(), from 'ubqtest/browser'. The context is page.context(), the",
    "// request is page.request, and baseURL is an export of 'ubqtest/browser'.",
    '// For a fixture of the project, call a function in the test.',
    "test('x', async ({ n }) => {",
    '  assert.equal(n, 1);',
    '});',
    '',
  ])
  assert.deepEqual(read('two.test.ts').slice(0, 2), ["import { assert, test } from 'ubqtest';", "test('x', () => {"])
  assert.deepEqual(read('cycle.test.ts').slice(0, 2), ["import { assert, test } from 'ubqtest';", "test('x', () => {"])
  assert.equal(read('none.test.ts')[1], "import { test as testCase } from './none';")
})

test('vitest: vi.mock with a factory becomes a mock object of mockImport', () => {
  const r = convert(`import * as core from 'core'
import run, { other } from 'server'
import { beforeEach, expect, it, vi } from 'vitest'
import { hook } from '../src/hook'

vi.mock('core', async importOriginal => {
  const mod = await importOriginal()
  return {
    ...(mod as any),
    send: vi.fn(),
    getClient: vi.fn(),
  }
})
vi.mock('server', async () => ({ ...(await vi.importActual('server')), default: vi.fn(() => 1) }))
vi.mock('../src/some-utils.ts', () => ({ extract: vi.fn() }))

beforeEach(() => {
  vi.mocked(run).mockClear()
  ;(core.getClient as any).mockReturnValue({ a: 1 })
  vi.mocked(core.send).mockImplementation(() => 'id')
})
it('a', () => {
  hook(other)
  expect(vi.mocked(run)).toHaveBeenCalled()
  expect(core.send).toHaveBeenCalledTimes(1)
})
`)
  assert.deepEqual(r?.code, [
    "import { other } from 'server'",
    "import { assert, beforeEach, mockImport, spy, test } from 'ubqtest'",
    '',
    'const core = {',
    '    send: spy(),',
    '    getClient: spy(),',
    '  }',
    'const serverMock = { default: spy(() => 1) }',
    'const { default: run } = serverMock',
    'const someUtilsMock = { extract: spy() }',
    '',
    "const { hook } = await mockImport(() => import('../src/hook'), [[() => import('core'), core], [() => import('server'), serverMock], [() => import('../src/some-utils.ts'), someUtilsMock]])",
    '',
    'beforeEach(() => {',
    '  run.calls.length = 0',
    '  ;core.getClient.impl = () => ({ a: 1 })',
    "  core.send.impl = () => 'id'",
    '})',
    "test('a', () => {",
    '  hook(other)',
    '  assert(run.calls.length > 0)',
    '  assert.wasCalledTimes(core.send, 1)',
    '})',
  ])
  assert.equal(r?.todos.length, 0)
  // An import of only types of the replaced module stays.
  const typed = convert(`import type { Kind } from 'dep'
import { expect, it, vi } from 'vitest'
import { read } from '../src/a'
vi.mock('dep', () => ({ a: 1 }))
it('a', () => {
  expect(read({} as Kind)).toBe(1)
})
`)
  assert.deepEqual(typed?.code.slice(0, 4), [
    "import type { Kind } from 'dep'",
    "import { assert, mockImport, test } from 'ubqtest'",
    'const depMock = { a: 1 }',
    '',
  ])
  // A type of the replaced module stays in its import.
  const kind = convert(`import { a, Kind, type Other } from './dep'
import { expect, it, vi } from 'vitest'
import { read } from '../src/a'
vi.mock('./dep', () => ({ a: 1 }))
it('a', () => {
  expect(read(a as Kind)).toBe(1 as Other)
})
`)
  assert.deepEqual(kind?.code.slice(0, 4), [
    "import type { Kind, Other } from './dep'",
    "import { assert, mockImport, test } from 'ubqtest'",
    'const depMock = { a: 1 }',
    'const { a } = depMock',
  ])
  // The call stays, with a TODO, for each of these forms.
  const keeps = (mock: string, imports = '', use = 'read()'): void => {
    const kept = convert(`import { expect, it, vi } from 'vitest'
import { read } from '../src/a'
${imports}
${mock}
it('a', () => {
  expect(${use}).toBe(1)
})
`)
    assert(kept?.code.includes(mock.split('\n')[0]!), mock)
  }
  keeps("vi.mock('dep')")
  keeps('vi.mock(name, () => ({ a: 1 }))')
  keeps("vi.mock('dep', () => ({ a: 1 }), 1)")
  keeps("vi.mock('dep', ({ a }) => ({ a }))")
  keeps("vi.mock('dep', () => make())")
  keeps("vi.mock('dep', () => {\n  run()\n  return { a: 1 }\n})")
  keeps("vi.mock('dep', () => {\n  const a = 1\n  return { a }\n})")
  keeps("vi.mock('dep', () => {\n  const a = vi.importActual('dep')\n})")
  keeps("vi.mock('dep', () => ({ ...other, a: 1 }))")
  keeps("vi.mock('dep', async () => ({ ...(await vi.importActual('dep')), ...(await vi.importActual('dep')), a: 1 }))")
  // A factory with only the real module replaces nothing.
  const empty = convert(`import { expect, it, vi } from 'vitest'
import { read } from '../src/a'
vi.mock('dep', async () => {
  const actual = await vi.importActual('dep')
  return { ...actual }
})
it('a', () => {
  expect(read()).toBe(1)
})
`)
  assert.deepEqual(empty?.code.slice(0, 3), [
    "import { assert, test } from 'ubqtest'",
    "import { read } from '../src/a'",
    "test('a', () => {",
  ])
  keeps("vi.mock('dep', () => ({ [key]: 1 }))")
  keeps("vi.mock('dep', () => ({ __esModule: true, a: 1 }))")
  keeps("vi.mock('dep', () => ({ a: 1 }))\nvi.mock('dep', () => ({ b: 1 }))")
  keeps("vi.mock('./1', () => ({ a: 1 }))")
  keeps("vi.mock('dep', () => ({ a: 1 }))\nconst depMock = 1")
  keeps("vi.mock('dep', () => ({ a: 1 }))\nvi.hoisted(() => setup())")
  keeps("vi.mock('dep', () => ({ a: 1, h }))\nconst h = vi.hoisted(() => 1)")
  // The imports of the replaced module.
  keeps("vi.mock('dep', () => ({ a: 1 }))", "import * as dep from 'dep'", 'read(dep.b)')
  keeps("vi.mock('dep', () => ({ a: 1 }))", "import d, * as dep from 'dep'", 'read(d, dep.a)')
  keeps("vi.mock('dep', () => ({ a: 1 }))", "import d, { a } from 'dep'", 'read(d, a)')
  keeps("vi.mock('dep', () => ({ a: 1 }))", "import { a } from 'dep'\nimport { a as b } from 'dep'", 'read(a, b)')
  keeps("vi.mock('./dep', () => ({ a: 1 }))", "import { a, b } from './dep'", 'read(a, b)')
  keeps("vi.mock('dep', () => ({ a: 1 }))", "import * as dep from 'dep'", "read(vi.spyOn(dep, 'b'))")
  // Code between the imports and the last vi.mock call that uses a
  // name of the new instance, also with an import below the call.
  keeps("const now = read()\nvi.mock('dep', () => ({ a: 1 }))")
  const early = convert(`import { expect, it, vi } from 'vitest'
const now = read()
vi.mock('dep', () => ({ a: 1 }))
import { read } from '../src/a'
it('a', () => {
  expect(read()).toBe(1)
})
`)
  assert(early?.code.includes("vi.mock('dep', () => ({ a: 1 }))"))
})

test('vitest: vi.hoisted at the top level becomes a call in its place', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
import { hook } from '../src/hook'
const mocks = vi.hoisted(() => ({ flush: vi.fn() }))
const { a, b: c } = await vi.hoisted(async () => ({ a: vi.fn(), b: 1 }))
vi.mock('core', () => ({ flush: mocks.flush, a }))
it('a', () => {
  mocks.flush.mockReturnValue(c)
  expect(hook()).toBe(1)
})
`)
  assert.deepEqual(r?.code, [
    "import { assert, mockImport, spy, test } from 'ubqtest'",
    'const mocks = (() => ({ flush: spy() }))()',
    'const { a, b: c } = await (async () => ({ a: spy(), b: 1 }))()',
    'const coreMock = { flush: mocks.flush, a }',
    '',
    "const { hook } = await mockImport(() => import('../src/hook'), [[() => import('core'), coreMock]])",
    "test('a', () => {",
    '  mocks.flush.impl = () => c',
    '  assert.equal(hook(), 1)',
    '})',
  ])
  // The call stays, with a TODO: a statement with no name, a
  // parameter, two names in one statement, and a name that code
  // before the statement has.
  for (const kept of [
    'vi.hoisted(() => setup())',
    'const h = vi.hoisted(x => 1)',
    'const h = vi.hoisted(() => 1), g = 2',
    'const use = () => h\nconst h = vi.hoisted(() => 1)',
  ]) {
    const r = convert(`import { expect, it, vi } from 'vitest'
${kept}
it('a', () => {
  expect(1).toBe(1)
})
`)
    assert(r?.code.includes(kept.split('\n').at(-1)!), kept)
  }
})

test('vitest: an each table with a cast, and a table that a name declares', () => {
  const r = convert(`import { expect, it } from 'vitest'
const table = [
  ['a', {}, 1],
  ['b', {}, 2],
] as const
const two = 1
it.each(table)('%s', (_: string, headers, items) => {
  expect(headers).toBe(items)
})
it.each(['on', 'off'] as const)('binds %s', name => {
  expect(name).toBe(1)
})
it.each([[{}, 1]] as [object, number][])('reads %j', (a, b) => {
  expect(a).toBe(b)
})
it.each(other)('x %s', a => {
  expect(a).toBe(1)
})
it.each(two)('y %s', a => {
  expect(a).toBe(1)
})
`)
  const code = r?.code.join('\n') ?? ''
  assert.contains(code, 'for (const [_, headers, items] of table) test(`${_}`, () => {')
  assert.contains(code, "for (const name of ['on', 'off'] as const) test(`binds ${name}`, () => {")
  assert.contains(
    code,
    'for (const [a, b] of [[{}, 1]] as [object, number][]) test(`reads ${JSON.stringify(a)}`, () => {',
  )
  // A name with no declaration in the file, and a name of a value
  // that is not an array.
  assert.contains(code, "it.each(other)('x %s', a => {")
  assert.contains(code, "it.each(two)('y %s', a => {")
})

test('vitest: onTestFinished becomes cleanup', () => {
  const r = convert(`import { expect, it, onTestFinished } from 'vitest'
it('a', () => {
  onTestFinished(() => close())
  onTestFinished(close)
  onTestFinished(ctx => close(ctx))
  onTestFinished(close, 100)
  expect(1).toBe(1)
})
`)
  assert.deepEqual(r?.code.slice(0, 5), [
    "import { assert, cleanup, test } from 'ubqtest'",
    "import { onTestFinished } from 'vitest'",
    "test('a', () => {",
    '  cleanup(() => close())',
    '  cleanup(close)',
  ])
  assert.equal(r?.todos.length, 2)
  // A file with the name cleanup keeps the call.
  const own = convert(`import { expect, it, onTestFinished } from 'vitest'
const cleanup = 1
it('a', () => {
  onTestFinished(() => close())
  expect(cleanup).toBe(1)
})
`)
  assert(own?.code.includes('  onTestFinished(() => close())'))
})

test('vitest: waitUntil as a statement becomes assert.eventually', () => {
  const lines = [
    'await vi.waitUntil(() => ready, { ...options })',
    'await vi.waitUntil(() => ready, limit)',
    'const value = await vi.waitUntil(() => ready)',
    'await vi.waitUntil(ready)',
    'await vi.waitUntil(() => ready, 1, 2)',
    'await vi.waitUntil(n => ready)',
    'vi.waitUntil(() => ready)',
  ]
  const r = convert(`import { expect, it, vi } from 'vitest'
it('a', async () => {
  await vi.waitUntil(() => events.some(e => e.type === 'x'), { timeout: 1000, interval: 20 })
  await vi.waitUntil(async () => ready)
  await vi.waitUntil(() => ready, 500)
  await vi.waitUntil(() => ready, { timeout: 5_000 })
  ${lines.join('\n  ')}
  expect(1).toBe(1)
})
`)
  assert.deepEqual(r?.code.slice(3, 7), [
    "  await assert.eventually(() => events.some(e => e.type === 'x'), value => !!value)",
    '  await assert.eventually(async () => ready, value => !!value)',
    '  await assert.eventually(() => ready, value => !!value)',
    // A limit above the 2000 ms of assert.eventually is an option.
    '  await assert.eventually(() => ready, value => !!value, { timeout: 5_000 })',
  ])
  for (const line of lines) assert(r?.code.includes(`  ${line}`), line)
  // With fake timers, vitest moves the clock in each check.
  const fake = convert(`import { expect, it, vi } from 'vitest'
it('a', async () => {
  vi.useFakeTimers({ now: 1 })
  await vi.waitUntil(() => ready)
  expect(1).toBe(1)
})
`)
  assert(fake?.code.includes('  await vi.waitUntil(() => ready)'))
})

test('vitest: a dynamic import in a file with mocks becomes mockImport', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'

vi.mock('pkg', async () => {
  const actual = await import('pkg')
  return { ...actual, send: vi.fn() }
})
vi.mock('../src/dep', () => ({ dep: vi.fn(() => 1) }))

const { top } = await import('../src/top')

it('a', async () => {
  const { run } = await import('../src/run')
  const { parse } = await import('other')
  expect(run()).toBe(top)
})
`)
  const mocks = "[[() => import('pkg'), pkgMock], [() => import('../src/dep'), depMock]]"
  assert.deepEqual(r?.code, [
    "import { assert, mockImport, spy, test } from 'ubqtest'",
    '',
    'const pkgMock = { send: spy() }',
    'const depMock = { dep: spy(() => 1) }',
    '',
    `const { top } = await mockImport(() => import('../src/top'), ${mocks})`,
    '',
    "test('a', async () => {",
    `  const { run } = await mockImport(() => import('../src/run'), ${mocks})`,
    // An import of a package stays.
    "  const { parse } = await import('other')",
    '  assert.equal(run(), top)',
    '})',
  ])
  const kept = (source: string): void => {
    const r = convert(`import { expect, it, vi } from 'vitest'\n${source}\nit('a', () => {\n  expect(1).toBe(1)\n})\n`)
    assert.contains(r?.code.join('\n') ?? '', 'vi.mock(', source)
  }
  // The real module of a different module in a factory.
  kept("vi.mock('pkg', async () => {\n  const actual = await import('other')\n  return { ...actual }\n})")
  // An import of a replaced module, and one with no literal.
  kept("vi.mock('pkg', () => ({ a: vi.fn() }))\nconst pkg = await import('pkg')")
  kept("vi.mock('pkg', () => ({ a: vi.fn() }))\nconst x = await import(name)")
  // An import at the top level before the mock objects.
  kept("const x = await import('../src/x')\nvi.mock('pkg', () => ({ a: vi.fn() }))")
  // A key that the factory does not have, of a replaced namespace.
  kept("import * as pkg from 'pkg'\nvi.mock('pkg', () => ({ a: vi.fn() }))\nconst x = pkg.other")
  // A file with a require call.
  kept("vi.mock('pkg', () => ({ a: vi.fn() }))\nconst x = require('../src/x')")
})

test('vitest: the mockImport line ends with a semicolon before code that starts with a parenthesis', () => {
  const lines = (source: string): string[] => convert(source)?.code ?? []
  const spied = lines(`import { expect, it, vi } from 'vitest'
import * as dep from '../src/dep'
import { read } from '../src/a'

// The next statement starts with a parenthesis.
(globalThis as { x?: number }).x = 1
it('a', () => {
  vi.spyOn(dep, 'load')
  expect(read()).toBe(1)
})
`)
  assert.contains(
    spied,
    "const { read } = await mockImport(() => import('../src/a'), [[() => import('../src/dep'), dep]]);",
  )
  const factory = lines(`import { expect, it, vi } from 'vitest'
import { read } from '../src/a'
vi.mock('../src/dep', () => ({ load: vi.fn() }));
[1].forEach(n => n)
it('a', () => {
  expect(read()).toBe(1)
})
`)
  assert.contains(
    factory,
    "const { read } = await mockImport(() => import('../src/a'), [[() => import('../src/dep'), depMock]]);",
  )
  const last = lines(`import { expect, it, vi } from 'vitest'
import { read } from '../src/a';
import * as dep from '../src/dep';
(globalThis as { x?: number }).x = 1
it('a', () => {
  vi.spyOn(dep, 'load')
  expect(read()).toBe(1)
})
`)
  assert.contains(
    last,
    "const { read } = await mockImport(() => import('../src/a'), [[() => import('../src/dep'), dep]]);",
  )
})

test('vitest: a replaced namespace with other uses keeps the real module in its mock object', () => {
  const source = (
    more: string,
    body = '{ ...actual, send: vi.fn() }',
  ): string => `import { expect, it, vi } from 'vitest'
import * as core from 'core'
import { run } from '../src/run'
${more}
vi.mock('core', async () => {
  const actual = await vi.importActual('core')
  return ${body}
})

it('a', () => {
  vi.spyOn(core, 'other')
  const scope: core.Scope = core.getScope()
  expect(run(scope, {} as typeof core)).toBe(core.send)
})
`
  const r = convert(source(''))
  assert.deepEqual(r?.code, [
    "import { assert, mockImport, spy, spyOn, test } from 'ubqtest'",
    "import * as coreReal from 'core'",
    '',
    'const core = { ...coreReal, send: spy() }',
    '',
    "const { run } = await mockImport(() => import('../src/run'), [[() => import('core'), core]])",
    '',
    "test('a', () => {",
    "  spyOn(core, 'other')",
    '  const scope: coreReal.Scope = core.getScope()',
    '  assert.equal(run(scope, {} as typeof coreReal), core.send)',
    '})',
  ])
  // The namespace only in a type, and for a key of the factory.
  const typed = convert(`import { expect, it, vi } from 'vitest'
import * as core from 'core'
import { run } from '../src/run'
vi.mock('core', async () => ({ ...(await vi.importActual('core')), send: vi.fn() }))
it('a', () => {
  expect(run({} as typeof core)).toBe(core.send)
})
`)
  assert.contains(typed?.code ?? [], 'const core = { ...coreReal, send: spy() }')
  assert.contains(typed?.code ?? [], '  assert.equal(run({} as typeof coreReal), core.send)')
  // A namespace import of only the types is not the mock object.
  const types = convert(`import { expect, it, vi } from 'vitest'
import type * as Core from 'core'
import { run } from '../src/run'
vi.mock('core', async () => ({ ...(await vi.importActual<typeof Core>('core')), send: vi.fn() }))
it('a', () => {
  expect(run({} as typeof Core)).toBe(1)
})
`)
  assert.contains(types?.code ?? [], "import type * as Core from 'core'")
  assert.contains(types?.code ?? [], 'const coreMock = { send: spy() }')
  // A factory with only the real module.
  assert.contains(convert(source('', '{ ...actual }'))?.code ?? [], 'const core = { ...coreReal }')
  // A file that has the name of the real module, and a factory
  // with no real module: the call stays.
  assert.contains(convert(source('const coreReal = 1'))?.code ?? [], "vi.mock('core', async () => {")
  assert.contains(convert(source('', '{ send: vi.fn() }'))?.code ?? [], "vi.mock('core', async () => {")
})

test('vitest: a factory value that reads the real module gets an import of it', () => {
  const source = (imports: string, more = ''): string => `import { expect, it, vi } from 'vitest'
import { run } from '../src/run'
${imports}
${more}
vi.mock('../src/utils', async importOriginal => {
  const actual = await importOriginal()
  return { ...actual, format: vi.fn(actual.format), actual: 1 }
})
it('a', () => {
  expect(run()).toBe(utils.format)
})
`
  const named = convert(source("import { format as utils } from '../src/utils'").replace('utils.format', 'utils'))
  assert.contains(named?.code ?? [], "import * as utilsReal from '../src/utils'")
  assert.contains(named?.code ?? [], 'const utilsMock = { format: spy(utilsReal.format), actual: 1 }')
  // The namespace import of the module is the real module.
  const whole = convert(source("import * as utils from '../src/utils'"))
  assert.contains(whole?.code ?? [], "import * as utilsReal from '../src/utils'")
  assert.contains(whole?.code ?? [], 'const utils = { ...utilsReal, format: spy(utilsReal.format), actual: 1 }')
  // A file that has the name of the real module keeps the call.
  const kept = convert(source("import * as utils from '../src/utils'", 'const utilsReal = 1'))
  assert.contains(kept?.code ?? [], "vi.mock('../src/utils', async importOriginal => {")
})

test('vitest: a constant with a matcher becomes a pattern', () => {
  const source = (more = ''): string => `import { expect, it, vi } from 'vitest'
import { run } from '../src/run'
const ATTR = { seq: { value: expect.any(Number), type: 'integer' } }
const ID = expect.any(String)
const PART = expect.objectContaining({ a: 1 })
it('a', () => {
  const fn = vi.fn()
  expect(run()).toEqual({ ...ATTR, a: 1 })
  expect(run()).toEqual({ id: ID, part: PART })
  expect(fn).toHaveBeenCalledWith(ATTR, 1)
  expect(run()).not.toEqual(ATTR)
  expect(run()).toMatchObject({ attrs: ATTR })
  ${more}
})
`
  const code = convert(source())?.code ?? []
  assert.deepEqual(code.slice(2, 5), [
    "const ATTR = { seq: { value: any.number, type: 'integer' } }",
    'const ID = any.string',
    'const PART = any.objectWith({ a: 1 })',
  ])
  assert.deepEqual(code.slice(7, 12), [
    '  assert.matchOnly(run(), { ...ATTR, a: 1 })',
    '  assert.matchOnly(run(), { id: ID, part: PART })',
    '  assert(fn.calls.some(call => isMatchOnly(call.args, [ATTR, 1])))',
    '  assert(!isMatchOnly(run(), ATTR))',
    '  assert.match(run(), { attrs: ATTR })',
  ])
  // A use that is not in a pattern: the matcher stays, with a TODO.
  const other = convert(source('expect(run().seq).toBe(ATTR.seq)'))?.code ?? []
  assert.contains(other, "const ATTR = { seq: { value: expect.any(Number), type: 'integer' } }")
  assert.contains(other, 'const ID = any.string')
  // A second value with the name.
  const twice = convert(source('const ID = 1'))?.code ?? []
  assert.contains(twice, 'const ID = expect.any(String)')
})

test('vitest: toHaveProperty with a value compares the value at the key', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', () => {
  expect(o).toHaveProperty('a', 1)
  expect(o).not.toHaveProperty('a', { b: 1 })
  expect(o).toHaveProperty('a')
})
`)
  assert.deepEqual(r?.code.slice(1, 6), [
    "test('a', () => {",
    "  assert.deepEqual(Object(o)['a'], 1)",
    "  assert(!isDeepEqual(Object(o)['a'], { b: 1 }))",
    "  assert(Reflect.has(Object(o), 'a'))",
    '})',
  ])
  assert.equal(r?.todos.length, 0)
})

test('vitest: resolves.toMatch checks the value of the promise', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', async () => {
  await expect(p).resolves.toMatch(/b/)
  await expect(p).resolves.toMatch('b')
  await expect(p).resolves.not.toMatch(/b/)
  await expect(p).rejects.toMatch(/b/)
})
`)
  assert.deepEqual(r?.code.slice(3, 6), [
    '  assert.match(await p, /b/)',
    "  assert.contains(await p, 'b')",
    '  assert(!(await p).match(/b/))',
  ])
  assert.equal(r?.code.at(-2), '  await expect(p).rejects.toMatch(/b/)')
  assert.equal(r?.todos.length, 1)
})

test('vitest: toMatch with the name of a constant of the file', () => {
  const r = convert(`import { expect, it } from 'vitest'
import { OTHER } from './other'
const TEXT = 'b'
let later = /b/
it('a', () => {
  const re = /b/i
  const made = new RegExp('b')
  expect(v).toMatch(re)
  expect(v).not.toMatch(made)
  expect(v).toMatch(TEXT)
  expect(v).toMatch(new RegExp(TEXT))
  expect(v).toMatch(OTHER)
  expect(v).toMatch(later)
})
`)
  const code = r?.code ?? []
  assert.deepEqual(
    code.slice(code.indexOf("  const made = new RegExp('b')") + 1, -1).filter(l => !l.includes('//')),
    [
      '  assert.match(v, re)',
      '  assert(!v.match(made))',
      '  assert.contains(v, TEXT)',
      '  assert.match(v, new RegExp(TEXT))',
      '  expect(v).toMatch(OTHER)',
      '  expect(v).toMatch(later)',
    ],
  )
})

test('vitest: stringMatching and objectContaining of a value, and a matcher as the value of toHaveProperty', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
it('a', () => {
  const fn = vi.fn()
  expect(s).toEqual({ id: expect.any(String), at: expect.stringMatching(year), t: expect.stringMatching(/x/) })
  expect(o).toHaveProperty('at', expect.any(String))
  expect(o).not.toHaveProperty('at', { a: expect.any(String) })
  expect(fn).toHaveBeenCalledWith('x', expect.objectContaining(metric))
  expect(s).toEqual(expect.objectContaining(metric))
  expect(s).toMatchObject({ a: expect.objectContaining(metric) })
})
`)
  assert.deepEqual(r?.code.slice(3), [
    '  assert.matchOnly(s, { id: any.string, at: new RegExp(year), t: /x/ })',
    "  assert.match(Object(o)['at'], any.string)",
    "  assert(!isMatchOnly(Object(o)['at'], { a: any.string }))",
    "  assert(fn.calls.some(call => isMatchOnly(call.args, ['x', any.objectWith(metric)])))",
    '  assert.matchOnly(s, any.objectWith(metric))',
    // any.objectWith compares each value of its keys exactly.
    '  assert.match(s, { a: any.objectWith(metric) })',
    '})',
  ])
  // A file with its own value `any` keeps the matcher.
  const own = convert(`import { expect, it } from 'vitest'
const any = 1
it('a', () => {
  expect(s).toEqual({ a: expect.objectContaining(metric), any })
})
`)
  assert.contains(own?.code ?? [], '  assert.deepEqual(s, { a: expect.objectContaining(metric), any })')
})

test('vitest: toHaveProperty with dots in the key checks the one key and the path', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', () => {
  expect(span.attributes).not.toHaveProperty('sentry.replay_id')
  expect(a?.b!.c).toHaveProperty("http.header.x-for")
  expect(call).toHaveProperty('message.parameter.0')
  expect(o).toHaveProperty('x-a.y-b.c')
  expect(f(x).attributes).not.toHaveProperty('a.b')
  expect(o).toHaveProperty('a.b', 1)
  expect(o).toHaveProperty('a[0].b')
})
`)
  assert.deepEqual(
    r?.code.slice(3).filter(line => !line.includes('//')),
    [
      "  assert(!(Reflect.has(Object(span.attributes), 'sentry.replay_id') || Reflect.has(Object(Object(span.attributes).sentry), 'replay_id')))",
      "  assert(Reflect.has(Object(a?.b!.c), 'http.header.x-for') || Reflect.has(Object(Object(a?.b!.c).http?.header), 'x-for'))",
      "  assert(Reflect.has(Object(call), 'message.parameter.0') || Reflect.has(Object(Object(call).message?.parameter), '0'))",
      "  assert(Reflect.has(Object(o), 'x-a.y-b.c') || Reflect.has(Object(Object(o)['x-a']?.['y-b']), 'c'))",
      // The subject would run two times.
      "  expect(f(x).attributes).not.toHaveProperty('a.b')",
      "  assert.deepEqual(Reflect.has(Object(o), 'a.b') ? Object(o)['a.b'] : Object(o)?.a?.b, 1)",
      // An index.
      "  expect(o).toHaveProperty('a[0].b')",
      '})',
    ],
  )
})

test('the converted check of a key with dots passes for one key and for a path', () => {
  const has = (x: unknown): boolean => Reflect.has(Object(x), 'a.b') || Reflect.has(Object(Object(x).a), 'b')
  assert(has({ 'a.b': 1 }))
  assert(has({ a: { b: undefined } }))
  assert(!has({ a: {} }))
  assert(!has({ b: 1 }))
  assert(!has(undefined))
})

test('vitest: more tables of each: a name with two declarations, mixed values, and a key that the test does not read', () => {
  const r = convert(`import { describe, expect, it, test } from 'vitest'
describe('a', () => {
  const cases: Case[] = [['x', 1], ['y', 2]]
  test.each(cases)('%s', (_, n) => {
    expect(n).toBe(1)
  })
})
describe('b', () => {
  const cases: Case[] = [['z', 3]]
  test.each(cases)('%s', (_, n) => {
    expect(n).toBe(3)
  })
  it.each([1, null, Symbol('s'), { foo: 'bar' }])('value %s', value => {
    expect(f(value)).toBe(1)
  })
  it.each([{ off: true }, { on: true }] as const)('no warning for %j', options => {
    expect(f(options)).toBe(1)
  })
  it.each([
    { kind: 'empty', content: '' },
    { kind: 'bad', content: 'x' },
  ])('sets no age for $kind', ({ content }) => {
    expect(f(content)).toBe(1)
  })
  const pairs: [string, string][] = [['a', 'b'], ['c', 'd']]
  it.each(pairs)('filters %s (matches "%s")', name => {
    expect(f(name)).toBe(1)
  })
})
`)
  const code = (r?.code ?? []).filter(line => /\beach\b|^ *for \(|^ *\]\) test/.test(line))
  assert.deepEqual(code, [
    '  for (const [_, n] of cases) test(`${_}`, () => {',
    '  for (const [_, n] of cases) test(`${_}`, () => {',
    "  for (const [i, value] of [1, null, Symbol('s'), { foo: 'bar' }].entries()) test(`value ${i}`, () => {",
    '  for (const options of [{ off: true }, { on: true }] as const) test(`no warning for ${JSON.stringify(options)}`, () => {',
    '  for (const { content, kind } of [',
    '  ]) test(`sets no age for ${kind}`, () => {',
    '  for (const [i, [name]] of pairs.entries()) test(`filters ${name} (matches "${i}")`, () => {',
  ])
  // A key with the name of a value that the test reads gets an other name.
  const own = convert(`import { expect, it } from 'vitest'
const kind = 1
it.each([{ kind: 'empty', content: '' }])('the test has its own $kind', ({ content }) => {
  expect(f(content)).toBe(kind)
})
`)
  assert.contains(
    own?.code ?? [],
    "for (const { content, kind: kind_ } of [{ kind: 'empty', content: '' }]) test(`the test has its own ${kind_}`, () => {",
  )
  // The one declaration of the table, in an export.
  const exported = convert(`import { it } from 'vitest'
export const rows = [[1], [2]]
it.each(rows)('%s', a => {})
`)
  assert.contains(exported?.code ?? [], 'for (const [a] of rows) test(`${a}`, () => {})')
})

test('vitest: a Once call on the line that makes a spy with a name', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
it('a', () => {
  const cb = vi.fn().mockImplementationOnce(v => v)
  const two = vi
    .fn()
    .mockReturnValueOnce(1)
    .mockResolvedValueOnce({ a: 1 })
    .mockReturnValue(3)
  const typed = vi.fn<(a: number) => number>().mockReturnValueOnce(1)
  const a = vi.fn().mockReturnValueOnce(1), b = 2
  expect(cb(two, typed, a, b)).toBe(two)
})
`)
  assert.deepEqual(
    r?.code.slice(2, -2).filter(line => !line.includes('//')),
    [
      '  const cb = spy()',
      '  cb.next.push(v => v)',
      '  const two = spy()',
      '  two.next.push(() => 1)',
      '  two.next.push(async () => ({ a: 1 }))',
      '  two.impl = () => 3',
      '  const typed = spy<(a: number) => number>()',
      '  typed.next.push(() => 1)',
      // Two names in one declaration: the call stays, with a TODO.
      '  const a = spy().mockReturnValueOnce(1), b = 2',
    ],
  )
})

test('vitest: waitFor with one check of a value becomes assert.eventually', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
it('a', async () => {
  const s = vi.fn()
  await vi.waitFor(() => expect(sent.length).toBeGreaterThan(count))
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  await vi.waitFor(() => {
    expect(s).toHaveBeenCalledTimes(2)
  })
  await vi.waitFor(() => expect(s).toHaveBeenCalled(), { timeout: 500 })
  await vi.waitFor(() => expect(state.done).toBe(true))
  await vi.waitFor(() => expect(a).toEqual({ a: 1 }))
  await vi.waitFor(() => expect(f()).toHaveLength(1))
  await vi.waitFor(() => expect(a).toEqual(1))
  await vi.waitFor(() => expect(a + b).toBe(1))
  await vi.waitFor(() => expect(sent).toHaveLength(1), 5000)
  await vi.waitFor(() => expect(sent).toHaveLength(f()))
  await vi.waitFor(() => {
    expect(sent).toHaveLength(1)
    expect(sent).toHaveLength(1)
  })
  await vi.waitFor(() => sent)
})
`)
  assert.deepEqual(
    r?.code.slice(4, -1).filter(line => !line.includes('//')),
    [
      '  await assert.eventually(() => sent.length > count, true)',
      '  await assert.eventually(() => sent.length, 1)',
      '  await assert.eventually(() => s.calls.length, 2)',
      '  await assert.eventually(() => s.calls.length > 0, true)',
      '  await assert.eventually(() => state.done, true)',
      // A different check, a subject that is not one value, a long
      // time limit, a value with a call, and two checks: the call
      // stays.
      '  await vi.waitFor(() => assert.deepEqual(a, { a: 1 }))',
      '  await assert.eventually(() => f().length, 1)',
      '  await vi.waitFor(() => assert.deepEqual(a, 1))',
      '  await vi.waitFor(() => assert.equal(a + b, 1))',
      '  await assert.eventually(() => sent.length, 1, { timeout: 5000 })',
      '  await vi.waitFor(() => assert.equal(sent.length, f()))',
      '  await vi.waitFor(() => {',
      '    assert.equal(sent.length, 1)',
      '    assert.equal(sent.length, 1)',
      '  })',
      '  await vi.waitFor(() => sent)',
    ],
  )
})

test("vitest: vi.mock(import('dep'), factory) names the module of the import", () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
import { run } from '../src/run'

vi.mock(import('../src/dep'), () => ({ a: 1 }))
vi.mock(import('../src/other'), async importOriginal => ({ ...(await importOriginal()), b: vi.fn(() => 2) }))

it('a', () => {
  expect(run()).toBe(1)
})
`)
  assert.deepEqual(r?.code, [
    "import { assert, mockImport, spy, test } from 'ubqtest'",
    '',
    'const depMock = { a: 1 }',
    'const otherMock = { b: spy(() => 2) }',
    '',
    "const { run } = await mockImport(() => import('../src/run'), [[() => import('../src/dep'), depMock], [() => import('../src/other'), otherMock]])",
    '',
    "test('a', () => {",
    '  assert.equal(run(), 1)',
    '})',
  ])
})

test('vitest: it.each with types on some parameters, if the test does not read the others', () => {
  const r = convert(
    `import { expect, it } from 'vitest'
it.each([['x', f, 1]])('a %s', (_, run: () => number, n: number) => {
  expect(run()).toBe(n)
})
it.each([['x', f, 1]])('b %s', (name, run: () => number, n: number) => {
  expect(run()).toBe(name)
})
`,
    'a.test.ts',
  )
  const each =
    'Use a for loop around test(). Each name must be different: put the value or the index in the name. Use JSON.stringify for an object: %s of an object is [object Object].'
  const types =
    'Here: some parameters have a type and some have none. Put the type of a row on the table: [...] as [A, B][].'
  // If the test reads a parameter with no type, the table cannot
  // have the types: a const of the test has each type.
  assert.deepEqual(r?.code.slice(1), [
    "for (const [_, run, n] of [['x', f, 1]] as [unknown, () => number, number][]) test(`a ${_}`, () => {",
    '  assert.equal(run(), n)',
    '})',
    "for (const [name, run_, n_] of [['x', f, 1]] satisfies [unknown, unknown, unknown][]) test(`b ${name}`, () => {",
    '  const run = run_ as () => number',
    '  const n = n_ as number',
    '  assert.equal(run(), name)',
    '})',
  ])
  // A function with no block has a TODO.
  const short = convert(
    "import { expect, it } from 'vitest'\nit.each([['x', 1]])('c %s', (name, n: number) => expect(name).toBe(n))\n",
    'a.test.ts',
  )
  assert.deepEqual(short?.code.slice(2, -1), todo(`${each} ${types}`))
})

test('vitest: mockReset of a spy that more than one test declares', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
it('a', () => {
  const s = vi.fn()
  s()
  s.mockReset()
  expect(s).not.toHaveBeenCalled()
})
it('b', () => {
  const s = vi.fn(() => 1)
  s.mockReset()
  expect(s).not.toHaveBeenCalled()
})
it('c', () => {
  let s = vi.fn()
  s.mockReset()
  expect(s).not.toHaveBeenCalled()
})
`)
  assert.deepEqual(r?.code.slice(2, 6), ['  const s = spy()', '  s()', '  s.calls.length = 0', '  s.impl = undefined'])
  assert.deepEqual(r?.code.slice(9, 12), ['  const s = spy(() => 1)', '  s.calls.length = 0', '  s.impl = () => 1'])
  // A name that can change stays.
  assert.equal(r?.code.filter(line => line === '  s.mockReset()').length, 1)
})

test('vitest: a matcher in a table of each makes the name of its place a pattern', () => {
  const r = convert(
    `import { expect, it } from 'vitest'
it.each([
  ['a', { b: 1 }],
  ['c', expect.any(URL)],
])('parses %s', (text, expected) => {
  expect(parse(text)).toEqual(expected)
})
it.each([['a', expect.any(URL)]])('reads %s', (text, expected) => {
  expect(parse(text)).toEqual(expected)
  expect(expected).toBeDefined()
})
it.each([['a', 1]])('plain %s', (text, expected) => {
  expect(parse(text)).toEqual(expected)
})
`,
    'a.test.ts',
  )
  assert.deepEqual(r?.code.slice(2, 8), [
    'for (const [text, expected] of [',
    "  ['a', { b: 1 }],",
    "  ['c', any.instanceOf(URL)],",
    '] satisfies [unknown, unknown][]) test(`parses ${text}`, () => {',
    '  assert.matchOnly(parse(text), expected)',
    '})',
  ])
  // A name with a use that is not in a pattern: the matcher stays.
  assert(r?.code.some(line => line.startsWith("for (const [text, expected] of [['a', expect.any(URL)]]")))
  assert.deepEqual(r?.code.slice(-3), [
    "for (const [text, expected] of [['a', 1]] as const) test(`plain ${text}`, () => {",
    '  assert.deepEqual(parse(text), expected)',
    '})',
  ])
})

test('vitest: a dynamic import of a module with a mock object reads the mock object', () => {
  const file = (read: string): string => `import { expect, it, vi } from 'vitest'
import { run } from '../src/run'

vi.mock('../src/dep', () => ({ load: vi.fn(() => 1) }))

it('a', async () => {
  ${read}
  vi.mocked(load).mockReturnValue(2)
  expect(run()).toBe(2)
})
`
  const r = convert(file("const { load } = await import('../src/dep')"))
  assert.deepEqual(r?.code.slice(2), [
    'const depMock = { load: spy(() => 1) }',
    '',
    "const { run } = await mockImport(() => import('../src/run'), [[() => import('../src/dep'), depMock]])",
    '',
    "test('a', async () => {",
    '  const { load } = depMock',
    '  load.impl = () => 2',
    '  assert.equal(run(), 2)',
    '})',
  ])
  // A name that the factory does not have, and a different form.
  for (const read of [
    "const { load, other } = await import('../src/dep')",
    "const load = (await import('../src/dep')).load",
  ])
    assert(
      convert(file(read))?.code.some(line => line.startsWith("vi.mock('../src/dep', ")),
      read,
    )
})

test('vitest: a time limit of beforeAll or afterAll, and onTestFailed', () => {
  const r = convert(`import { afterAll, beforeAll, beforeEach, expect, it, onTestFailed } from 'vitest'
beforeAll(async () => {
  await start()
}, 200_000)
afterAll(() => stop(), DOWN_MS + 1000)
afterAll(() => stop(), { timeout: 5 })
beforeEach(() => {}, 100)
it('a', () => {
  onTestFailed(() => dump())
  onTestFailed(({ task }) => dump(task))
  expect(1).toBe(1)
})
`)
  const hook =
    'A hook of ubq takes one argument, the function. A beforeEach or an afterEach hook has the time limit of its test. A beforeAll or an afterAll hook has the timeout option of its group, or its own: beforeAll({ timeout: ms }, fn). Delete the other argument.'
  assert.deepEqual(r?.code, [
    "import { afterAll, assert, beforeAll, beforeEach, onTestFailed, test } from 'ubqtest'",
    'beforeAll({ timeout: 200_000 }, async () => {',
    '  await start()',
    '})',
    'afterAll({ timeout: DOWN_MS + 1000 }, () => stop())',
    ...todo(hook),
    'afterAll(() => stop(), { timeout: 5 })',
    ...todo(hook),
    'beforeEach(() => {}, 100)',
    "test('a', () => {",
    '  onTestFailed(() => dump())',
    ...todo(
      'Use onTestFailed(fn) of ubqtest. The function runs when the test ends, if the test has a failure. It gets no argument.',
    ).map(line => `  ${line}`),
    '  onTestFailed(({ task }) => dump(task))',
    '  assert.equal(1, 1)',
    '})',
  ])
})

test('vitest: a matcher outside an expect() call gets its form in a pattern', () => {
  const r = convert(`import { expect, it } from 'vitest'
import { check, run } from './helper'
export const ADDRESS = expect.stringMatching(/^::1$/)
const EXPECTED = {
  frames: expect.arrayContaining([expect.objectContaining({ fn: 'one', n: expect.any(Number) })]),
}
const SEEN = { id: expect.any(String) }
it('a', async () => {
  await run().expect({
    event: {
      id: expect.any(String),
      at: expect.anything(),
      trace: expect.objectContaining({ key: 'k', text: expect.stringContaining('a.b') }),
      name: expect.stringMatching(name),
      list: expect.arrayContaining(list),
    },
  })
  check(EXPECTED, ADDRESS)
  expect(read().id).toBe(SEEN.id)
})
`)
  assert.deepEqual(r?.code.slice(0, 7), [
    "import { any, assert, isMatchOnly, test } from 'ubqtest'",
    "import { expect } from 'vitest'",
    "import { check, run } from './helper'",
    'export const ADDRESS = /^::1$/',
    'const EXPECTED = {',
    "  frames: any.arrayWith(any.objectWith({ fn: 'one', n: any.number })),",
    '}',
  ])
  // The file shows the comparison of SEEN, and it is not a pattern.
  assert.contains(r?.code, 'const SEEN = { id: expect.any(String) }')
  assert.deepEqual(r?.code.slice(-12), [
    '  await run().expect({',
    '    event: {',
    '      id: any.string,',
    '      at: any.defined,',
    "      trace: any.objectWith({ key: 'k', text: /a\\.b/ }),",
    '      name: new RegExp(name),',
    '      list: any.arrayWith(...list.map(item => (value: unknown) => isMatchOnly(value, item))),',
    '    },',
    '  })',
    '  check(EXPECTED, ADDRESS)',
    '  assert.equal(read().id, SEEN.id)',
    '})',
  ])
  assert.equal(r?.matchers, 10)
  // One TODO, for SEEN.
  assert.equal(r?.todos.length, 1)
})

test('vitest: a function that returns a value with a matcher gives a pattern', () => {
  const r = convert(`import { describe, expect, it } from 'vitest'
import { send } from './helper'
describe('g', () => {
  const span = (op: string): unknown =>
    expect.objectContaining({ name: op, id: expect.any(String) })
  function list(n: number) {
    if (n === 0) return []
    return [expect.objectContaining({ n })]
  }
  const mixed = () => {
    const part = expect.any(String)
    return { part }
  }
  const read = () => ({ id: expect.any(Number) })
  it('a', () => {
    const EXPECTED = { at: expect.any(Number) }
    expect(spans).toContainEqual(span('insert'))
    expect(spans).toEqual(list(1))
    expect(spans).toEqual(ops.map(span))
    expect(one).toEqual(EXPECTED)
    send(span('x'))
    expect(mixed()).toBeDefined()
    expect(read().id).toBe(1)
  })
  it('b', () => {
    const EXPECTED = { at: expect.any(String) }
    expect(one).toStrictEqual(EXPECTED)
  })
})
`)
  const code = (r?.code ?? []).filter(line => !line.includes('//'))
  assert.deepEqual(code.slice(3, 10), [
    "describe('g', () => {",
    '  const span = (op: string): unknown =>',
    '    any.objectWith({ name: op, id: any.string })',
    '  function list(n: number) {',
    '    if (n === 0) return []',
    '    return [any.objectWith({ n })]',
    '  }',
  ])
  // A matcher that is not in a returned value, and a call that is
  // not an expected value: the matchers stay.
  assert.contains(code, '    const part = expect.any(String)')
  assert.contains(code, '  const read = () => ({ id: expect.any(Number) })')
  assert.deepEqual(code.slice(code.indexOf("  test('a', () => {")), [
    "  test('a', () => {",
    '    const EXPECTED = { at: any.number }',
    "    assert(spans.some((item: unknown) => isMatchOnly(item, span('insert'))))",
    '    assert.matchOnly(spans, list(1))',
    '    assert.matchOnly(spans, ops.map(span))',
    '    assert.matchOnly(one, EXPECTED)',
    "    send(span('x'))",
    '    assert(mixed() !== undefined)',
    '    assert.equal(read().id, 1)',
    '  })',
    "  test('b', () => {",
    '    const EXPECTED = { at: any.string }',
    '    assert.matchOnly(one, EXPECTED)',
    '  })',
    '})',
  ])
})

test('vitest: arrayContaining with objectContaining of an object with an object in it', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', () => {
  const EXPECTED = {
    items: expect.arrayContaining([
      expect.objectContaining({ name: 'x', [KEY]: { type: 'string', value: expect.any(String) } }),
      expect.objectContaining({ a: 1 }),
      'plain',
    ]),
  }
  expect(got).toMatchObject(EXPECTED)
  expect(got).toEqual({ items: expect.arrayContaining([expect.objectContaining({ b: { c: 1 } })]) })
  expect(got).toEqual({ items: expect.arrayContaining([{ b: { c: 1 } }]) })
})
`)
  assert.deepEqual(
    r?.code.filter(line => !line.includes('//')),
    [
      "import { any, assert, isMatchOnly, test } from 'ubqtest'",
      "test('a', () => {",
      '  const EXPECTED = {',
      "    items: any.arrayWith(any.objectWith({ name: 'x', [KEY]: { type: 'string', value: any.string } }),",
      '      { a: 1 },',
      "      'plain'),",
      '  }',
      '  assert.match(got, EXPECTED)',
      '  assert.matchOnly(got, { items: any.arrayWith(any.objectWith({ b: { c: 1 } })) })',
      '  assert.matchOnly(got, { items: any.arrayWith((item: unknown) => isMatchOnly(item, { b: { c: 1 } })) })',
      '})',
    ],
  )
})

test('a comparison with an import that has a matcher in a file of the run becomes a pattern comparison', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'old'))
  writeFileSync(
    join(p.dir, 'old/expected.ts'),
    `import { expect } from 'vitest'
export const ADDRESS = expect.stringMatching(/^::1$/)
export function span(name: string) {
  return expect.objectContaining({ name, id: expect.any(String) })
}
export const PLAIN = { a: 1 }
const BASE = { at: expect.any(Number) }
const MORE = { ...BASE, b: 1 }
export function event(more = {}) {
  return { ...MORE, ...more }
}
`,
  )
  // A file that does not parse: the conversion of the file reports it.
  writeFileSync(
    join(p.dir, 'old/broken.ts'),
    "import { expect } from 'vitest'\nimport { n } from './lib.js'\nexport const X = expect.any(\n",
  )
  writeFileSync(
    join(p.dir, 'old/a.test.ts'),
    `import { expect, it } from 'vitest'
import { ADDRESS as IP, PLAIN, event, span } from './expected.js'
import type { Kind } from './expected.js'
import * as all from './expected.js'
it('a', () => {
  expect(read()).toEqual({ ip: IP })
  expect(spans).toContainEqual(span('x'))
  expect(read()).toEqual(PLAIN)
  expect(read()).toEqual(all.ADDRESS)
  expect(read()).toEqual(event())
})
`,
  )
  writeFileSync(
    join(p.dir, 'old/b.test.ts'),
    "import { it } from 'vitest'\nimport { n } from './lib.js'\nit('a', () => {})\n",
  )
  p.ubq('convert', 'old')
  assert.deepEqual(readFileSync(join(p.dir, 'old/a.test.ts'), 'utf8').split('\n').slice(4, 11), [
    "test('a', () => {",
    '  assert.matchOnly(read(), { ip: IP })',
    "  assert(spans.some((item: unknown) => isMatchOnly(item, span('x'))))",
    '  assert.deepEqual(read(), PLAIN)',
    '  assert.deepEqual(read(), all.ADDRESS)',
    // A function that reads a value of its file with a matcher.
    '  assert.matchOnly(read(), event())',
    '})',
  ])
})

test('vitest: expect.not in a pattern is a function, and stringContaining of no text is any.string', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', () => {
  expect(got).toMatchObject({ ua: [expect.stringContaining('')], id: expect.not.stringContaining(other) })
  expect(got).toEqual({ tags: expect.not.objectContaining({ local: expect.anything() }), n: 1 })
  expect(got).toEqual({ tags: expect.not.objectContaining(TAGS) })
  runner.expect({ tags: expect.not.objectContaining({ a: 1 }), ua: expect.stringContaining('') })
  expect(got).toEqual({ a: expect.not.objectContaining(), b: expect.not.objectContaining(...list) })
})
`)
  assert.deepEqual(
    r?.code.filter(line => !line.includes('//')),
    [
      "import { any, assert, isMatch, test } from 'ubqtest'",
      "import { expect } from 'vitest'",
      "test('a', () => {",
      "  assert.match(got, { ua: [any.string], id: (value: unknown) => !(typeof value === 'string' && value.includes(other)) })",
      '  assert.matchOnly(got, { tags: (value: unknown) => !isMatch(value, any.objectWith({ local: any.defined })), n: 1 })',
      '  assert.matchOnly(got, { tags: (value: unknown) => !isMatch(value, any.objectWith(TAGS)) })',
      '  runner.expect({ tags: (value: unknown) => !isMatch(value, any.objectWith({ a: 1 })), ua: any.string })',
      '  assert.deepEqual(got, { a: expect.not.objectContaining(), b: expect.not.objectContaining(...list) })',
      '})',
    ],
  )
  // A file with its own value any: the matchers stay.
  const own = convert(`import { expect, it } from 'vitest'
const any = 1
it('a', () => {
  expect(got).toMatchObject({ ua: expect.stringContaining(''), tags: expect.not.objectContaining({ a: any }) })
})
`)
  assert.contains(
    own?.code,
    "  assert.match(got, { ua: expect.stringContaining(''), tags: expect.not.objectContaining({ a: any }) })",
  )
})

test('vitest: a function that builds its result from values with a matcher, and a constant in an argument of toMatchObject', () => {
  const r = convert(`import { expect, it } from 'vitest'
function expectedSpans(port: number): unknown {
  const COMMON = { id: expect.any(String), port }
  const span = (q: string) => ({ name: q, attributes: { ...COMMON } })
  return [span('a'), span('b')]
}
function checked(port: number): unknown {
  const COMMON = { id: expect.any(String), port }
  expect(port).toBe(1)
  return [COMMON]
}
const plain = () => 1
const checkIns = [{ slug: 'a', duration: expect.any(Number) }]
it('a', () => {
  expect(spans).toEqual(expectedSpans(1))
  expect(spans).toEqual(checked(1))
  expect(spans).toEqual(plain())
  expect(got).toMatchObject(checkIns.map(c => ({ id: expect.any(String), ...c })))
})
`)
  const code = (r?.code ?? []).filter(line => !line.includes('//'))
  assert.contains(code, "const checkIns = [{ slug: 'a', duration: any.number }]")
  assert.deepEqual(code.slice(code.indexOf("test('a', () => {")), [
    "test('a', () => {",
    '  assert.matchOnly(spans, expectedSpans(1))',
    // A function with an expect() call: the command does not know
    // which values are for its result.
    '  assert.deepEqual(spans, checked(1))',
    '  assert.deepEqual(spans, plain())',
    '  assert.match(got, checkIns.map(c => ({ id: any.string, ...c })))',
    '})',
  ])
})

test('vitest: a matcher in an argument of the call that makes a value, and waitFor with toContain', async () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
it('a', async () => {
  const runner = createRunner().expect({ id: expect.any(String) }).start()
  expect(await runner.get('/')).toEqual({ ok: true })
  await vi.waitFor(() => expect(runner.getLogs().join('\\n')).toContain('ready'))
  await vi.waitFor(() => expect(list()).toContain(1))
})
`)
  assert.deepEqual(r?.code.filter(line => !line.includes('//')).slice(1), [
    "import { vi } from 'vitest'",
    "test('a', async () => {",
    '  const runner = createRunner().expect({ id: any.string }).start()',
    "  assert.deepEqual(await runner.get('/'), { ok: true })",
    "  await assert.eventually(() => runner.getLogs().join('\\n').includes('ready'), true)",
    '  await vi.waitFor(() => assert.contains(list(), 1))',
    '})',
  ])
})

test('vitest: a whole object at each place of arrayContaining', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', () => {
  expect(x).toEqual(expect.arrayContaining([{ a: 1 }, { b: expect.any(String) }, 1]))
  runner.expect({ items: expect.arrayContaining([1, { a: 1 }, { b: 2 }]) })
})
`)
  assert.deepEqual(r?.code, [
    "import { any, assert, isMatchOnly, test } from 'ubqtest'",
    "test('a', () => {",
    '  assert.matchOnly(x, any.arrayWith((item: unknown) => isMatchOnly(item, { a: 1 }), (item: unknown) => isMatchOnly(item, { b: any.string }), 1))',
    '  runner.expect({ items: any.arrayWith(1, (item: unknown) => isMatchOnly(item, { a: 1 }), (item: unknown) => isMatchOnly(item, { b: 2 })) })',
    '})',
  ])
})

test('vitest: a parameter with the name test is the test function that a helper gives', () => {
  const r = convert(`import { describe, expect } from 'vitest'
import { createTests } from './helper'
type Run = (kind: string) => Promise<number>
function plain(n: number) {}
describe('g', () => {
  createTests((run, test) => {
    test.each(['a', 'b'])('case %s', async kind => {
      expect(await run(kind)).toBe(1)
    })
    test.skipIf(process.env.CI)('skips', () => {
      expect(1).toBe(1)
    })
    test('plain', () => {
      expect(1).toBe(1)
    })
  })
})
`)
  assert.deepEqual(r?.code, [
    "import { assert, describe } from 'ubqtest'",
    "import { createTests } from './helper'",
    'type Run = (kind: string) => Promise<number>',
    'function plain(n: number) {}',
    "describe('g', () => {",
    '  createTests((run, test) => {',
    "    for (const kind of ['a', 'b']) test(`case ${kind}`, async () => {",
    '      assert.equal(await run(kind), 1)',
    '    })',
    "    test('skips', { skip: process.env.CI ? 'process.env.CI' : false }, () => {",
    '      assert.equal(1, 1)',
    '    })',
    "    test('plain', () => {",
    '      assert.equal(1, 1)',
    '    })',
    '  })',
    '})',
  ])
})

test('Playwright Test: a time limit of a check is the option of assert.eventually', () => {
  const r = convert(
    `import { expect, test } from '@playwright/test'
test('a', async ({ page }) => {
  await expect(page.locator('a')).toBeVisible({ timeout: 500 })
  await expect(page.locator('a')).toHaveAttribute('href', 'x', { timeout: 3000 })
  await expect(page.locator('a')).toBeVisible({ timeout: 500, visible: false })
  await expect(page.locator('a')).toBeVisible({ timeout: limit })
  await expect(page.locator('a')).toBeVisible({ ['timeout']: 1 })
  await expect(page.locator('a')).toBeVisible(options)
})
`,
    'a.spec.ts',
  )
  const code = (r?.code ?? []).filter(line => !line.includes('//'))
  assert.deepEqual(code.slice(5), [
    "  await assert.eventually(() => page.locator('a').isVisible(), true, { timeout: 500 })",
    "  await assert.eventually(() => page.locator('a').getAttribute('href'), 'x', { timeout: 3000 })",
    "  await expect(page.locator('a')).toBeVisible({ timeout: 500, visible: false })",
    "  await expect(page.locator('a')).toBeVisible({ timeout: limit })",
    "  await expect(page.locator('a')).toBeVisible({ ['timeout']: 1 })",
    "  await expect(page.locator('a')).toBeVisible(options)",
    '})',
  ])
})

test('vitest: each with a table that the file does not show is a loop, if the test takes names of a row', () => {
  const kept = [
    "it.each(MODES)('typed $mode', ({ mode }: Row) => {})",
    "it.each(MODES)('two $mode', ({ mode }, more) => {})",
    "it.each(MODES)('name $mode', mode => {})",
    'it.each(MODES)(title, ({ mode }) => {})',
    "it.each(...MODES)('spread $mode', ({ mode }) => {})",
    "it.each(MODES, 1)('two tables $mode', ({ mode }) => {})",
    "it.each(MODES)('retry $mode', { retry: 2 }, ({ mode }) => {})",
    "it.each(MODES)('color %c', (a, b) => {})",
  ]
  const r = convert(`import { expect, it } from 'vitest'
import { MODES } from './modes'
const FINAL = MODES.filter(({ turns }) => turns.includes('final'))
it.each(FINAL)('records the \`$mode\` turn 100%% $mode', async ({ mode, streaming }) => {
  expect(await run(mode)).toBe(streaming)
})
it.each(MODES)('no key', ({ mode }) => {})
it.each(MODES)('index $# of $mode', ({ mode }) => {})
it.each(MODES)('other $key of $mode', ({ mode }) => {})
it.each(MODES)('deep $mode.a', ({ mode }) => {})
it.each(MODES)('renamed $mode', ({ mode: m }) => {})
it.each(mode.list)('own $mode', ({ mode }) => {})
it.each(MODES)('extra $mode', ({ mode }) => {}, 1000)
it.each(MODES)('%s and %j', (a, b, ...more) => {})
it.each(MODES.map(m => [m, 1]))('pair %s', a => {})
it.each(Object.keys(MODES) as Key[])('key %s', async k => {})
it.each(Object.entries(MODES).filter(f))('entry %s', k => {})
it.each(FINAL.map(m => ({ m })).slice(1))('object %o', row => {})
it.each(MODES.flatMap(m => [[m, 1], [m, 2]]))('flat %s %#', m => {})
it.each(MODES.flatMap(m => [\`a\${m}\`, 'b']))(\`text %s \${LIMIT}\`, m => {})
${kept.join('\n')}
`)
  const code = (r?.code ?? []).filter(line => !line.includes('//'))
  assert.deepEqual(code.slice(4, 22), [
    'for (const { mode, streaming } of FINAL) test(`records the \\`${mode}\\` turn 100% ${mode}`, async () => {',
    '  assert.equal(await run(mode), streaming)',
    '})',
    // A name with no value of the row gets the index.
    'for (const [i, { mode }] of MODES.entries()) test(`no key (${i})`, () => {})',
    'for (const [i, { mode }] of MODES.entries()) test(`index ${i} of ${mode}`, () => {})',
    'for (const { mode, key } of MODES) test(`other ${key} of ${mode}`, () => {})',
    'for (const { mode } of MODES) test(`deep ${mode.a}`, () => {})',
    'for (const { mode: m } of MODES) test(`renamed ${m}`, () => {})',
    // The table reads a name of the loop.
    'const cases = mode.list',
    'for (const { mode } of cases) test(`own ${mode}`, () => {})',
    'for (const { mode } of MODES) test(`extra ${mode}`, { timeout: 1000 }, () => {})',
    // Two parameters, or a rest parameter: each row is an array.
    'for (const [a, b, ...more] of MODES) test(`${a} and ${JSON.stringify(b)}`, () => {})',
    // One parameter: the command reads the kind of a row from the table.
    'for (const [a] of MODES.map(m => [m, 1])) test(`pair ${a}`, () => {})',
    'for (const k of Object.keys(MODES) as Key[]) test(`key ${k}`, async () => {})',
    'for (const [k] of Object.entries(MODES).filter(f)) test(`entry ${k}`, () => {})',
    'for (const row of FINAL.map(m => ({ m })).slice(1)) test(`object ${JSON.stringify(row)}`, () => {})',
    'for (const [i, [m]] of MODES.flatMap(m => [[m, 1], [m, 2]]).entries()) test(`flat ${m} ${i}`, () => {})',
    "for (const m of MODES.flatMap(m => [`a${m}`, 'b'])) test(`text ${m} ${LIMIT}`, () => {})",
  ])
  for (const line of kept) assert.contains(code, line)
  const causes = (r?.todos ?? []).map(t => /Here: [^.]+\./.exec(t.text)?.[0])
  assert.deepEqual(causes, [
    'Here: some parameters have a type and some have none.',
    undefined,
    'Here: the command cannot see if each row of the table is an array.',
    'Here: the command cannot read the name of the test.',
    undefined,
    undefined,
    'Here: the call has an option that the command has no rule for.',
    undefined,
  ])
})

test('vitest: runIf and skipIf with the timeout option', () => {
  const r = convert(`import { expect, it } from 'vitest'
it.runIf(supports('node'))('a', { timeout: 90_000 }, async () => {
  expect(1).toBe(1)
})
it.skipIf(isCI)('b', {timeout: 5}, () => {
  expect(1).toBe(1)
})
it.skipIf(isCI)('c', { retry: 2 }, () => {})
it.skipIf(isCI)('d', { timeout: 5, retry: 2 }, () => {})
`)
  const code = (r?.code ?? []).filter(line => !line.includes('//'))
  assert.deepEqual(code.slice(2), [
    "test('a', { skip: (supports('node')) ? false : 'not supports(\\'node\\')', timeout: 90_000 }, async () => {",
    '  assert.equal(1, 1)',
    '})',
    "test('b', { skip: isCI ? 'isCI' : false,timeout: 5}, () => {",
    '  assert.equal(1, 1)',
    '})',
    "it.skipIf(isCI)('c', { retry: 2 }, () => {})",
    "it.skipIf(isCI)('d', { timeout: 5, retry: 2 }, () => {})",
  ])
})

test('vitest: a spread of one of two objects with a matcher is in a pattern', () => {
  const r = convert(`import { expect, it } from 'vitest'
const EVENT = (trace = false) => ({
  contexts: {
    ...(trace ? { trace: { id: expect.stringMatching(/[a-f]/) } } : {}),
    device: { arch: expect.any(String) },
  },
})
const OTHER = () => ({ ...(a ? list(expect.any(String)) : {}) })
const THIRD = () => ({ ...(flag(expect) ? { a: expect.any(String) } : {}) })
it('a', () => {
  expect(event).toEqual(EVENT())
  expect(event).toEqual(OTHER())
  expect(event).toEqual(THIRD())
})
`)
  const code = (r?.code ?? []).filter(line => !line.includes('//'))
  assert.contains(code, '    ...(trace ? { trace: { id: /[a-f]/ } } : {}),')
  assert.contains(code, '    device: { arch: any.string },')
  assert.contains(code, '  assert.matchOnly(event, EVENT())')
  // A value that is not one of two objects, and a condition that
  // uses expect: the comparison stays exact.
  assert.contains(code, '  assert.deepEqual(event, OTHER())')
  assert.contains(code, '  assert.deepEqual(event, THIRD())')
})

test('vitest: stringContaining of a value that is not a literal is a function in a pattern', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', () => {
  expect(headers).toMatchObject({ baggage: expect.stringContaining(\`id=\${id}\`) })
  expect(headers).toEqual({ baggage: expect.stringContaining(text) })
  runner.expect({ baggage: expect.stringContaining(text) })
  expect(() => f()).toThrow(expect.stringContaining(text))
  expect(headers).toEqual({ baggage: expect.stringContaining(expect.any(String)) })
  expect(headers).toEqual({ baggage: expect.stringContaining(...parts) })
})
`)
  const code = (r?.code ?? []).filter(line => !line.includes('//'))
  assert.deepEqual(code.slice(3, 9), [
    "  assert.match(headers, { baggage: (value: unknown) => typeof value === 'string' && value.includes(`id=${id}`) })",
    "  assert.matchOnly(headers, { baggage: (value: unknown) => typeof value === 'string' && value.includes(text) })",
    "  runner.expect({ baggage: (value: unknown) => typeof value === 'string' && value.includes(text) })",
    // At the top level of toThrow, a function is a class.
    '  assert.throws(() => f(), expect.stringContaining(text))',
    '  assert.deepEqual(headers, { baggage: expect.stringContaining(expect.any(String)) })',
    '  assert.deepEqual(headers, { baggage: expect.stringContaining(...parts) })',
  ])
})

test('a note names each file with __dirname that a converted test imports', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'old'))
  writeFileSync(
    join(p.dir, 'old/a.test.ts'),
    "import { expect, it } from 'vitest'\nimport { dir } from './helper.js'\nit('a', () => {\n  expect(dir).toBe(1)\n})\n",
  )
  writeFileSync(
    join(p.dir, 'old/helper.ts'),
    "import { join } from 'node:path'\nexport { deep } from './deep.js'\nexport const dir = join(__dirname, 'x')\nexport const names = { __dirname, file: __filename, key: { __dirname: 1 }.__dirname }\n",
  )
  writeFileSync(join(p.dir, 'old/deep.ts'), "import { join } from 'node:path'\nexport const deep = join(__dirname)\n")
  // A file that no test imports, a file with no import, a file
  // with its own name, and a file that does not parse: not in the
  // note.
  const same = {
    'old/helper.ts': readFileSync(join(p.dir, 'old/helper.ts'), 'utf8'),
    'old/deep.ts': readFileSync(join(p.dir, 'old/deep.ts'), 'utf8'),
    'old/alone.ts': "import { join } from 'node:path'\nexport const dir = join(__dirname)\n",
    'old/plain.ts': 'export const dir = __dirname\n',
    'old/own.ts': "import { join } from 'node:path'\nconst __dirname = 'x'\nexport const dir = join(__dirname)\n",
    'old/broken.ts': "import { join } from 'node:path'\nexport const dir = join(__dirname\n",
    'old/none.ts': "import { join } from 'node:path'\nexport const dir = join('x')\n",
    'old/keys.ts': "import { join } from 'node:path'\nexport const k = join({ __dirname: 1 }.__dirname)\n",
  }
  writeFileSync(join(p.dir, 'old/short.ts'), "import { join } from 'node:path'\nexport const s = { __dirname, join }\n")
  for (const [file, text] of Object.entries(same)) writeFileSync(join(p.dir, file), text)
  writeFileSync(
    join(p.dir, 'old/b.test.ts'),
    "import { expect, it } from 'vitest'\nimport './plain.js'\nimport './own.js'\nimport './broken.js'\nimport './none.js'\nimport './keys.js'\nimport './short.js'\nit('a', () => {\n  expect(1).toBe(1)\n})\n",
  )
  const note =
    'note: 3 files that a converted test imports read __dirname or __filename, and Node gives an ES module no such names: old/deep.ts, old/helper.ts, old/short.ts. The command did not change them. In a helper of the tests, write import.meta.dirname and import.meta.filename. In source of the project that also builds as CommonJS, keep the names, and set the "transform" key: ubq guide requirements.'
  assert.contains(p.ubq('convert', '--dry', 'old').out.split('\n'), note)
  assert.contains(p.ubq('convert', 'old').out.split('\n'), note)
  for (const [file, text] of Object.entries(same)) assert.equal(readFileSync(join(p.dir, file), 'utf8'), text, file)
})

test('Playwright Test: test.extend gets a TODO, and no import of test', () => {
  const r = convert(
    `import { test as base } from '@playwright/test'
export const myTest = base.extend({ value: ({}, use) => use(1) })
`,
    'fixtures.ts',
  )
  assert.deepEqual(r?.code, [
    "import { test as base } from '@playwright/test'",
    '// TODO(ubq): ubq has no test.extend.',
    'export const myTest = base.extend({ value: ({}, use) => use(1) })',
  ])
})

test('vitest: arrayContaining with names and with a list that is not a literal, and a spread with &&', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', () => {
  expect(names).toEqual(expect.arrayContaining(wanted))
  expect(list).toEqual(expect.arrayContaining([one, 'a', { b: expect.any(Number) }, make(2)]))
  expect(span).toEqual({ a: expect.any(Number), ...(!webkit && { [KEY]: expect.any(String) }) })
  expect(names).toEqual(expect.arrayContaining(c ? a : b))
  expect(names).toEqual(expect.arrayContaining(...lists))
  expect(names).toEqual(expect.arrayContaining([...more]))
  expect(span).toEqual({ ...(expect.any(Number) && { a: expect.any(String) }) })
  expect(span).toEqual({ ...(webkit || { a: expect.any(String) }) })
})
const WANTED = { list: expect.arrayContaining(wanted) }
`)
  const code = (r?.code ?? []).filter(line => !line.includes('//'))
  assert.deepEqual(code.slice(3, 11), [
    '  assert.matchOnly(names, any.arrayWith(...wanted.map(item => (value: unknown) => isMatchOnly(value, item))))',
    "  assert.matchOnly(list, any.arrayWith((item: unknown) => isMatchOnly(item, any.deepEqual(one)), 'a', (item: unknown) => isMatchOnly(item, { b: any.number }), (item: unknown) => isMatchOnly(item, any.deepEqual(make(2)))))",
    '  assert.matchOnly(span, { a: any.number, ...(!webkit && { [KEY]: any.string }) })',
    '  assert.matchOnly(names, any.arrayWith(...(c ? a : b).map(item => (value: unknown) => isMatchOnly(value, item))))',
    '  assert.deepEqual(names, expect.arrayContaining(...lists))',
    '  assert.deepEqual(names, expect.arrayContaining([...more]))',
    '  assert.deepEqual(span, { ...(expect.any(Number) && { a: expect.any(String) }) })',
    '  assert.deepEqual(span, { ...(webkit || { a: expect.any(String) }) })',
  ])
  assert.equal(
    code.at(-1),
    'const WANTED = { list: any.arrayWith(...wanted.map(item => (value: unknown) => isMatchOnly(value, item))) }',
  )
})

test('vitest: a matcher that is an element of arrayContaining gets its form', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', () => {
  expect(v).toEqual({ frames: expect.arrayContaining([expect.any(Object), expect.stringMatching(/a/)]) })
})
`)
  assert.equal(r?.code[2], '  assert.matchOnly(v, { frames: any.arrayWith(any.object, /a/) })')
  assert.equal(r?.todos.length, 0)
})

test('Playwright Test: the baseURL and request fixtures', () => {
  const r = convert(`import { expect, test } from '@playwright/test';

test('a', async ({ baseURL }) => {
  const r = await fetch(\`\${baseURL}/x\`);
  expect(r.status).toBe(200);
});
test('b', async ({ request, baseURL: url }) => {
  const r = await request.get(\`\${url}/x\`);
  expect(r.status()).toBe(200);
});
test('c', async ({ page, request, context }) => {
  await page.goto('/');
});
test('d', async ({ context, request }) => {
  expect(1).toBe(1);
});
test('e', ({ baseURL }) => {
  expect(baseURL).toBe('x');
});
test('f', async ({ browserName }) => {
  expect(browserName).toBe('x');
});
test('g', async ({ browserName: name, page }) => {
  expect(name).toBe('x');
});
test('h', async ({ account }) => {
  expect(account).toBe('x');
});
`)
  const code = (r?.code ?? []).filter(line => !line.startsWith('//'))
  assert.deepEqual(code, [
    "import { assert, test } from 'ubqtest';",
    "import { apiRequest, baseURL, browser, browserName } from 'ubqtest/browser';",
    '',
    "test('a', async () => {",
    '  const r = await fetch(`${baseURL}/x`);',
    '  assert.equal(r.status, 200);',
    '});',
    "test('b', async () => {",
    '  const request = await apiRequest();',
    '  const url = baseURL;',
    '  const r = await request.get(`${url}/x`);',
    '  assert.equal(r.status(), 200);',
    '});',
    "test('c', async () => {",
    '  const page = await browser();',
    '  const context = page.context();',
    '  const request = page.request;',
    "  await page.goto('/');",
    '});',
    "test('d', async () => {",
    '  const context = (await browser()).context();',
    '  const request = context.request;',
    '  assert.equal(1, 1);',
    '});',
    // No page: the function stays as it is.
    "test('e', () => {",
    "  assert.equal(baseURL, 'x');",
    '});',
    "test('f', async () => {",
    "  assert.equal(browserName, 'x');",
    '});',
    "test('g', async () => {",
    '  const page = await browser();',
    '  const name = browserName;',
    "  assert.equal(name, 'x');",
    '});',
    "test('h', async ({ account }) => {",
    "  assert.equal(account, 'x');",
    '});',
  ])
  assert.equal(r?.todos.length, 1)
  // A file with its own baseURL, and a file with only baseURL.
  const own = convert(`import { expect, test } from '@playwright/test'
const baseURL = 'http://localhost:1'
test('a', async ({ baseURL }) => {
  expect(baseURL).toBe('x')
})
`)
  assert.equal(own?.todos.length, 1)
  const only = convert(`import { expect, test } from '@playwright/test'
test('a', async ({ baseURL }) => {
  expect(baseURL).toBe('x')
})
`)
  assert.equal(only?.code[1], "import { baseURL } from 'ubqtest/browser'")
})

test('Playwright Test: a step that is a statement, and a skip with a condition', () => {
  const r = convert(`import { expect, test } from '@playwright/test';

test.skip(process.env.X === 'a', 'not in a');

test('steps', async ({ page }) => {
  test.skip(page.url() === 'x', 'no x');
  await test.step('open the page', async () => {
    await page.goto('/');
    expect(await page.title()).toBe('t');
  });
  const v = await test.step('value', async () => 1);
  await test.step('returns', async () => {
    return 1;
  });
  test.step('sync', () => {
    expect(v).toBe(1);
  });
  test.step('not awaited', async () => {
    expect(v).toBe(1);
  });
  await test.step(\`a \${v}\`, async function () {
    expect(v).toBe(1);
  });
  await test.step('with a parameter', async step => {
    expect(step).toBe(1);
  });
});

test('no fixture', () => {
  test.skip(!process.env.Y, \`no \${1}\`);
  expect(1).toBe(1);
});

test.describe('g', () => {
  test.fixme(process.env.Z === '1', 'broken');
  test('in group', async ({ baseURL }) => {
    if (baseURL) test.skip(true, 'never');
    expect(1).toBe(1);
  });
  test('other fixture', async ({ account }) => {
    test.skip(account === 'x', 'no x');
  });
});

test.beforeEach(() => {
  test.skip(process.env.Q === '1', 'hook');
});
test.skip(process.env.X === 'b');
`)
  const code = (r?.code ?? []).filter(line => !/^ *\/\/ (TODO|[a-z'(]+ [a-z]+ [a-zA-Z:().,']+ )/.test(line))
  assert.deepEqual(code.slice(0, 48), [
    "import { assert, beforeEach, describe, test } from 'ubqtest';",
    "import { baseURL, browser } from 'ubqtest/browser';",
    '',
    'beforeEach(({ skip }) => {',
    "  if (process.env.X === 'a') skip('not in a');",
    '});',
    '',
    "test('steps', async ({ skip }) => {",
    '  const page = await browser();',
    "  if (page.url() === 'x') skip('no x');",
    '  // open the page',
    '  {',
    "    await page.goto('/');",
    "    assert.equal(await page.title(), 't');",
    '  }',
    '  const v = await (async () => 1)();',
    '  await (async () => {',
    '    return 1;',
    '  })();',
    '  // sync',
    '  {',
    '    assert.equal(v, 1);',
    '  }',
    '  void (async () => {',
    '    assert.equal(v, 1);',
    '  })();',
    '  // `a ${v}`',
    '  {',
    '    assert.equal(v, 1);',
    '  }',
    "  await test.step('with a parameter', async step => {",
    '    assert.equal(step, 1);',
    '  });',
    '});',
    '',
    "test('no fixture', ({ skip }) => {",
    '  if (!process.env.Y) skip(`no ${1}`);',
    '  assert.equal(1, 1);',
    '});',
    '',
    "describe('g', () => {",
    '  beforeEach(({ skip }) => {',
    "    if (process.env.Z === '1') skip('broken');",
    '  });',
    "  test('in group', async ({ skip }) => {",
    "    if (baseURL) if (true) skip('never');",
    '    assert.equal(1, 1);',
    '  });',
  ])
  // A test with a fixture that stays, a hook, and a skip with no
  // reason: no change.
  assert.contains(code, "    test.skip(account === 'x', 'no x');")
  assert.contains(code, "  test.skip(process.env.Q === '1', 'hook');")
  // A file with its own name skip.
  const own = convert(`import { test } from '@playwright/test'
const skip = 1
test.skip(skip === 1, 'x')
test('a', () => {
  test.skip(skip === 1, 'x')
})
`)
  assert.contains(own?.code, "  test.skip(skip === 1, 'x')")
  assert.equal(own?.code.includes('beforeEach(({ skip }) => {'), false)
  // A file with no semicolons.
  const plain = convert("import { test } from '@playwright/test'\ntest.skip(!process.env.A, 'no A')\n")
  assert.deepEqual(plain?.code.slice(1), ['beforeEach(({ skip }) => {', "  if (!process.env.A) skip('no A')", '})'])
})

test('Playwright Test: the word browser in a comment, in text, or as a key does not stop the page rule', () => {
  const r = convert(`import { expect, test } from '@playwright/test'
// Runs in the browser.
test('a', async ({ page }) => {
  expect(event.contexts.browser).toBe('browser')
  expect({ browser: 1 }).toBeTruthy()
})
`)
  assert.equal(r?.todos.length, 0)
  assert.contains(r?.code, '  const page = await browser()')
})

test('Playwright Test: test.describe.configure', () => {
  const r = convert(`import { expect, test } from '@playwright/test'
test.describe.configure({ mode: 'serial' })
test.describe('g', () => {
  test.describe.configure({ mode: 'serial' })
  test.describe.configure({ retries: 2 })
  test.describe.configure(options)
  test('a', () => {
    expect(1).toBe(1)
  })
})
`)
  assert.deepEqual(
    r?.code.filter(line => !line.includes('//')),
    [
      "import { assert, describe, test } from 'ubqtest'",
      "describe('g', () => {",
      '  test.describe.configure({ retries: 2 })',
      '  test.describe.configure(options)',
      "  test('a', () => {",
      '    assert.equal(1, 1)',
      '  })',
      '})',
    ],
  )
  assert.equal(r?.todos.length, 2)
})

test('vitest: toHaveLength of a name whose value can be undefined', () => {
  const r = convert(`import { expect, it } from 'vitest'
const top = event?.list
it('a', () => {
  const spans = event.spans?.filter(Boolean)
  const all = event.spans.filter(Boolean)
  expect(spans).toHaveLength(1)
  expect(all).toHaveLength(1)
  expect(top).toHaveLength(1)
  expect(other).toHaveLength(1)
  {
    const all = event?.spans
    expect(all).toHaveLength(2)
  }
})
`)
  assert.deepEqual(r?.code.filter(line => line.includes('assert')).slice(1), [
    '  assert.equal(spans?.length, 1)',
    '  assert.equal(all.length, 1)',
    '  assert.equal(top?.length, 1)',
    '  assert.equal(other.length, 1)',
    '    assert.equal(all?.length, 2)',
  ])
})

test('tap: a helper file that gets the test object from a test file of the run', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'old'))
  const write = (file: string, lines: string[]): void =>
    writeFileSync(join(p.dir, 'old', file), lines.join('\n') + '\n')
  const read = (file: string): string[] =>
    readFileSync(join(p.dir, 'old', file), 'utf8')
      .split('\n')
      .filter(line => line && !line.trim().startsWith('//'))
  // The helper passes the object to a function of a second file.
  write('helper.js', [
    "import { deep } from './deep.js'",
    'export const check = (t, n) => {',
    '  t.equal(n, 1)',
    '  deep(n, t)',
    '}',
    'export const ends = t => {',
    '  setTimeout(() => t.end())',
    '}',
  ])
  write('deep.js', ['export function deep(n, t) {', "  t.ok(n, 'is ok')", '}'])
  write('a.test.js', [
    "import t from 'tap'",
    "import { check as c, ends } from './helper.js'",
    "import { gone } from './gone.js'",
    "t.test('a', async t => {",
    '  c(t, 1)',
    '  gone(t)',
    '})',
    "t.test('b', t => {",
    '  ends(t)',
    '})',
  ])
  // A file with a syntax error: the report names it.
  write('bad.test.js', ["import t from 'tap'", 't.test('])
  const r = p.ubq('convert', 'old')
  assert.match(r.out, /^not converted old\/bad\.test\.js: /m)
  assert.contains(r.out, 'converted old/deep.js (tap): 2 changes, 0 TODO')
  assert.deepEqual(read('helper.js'), [
    "import { assert } from 'ubqtest'",
    "import { deep } from './deep.js'",
    'export const check = (n) => {',
    '  assert.equal(n, 1)',
    '  deep(n)',
    '}',
    'export const ends = t => {',
    '  setTimeout(() => t.end())',
    '}',
  ])
  assert.deepEqual(read('deep.js'), [
    "import { assert } from 'ubqtest'",
    'export function deep(n) {',
    "  assert(n, 'is ok')",
    '}',
  ])
  assert.deepEqual(read('a.test.js'), [
    "import { test } from 'ubqtest'",
    "import { check as c, ends } from './helper.js'",
    "import { gone } from './gone.js'",
    "test('a', async () => {",
    '  c(1)',
    '  gone(t)',
    '})',
    "test('b', () => {",
    '  ends(t)',
    '})',
  ])
})

test('tap: a helper of an imported file that a file of the run uses as a value keeps its parameter', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'old'))
  const write = (file: string, lines: string[]): void =>
    writeFileSync(join(p.dir, 'old', file), lines.join('\n') + '\n')
  const read = (file: string): string[] =>
    readFileSync(join(p.dir, 'old', file), 'utf8')
      .split('\n')
      .filter(line => line && !line.trim().startsWith('//'))
  // The run reads this file before the test files, and helper.js
  // between them.
  write('aaa.js', ['export const first = (t, x) => {', '  t.ok(x)', '}'])
  write('helper.js', [
    'export const val = (t, x) => {',
    '  t.ok(x)',
    '}',
    'export const short = (x, t) => {',
    '  t.ok(x)',
    '}',
    'export const plain = (t, x) => {',
    '  t.ok(x)',
    '}',
    'export const kept = (t, x) => {',
    '  t.ok(x)',
    '}',
  ])
  // One test file uses the helpers as values. The names plain and
  // check are a key and a property there: not a use of the import.
  write('a.test.js', [
    "import t from 'tap'",
    "import { first } from './aaa.js'",
    "import { plain, short, val as check } from './helper.js'",
    "import { gone } from './gone.js'",
    "t.test('a', async t => {",
    '  first(t, 1)',
    '  check(t, 1)',
    '  short(1, t)',
    '  plain(t, 1)',
    '  list.forEach(check)',
    '  const o = { short, plain: 1 }',
    '  o.plain = o.check',
    '  gone(t)',
    '})',
  ])
  // The other test file only calls them.
  write('z.test.js', [
    "import t from 'tap'",
    "import { first } from './aaa.js'",
    "import { kept, plain, val } from './helper.js'",
    "t.test('a', async t => {",
    '  first(t, 1)',
    '  val(t, 1)',
    '  plain(t, 1)',
    '  kept(t, 1)',
    '})',
  ])
  // Files with no test tool that use a helper as a value, and a file
  // with a syntax error.
  write('all.js', ["import { first } from './aaa.js'", 'export const all = [first]'])
  write('types.ts', [
    "import type { kept } from './helper.js'",
    "import { kept as k } from './helper.js'",
    'export const f: typeof kept = k',
  ])
  write('bad.js', ["import { plain } from './helper.js'", 'run(plain'])
  p.ubq('convert', 'old')
  assert.deepEqual(read('aaa.js'), [
    "import { assert } from 'ubqtest'",
    'export const first = (t, x) => {',
    '  assert(x)',
    '}',
  ])
  assert.deepEqual(read('helper.js'), [
    "import { assert } from 'ubqtest'",
    'export const val = (t, x) => {',
    '  assert(x)',
    '}',
    'export const short = (x, t) => {',
    '  assert(x)',
    '}',
    'export const plain = (x) => {',
    '  assert(x)',
    '}',
    'export const kept = (t, x) => {',
    '  assert(x)',
    '}',
  ])
  const TODO = [
    '  // TODO(ubq): ubq has no test object to pass to a function. Remove this',
    '  // argument, and the parameter of the function. The function imports',
    '  // assert from ubqtest.',
  ]
  const AGAIN = [
    '  // TODO(ubq): ubq has no test object to pass to a function. The full text',
    '  // is at the first TODO of this file with this sentence.',
  ]
  const full = (file: string): string[] =>
    readFileSync(join(p.dir, 'old', file), 'utf8')
      .trimEnd()
      .split('\n')
  assert.deepEqual(full('a.test.js'), [
    "import { test } from 'ubqtest'",
    "import { first } from './aaa.js'",
    "import { plain, short, val as check } from './helper.js'",
    "import { gone } from './gone.js'",
    "test('a', async () => {",
    ...TODO,
    '  first(t, 1)',
    ...AGAIN,
    '  check(t, 1)',
    ...AGAIN,
    '  short(1, t)',
    '  plain(1)',
    '  list.forEach(check)',
    '  const o = { short, plain: 1 }',
    '  o.plain = o.check',
    ...AGAIN,
    '  gone(t)',
    '})',
  ])
  assert.deepEqual(full('z.test.js'), [
    "import { test } from 'ubqtest'",
    "import { first } from './aaa.js'",
    "import { kept, plain, val } from './helper.js'",
    "test('a', async () => {",
    ...TODO,
    '  first(t, 1)',
    ...AGAIN,
    '  val(t, 1)',
    '  plain(1)',
    ...AGAIN,
    '  kept(t, 1)',
    '})',
  ])
})

test('the next timer: the clock of vitest and jest, and a TODO for steps and for Bun', () => {
  const source = (tool: string, vi: string): string => `import { expect, it, ${vi} } from '${tool}'
it('a', async () => {
  ${vi}.useFakeTimers()
  ${vi}.advanceTimersToNextTimer()
  await ${vi}.advanceTimersToNextTimerAsync()
  ${vi}.advanceTimersToNextTimer(2)
  expect(1).toBe(1)
})
`
  for (const [tool, vi] of [
    ['vitest', 'vi'],
    ['@jest/globals', 'jest'],
  ] as const) {
    const r = convert(source(tool, vi))
    assert(r)
    assert.deepEqual(r.code.slice(3, 6), ['  const clock = fakeClock()', '  clock.nextSync()', '  await clock.next()'])
    assert.match(r.todos, [{ text: /^Use clock\.nextSync\(\).*one time for each step\.$/ }])
  }
  const bun = convert(source('bun:test', 'jest'))
  assert(bun)
  assert.equal(bun.todos.length, 3)
  assert(!bun.code.some(line => /clock\.next(Sync)?\(\)$/.test(line)))
})

test('vitest: a key of an each table that is a reserved word gets a different name', () => {
  const r = convert(`import { expect, it } from 'vitest'
it.each([{ case: 'a', env: 1 }, { case: 'b', env: 2 }])('is $case', ({ env }) => {
  expect(env).toBeTruthy()
})
`)
  assert.deepEqual(r!.code.slice(1, 4), [
    "for (const { env, case: case_ } of [{ case: 'a', env: 1 }, { case: 'b', env: 2 }]) test(`is ${case_}`, () => {",
    '  assert(env)',
    '})',
  ])
  // The new name is taken: the call stays, with a TODO.
  const taken = convert(`import { expect, it } from 'vitest'
const case_ = 1
it.each([{ case: 'a', env: 1 }, { case: 'b', env: 2 }])('is $case', ({ env }) => {
  expect(env).toBe(case_)
})
`)
  assert(taken!.code.some(line => line.startsWith('it.each(')))
})

test('a note names the snapshot files of the old tool that stay', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const SOURCE = "import { expect, it } from 'vitest'\nit('a', () => expect(1).toBe(1))\n"
  for (const name of ['a.test.ts', 'b.test.ts', 'c.test.ts']) writeFileSync(join(p.dir, name), SOURCE)
  mkdirSync(join(p.dir, '__snapshots__'))
  writeFileSync(join(p.dir, '__snapshots__/a.test.ts.snap'), '// Vitest Snapshot v1\n')
  mkdirSync(join(p.dir, 'b.test.ts-snapshots'))
  const r = p.ubq('convert', 'a.test.ts', 'b.test.ts', 'c.test.ts')
  assert.match(
    r.out,
    /^note: 2 snapshot files of the old tool stay, and ubq does not read them: __snapshots__\/a\.test\.ts\.snap, b\.test\.ts-snapshots\. Run ubq --update, compare the new entries in ubq-snapshots\/ with the old text, and then remove the old files\.$/m,
  )
  // The note names 5 files.
  const more = ['d', 'e', 'f', 'g', 'h', 'i'].map(name => `${name}.test.ts`)
  for (const name of more) {
    writeFileSync(join(p.dir, name), SOURCE)
    writeFileSync(join(p.dir, `__snapshots__/${name}.snap`), '')
  }
  assert.match(p.ubq('convert', ...more).out, /^note: 6 snapshot files .*h\.test\.ts\.snap, and 1 more\. Run/m)
  // A second conversion has no file of the old tool.
  assert(!/snapshot file/.test(p.ubq('convert', 'c.test.ts').out))
})

test('toMatchObject with a function value gets a TODO', () => {
  const r = convert(`import { expect, it, vi } from 'vitest'
const run = vi.fn()
function stop() {}
const go = async () => 1
it('a', () => {
  expect(a).toMatchObject({ id: 1, run })
  expect(a).toMatchObject({ deep: [{ stop }] })
  expect(a).toMatchObject({ go, on: () => 1 })
  expect(a).toMatchObject({ id, other: a.run })
})
`)
  assert.equal(r?.todos.length, 3)
  assert(r?.todos.every(t => t.text.startsWith('A function in the pattern of assert.match is a check')))
  // The call with no function value has no TODO above it.
  const code = r?.code ?? []
  assert.notContains(code[code.indexOf('  assert.match(a, { id, other: a.run })') - 1]!, 'any.deepEqual(fn)')
  assert.contains(code[code.indexOf('  assert.match(a, { id: 1, run })') - 1]!, 'any.deepEqual(fn)')
})

test('vi.useRealTimers() at the start of a test goes, if nothing else makes a clock', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  spawnSync('git', ['init', '-q'], { cwd: p.dir })
  mkdirSync(join(p.dir, 'old'))
  const source = `import { expect, it, vi } from 'vitest'
it('a', () => {
  vi.useFakeTimers()
  vi.advanceTimersByTime(1)
  expect(1).toBe(1)
})
it('b', () => {
  vi.useRealTimers()
  expect(1).toBe(1)
})
it('c', () => {
  expect(1).toBe(1)
  vi.useRealTimers()
  expect(1).toBe(1)
})
`
  // A file that git lists and that is not there.
  writeFileSync(join(p.dir, 'old/gone.ts'), '')
  spawnSync('git', ['add', 'old/gone.ts'], { cwd: p.dir })
  rmSync(join(p.dir, 'old/gone.ts'))
  const other =
    "import { expect, it, vi } from 'vitest'\nit.skip('d', () => {\n  vi.useRealTimers()\n  expect(1).toBe(1)\n})\n"
  const converted = (): string => {
    writeFileSync(join(p.dir, 'old/a.test.ts'), source)
    writeFileSync(join(p.dir, 'old/c.test.ts'), other)
    p.ubq('convert', 'old')
    return readFileSync(join(p.dir, 'old/a.test.ts'), 'utf8')
  }
  const first = converted()
  // The call of test b is not there. The call of test c is not the
  // first statement: it keeps its TODO.
  assert.contains(first, "test('b', () => {\n  assert.equal(1, 1)\n})")
  assert.equal(first.split('vi.useRealTimers()').length, 2)
  assert.notContains(readFileSync(join(p.dir, 'old/c.test.ts'), 'utf8'), 'useRealTimers')
  // A helper that makes a clock, a config with fake timers, and a
  // clock that is not the clock of a test: the call stays.
  writeFileSync(join(p.dir, 'old/helper.ts'), 'export const start = () => vi.useFakeTimers()\n')
  assert.equal(converted().split('vi.useRealTimers()').length, 3)
  rmSync(join(p.dir, 'old/helper.ts'))
  writeFileSync(join(p.dir, 'jest.config.js'), 'module.exports = { fakeTimers: { enableGlobally: true } }\n')
  assert.equal(converted().split('vi.useRealTimers()').length, 3)
  rmSync(join(p.dir, 'jest.config.js'))
  assert.equal(converted().split('vi.useRealTimers()').length, 2)
  writeFileSync(
    join(p.dir, 'old/b.test.ts'),
    source.replace('vi.useFakeTimers()\n', "vi.useFakeTimers({ toFake: ['Date'] })\n"),
  )
  p.ubq('convert', 'old/b.test.ts')
  assert.equal(readFileSync(join(p.dir, 'old/b.test.ts'), 'utf8').split('vi.useRealTimers()').length, 3)
})

test('a check that keeps its expect keeps its matchers', () => {
  const r = convert(`import { expect, it } from 'vitest'
it('a', async () => {
  expect(h).not.toMatchObject({ trace: expect.any(String), list: expect.arrayContaining([1]) })
  await expect(p).rejects.toHaveLength(expect.any(Number))
  expect(h).toMatchObject({ trace: expect.any(String) })
})
`)
  assert.deepEqual(
    r?.code.filter(line => !line.trim().startsWith('//')),
    [
      "import { any, assert, test } from 'ubqtest'",
      "import { expect } from 'vitest'",
      "test('a', async () => {",
      '  expect(h).not.toMatchObject({ trace: expect.any(String), list: expect.arrayContaining([1]) })',
      '  await expect(p).rejects.toHaveLength(expect.any(Number))',
      '  assert.match(h, { trace: any.string })',
      '})',
    ],
  )
  assert.equal(r?.todos.length, 2)
})

test('Playwright Test: a hook with no fixture, test.fail in a test, and the browser fixture of one test', () => {
  const r = convert(`import { expect, test } from '@playwright/test';

test('known bug', async ({ page }) => {
  test.fail(true, 'the server gives 500');
  await page.goto('/');
  expect(await page.title()).toBe('x');
});
test('with browser', async ({ browser }) => {
  const context = await browser.newContext();
  expect(context).toBeTruthy();
});
test('page one', async ({ page }) => {
  expect(await page.title()).toBe('x');
});
test('a condition', async ({ page }) => {
  test.fail(slow, 'not now');
  expect(await page.title()).toBe('x');
});
test.beforeAll(async () => {
  await start();
});
test.afterEach(async ({ page }) => {
  await page.close();
});
`)
  assert.deepEqual(
    r?.code.filter(line => !line.startsWith('//') && !line.startsWith('  //')),
    [
      "import { assert, beforeAll, test } from 'ubqtest';",
      "import { browser } from 'ubqtest/browser';",
      '',
      "test('known bug', { fails: 'the server gives 500' }, async () => {",
      '  const page = await browser();',
      "  await page.goto('/');",
      "  assert.equal(await page.title(), 'x');",
      '});',
      "test('with browser', async ({ browser }) => {",
      '  const context = await browser.newContext();',
      '  assert(context);',
      '});',
      "test('page one', async () => {",
      '  const page = await browser();',
      "  assert.equal(await page.title(), 'x');",
      '});',
      "test('a condition', async () => {",
      '  const page = await browser();',
      "  test.fail(slow, 'not now');",
      "  assert.equal(await page.title(), 'x');",
      '});',
      'beforeAll(async () => {',
      '  await start();',
      '});',
      'test.afterEach(async ({ page }) => {',
      '  await page.close();',
      '});',
    ],
  )
  assert.equal(r?.todos.length, 3)
  // A script with the library of Playwright, and no test: only the
  // import changes. A config stays as it is.
  const script = convert(
    "import { chromium } from '@playwright/test';\nconst b = await chromium.launch();\nawait b.close();\n",
  )
  assert.deepEqual(
    [script?.code, script?.todos],
    [["import { chromium } from 'playwright-core';", 'const b = await chromium.launch();', 'await b.close();'], []],
  )
  // In a test, the launch has a TODO, and `devices` has none.
  const launch = convert(
    "import { chromium, devices, expect, test } from '@playwright/test';\ntest('a', async () => {\n  const b = await chromium.launch(devices['x']);\n  expect(b).toBeTruthy();\n});\n",
  )
  assert.equal(launch?.todos.length, 1)
  assert.match(launch!.todos[0]!.text, /^ubq starts the browser/)
  assert.equal(
    convert(
      "import { defineConfig, devices } from '@playwright/test';\nexport default defineConfig({ use: devices['Desktop Chrome'] });\n",
    ),
    undefined,
  )
})

test('vitest: it.for, describe.for, a rest parameter, a default, a template name, and a tagged table', () => {
  const r = convert(`import { describe, expect, it, test } from 'vitest'
it.for([[1, 2]])('%s for %s', ([a, b], { signal }) => {
  expect(a).toBe(b)
})
it.for([{ mode: 'a' }, { mode: 'b' }])('row $mode', async ({ mode }, { signal, skip }) => {})
it.for([true, false])('flag %s', flag => {})
it.for([['a', 1]])('whole %s', row => {})
it.for(CASES)('unseen $name', ({ path }, { signal }) => {})
it.for([1])('task %s', (n, { task }) => {})
it.for([1])('three %s', (n, ctx, more) => {})
describe.for(['a', 'b'] as const)('group %s', mode => {})
describe.for([1])('ctx %s', (n, { signal }) => {})
it.each([['a', 'b']])('%s rest', (...order) => {})
it.each([['a', 'b', 'c']])('%s rest', (first, ...files) => {})
it.each([['a', ''], ['b', 'x', '?q']])('skip %s', (_, code, suffix = '') => {})
test.each([{ s: 'a' }] as const)(\`$s loads \${MAX} files\`, ({ s }) => {})
test.each([{ s: 'a' }])(\`$s loads \${s} files\`, ({ s }) => {})
test.each([{ s: 'a' }])(\`$s loads \${f()} files\`, ({ s }) => {})
it.each([new Error('a'), new Error('b')])('fails for $message', error => {})
it.each(['a', 'b'])('text $message', error => {})
it.each([[i, index, n, row]])('%#', (a, b, c, d) => {})
it.each([[1]])('x', a => {}, limit())
describe.each([[1]])('x', a => {}, 1000)
it.each([[1, 2]])('%s', (a, ...rest: number[]) => {})
it.each([[1, 2]])('%s', (a, b: number = 1) => {})
if (x) it.each([[x]])('%s', x => {})
it.each\`
  a    | b
  \${1} | \${2}
  \${3} | \${4}
\`('sum $a and $b', ({ a, b }) => {})
it.each\`
  a    | b
  \${1} | \${{}}
\`('row $# $a.x %%', row => {})
describe.each\`
  a
  \${a}
\`('own $a', ({ a }) => {})
it.each\`
  a
  \${1}
\`('%s', ({ a }) => {})
it.each\`
  a | b
  \${1}
\`('$a', ({ a }) => {})
`)
  const code = (r?.code ?? []).filter(line => !line.trimStart().startsWith('//'))
  assert.deepEqual(code, [
    "import { assert, describe, test } from 'ubqtest'",
    "import { it } from 'vitest'",
    'for (const [a, b] of [[1, 2]] as const) test(`${a} for ${b}`, ({ signal }) => {',
    '  assert.equal(a, b)',
    '})',
    "for (const { mode } of [{ mode: 'a' }, { mode: 'b' }]) test(`row ${mode}`, async ({ signal, skip }) => {})",
    'for (const flag of [true, false]) test(`flag ${flag}`, () => {})',
    "for (const [i, row] of [['a', 1]].entries()) test(`whole ${i}`, () => {})",
    'for (const { path, name } of CASES) test(`unseen ${name}`, ({ signal }) => {})',
    "it.for([1])('task %s', (n, { task }) => {})",
    "it.for([1])('three %s', (n, ctx, more) => {})",
    "for (const mode of ['a', 'b'] as const) describe(`group ${mode}`, () => {})",
    "describe.for([1])('ctx %s', (n, { signal }) => {})",
    "for (const [i, [...order]] of [['a', 'b']].entries()) test(`${i} rest`, () => {})",
    "for (const [first, ...files] of [['a', 'b', 'c']]) test(`${first} rest`, () => {})",
    "for (const [_, code, suffix = ''] of [['a', ''], ['b', 'x', '?q']]) test(`skip ${_}`, () => {})",
    "for (const { s } of [{ s: 'a' }] as const) test(`${s} loads ${MAX} files`, () => {})",
    "test.each([{ s: 'a' }])(`$s loads ${s} files`, ({ s }) => {})",
    "test.each([{ s: 'a' }])(`$s loads ${f()} files`, ({ s }) => {})",
    "for (const [i, error] of [new Error('a'), new Error('b')].entries()) test(`fails for ${i}`, () => {})",
    "for (const [i, error] of ['a', 'b'].entries()) test(`text \\$message (${i})`, () => {})",
    "it.each([[i, index, n, row]])('%#', (a, b, c, d) => {})",
    "it.each([[1]])('x', a => {}, limit())",
    "describe.each([[1]])('x', a => {}, 1000)",
    "it.each([[1, 2]])('%s', (a, ...rest: number[]) => {})",
    "it.each([[1, 2]])('%s', (a, b: number = 1) => {})",
    "if (x) it.each([[x]])('%s', x => {})",
    'for (const { a, b } of [',
    '  { a: 1, b: 2 },',
    '  { a: 3, b: 4 },',
    ']) test(`sum ${a} and ${b}`, () => {})',
    'for (const [i, row] of [',
    '  { a: 1, b: {} },',
    '].entries()) test(`row ${i} ${row.a.x} %`, () => {})',
    'describe.each`',
    '  a',
    '  ${a}',
    "`('own $a', ({ a }) => {})",
    'it.each`',
    '  a',
    '  ${1}',
    "`('%s', ({ a }) => {})",
    'it.each`',
    '  a | b',
    '  ${1}',
    "`('$a', ({ a }) => {})",
  ])
  assert.equal(r?.todos.length, 14)
  // it.for is of vitest: an other tool has no such function.
  const jest = convert(
    "import { expect, it } from '@jest/globals'\nit.for([1])('a %s', n => {\n  expect(n).toBe(1)\n})\n",
  )
  assert.equal(jest?.todos[0]?.text, 'ubq has no test.for.')
})

test('vitest: each forms with a TODO, names from JSON, and a table above its loop', () => {
  const r = convert(`import { describe, expect, it } from 'vitest';
it.for([{ a: 1 }])('$a', ([x]) => {});
it.each([{ a: 1, b: 2 }])('$b', ({ a }: Row) => {});
it.each([{ a: 1, b: 2 }])('$b', ({ a, ...more }) => {});
const run = it.each\`
  a
  \${1}
\`;
it.each\`
  a    | b
  \${1} | \${2}
  \${1} | \${3}
\`('a \`b\` $a \${x}', ({ a }: { a: number; b: number }) => {});
it.each\`
  a    | b
  \${1} | \${2}
\`('sum $b', ({ a }) => {});
it.each([1])('x');
it.each(list.map(x => f(x)))('%s', a => {});
it.each(list.map(f))('%s', a => {});
it.each(list.map(x => { return [x] }))('%s', a => {});
it.each([[1], [2]].filter(f))('%s', a => {});
it.each([x, [2]].filter(f))('%s', a => {});
it.each(['a', {}].filter(f))('%s', a => {});
it.each(Object.values(o))('%s', a => {});
it.each(list.concat(o))('%s', a => {});
it.each(list[0])('%s', a => {});
it.each(rows)('%s', (a, b = 1) => {});
it.each(Object.keys(o))('%s %s %j %c', k => {});
it.each(Object.keys(o))('%c', k => {});
it.each([])('x', a => {});
it.each([...more])('x', a => {});
it.each([[1n]])('%j', a => {});
it.each([[[1, undefined, 'a']], [[2]]])('%j', a => {});
it.each([[[x]]])('%j', a => {});
it.each([[{ [k]: 1 }]])('%j', a => {});
it.each([[{ a: undefined, b: 1 }], [{ b: 2 }]])('%j', a => {});
it.each([[{ a: f() }]])('%j', a => {});
it.each([[-1], [undefined]])('%j', a => {});
it.each([1, 2])('%s', (a, b) => {});
it.each([[1]])('%c', a => {});
it.each([[a]])('%s', a => {});
it.each([[b]])('%s', b => {});
it.each([['x', 1]])('c %s', (name, n: number) => { expect(name).toBe(n); });
it.each([[1], , [3]].filter(f))('%s', a => {});
it.each([[[1, , 2]]])('%j', a => {});
it.each([[{ 'k': 1 }]])('%j', a => {});
it.each([[, 1]])('%j', a => {});
`)
  const code = (r?.code ?? []).filter(line => !line.trimStart().startsWith('//'))
  assert.deepEqual(code, [
    "import { assert, test } from 'ubqtest';",
    "import { it } from 'vitest';",
    "it.for([{ a: 1 }])('$a', ([x]) => {});",
    "it.each([{ a: 1, b: 2 }])('$b', ({ a }: Row) => {});",
    "it.each([{ a: 1, b: 2 }])('$b', ({ a, ...more }) => {});",
    'const run = it.each`',
    '  a',
    '  ${1}',
    '`;',
    'for (const [i, { a }] of ([',
    '  { a: 1, b: 2 },',
    '  { a: 1, b: 3 },',
    '] as { a: number; b: number }[]).entries()) test(`a \\`b\\` ${a} \\${x} (${i})`, () => {});',
    'for (const { a, b: b_ } of [',
    '  { a: 1, b: 2 },',
    ']) test(`sum ${b_}`, () => {});',
    "it.each([1])('x');",
    "it.each(list.map(x => f(x)))('%s', a => {});",
    "it.each(list.map(f))('%s', a => {});",
    "it.each(list.map(x => { return [x] }))('%s', a => {});",
    'for (const [a] of [[1], [2]].filter(f)) test(`${a}`, () => {});',
    "it.each([x, [2]].filter(f))('%s', a => {});",
    "for (const a of ['a', {}].filter(f)) test(`${a}`, () => {});",
    "it.each(Object.values(o))('%s', a => {});",
    "it.each(list.concat(o))('%s', a => {});",
    "it.each(list[0])('%s', a => {});",
    "it.each(rows)('%s', (a, b = 1) => {});",
    "it.each(Object.keys(o))('%s %s %j %c', k => {});",
    "it.each(Object.keys(o))('%c', k => {});",
    "it.each([])('x', a => {});",
    "it.each([...more])('x', a => {});",
    'for (const [i, [a]] of ([[1n]] as const).entries()) test(`${i}`, () => {});',
    "for (const [a] of [[[1, undefined, 'a']], [[2]]]) test(`${JSON.stringify(a)}`, () => {});",
    'for (const [i, [a]] of [[[x]]].entries()) test(`${i}`, () => {});',
    'for (const [i, [a]] of [[{ [k]: 1 }]].entries()) test(`${i}`, () => {});',
    'for (const [a] of [[{ a: undefined, b: 1 }], [{ b: 2 }]]) test(`${JSON.stringify(a)}`, () => {});',
    'for (const [i, [a]] of [[{ a: f() }]].entries()) test(`${i}`, () => {});',
    'for (const [a] of [[-1], [undefined]] as const) test(`${JSON.stringify(a)}`, () => {});',
    "it.each([1, 2])('%s', (a, b) => {});",
    "it.each([[1]])('%c', a => {});",
    'const cases = [[a]];',
    'for (const [i, [a]] of cases.entries()) test(`${i}`, () => {});',
    'const cases2 = [[b]];',
    'for (const [i, [b]] of cases2.entries()) test(`${i}`, () => {});',
    "for (const [name, n_] of [['x', 1]] as const) test(`c ${name}`, () => { const n = n_ as number; assert.equal(name, n); });",
    "it.each([[1], , [3]].filter(f))('%s', a => {});",
    'for (const [i, [a]] of [[[1, , 2]]].entries()) test(`${i}`, () => {});',
    "for (const [a] of [[{ 'k': 1 }]]) test(`${JSON.stringify(a)}`, () => {});",
    'for (const [i, [a]] of [[, 1]].entries()) test(`${i}`, () => {});',
  ])
  assert.equal(r?.todos.length, 20)
})

test('Deno.test: the forms of the call, the options, and the assertions of the standard library', () => {
  const r = convert(
    `import { assertEquals, assertNotEquals, assertStringIncludes } from 'https://deno.land/std@0.212.0/assert/mod.ts';
import { assert } from 'https://deno.land/std@0.212.0/assert/assert.ts';
import { assertExists } from 'jsr:@std/assert';
import { assertAlmostEquals, assertArrayIncludes, assertMatch, assertNotMatch, assertObjectMatch, assertThrows, assertRejects, AssertionError, equal } from '@std/assert';
import { assertSnapshot } from 'https://deno.land/std@0.202.0/testing/snapshot.ts';
import { getClient } from '../build/esm/index.js';

Deno.test('plain', () => {
  assertEquals(getClient(), undefined, 'no client');
  assert(getClient() === undefined);
  assertExists(a.b);
  assertNotEquals(a, b);
  assertStringIncludes(text, 'a');
  assertMatch(text, /a/);
  assertNotMatch(text, /b/);
  assertObjectMatch(a, { b: 1 });
  assertArrayIncludes(list, ['a', 1]);
  assertArrayIncludes(list, [{ a: 1 }]);
  assertThrows(() => f(), TypeError, 'bad');
  assertThrows(() => f(), 'must throw');
  assertThrows(() => f());
  if (equal(a, b)) throw new AssertionError('x');
});
Deno.test('async', async t => {
  await assertRejects(() => f(), Error);
  await assertSnapshot(t, ev);
});
Deno.test('steps', async t => {
  await t.step('one', () => {});
});
Deno.test('unused', async _ => {
  assertEquals(1, 1);
});
Deno.test({
  name: 'object form',
  ignore: Deno.build.os === 'windows',
  sanitizeOps: false,
  sanitizeResources: false,
  permissions: { net: true },
  async fn() {
    assertEquals(1, 1);
  },
});
Deno.test({ name: 'arrow', only: true, fn: () => { assertEquals(1, 1); } });
Deno.test('with options', { ignore: true }, () => {
  assertEquals(1, 1);
});
Deno.test(function named() {
  assertEquals(1, 1);
});
Deno.test.ignore('ignored', () => {});
Deno.test.only(\`only \${x}\`, () => {});
Deno.test(name);
Deno.test({ name: 'off', ignore: false, only: false, fn: () => {} });
Deno.test({ name: 'short', ignore, fn: () => {} });
Deno.test({ ['name']: 'x', fn: () => {} });
Deno.test('pattern', ({ step }) => {});
Deno.test('more', () => {
  assertArrayIncludes(
    list.map(i => i.name),
    ['x'],
  );
  assertArrayIncludes(f(a), ['a', 'b']);
  assertArrayIncludes(a.b, ['a', 2]);
  assertArrayIncludes(a.b, ['a'], 'message');
  assertRejects(() => f(), \`text\`);
  assertAlmostEquals(a, b);
  const s = assertSnapshot(t, ev);
});
`,
    'a_test.ts',
  )
  assert.equal(r?.framework, 'deno')
  const code = (r?.code ?? []).filter(line => !line.trimStart().startsWith('//'))
  assert.deepEqual(code, [
    "import { any, assert, isDeepEqual, test } from 'ubqtest';",
    "import { assertAlmostEquals, assertArrayIncludes, AssertionError, equal } from '@std/assert';",
    "import { getClient } from '../build/esm/index.js';",
    '',
    "test('plain', () => {",
    "  assert.deepEqual(getClient(), undefined, 'no client');",
    '  assert(getClient() === undefined);',
    '  assert(a.b != null);',
    '  assert(!isDeepEqual(a, b));',
    "  assert.contains(text, 'a');",
    '  assert.match(text, /a/);',
    '  assert.equal(text.match(/b/), null);',
    '  assert.match(a, { b: 1 });',
    "  assert.contains(list, 'a');",
    '  assert.contains(list, 1);',
    '  assertArrayIncludes(list, [{ a: 1 }]);',
    "  assert.contains(assert.throws(() => f(), TypeError).message, 'bad');",
    "  assert.throws(() => f(), Error, 'must throw');",
    '  assert.throws(() => f(), Error);',
    "  if (equal(a, b)) throw new AssertionError('x');",
    '});',
    "test('async', async () => {",
    '  await assert.rejects(() => f(), Error);',
    '  assert.snapshot(ev);',
    '});',
    "test('steps', async t => {",
    "  await t.step('one', () => {});",
    '});',
    "test('unused', async () => {",
    '  assert.deepEqual(1, 1);',
    '});',
    "test('object form', { skip: (Deno.build.os === 'windows') ? 'Deno.build.os === \\'windows\\'' : false }, async () => {",
    '    assert.deepEqual(1, 1);',
    '  });',
    "test('arrow', () => { assert.deepEqual(1, 1); });",
    "test('with options', { skip: 'ignore' }, () => {",
    '  assert.deepEqual(1, 1);',
    '});',
    "test('named', function named() {",
    '  assert.deepEqual(1, 1);',
    '});',
    "test('ignored', { skip: 'ignore' }, () => {});",
    'test(`only ${x}`, () => {});',
    'Deno.test(name);',
    "test('off', () => {});",
    "test('short', { skip: ignore ? 'ignore' : false }, () => {});",
    "Deno.test({ ['name']: 'x', fn: () => {} });",
    "test('pattern', ({ step }) => {});",
    "test('more', async () => {",
    "  assert.contains(list.map(i => i.name), 'x');",
    "  assert.match(f(a), any.arrayWith('a', 'b'));",
    "  assert.contains(a.b, 'a');",
    '  assert.contains(a.b, 2);',
    "  assertArrayIncludes(a.b, ['a'], 'message');",
    '  await assert.rejects(() => f(), Error, `text`);',
    '  assertAlmostEquals(a, b);',
    '  const s = assert.snapshot(ev);',
    '});',
  ])
  assert.equal(r?.todos.length, 12)
  // A helper with the assertions, and no test.
  const helper = convert(
    "import { assertEquals } from 'jsr:@std/assert@1';\nexport const check = (a: number) => assertEquals(a, 1);\n",
    'helper.ts',
  )
  assert.deepEqual(helper?.code, [
    "import { assert } from 'ubqtest';",
    'export const check = (a: number) => assert.deepEqual(a, 1);',
  ])
  // describe and it of the library, with its expect.
  const bdd = convert(
    "import { describe, it, beforeEach } from '@std/testing/bdd';\nimport { fail, unreachable } from '@std/assert';\nimport { expect } from '@std/expect';\nbeforeEach(() => {});\ndescribe('g', () => {\n  it('a', () => {\n    expect(1).toBe(1);\n    if (x) fail('no');\n    unreachable();\n  });\n});\n",
    'b_test.ts',
  )
  assert.deepEqual(bdd?.code, [
    "import { assert, beforeEach, describe, test } from 'ubqtest';",
    'beforeEach(() => {});',
    "describe('g', () => {",
    "  test('a', () => {",
    '    assert.equal(1, 1);',
    "    if (x) assert.fail('no');",
    "    assert.fail('unreachable');",
    '  });',
    '});',
  ])
  // A file with its own Deno is not a file of Deno tests.
  assert.equal(convert("const Deno = { test: (a: string) => a }\nDeno.test('a')\n"), undefined)
})

test('Deno.test: a file with no import of the library, and the note of the command', () => {
  const source = `import { assertArrayIncludes, assertRejects, assertThrows } from '@std/assert'
Deno.test({ name: 'q', 'sanitizeOps': false, fn() {
  assertArrayIncludes(a.b, ['a', 2])
  assertArrayIncludes(a.b, other)
  assertRejects(a, b, c)
  assertThrows()
} })
Deno.test()
`
  const r = convert(source, 'a_test.ts')
  assert.deepEqual(
    r?.code.filter(line => !line.trimStart().startsWith('//')),
    [
      "import { assert, test } from 'ubqtest'",
      "import { assertArrayIncludes, assertThrows } from '@std/assert'",
      "test('q', async () => {",
      "  assert.contains(a.b, 'a')",
      '  assert.contains(a.b, 2)',
      '  assertArrayIncludes(a.b, other)',
      '  await assert.rejects(a, b, c)',
      '  assertThrows()',
      '})',
      'Deno.test()',
    ],
  )
  assert.equal(r?.todos.length, 3)
  assert.equal(
    convert("Deno.test('a', () => {})\n", 'b_test.ts')?.code.join('\n'),
    "import { test } from 'ubqtest'\ntest('a', () => {})",
  )
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(join(p.dir, 'a.test.ts'), "Deno.test('a', () => {})\n")
  writeFileSync(
    join(p.dir, 'helper.ts'),
    "import { assertEquals } from '@std/assert'\nexport const one = (a: number) => assertEquals(a, 1)\n",
  )
  assert.match(
    p.ubq('convert', '--dry', 'a.test.ts', 'helper.ts').out,
    /\nnote: 1 of these files was tests of Deno\.test \(a\.test\.ts\)\. To run them on Deno: deno run -A node_modules\/ubqtest\/cli\.js\. /,
  )
  // The note names five files at most.
  for (const n of [1, 2, 3, 4, 5]) writeFileSync(join(p.dir, `b${n}.test.ts`), "Deno.test('a', () => {})\n")
  assert.match(
    p.ubq('convert', '--dry', 'a.test.ts', ...[1, 2, 3, 4, 5].map(n => `b${n}.test.ts`)).out,
    /\nnote: 6 of these files were tests of Deno\.test \(.*, \.\.\.\)\. /,
  )
})

test('vitest: a matcher in the argument of a helper that gives a pattern', () => {
  const source = `import { expect, expectTypeOf, test } from 'vitest'
import { make } from './helpers'
test('a', () => {
  expect(event).toEqual(
    make({
      // @ts-expect-error this is fine
      urls: [expect.stringContaining('page-0.html')],
      id: expect.any(String),
    }),
  )
  expect(event).toEqual(make(...[expect.any(String)]))
  expect(event).toEqual(make(expect.any(String)))
  expectTypeOf(event).toBeAny()
  expectTypeOf(event).toBeAny(1)
})
`
  const r = fullTodos(convertSource(source, 'a.test.ts', parse, children, [], new Set(), undefined, new Set(['make'])))
  assert.deepEqual(r?.code.split('\n').slice(4, 12), [
    '  assert.matchOnly(',
    '    event,',
    '    make({',
    '      // @ts-expect-error this is fine',
    '      urls: [/page-0\\.html/],',
    '      id: any.string,',
    '    }),',
    '  )',
  ])
  // A spread argument keeps the old form, and so does a matcher
  // that is an argument itself.
  const rest = r?.code.split('\n').filter(line => /^  (assert|expect)/.test(line))
  assert.deepEqual(rest, [
    '  assert.matchOnly(',
    '  assert.deepEqual(event, make(...[expect.any(String)]))',
    '  assert.deepEqual(event, make(expect.any(String)))',
    '  assert.type<typeof event, any>()',
    '  expectTypeOf(event).toBeAny(1)',
  ])
  assert.equal(r?.todos.length, 3)
})

test('vitest: a matcher in the argument of a pattern function of the test file', () => {
  const r = convert(
    `import { expect, test } from 'vitest'
const local = (o: object) => ({ ...o, t: expect.any(Number) })
function other(o: object) {
  return { ...o, t: expect.any(Number) }
}
const kept = (o: object) => ({ ...o, t: expect.any(Number) })
test('a', () => {
  expect(a).toEqual(local({ id: expect.any(String) }))
  expect(a).toEqual(local({ id: 1 }))
  expect(a).toStrictEqual(other({ ids: [expect.any(String)] }))
  expect(a).toMatchObject(other({ id: expect.any(String) }))
  expect(s).toHaveBeenCalledWith(local({ id: expect.any(String) }))
  expect(a).toEqual(kept(expect.any(String)))
})
`,
    'a.test.ts',
  )
  assert.deepEqual(
    r?.code.filter(line => !line.trimStart().startsWith('//')),
    [
      "import { any, assert, isMatchOnly, test } from 'ubqtest'",
      "import { expect } from 'vitest'",
      'const local = (o: object) => ({ ...o, t: any.number })',
      'function other(o: object) {',
      '  return { ...o, t: any.number }',
      '}',
      'const kept = (o: object) => ({ ...o, t: expect.any(Number) })',
      "test('a', () => {",
      '  assert.matchOnly(a, local({ id: any.string }))',
      '  assert.matchOnly(a, local({ id: 1 }))',
      '  assert.matchOnly(a, other({ ids: [any.string] }))',
      '  assert.match(a, other({ id: any.string }))',
      '  assert(s.calls.some(call => isMatchOnly(call.args, [local({ id: any.string })])))',
      '  assert.deepEqual(a, kept(expect.any(String)))',
      '})',
    ],
  )
  // A matcher that is an argument itself has no pattern form, so
  // its function keeps its matchers.
  assert.equal(r?.todos.length, 2)
})

test('Playwright Test: expect.poll forms that stay, and a test with testInfo', () => {
  const r = convert(
    `import { expect, test } from '@playwright/test'
import { OPTIONS } from './options'
test('a', async ({ page }, testInfo) => {
  await page.goto('/' + testInfo.testId)
})
test('b', async () => {
  await expect.poll(() => n, { intervals: [1, 2] }).toBe(1)
  await expect.poll(() => n, { timeout: 0 }).toBe(1)
  await expect.poll(() => n, OPTIONS).toBe(1)
  await expect.poll(() => n, options()).toBe(1)
  await expect.poll(() => n, { message: 'm' }).toBe(1)
  await expect.poll(() => n).not.toBeDefined()
  await expect.poll(() => n).toMatchObject(shape)
  await expect.poll(() => n).toContain('a')
  await expect.poll(() => n).toEqual(expect.arrayContaining(['a', 'b']))
  await expect.poll(() => n).not.toBe(first)
  await expect.poll(() => n).toHaveLength(1)
  await expect.poll(() => n).not.toContain(value)
  await expect.poll(() => n).not.toEqual([value, actual])
  await expect.poll(() => n).toEqual([value, actual, polled])
  await expect.poll(() => n).toBe(first)
  await expect.poll(() => n, { timeout: 100 }).toBe(a.b)
  await expect.poll(() => n).toBe(value + actual + polled)
  await expect.poll(() => n).toBe(...list)
  await expect.poll(() => n).toEqual(first)
  const [a] = await Promise.all([test.step('one', load)])
  test.setTimeout(LIMIT)
})
test('c', async () => {
  test.slow()
  test.setTimeout(60_000)
  test.setTimeout(90_000)
})
`,
    'a.spec.ts',
  )
  const code = r!.code.filter(line => !line.trimStart().startsWith('//'))
  assert.deepEqual(code.slice(3), [
    "test('a', async ({ page }, testInfo) => {",
    "  await page.goto('/' + testInfo.testId)",
    '})',
    "test('b', async () => {",
    '  await expect.poll(() => n, { intervals: [1, 2] }).toBe(1)',
    '  await expect.poll(() => n, { timeout: 0 }).toBe(1)',
    '  await assert.eventually(() => n, 1, { timeout: OPTIONS.timeout, interval: OPTIONS.intervals[0] })',
    '  await expect.poll(() => n, options()).toBe(1)',
    "  await expect.poll(() => n, { message: 'm' }).toBe(1)",
    '  await expect.poll(() => n).not.toBeDefined()',
    '  await expect.poll(() => n).toMatchObject(shape)',
    "  await assert.eventually(() => n, value => value.includes('a'), { timeout: 5000 })",
    "  await assert.eventually(() => n, any.arrayWith('a', 'b'), { timeout: 5000 })",
    '  await assert.eventually(() => n, value => !Object.is(value, first), { timeout: 5000 })',
    '  await assert.eventually(() => n, value => value.length === 1, { timeout: 5000 })',
    '  await assert.eventually(() => n, actual => !actual.includes(value), { timeout: 5000 })',
    '  await assert.eventually(() => n, polled => !isDeepEqual(polled, [value, actual]), { timeout: 5000 })',
    '  await expect.poll(() => n).toEqual([value, actual, polled])',
    '  await assert.eventually(() => n, value => Object.is(value, first), { timeout: 5000 })',
    '  await assert.eventually(() => n, value => Object.is(value, a.b), { timeout: 100 })',
    '  await expect.poll(() => n).toBe(value + actual + polled)',
    '  await expect.poll(() => n).toBe(...list)',
    '  await assert.eventually(() => n, value => isDeepEqual(value, first), { timeout: 5000 })',
    '  const [a] = await Promise.all([load()])',
    '  test.setTimeout(LIMIT)',
    '})',
    "test('c', { timeout: 60_000 }, async () => {",
    '  test.slow()',
    '  test.setTimeout(90_000)',
    '})',
  ])
  assert.contains(r!.code.join(' ').replaceAll(' //', ''), 'in place of testInfo.testId: crypto.randomUUID().')
})

test('Playwright Test: the options of expect.poll from a file of the run', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'options.ts'),
    'const local = 1\nexport function f() {}\nexport const OPTIONS = { timeout: 180_000, intervals: [5_000] }\nexport const [other] = [local]\nexport const n = 1\n',
  )
  writeFileSync(
    join(p.dir, 'a.spec.ts'),
    `import { expect, test } from '@playwright/test'
import { OPTIONS, n } from './options.ts'
import * as all from './options.ts'
test('a', async () => {
  await expect.poll(() => n, OPTIONS).toBe(1)
})
`,
  )
  writeFileSync(join(p.dir, 'bad.ts'), 'export const A = { intervals: [1] }\nconst = \n')
  p.ubq('convert', 'a.spec.ts', 'options.ts', 'bad.ts')
  assert.contains(
    readFileSync(join(p.dir, 'a.spec.ts'), 'utf8'),
    '  await assert.eventually(() => n, 1, { timeout: 180_000, interval: 5_000 })\n',
  )
})

test('Playwright Test: a note counts the calls of a test.extend result', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'fixtures.ts'),
    "import { test as base } from '@playwright/test'\nexport const myTest = base.extend({})\nexport const test = base.extend({})\nexport const unused = base.extend({})\n",
  )
  writeFileSync(
    join(p.dir, 'a.spec.ts'),
    "import { expect } from '@playwright/test'\nimport { myTest } from './fixtures.ts'\nmyTest('a', async () => {\n  myTest.skip()\n  expect(1).toBe(1)\n})\nmyTest.describe.skip('g', () => {})\n",
  )
  writeFileSync(join(p.dir, 'b.spec.ts'), "import { expect } from '@playwright/test'\n// myTest\nexpect(1).toBe(1)\n")
  assert.contains(
    p.ubq('convert', '--dry', 'a.spec.ts', 'b.spec.ts', 'fixtures.ts').out,
    '\nnote: 1 file has 3 calls of myTest, the result of test.extend() in fixtures.ts, and the command did not change them: myTest() 1, myTest.skip() 1, myTest.describe.skip() 1. Write myTest by hand',
  )
  writeFileSync(join(p.dir, 'c.spec.ts'), "import { myTest } from './fixtures.ts'\nmyTest('c', async () => {})\n")
  assert.contains(
    p.ubq('convert', '--dry', 'a.spec.ts', 'c.spec.ts', 'fixtures.ts').out,
    '\nnote: 2 files have 4 calls of myTest, ',
  )
})
