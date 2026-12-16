// The `retries` key: a test that fails runs again.
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, test } from 'ubqtest'
import { cli, project } from './setup.ts'

/**
 * A project with one test file. `nth(name)` in it gives how often the
 * code called it with that name, in all processes.
 */
const flaky = (config: object, source: string) => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true, force: true }))
  p.configure({ typecheck: false, ...config })
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    `import { afterAll, assert, describe, test } from 'ubqtest'
import { appendFileSync, readFileSync } from 'node:fs'
const nth = (name: string): number => {
  appendFileSync('count.txt', name + '\\n')
  return readFileSync('count.txt', 'utf8').split('\\n').filter(line => line === name).length
}
${source}`,
  )
  const counts = (): Record<string, number> => {
    const out: Record<string, number> = {}
    for (const name of readFileSync(join(p.dir, 'count.txt'), 'utf8').trim().split('\n'))
      out[name] = (out[name] ?? 0) + 1
    return out
  }
  return { ...p, counts }
}

const SECOND = `test('stable', () => assert(nth('stable')))
test('second', () => {
  const n = nth('second')
  console.log('time ' + n)
  assert.equal(n, 2)
})
`

test('a test that passes on a retry is a pass, and the run shows it as flaky', () => {
  const p = flaky({ retries: 2 }, SECOND)
  const r = p.ubq()
  assert.equal(r.code, 0, r.out + r.err)
  assert.contains(
    r.out,
    `FLAKY a.test.ts > second
  failed 1 of 2 times. The first failure:
  expected values to be equal
  at a.test.ts:11:10
  > assert.equal(n, 2)
  actual:   1
  expected: 2
  output:
  | time 1
  rerun: ubq a.test.ts:8
`,
  )
  assert.match(r.last, /^pass: 2 tests, 1 flaky/)
  // Only the test that failed ran again.
  assert.deepEqual(p.counts(), { stable: 1, second: 2 })
  // The store has the result, the first failure, and the counts.
  assert.contains(p.ubq('show', 'a.test.ts > second').out, 'failed 1 of 2 times')
  assert.contains(p.ubq('history', 'a.test.ts > second').out, 'flaky: the test failed 1 of 2 times in run 1')
  assert.contains(p.ubq('--failed').err, 'no failed tests')
  // The coverage has each test.
  const tests = p.ubq('sql', "select count(distinct test) n from coverage where test != ''").out
  assert.contains(tests, '2')
})

test('with no retries key, the first failure fails the run', () => {
  const p = flaky({}, SECOND)
  const r = p.ubq()
  assert.equal(r.code, 1)
  assert.contains(r.out, 'FAIL a.test.ts > second')
  assert.deepEqual(p.counts(), { stable: 1, second: 1 })
})

test('a test that fails each time fails the run, after each retry', () => {
  const p = flaky({ retries: 2 }, "test('bad', () => assert.equal(nth('bad'), 0))\n")
  const r = p.ubq()
  assert.equal(r.code, 1)
  assert.contains(r.out, 'FAIL a.test.ts > bad\n  failed 3 of 3 times.\n')
  assert.match(r.last, /^fail: 1 failed, 0 passed/)
  assert.deepEqual(p.counts(), { bad: 3 })
  // --repeat counts each failure: it has no retries.
  p.ubq('--repeat', '2')
  assert.deepEqual(p.counts(), { bad: 5 })
})

test('a file error runs the file again: the process ended in a test', () => {
  const p = flaky(
    { retries: 1 },
    `test('before', () => assert(nth('before')))
test('ends', () => {
  if (nth('ends') === 1) process.kill(process.pid, 'SIGKILL')
  assert(true)
})
test('after', () => assert(nth('after')))
`,
  )
  const r = p.ubq()
  assert.equal(r.code, 0, r.out + r.err)
  assert.contains(r.out, 'FLAKY a.test.ts\n  failed 1 of 2 times. The first error:\n  the test process ended')
  assert.match(r.last, /^pass: 3 tests, 1 flaky/)
  assert.deepEqual(p.counts(), { before: 2, ends: 2, after: 1 })
})

test('a file error in each run, and a test that passed in one run', () => {
  const p = flaky(
    { retries: 1 },
    `test('first', () => assert.equal(nth('first'), 1))
afterAll(() => { throw new Error('always') })
`,
  )
  const r = p.ubq()
  assert.equal(r.code, 1)
  assert.contains(r.out, 'ERROR a.test.ts\n  failed 2 of 2 times.')
  // It passed one time, so it is a pass.
  assert.contains(r.out, 'FLAKY a.test.ts > first')
  assert.match(r.last, /^fail: 1 error, 0 failed, 1 passed, 1 flaky/)
})

test('the JUnit file has a pass, and the report names no testdir that is gone', () => {
  const p = flaky(
    { retries: 1, junit: 'results.xml' },
    `import { testdir } from 'ubqtest'
test('dir', () => {
  testdir({ 'a.txt': 'hi' })
  assert.equal(nth('dir'), 2)
})
`,
  )
  const r = p.ubq()
  assert.equal(r.code, 0, r.out + r.err)
  const xml = readFileSync(join(p.dir, 'results.xml'), 'utf8')
  assert.contains(xml, 'failures="0"')
  assert(!xml.includes('<failure'))
  assert(!r.out.includes('testdir:'))
})

test('a file that --max-time stops has no retry', () => {
  const p = flaky(
    { retries: 2 },
    "test('long', async () => { assert(nth('long')); await new Promise(r => setTimeout(r, 60_000)) }, )\n",
  )
  const r = p.ubq('--max-time', '2000')
  assert.equal(r.code, 1)
  assert.contains(r.out, 'ERROR a.test.ts\n  the run reached its time limit (--max-time 2000 ms)')
  assert.deepEqual(p.counts(), { long: 1 })
})

test('in GitHub Actions, a flaky test is a warning, and a row of the summary', () => {
  const p = flaky({ retries: 1 }, SECOND)
  const file = join(p.dir, 'summary.md')
  const r = spawnSync(process.execPath, [cli], {
    cwd: p.dir,
    encoding: 'utf8',
    env: { ...process.env, CI: '', GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: file },
  })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /^::warning file=a\.test\.ts,line=11/m)
  assert(!r.stdout.includes('::error'))
  assert.contains(readFileSync(file, 'utf8'), '| FLAKY | a.test.ts > second |')
})

test('an entry of the runs key has its own retries', () => {
  const p = flaky(
    { retries: 1, runs: [{ name: 'local', retries: 0 }, { name: 'ci' }] },
    "test('twice', () => assert.equal(nth(process.env.UBQ_RUN!) % 2, 0))\n",
  )
  const r = p.ubq()
  assert.equal(r.code, 1)
  assert.contains(r.out, 'runs: 1 of 2 failed: local.')
  assert.deepEqual(p.counts(), { local: 1, ci: 2 })
  p.configure({ retries: -1 })
  const bad = p.ubq()
  assert.equal(bad.code, 4)
  assert.contains(bad.err, '"ubq.retries" in package.json must be a whole number, 0 or more')
})
