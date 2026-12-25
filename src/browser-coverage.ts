// The coverage that Chromium records for a page, as coverage of the
// files of the project.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { flatten, mergeRanges } from './coverage.ts'
import type { Coverage } from './events.ts'
import { projectRoot, rel } from './project.ts'
import { inlineMap, mapText, sourceRegions, TOKEN, type Traced, tracedPoints } from './source-map.ts'

interface Range {
  startOffset: number
  endOffset: number
  count: number
}
/** One script of a page, from `page.coverage.stopJSCoverage()` of Playwright. */
export interface Script {
  url: string
  source?: string
  functions: { ranges: Range[] }[]
}

/** The folder of the git repository of the project, or the project root if it is in none. */
let repository: string | undefined
const repositoryRoot = (): string => {
  if (repository !== undefined) return repository
  const root = projectRoot()
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return (repository = dir)
    if (dirname(dir) === dir) return (repository = root)
  }
}

/** True for a source of a map whose coverage is wanted: a file of the repository, not of a package. */
const wants = (path: string): boolean =>
  path.startsWith(repositoryRoot() + sep) && !path.includes(`${sep}node_modules${sep}`)

/** The files of the repository that git does not ignore, by the last part of the path. */
let names: Map<string, string[]> | undefined
/** The files of the repository whose path ends with a path. */
const filesAt = (inside: string): string[] => {
  if (!names) {
    names = new Map()
    const list = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: repositoryRoot(),
      encoding: 'utf8',
      maxBuffer: 2 ** 30,
    })
    // ubq: not measured: git is on each machine of the tests
    for (const file of (list.stdout ?? '').split('\0')) {
      const name = file.slice(file.lastIndexOf('/') + 1)
      const same = names.get(name)
      if (same) same.push(file)
      else names.set(name, [file])
    }
  }
  const end = '/' + inside.replaceAll('\\', '/')
  return (names.get(end.slice(end.lastIndexOf('/') + 1)) ?? [])
    .filter(file => `/${file}`.endsWith(end))
    .map(file => resolve(repositoryRoot(), file))
}

const LINKED = /\/\/# sourceMappingURL=([^\s'"]+)\s*$/
/** The traced maps of the scripts of this process, by the text of the script. */
const traces = new Map<string, Traced | undefined>()

/**
 * The points of the source map of a script, to the files of the
 * repository. The map is at the end of the script, or in a file
 * that its last line names: on the disk for a script of `base`, or
 * from `load`, which reads a URL of the origin of the script.
 */
const traced = async (
  script: Script & { source: string },
  disk: string | undefined,
  load: (url: string) => Promise<string | undefined>,
): Promise<Traced | undefined> => {
  if (traces.has(script.source)) return traces.get(script.source)
  let found: Traced | undefined
  // A map in the script can be most of its text.
  const link = LINKED.exec(script.source.slice(script.source.lastIndexOf('//# sourceMappingURL=')))?.[1]
  try {
    const root = projectRoot()
    const folder = disk ? dirname(disk) : root
    let map: ReturnType<typeof mapText> | undefined
    if (link?.startsWith('data:'))
      map = mapText(Buffer.from(link.slice(link.indexOf(',') + 1), 'base64').toString(), folder)
    else if (link) {
      const url = new URL(link, script.url)
      const file = disk && resolve(folder, decodeURIComponent(link))
      if (file && existsSync(file)) map = mapText(readFileSync(file, 'utf8'), dirname(file))
      else if (url.origin === new URL(script.url).origin) {
        const text = await load(url.href)
        if (text) map = mapText(text, folder)
      }
    }
    // The folder of a script that is not a file of `base` is not
    // known: a source can be in a folder above the project. A
    // bundler can lose the folder of a source: it can be each file
    // of the repository with the same end of its path.
    const above: string[] = []
    if (!disk) for (let dir = root; wants(dir + sep); dir = dirname(dir)) above.push(dir)
    found =
      map &&
      tracedPoints(script.source, map, root, wants, inside => [
        ...above.map(dir => resolve(dir, inside)),
        ...filesAt(inside),
      ])
  } catch {
    // A URL or a map that cannot be read: the script has no map.
  }
  traces.set(script.source, found)
  return found
}

/**
 * The ranges of a script as ranges of the files of its map. A
 * range of a file starts at the first token that the range of the
 * script has of that file, and ends at the end of the last one.
 */
const mapped = (script: Script, { files, points }: Traced): Coverage['files'] => {
  /** The index of the first point at or after an offset in the script. */
  const first = (offset: number): number => {
    let lo = 0
    let hi = points.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (points[mid]![0] < offset) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const ranges = files.map((): Range[] => [])
  for (const range of script.functions.flatMap(f => f.ranges)) {
    const extents = new Map<number, [start: number, last: number]>()
    for (let k = first(range.startOffset), to = first(range.endOffset); k < to; k++) {
      const [, file, at] = points[k]!
      const extent = extents.get(file)
      if (!extent) extents.set(file, [at, at])
      else if (at < extent[0]) extent[0] = at
      else if (at > extent[1]) extent[1] = at
    }
    for (const [file, [start, last]] of extents) {
      TOKEN.lastIndex = last
      // ubq: not measured: each point of a map is at a token
      const endOffset = last + (TOKEN.exec(files[file]!.text)?.[0].length ?? 0)
      ranges[file]!.push({ startOffset: start, endOffset, count: range.count })
    }
  }
  return files
    .map(({ path }, i) => ({ file: rel(path), ranges: flatten([{ ranges: ranges[i]! }]) }))
    .filter(file => file.ranges.length)
}

/**
 * The coverage of the files that a page ran.
 *
 * A script with a source map is coverage of each source of the map
 * that is a file of the repository of the project, whatever its
 * URL: a bundle of many files, a script that `page.route` gives, a
 * file of a different package of the repository.
 *
 * With no such map, the file of a script of `base` is the file at
 * the path of its URL, from the project root. If the text of the
 * script is the text of the file, the positions are the same. A
 * script with no such file gives no coverage.
 *
 * A source of a map that changed after the build of its script has
 * no places in the script. All of that file counts as code that
 * ran, and so does all of each built file that is older than it.
 */
export const pageCoverage = async (
  scripts: Script[],
  base: string,
  load: (url: string) => Promise<string | undefined> = async () => undefined,
): Promise<Coverage['files']> => {
  const root = projectRoot()
  const files: Coverage['files'] = []
  const add = (more: Coverage['files']): void => {
    for (const { file, ranges } of more) {
      // A page can load a file two times.
      const same = files.find(f => f.file === file)
      if (same) same.ranges = mergeRanges(same.ranges, ranges)
      else files.push({ file, ranges })
    }
  }
  for (const script of scripts) {
    let path = script.url.startsWith(base) ? join(root, decodeURIComponent(new URL(script.url).pathname)) : undefined
    if (path && (!path.startsWith(root + sep) || !existsSync(path) || !statSync(path).isFile())) path = undefined
    const source = path && !path.includes(`${sep}node_modules${sep}`) ? readFileSync(path, 'utf8') : undefined
    let functions = script.functions
    const one = source !== undefined && script.source !== undefined && script.source !== source
    if (one && inlineMap(script.source!)?.sources?.length === 1) {
      // A server made the script from the file.
      // The widest range is first: it is the script, and it becomes
      // the file.
      const made = functions
        .flatMap(f => f.ranges)
        // ubq: not measured: test files have no two ranges with one start
        .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)
      const regions = sourceRegions(
        made.map(r => ({ start: r.startOffset, end: r.endOffset, fn: true, parent: -1 })),
        script.source!,
        source,
      )
      if (!regions) continue
      functions = [
        { ranges: regions.map((r, i) => ({ startOffset: r.start, endOffset: r.end, count: made[i]!.count })) },
      ]
    } else if (script.source?.includes('sourceMappingURL=')) {
      const found = await traced(script as Script & { source: string }, path, load)
      if (found) {
        add(mapped(script, found))
        // A change to a source that is newer than its build, or a
        // new build, must select the test: all of each such file.
        add(
          [...found.stale, ...(found.stale.length && path ? [path] : [])].map(file => ({
            file: rel(file),
            ranges: [0, statSync(file).size, 1],
          })),
        )
        continue
      }
    }
    // The text of the script is not the text of the file, and no map says how.
    if (source === undefined || (one && functions === script.functions)) continue
    const ranges = flatten(functions)
    if (ranges.length) add([{ file: rel(path!), ranges }])
  }
  return files
}
