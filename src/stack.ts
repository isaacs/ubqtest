// Stack traces as lists of user code locations.
import { sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { COLUMN, PLACES } from './counters.ts'
import type { Location } from './events.ts'
import { rel } from './project.ts'
import { workerd } from './workerd.ts'

const own = import.meta.dirname + sep

// `at fn (file:///a/b.ts:1:2)`, `at file:///a/b.ts:1:2`, `at fn (/a/b.ts:1:2)`
// Bun omits the column of some frames: `at /a/b.ts:1`
// Bun on Windows gives the path with its drive: `at fn (C:\a\b.ts:1:2)`
// A path can have spaces: `at fn (/a b/c.ts:1:2)`
// A path can have `(` and `)`, as a route folder has: `at fn (/a/($id)/c.ts:1:2)`
const frame = /(?:\(|at (?:async )?)((?:file:\/\/)?(?:\/|[A-Za-z]:[\\/]).+?):(\d+)(?::(\d+))?\)?$/

/** The frames of `stack` that are in user code, innermost first. */
export const userFrames = (stack: string | undefined, limit = 6): Location[] => {
  const out: Location[] = []
  if (!stack) return out
  const fix = (globalThis as Record<symbol, unknown>)[Symbol.for(COLUMN)] as
    | ((file: string, line: number, column: number) => number)
    | undefined
  // workerd names a module by its path with no first `/`:
  // `at fn (a/b.ts:1:2)`
  const lines = workerd()
    ? stack.replace(/^(\s+at (?:.* \()?)(?![\w.-]+:\/|\/)(?=[^\s()]+:\d+:\d+\)?$)/gm, '$1/')
    : stack
  const made = (globalThis as Record<symbol, unknown>)[Symbol.for(PLACES)] as Map<string, number[][]> | undefined
  for (const line of lines.split('\n')) {
    const m = frame.exec(line.trimEnd())
    if (!m) continue
    const raw = m[1]!.replace(/\?[^:]*$/, '')
    const path = raw.startsWith('file://') ? fileURLToPath(raw) : raw
    if (path.startsWith(own) || path.includes(`${sep}node_modules${sep}`)) continue
    const file = rel(path)
    let at = +m[2]!
    let column = +(m[3] ?? 1)
    const point = made?.get(path.replace(/^\//, ''))?.findLast(([l, c]) => l! < at || (l === at && c! <= column))
    if (point) [, , at, column] = point as [number, number, number, number]
    // With source counters, the code that ran has more text on a line.
    out.push({ file, line: at, column: fix ? fix(file, at, column) : column })
    if (out.length === limit) break
  }
  return out
}

/** The user code location that called into the library. */
export const callSite = (): Location | undefined => userFrames(new Error().stack, 1)[0]
