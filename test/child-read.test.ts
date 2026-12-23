// The reader of the counts that child processes write: files that
// it cannot use.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, cleanup, test } from 'ubqtest'
import type { Children } from '../src/child-read.ts'

// The library loaded its copy before coverage started. This copy
// has coverage.
const { CHILDREN, ENV, childrenOf, readChildren }: typeof import('../src/child-read.ts') = await import(
  '../src/child-read.ts?copy' as string
)

test('a child file that is not JSON, a cache entry that is not there, and counts of a different file', () => {
  const root = mkdtempSync(join(tmpdir(), 'ubq-child-read-'))
  cleanup(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'children')
  mkdirSync(dir)
  mkdirSync(join(root, '.ubq/counters'), { recursive: true })
  const region = { start: 0, end: 10, fn: true, parent: -1 }
  // The source of the map is not there.
  writeFileSync(
    join(root, '.ubq/counters/child-read-two.json'),
    JSON.stringify({ regions: [region, region], sources: [{ file: 'gone.ts', hash: 'x' }] }),
  )
  writeFileSync(join(dir, 'bad.json'), '{')
  writeFileSync(join(dir, 'notes.txt'), '')
  writeFileSync(
    join(dir, '1.json'),
    JSON.stringify({
      files: {
        'a.ts': { cache: 'child-read-missing.json', counts: [1] },
        'b.ts': { cache: 'child-read-two.json', counts: [1, 1, 1] },
      },
    }),
  )
  // This process reads its own children with the same key.
  const shared = globalThis as { [CHILDREN]?: Children }
  const own = shared[CHILDREN]
  cleanup(() => void (shared[CHILDREN] = own))
  shared[CHILDREN] = { dir, root }
  assert.deepEqual(readChildren(), new Map())
  // A folder that is not there.
  shared[CHILDREN] = { dir: join(root, 'none'), root }
  assert.deepEqual(readChildren(), new Map())
})

test('childrenOf: the tag of a test in the scope of this process', () => {
  const shared = globalThis as { [CHILDREN]?: Children }
  const own = shared[CHILDREN]
  const before = process.env[ENV]
  cleanup(() => {
    shared[CHILDREN] = own
    if (before === undefined) delete process.env[ENV]
    else process.env[ENV] = before
  })
  shared[CHILDREN] = { dir: '/b/dir', root: '/b' }
  // The scope of a process above has its own tag.
  const list = [
    ['/a', '/a/dir', 7],
    ['/b', '/b/dir'],
  ]
  process.env[ENV] = JSON.stringify(list)
  childrenOf('t.test.ts > one')
  const tagged = JSON.parse(process.env[ENV]) as unknown[][]
  assert.deepEqual(tagged[0], list[0])
  assert.equal(typeof tagged[1]![2], 'number')
  childrenOf()
  assert.deepEqual(JSON.parse(process.env[ENV]), list)
  // A test turned the coverage of its children off.
  process.env[ENV] = '0'
  childrenOf('t.test.ts > one')
  assert.equal(process.env[ENV], '0')
  process.env[ENV] = '{'
  childrenOf('t.test.ts > one')
  assert.equal(process.env[ENV], '{')
  delete process.env[ENV]
  childrenOf('t.test.ts > one')
  assert(!(ENV in process.env))
})
