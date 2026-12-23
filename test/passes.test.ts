// passes(fn): a failed assertion in fn does not fail the test.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, passes, spy, test } from 'ubqtest'
import { project } from './setup.ts'

test('a failed assertion in passes gives false, and the test goes on', () => {
  assert.equal(
    passes(() => assert.equal(1, 2)),
    false,
  )
  assert.equal(
    passes(() => assert.equal(1, 1)),
    true,
  )
  assert.equal(
    [1, 2, 3].find(n => passes(() => assert.equal(n, 2))),
    2,
  )
})

test('a caught assertion in passes still gives false', () => {
  const caught = passes(() => {
    try {
      assert.equal(1, 2)
    } catch {
      // The record of the failure stays.
    }
  })
  assert.equal(caught, false)
})

test('passes in passes: the inner failure does not reach the outer call', () => {
  const outer = passes(() => {
    assert.equal(
      passes(() => assert.fail('inner')),
      false,
    )
  })
  assert.equal(outer, true)
})

test('an async function gives a promise', async () => {
  const result = passes(async () => {
    await new Promise(done => setTimeout(done, 1))
    assert.equal(1, 2)
  })
  assert(result instanceof Promise)
  assert.equal(await result, false)
  assert.equal(await passes(async () => assert.equal(1, 1)), true)
})

test('the effects of the function stay', () => {
  const s = spy()
  passes(() => {
    s(1)
    assert.fail('x')
  })
  assert.deepEqual(
    s.calls.map(c => c.args),
    [[1]],
  )
})

test('outside a test, passes gives the result', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true, force: true }))
  writeFileSync(
    join(p.dir, 'top.test.ts'),
    `import { assert, passes, test } from 'ubqtest'
const top = [passes(() => assert.equal(1, 2)), passes(() => assert.equal(1, 1))]
test('top', () => assert.deepEqual(top, [false, true]))
`,
  )
  const r = p.ubq('top.test.ts')
  assert.equal(r.code, 0, r.out)
})

test('other errors go through, and only a call that gives true is an assertion', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true, force: true }))
  writeFileSync(
    join(p.dir, 'p.test.ts'),
    `import { assert, passes, test } from 'ubqtest'
test('a TypeError goes through', () => {
  passes(() => (null as unknown as { x: number }).x)
  assert(true)
})
test('a rejection that is not an assertion goes through', async () => {
  await passes(async () => { throw new RangeError('out of range') })
  assert(true)
})
test('a call that gives true', () => {
  if (!passes(() => assert.equal(1, 1))) throw new Error('no')
})
test('a call that gives false', () => {
  passes(() => assert.equal(1, 2))
})
test('a call with no assertion in it', () => {
  passes(() => 1)
})
test('a call in a call', () => {
  passes(() => {
    if (!passes(() => assert.equal(1, 1))) throw new Error('no')
  })
})
`,
  )
  const blocks = p.ubq('p.test.ts').out.split('\n\n')
  const of = (name: string): string => blocks.find(b => b.startsWith(`FAIL p.test.ts > ${name}\n`)) ?? ''
  assert.contains(of('a TypeError goes through'), 'TypeError: Cannot read properties of null')
  assert.contains(of('a rejection that is not an assertion goes through'), 'RangeError: out of range')
  assert.equal(of('a call that gives true'), '')
  assert.contains(of('a call that gives false'), 'no assertion')
  assert.contains(of('a call with no assertion in it'), 'no assertion')
  assert.equal(of('a call in a call'), '')
  assert.contains(p.ubq('sql', "select asserts from test where id like '%gives true'").out, '"asserts":1')
})
