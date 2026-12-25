// Regions of JavaScript that a runtime made from a source file, as
// regions of the source file. Deno compiles a `.tsx` or `.jsx` file
// before a load hook sees it, and gives the JavaScript with an
// inline source map. The counters go into that JavaScript.
import { readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { Region } from './counters.ts'

// `node:crypto` loads at the first hash: each test process loads this
// file, and the load of the module takes time.
const hash = (algorithm: 'sha1', data: string | Buffer): string =>
  process.getBuiltinModule('node:crypto').hash(algorithm, data)

const INLINE = /\/\/# sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)\s*$/
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** The offset of the start of each line. */
const lineStarts = (text: string): number[] => {
  const out = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) out.push(i + 1)
  return out
}

/**
 * The points of the map: an offset in the JavaScript, and the offset
 * in the source of the same token. In the order of the JavaScript.
 */
const points = (mappings: string, made: string, source: string): [made: number, source: number][] => {
  const sourceLines = lineStarts(source)
  return allPoints(mappings, made, () => sourceLines).map(([at, , to]) => [at, to])
}

/**
 * The points of a map with more than one source: an offset in the
 * JavaScript, the index of the source, and the offset in that
 * source. `linesOf` gives the line starts of a source, or undefined
 * for a source that is not wanted.
 */
const allPoints = (
  mappings: string,
  made: string,
  linesOf: (index: number) => number[] | undefined,
): [made: number, index: number, source: number][] => {
  const madeLines = lineStarts(made)
  const out: [number, number, number][] = []
  let line = 0
  let column = 0
  let index = 0
  let sourceLine = 0
  let sourceColumn = 0
  let fields: number[] = []
  let value = 0
  let shift = 0
  const segment = (): void => {
    if (fields.length >= 4) {
      column += fields[0]!
      index += fields[1]!
      sourceLine += fields[2]!
      sourceColumn += fields[3]!
      const start = linesOf(index)?.[sourceLine]
      if (start !== undefined) out.push([madeLines[line]! + column, index, start + sourceColumn])
    } else if (fields.length) column += fields[0]!
    fields = []
  }
  for (const char of mappings) {
    if (char === ',' || char === ';') {
      segment()
      if (char === ';') {
        line++
        column = 0
      }
      continue
    }
    const digit = BASE64.indexOf(char)
    value += (digit & 31) << shift
    if (digit & 32) shift += 5
    else {
      fields.push(value & 1 ? -(value >> 1) : value >> 1)
      value = shift = 0
    }
  }
  segment()
  return out
}

/** The source map at the end of `made`, or undefined if it has none. */
export const inlineMap = (made: string): { mappings: string; sources?: string[] } | undefined => {
  const inline = INLINE.exec(made)
  if (!inline) return undefined
  try {
    return JSON.parse(Buffer.from(inline[1]!, 'base64').toString())
  } catch {
    return undefined
  }
}

// A word, a string, or one character.
export const TOKEN = /[\w$]+|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[^]/y

/**
 * The regions of `made` as regions of `source`. `made` must end with
 * an inline source map. Returns undefined if it has none.
 *
 * A map has a point for the start of each token. So a region starts
 * at its first token, and ends at the end of its last token.
 */
export const sourceRegions = (regions: Region[], made: string, source: string): Region[] | undefined => {
  const map = inlineMap(made)
  if (!map) return undefined
  let all: [number, number][]
  try {
    all = points(map.mappings, made, source)
  } catch {
    return undefined
  }
  /** The index of the first point at or after an offset in `made`. */
  const first = (offset: number): number => {
    let lo = 0
    let hi = all.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (all[mid]![0] < offset) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return regions.map((region, i) => {
    if (i === 0) return { ...region, start: 0, end: source.length }
    const from = first(region.start)
    const to = first(region.end) - 1
    // No token of the region is in the map.
    if (from > to) return { ...region, start: 0, end: 0 }
    let start = Infinity
    let end = 0
    for (let k = from; k <= to; k++) {
      const at = all[k]![1]
      start = Math.min(start, at)
      TOKEN.lastIndex = at
      // ubq: not measured: each point of a map is at a token
      end = Math.max(end, at + (TOKEN.exec(source)?.[0].length ?? 0))
    }
    return { ...region, start, end }
  })
}

/** The regions of one source file of a built file, and the counters of each region. */
export interface SourceRegions {
  /** Path from the project root. */
  file: string
  /** The hash of the source text that the map is of. */
  hash: string
  /** The regions of the source file itself, as for a file that a test loads. */
  regions: Region[]
  /**
   * `counters[i]` has the indexes, in the built file, of the counters
   * of `regions[i]`. An empty list: the code of the region is not in
   * the built file, or no counter is at its place.
   */
  counters: number[][]
}

interface SourceMap {
  mappings?: string
  sources?: string[]
  sourceRoot?: string
  sourcesContent?: (string | null)[]
}

const LINKED = /\/\/# sourceMappingURL=([^\s'"]+)\s*$/

/**
 * The source map of a built file: at its end, or in the file that
 * its last line names. Gives the map, its text (the built file can
 * stay the same when the map changes), and the folder that the
 * paths of the sources start from.
 */
export const mapOf = (made: string, path: string): { map: SourceMap; text: string; base: string } | undefined => {
  const linked = LINKED.exec(made.slice(-100_000))
  if (!linked) return undefined
  try {
    if (linked[1]!.startsWith('data:')) {
      const text = Buffer.from(linked[1]!.slice(linked[1]!.indexOf(',') + 1), 'base64').toString()
      return { map: JSON.parse(text) as SourceMap, text, base: dirname(path) }
    }
    const file = resolve(dirname(path), decodeURIComponent(linked[1]!))
    return mapText(readFileSync(file, 'utf8'), dirname(file))
  } catch {
    // No map file, or text that is not a map.
    return undefined
  }
}

/** A source map from its text, and the folder that the paths of its sources start from. */
export const mapText = (text: string, base: string): { map: SourceMap; text: string; base: string } => ({
  map: JSON.parse(text) as SourceMap,
  text,
  base,
})

/**
 * The files that a source of a map can be, the most probable one
 * first. `webpack://name/./src/a.ts` is a path from the project
 * root, and the name can have a scope (`@scope/name`). A name with an other scheme, such as `http:`, is not a
 * file. `elsewhere` gives more files for the path with no `../` at
 * its start: a bundler can lose the folder that a name starts from.
 */
const sourcePaths = (
  name: string,
  base: string,
  root: string,
  sourceRoot = '',
  elsewhere?: (inside: string) => string[],
): string[] => {
  const webpack = /^webpack:\/\/(?:@[^/]+\/)?[^/]*\/(.*)$/.exec(name)?.[1]
  if (webpack === undefined && (/^[a-z][a-z+.-]+:/i.test(name) || /^[a-z][a-z+.-]+:/i.test(sourceRoot))) return []
  const inside = (webpack ?? join(sourceRoot, name)).replace(/^(\.\.?[\\/])+/, '')
  return [
    webpack === undefined ? resolve(base, sourceRoot, name) : resolve(root, webpack),
    ...(elsewhere?.(inside) ?? []),
  ]
}

/**
 * Line starts that make an offset of a source from which its line
 * and its column can be read: the line times `WIDTH`, plus the
 * column.
 */
const WIDTH = 1e6
const PLACES = new Proxy({ length: Infinity } as unknown as number[], { get: (_, n) => +(n as string) * WIDTH })

/** What `tracedPoints` gives. */
export interface Traced {
  /** The source files, each with its text. */
  files: { path: string; text: string }[]
  /**
   * An offset in the built file, the index of the source file, and
   * the offset in that file of the same token. In the order of the
   * built file.
   */
  points: [made: number, file: number, source: number][]
  /**
   * The sources that changed after the build, and the built files
   * that are older than such a source. The points have no code of
   * a source that changed.
   */
  stale: string[]
}

/**
 * The points of the map of a built file, to the files that are its
 * sources. A source that is a built file too, with a map of its
 * own or a `.map` file next to it, gives the sources of that map:
 * a bundle of the output of a compiler has points to the source of
 * the compiler. `depth` is the count of such steps.
 *
 * `wants` is true for the path of a source that is wanted. A source
 * whose text is not the text that the map has for it changed after
 * the build: it has no points, and `stale` has its path. `elsewhere`
 * gives more files that a source can be, from its path with no
 * `../` at its start. Such a file is the source if the map has its
 * text. With no text in the map, it is the file that has the most
 * names of the built file at the places of the points, if that is
 * more than half of them. A file that `elsewhere` gave, and that
 * is not the source, counts as a source that changed only if it is
 * the only such file. Undefined if the map names no source that is
 * wanted.
 */
export const tracedPoints = (
  made: string,
  { map, base }: { map: SourceMap; base: string },
  root: string,
  wants: (path: string) => boolean,
  elsewhere?: (inside: string) => string[],
  depth = 4,
): Traced | undefined => {
  if (typeof map.mappings !== 'string' || !Array.isArray(map.sources)) return undefined
  const files: Traced['files'] = []
  const stale: string[] = []
  const fileOf = (path: string, text: string): number => {
    const at = files.findIndex(file => file.path === path)
    return at < 0 ? files.push({ path, text }) - 1 : at
  }
  interface Step {
    lines: number[]
    file?: number
    /** The files that can be the source, with no text in the map. */
    maybe?: Traced['files']
    text?: string
    inner?: Traced
    ids?: number[]
  }
  const steps = map.sources.map((name, i): Step | undefined => {
    const content = map.sourcesContent?.[i]
    let path: string | undefined
    let text = ''
    const old: string[] = []
    const maybe: Traced['files'] = []
    const all = typeof name === 'string' ? sourcePaths(name, base, root, map.sourceRoot, elsewhere) : []
    for (const one of all) {
      if (!wants(one)) continue
      try {
        text = readFileSync(one, 'utf8')
      } catch {
        continue
      }
      if (content === text || (typeof content !== 'string' && one === all[0])) {
        path = one
        break
      }
      if (typeof content === 'string') old.push(one)
      else maybe.push({ path: one, text })
    }
    if (!path) {
      stale.push(...old.filter(one => one === all[0] || old.length === 1))
      return maybe.length ? { lines: PLACES, maybe } : undefined
    }
    let own: ReturnType<typeof mapOf>
    try {
      own = depth > 0 ? (mapOf(text, path) ?? mapText(readFileSync(path + '.map', 'utf8'), dirname(path))) : undefined
    } catch {
      // No map: the file is a source.
    }
    if (!own) return { lines: lineStarts(text), file: fileOf(path, text) }
    const inner = tracedPoints(text, own, root, wants, undefined, depth - 1)
    if (inner?.stale.length) stale.push(...inner.stale, path)
    return inner && { lines: lineStarts(text), text, inner, ids: inner.files.map(file => fileOf(file.path, file.text)) }
  })
  if (!files.length && !stale.length && !steps.some(step => step?.maybe)) return undefined
  const all = allPoints(map.mappings, made, index => steps[index]?.lines)
  const word = (text: string, at: number): string | undefined => {
    TOKEN.lastIndex = at
    return TOKEN.exec(text)?.[0]
  }
  /** The points at a name of the built file, of each source with no text in the map. */
  const names = new Map<Step, [made: number, place: number][]>()
  for (const [at, index, to] of all) {
    const step = steps[index]!
    if (!step.maybe || !/[\w$]/.test(made[at]!)) continue
    const list = names.get(step)
    if (list) list.push([at, to])
    else names.set(step, [[at, to]])
  }
  for (const [step, list] of names) {
    let most = list.length / 2
    for (const one of step.maybe!) {
      const lines = lineStarts(one.text)
      let count = 0
      for (const [at, to] of list) {
        const start = lines[Math.floor(to / WIDTH)]
        if (start !== undefined && word(made, at) === word(one.text, start + (to % WIDTH))) count++
      }
      if (count <= most) continue
      most = count
      step.lines = lines
      step.file = fileOf(one.path, one.text)
    }
    if (step.file === undefined && step.maybe!.length === 1) stale.push(step.maybe![0]!.path)
  }
  if (!files.length && !stale.length) return undefined
  const points: Traced['points'] = []
  for (const [at, index, place] of all) {
    const step = steps[index]!
    let to = place
    if (step.maybe) {
      const start = step.file === undefined ? undefined : step.lines[Math.floor(place / WIDTH)]
      if (start === undefined) continue
      to = start + (place % WIDTH)
    }
    if (step.file !== undefined) {
      points.push([at, step.file, to])
      continue
    }
    // The last point of the source at or before the place, on its line.
    const inner = step.inner!.points
    let lo = 0
    let hi = inner.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (inner[mid]![0] <= to) lo = mid + 1
      else hi = mid
    }
    const point = inner[lo - 1]
    if (point && step.text!.lastIndexOf('\n', to - 1) < point[0]) points.push([at, step.ids![point[1]]!, point[2]])
  }
  return { files, points, stale }
}

/**
 * The place in the source (line and column from 1) of a place in
 * JavaScript that has an inline source map with one source.
 * Undefined with no map, or with no point of the map before the
 * place.
 */
export const sourcePlace = (
  made: string,
  line: number,
  column: number,
): { line: number; column: number } | undefined => {
  const point = placePoints(made)?.findLast(([l, c]) => l < line || (l === line && c <= column))
  return point && { line: point[2], column: point[3] }
}

/**
 * The points of the inline map of `made`, which has one source: a
 * line and a column of the JavaScript, then the line and the column
 * of the source. Each one counts from 1. In the order of the
 * JavaScript. Undefined with no map.
 */
export const placePoints = (
  made: string,
): [line: number, column: number, sourceLine: number, sourceColumn: number][] | undefined => {
  const mappings = mapOf(made, '')?.map.mappings
  if (!mappings) return undefined
  const starts = lineStarts(made)
  let line = 0
  return allPoints(mappings, made, () => PLACES).map(([offset, , to]) => {
    while (starts[line + 1]! <= offset) line++
    return [line + 1, offset - starts[line]! + 1, Math.floor(to / WIDTH) + 1, (to % WIDTH) + 1]
  })
}

/**
 * The source files of the project that the map of a built file
 * names, each with its own regions and the counters of the
 * built file that count for each region. A built file is a bundle,
 * or a file that a compiler made. A source outside `root`, or in
 * `node_modules`, is not wanted. Returns undefined if the map names
 * no source of the project.
 *
 * `regionsOf` gives the regions of a source text. The regions are
 * those of the source, and not those of the built file: a bundler
 * removes code that nothing uses, and such code is code that no
 * test ran.
 *
 * A counter of the built file counts for the smallest region of
 * the source that has the place of its first token. The module of
 * a source ran if the built file has code of that source.
 */
export const builtSources = (
  regions: Region[],
  made: string,
  { map, base }: { map: SourceMap; base: string },
  root: string,
  regionsOf: (text: string, file: string) => Region[] | undefined,
): SourceRegions[] | undefined => {
  if (!map.mappings || !map.sources) return undefined
  const sources = map.sources.map((name, i) => {
    const path = resolve(base, map.sourceRoot ?? '', name)
    if (!path.startsWith(root + sep) || path.includes(`${sep}node_modules${sep}`)) return undefined
    let text = map.sourcesContent?.[i]
    try {
      text ??= readFileSync(path, 'utf8')
    } catch {
      return undefined
    }
    const file = relative(root, path).split(sep).join('/')
    const own = regionsOf(text, file)
    if (!own) return undefined
    return {
      file,
      hash: hash('sha1', text),
      regions: own,
      counters: own.map((): number[] => []),
      lines: lineStarts(text),
    }
  })
  if (!sources.some(Boolean)) return undefined
  let all: [number, number, number][]
  try {
    all = allPoints(map.mappings, made, index => sources[index]?.lines)
    // ubq: not measured: a build tool writes the mappings as text
  } catch {
    return undefined
  }
  /** The index of the first point at or after an offset in `made`. */
  const first = (offset: number): number => {
    let lo = 0
    let hi = all.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (all[mid]![0] < offset) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  // The module of the built file ran. So did the module of each
  // source that has code in it.
  for (const [, index] of all) {
    const source = sources[index]!
    if (!source.counters[0]!.length) source.counters[0]!.push(0)
  }
  regions.forEach((region, i) => {
    if (i === 0) return
    const from = first(region.start)
    // ubq: not measured: each region of a built file has a point
    if (from >= all.length || all[from]![0] >= region.end) return
    const [, index, at] = all[from]!
    const source = sources[index]!
    // The smallest region of the source that has the place.
    let best = 0
    source.regions.forEach((own, k) => {
      const size = own.end - own.start
      if (own.start <= at && at < own.end && size < source.regions[best]!.end - source.regions[best]!.start) best = k
    })
    source.counters[best]!.push(i)
  })
  return sources
    .filter(source => !!source && source.counters[0]!.length > 0)
    .map(source => ({ file: source!.file, hash: source!.hash, regions: source!.regions, counters: source!.counters }))
}
