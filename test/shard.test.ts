// --shard: a part of the test files, for a split over CI jobs.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, test } from 'ubqtest'
import { project, remove } from './setup.ts'

/**
 * A project with five test files. Each test adds its file and
 * UBQ_SHARD to a log, and fails if a file `fail-<name>` exists.
 */
const setup = () => {
  const p = project()
  cleanup(() => remove(p.dir))
  for (const name of ['a', 'b', 'c', 'd', 'e'])
    writeFileSync(
      join(p.dir, `${name}.test.ts`),
      `import { appendFileSync, existsSync } from 'node:fs'
import { assert, test } from 'ubqtest'
test('${name}', () => {
  appendFileSync('log', '${name} ' + process.env.UBQ_SHARD + '\\n')
  assert.equal(existsSync('fail-${name}'), false)
})
`,
    )
  /** The lines of the log, and the log is new for the next run. */
  const log = (): string[] => {
    const lines = readFileSync(join(p.dir, 'log'), 'utf8').trimEnd().split('\n').sort()
    rmSync(join(p.dir, 'log'))
    return lines
  }
  return { p, log }
}

test('each shard runs a part of the files, and the shards run each file one time', () => {
  const { p, log } = setup()
  const one = p.ubq('--shard', '1/2')
  assert.equal(one.last, 'pass: 3 tests, shard 1/2')
  assert.deepEqual(log(), ['a 1/2', 'c 1/2', 'e 1/2'])
  assert.equal(p.ubq('--shard=2/2').last, 'pass: 2 tests, shard 2/2')
  assert.deepEqual(log(), ['b 2/2', 'd 2/2'])
  // A shard of a selection, in the order of the paths.
  assert.equal(p.ubq('--shard', '2/2', 'c.test.ts', 'a.test.ts').last, 'pass: 1 test, shard 2/2')
  assert.deepEqual(log(), ['c 2/2'])
})

test('a shard with no files passes, with a note', () => {
  const { p } = setup()
  const r = p.ubq('--shard', '6/6')
  assert.deepEqual(
    [r.code, r.out, r.err],
    [0, '', 'ubq: shard 6/6 has no test files: the selection has fewer files than shards\n'],
  )
})

test('the command for the same order names the shard', () => {
  const { p } = setup()
  writeFileSync(join(p.dir, 'fail-c'), '')
  const failed = p.ubq('--shard', '1/2')
  assert.equal(failed.code, 1)
  assert.match(failed.out, /^For the same test order, run: ubq --shard 1\/2 --seed \d+$/m)
})

test('a wrong --shard is an error', () => {
  const { p } = setup()
  for (const arg of [['--shard'], ['--shard', '0/2'], ['--shard', '3/2'], ['--shard=x']])
    assert.deepEqual(
      [p.ubq(...arg).code, p.ubq(...arg).err],
      [4, 'ubq: --shard needs a part and a count of parts, such as: ubq --shard 1/4\n'],
      arg.join(' '),
    )
})
