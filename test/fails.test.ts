// The fails option: a test that must fail.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, describe, test } from 'ubqtest'
import { project } from './setup.ts'

test('a failed assertion passes the test', { fails: 'an example' }, () => {
  assert.equal(1, 2)
})

test('a caught failed assertion passes the test', { fails: 'an example' }, () => {
  try {
    assert.equal(1, 2)
  } catch {
    // The record of the failure stays.
  }
})

test('a rejection passes the test', { fails: 'an example' }, async () => {
  await Promise.resolve()
  throw new Error('no')
})

test('false makes a normal test', { fails: false }, () => {
  assert(true)
})

describe('a group gives the option to its tests', { fails: 'an example' }, () => {
  test('a', () => {
    assert.equal(1, 2)
  })
})

test('a test with the option fails, if it does not fail for a correct reason', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true, force: true }))
  writeFileSync(
    join(p.dir, 'f.test.ts'),
    `import { assert, beforeEach, describe, passes, test } from 'ubqtest'
test('passes', { fails: 'issue 1' }, () => {
  assert(true)
})
test('no assertion', { fails: 'issue 1' }, () => {})
test('time limit', { fails: 'issue 1', timeout: 20 }, () => {
  for (const end = Date.now() + 100; Date.now() < end; );
})
test('in passes', { fails: 'issue 1' }, () => {
  if (passes(() => assert.fail('x'))) throw new Error('no')
  assert(true)
})
test('skip', { fails: 'issue 1' }, ({ skip }) => skip('not now'))
test('unhandled', { fails: 'issue 1' }, async () => {
  void Promise.reject(new Error('stray'))
  await new Promise(done => setTimeout(done, 50))
})
describe('hook', () => {
  beforeEach(() => {
    throw new Error('setup')
  })
  test('throws', { fails: 'issue 1' }, () => {
    throw new Error('no')
  })
})
`,
  )
  const r = p.ubq('f.test.ts')
  const blocks = r.out.split('\n\n')
  const of = (name: string): string => blocks.find(b => b.startsWith(`FAIL f.test.ts > ${name}\n`)) ?? ''
  const passed =
    'the test did not fail, and it has the option fails: "issue 1". If the test is correct now, remove the option fails.'
  assert.contains(of('passes'), passed)
  assert.contains(of('no assertion'), 'the test ran no assertions')
  assert.contains(of('time limit'), 'its time limit is 20 ms')
  assert.contains(of('in passes'), passed)
  assert.contains(of('hook > throws'), 'Error: setup')
  // The unhandled rejection is a failure of the test.
  assert.contains(r.out, 'fail: 5 failed, 1 passed, 1 skipped')
})
