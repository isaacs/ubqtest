// The load hook that adds source counters to project files, for a
// test process (`counters-preload.ts`) and for a process below one
// (`child-coverage.ts`).
import { readFileSync, statSync } from 'node:fs'
// Not a named import: Bun does not have the function that removes types.
import * as nodeModule from 'node:module'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** What a collector gives to the hook. */
export interface Counting {
  /** True for a file of the project that can have counters. */
  wants(path: string): boolean
  /** The source with counters, or undefined if the file runs as it is. */
  change(
    path: string,
    source: string | undefined,
    /** True if `source` is the result of the function of the `compile` key. */
    compiled?: boolean,
  ): { source: string; js: boolean; format?: 'commonjs' | 'module' } | undefined
  /** The same for JavaScript that the runtime made from a JSX file, with a source map. */
  compiled?(path: string, made: string): string | undefined
  /** Notes a JSON module of the project that the process loaded. */
  data?(path: string): void
}

const FORMATS = new Set(['module', 'commonjs', 'module-typescript', 'commonjs-typescript', 'typescript'])

const deno = !!process.versions.deno
/**
 * A source map that changes no position. The parts are separate so
 * that the bundle of this file does not contain the marker itself:
 * a runtime reads the marker as the source map of the bundle.
 */
const NO_MAP = [
  '\n//# source',
  'MappingURL=data:application/json;base64,',
  btoa('{"version":3,"sources":[],"names":[],"mappings":""}'),
].join('')

interface Loaded {
  format?: string | null
  source?: unknown
}

/**
 * The result of a load hook for a module of the runtime, such as
 * `node:fs`, and undefined for each other module. Node 24.0 to
 * 24.3 refuse the result that they give themselves for such a
 * module, if the process also has a resolve hook. Node does not
 * read the source of such a module.
 */
export const builtin = (
  url: string,
  context: { format?: string | null },
): (Loaded & { shortCircuit: boolean }) | undefined =>
  !deno && (context.format === 'builtin' || nodeModule.isBuiltin(url))
    ? { format: 'builtin', source: '', shortCircuit: true }
    : undefined

const LIVE = /^(?:node:)?timers(\/promises)?$/
/**
 * On Bun and Deno, the module in place of `node:timers` or
 * `node:timers/promises` for an import of `specifier` in the file
 * `importer`: the path of `timers.ts` or of `timers-promises.ts`.
 * Only for a project file: a package can change the module object,
 * and the module here does not permit that.
 */
export const liveTimers = (specifier: string, importer: string | undefined): string | undefined => {
  const m = LIVE.exec(specifier)
  if (!m || !importer) return undefined
  const from = importer.startsWith('file:') ? fileURLToPath(importer) : importer
  // The two modules import the real ones.
  if (/[\\/]node_modules[\\/]/.test(from) || from.startsWith(import.meta.dirname + sep)) return undefined
  // ubq: not measured: the test of this function runs the source
  const end = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
  return join(import.meta.dirname, `timers${m[1] ? '-promises' : ''}${end}`)
}

// TypeScript source often imports `./a.js` for the file `./a.ts`:
// that is the name of the file after a build. Source for a bundler
// imports `./a` for the file `./a.ts`, and `./dir` for the file
// `./dir/index.ts`. Node and Deno look for the file with the name
// as it is written.
const SOURCE: Record<string, string[]> = {
  '.js': ['.ts', '.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
  '.jsx': ['.tsx'],
}
const ENDS = ['.ts', '.tsx', '.mts', '.js', '.mjs', '.jsx', '.cjs', '.json']
/** The other names of a relative import that names no file, in the order of the search. */
// ubq: not measured: this module loads before the counters start
export const names = (specifier: string): string[] => {
  // `./a?copy=1` is a new instance of `./a.ts`: the query stays.
  const [, path, query] = /^([^?#]*)(.*)$/s.exec(specifier) as unknown as [string, string, string]
  const ext = /\.[cm]?jsx?$/.exec(path)?.[0]
  const dir = path.replace(/\/$/, '')
  return [
    ...((ext && SOURCE[ext]) || []).map(source => path.slice(0, -ext!.length) + source),
    ...ENDS.map(end => path + end),
    ...ENDS.map(end => `${dir}/index${end}`),
  ].map(name => name + query)
}
export const isFile = (url: string): boolean => {
  try {
    return !url.startsWith('file:') || statSync(fileURLToPath(url)).isFile()
    // ubq: not measured: only Deno gives the URL of a file that does not exist
  } catch {
    return false
  }
}
/**
 * The result of the load of `url` with counters, if `find` gives a
 * collector for the path. `result` is what the runtime loaded.
 */
export const withCounters = <T extends Loaded>(
  url: string,
  result: T,
  find: (path: string) => Counting | undefined,
): T => {
  if (!url.startsWith('file:')) return result
  // With a load hook, Deno 2.9 gives no format for a JSON file
  // that `require` loads, and then reads the file as JavaScript.
  const json = deno && !result.format && url.endsWith('.json')
  // A mocked module instance has a query on its URL.
  const path = fileURLToPath(url.replace(/\?.*$/, ''))
  const counters = find(path)
  if (json || result.format === 'json') {
    counters?.data?.(path)
    // ubq: not measured: this module loads before the counters start
    return json ? { ...result, format: 'json' } : result
  }
  if (!counters) return result
  if (deno) {
    // Deno gives the JavaScript that it made from TypeScript, with
    // different positions, and it gives no format. The counters
    // need the positions of the source, so this hook reads the
    // file and removes the types.
    // ubq: not measured: this module loads before the counters start
    if (/\.[jt]sx$/.test(path)) {
      // Deno made JavaScript from the JSX, with a source map. The
      // counters go into that JavaScript.
      const made = counters.compiled?.(path, String(result.source))
      return made === undefined ? result : { ...result, source: made }
    }
    const ts = /\.[cm]?ts$/.test(path)
    // ubq: not measured: this module loads before the counters start
    if (!ts && !/\.[cm]?js$/.test(path)) return result
    const changed = counters.change(path, readFileSync(path, 'utf8'))
    // ubq: not measured: this module loads before the counters start
    if (!changed) return result
    // ubq: not measured: this module loads before the counters start
    const js = ts && !changed.js ? nodeModule.stripTypeScriptTypes(changed.source) : changed.source
    // With no map in the text, Deno changes the positions in a
    // stack trace with the map of its own JavaScript.
    // ubq: not measured: this module loads before the counters start
    return { ...result, source: ts ? js + NO_MAP : js }
  }
  // The loader of `require` gives no format for a `.js` file, and
  // `typescript` for a `.ts` file, when the package does not set
  // the type. Node then finds the format from the source.
  // ubq: not measured: this module loads before the counters start
  if (result.format != null && !FORMATS.has(result.format)) return result
  const changed = counters.change(path, (result.source as { toString(): string } | undefined)?.toString())
  if (!changed) return result
  // The cache can have the source with no types. Node then does
  // not load its code that removes types. With `typescript`, Node
  // must still find the format.
  // ubq: not measured: this module loads before the counters start
  const format = changed.format ?? (result.format === 'commonjs-typescript' ? 'commonjs' : 'module')
  return { ...result, source: changed.source, ...(changed.js && result.format !== 'typescript' && { format }) }
}
