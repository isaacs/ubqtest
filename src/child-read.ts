// The test process reads the coverage that its child processes
// wrote, and gives it as coverage of the test that runs.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { flatten, mergeRanges, sourceCoverage } from './coverage.ts'
import { type Region, snapshot } from './counters.ts'
import type { Coverage } from './events.ts'
import type { SourceRegions } from './source-map.ts'

// `node:crypto` loads at the first hash: each test process loads this
// file, and the load of the module takes time.
const hash = (algorithm: 'sha1', data: string | Buffer): string =>
  process.getBuiltinModule('node:crypto').hash(algorithm, data)

/**
 * The variable with the projects that a process counts for: a JSON
 * list of scopes. A scope is the root of a project, the folder for
 * the counts, and the tag of the test that started the process, if
 * a test did. A list, because a test of one project can start the
 * tests of a second one, and each test process wants the counts of
 * the processes below it.
 */
export const ENV = 'UBQ_CHILD_COVERAGE'
export type Scope = [root: string, dir: string, tag?: number]

/** The key of the folder that the children of this test process write to. */
export const CHILDREN = Symbol.for('ubqtest.children')
export interface Children {
  dir: string
  root: string
}

/** What one child process wrote: its total counts for each file, from its start. */
export interface ChildCounts {
  files: Record<string, { cache: string; counts: number[] }>
}

/** The counts that each file of a child had at the last read. */
const last = new Map<string, Map<string, number[]>>()
const regions = new Map<string, { regions: Region[]; sources?: SourceRegions[] } | undefined>()
/** Files that had their first snapshot from a child. */
const seen = new Set<string>()

/** The tests that started a child. The tag of a test is its place here. */
const tests: string[] = []

/**
 * Gives the tag of a test to each process that starts from now on,
 * through the environment. With no test, such a process has no tag.
 */
export const childrenOf = (id?: string): void => {
  const mine = (globalThis as { [CHILDREN]?: Children })[CHILDREN]
  if (!mine) return
  let list: unknown
  try {
    list = JSON.parse(process.env[ENV] ?? '')
  } catch {
    return
  }
  // A test can turn the coverage of its children off.
  if (!Array.isArray(list)) return
  process.env[ENV] = JSON.stringify(
    (list as Scope[]).map(scope =>
      scope[1] !== mine.dir ? scope : id === undefined ? scope.slice(0, 2) : [scope[0], scope[1], tests.push(id) - 1],
    ),
  )
}

/**
 * The code that the child processes ran since the last call, by
 * test. A child writes its counts when it ends, and on a timer. The
 * key is the test that started the child. The counts of a child
 * that no test started have the key `''`.
 */
export const readChildren = (): Map<string, Coverage['files']> => {
  const all = new Map<string, Coverage['files']>()
  const mine = (globalThis as { [CHILDREN]?: Children })[CHILDREN]
  if (!mine) return all
  let names: string[]
  try {
    names = readdirSync(mine.dir)
  } catch {
    // No child wrote a file.
    return all
  }
  const outs = new Map<string, Map<string, number[]>>()
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const test = tests[Number(/^t(\d+)-/.exec(name)?.[1])] ?? ''
    const out = outs.get(test) ?? new Map<string, number[]>()
    outs.set(test, out)
    let data: ChildCounts
    try {
      data = JSON.parse(readFileSync(join(mine.dir, name), 'utf8')) as ChildCounts
    } catch {
      continue
    }
    const before = last.get(name) ?? new Map<string, number[]>()
    last.set(name, before)
    for (const [file, { cache, counts }] of Object.entries(data.files)) {
      const old = before.get(file)
      before.set(file, counts)
      const more = old?.length === counts.length ? counts.map((n, i) => Math.max(0, n - old[i]!)) : counts
      if (!more.some(Boolean)) continue
      if (!regions.has(cache)) {
        try {
          // The child made this cache entry when it loaded the file.
          const entry = JSON.parse(readFileSync(join(mine.root, '.ubq', 'counters', cache), 'utf8')) as {
            regions: Region[]
            sources?: SourceRegions[]
          }
          // For a built file: the sources that have the content that its map is of.
          const sources = entry.sources?.filter(source => {
            try {
              return hash('sha1', readFileSync(join(mine.root, source.file))) === source.hash
            } catch {
              return false
            }
          })
          regions.set(cache, { regions: entry.regions, ...(sources?.length && { sources }) })
        } catch {
          regions.set(cache, undefined)
        }
      }
      const known = regions.get(cache)
      if (known?.regions.length !== counts.length) continue
      const found = known.sources
        ? sourceCoverage(known.sources, more, seen)
        : [{ file, ranges: flatten([{ ranges: snapshot(known.regions, Uint32Array.from(more), !seen.has(file)) }]) }]
      if (!known.sources) seen.add(file)
      for (const { file: name, ranges } of found) {
        const same = out.get(name)
        out.set(name, same ? mergeRanges(same, ranges) : ranges)
      }
    }
  }
  for (const [test, out] of outs)
    if (out.size)
      all.set(
        test,
        [...out].map(([file, ranges]) => ({ file, ranges })),
      )
  return all
}
