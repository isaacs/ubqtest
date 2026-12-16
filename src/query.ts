// Questions about stored runs.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Failure, TypeCheckError, UncoveredRange } from './events.ts'
import { projectRoot } from './project.ts'
import { config, isBuild, isHelper, UsageError } from './config.ts'
import { fileHash, RUN_ENV } from './store.ts'
import { counted } from './counted.ts'

type Span = [start: number, end: number]

/** Sorted spans with no overlap. */
const union = (spans: Span[]): Span[] => {
  const out: Span[] = []
  for (const [s, e] of spans.sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1)
    if (last && s <= last[1]) last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }
  return out
}

/** The parts of `a` that are not in `b`. Both must come from `union`. */
const subtract = (a: Span[], b: Span[]): Span[] => {
  const out: Span[] = []
  let j = 0
  for (const [s, e] of a) {
    let pos = s
    while (j < b.length && b[j]![1] <= pos) j++
    for (let k = j; k < b.length && b[k]![0] < e; k++) {
      if (b[k]![0] > pos) out.push([pos, b[k]![0]])
      pos = Math.max(pos, b[k]![1])
    }
    if (pos < e) out.push([pos, e])
  }
  return out
}

/** A source file, with the offset where each line starts. */
class Source {
  text: string
  starts: number[] = [0]
  constructor(file: string) {
    this.text = readFileSync(join(projectRoot(), file), 'utf8')
    for (let i = this.text.indexOf('\n'); i >= 0; i = this.text.indexOf('\n', i + 1)) this.starts.push(i + 1)
  }
  /** Line and column of an offset. Both start at 1. */
  at(offset: number): { line: number; column: number } {
    let lo = 0
    let hi = this.starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.starts[mid]! <= offset) lo = mid
      else hi = mid - 1
    }
    return { line: lo + 1, column: offset - this.starts[lo]! + 1 }
  }
  /** The span of the text on a line, without the space around it. */
  line(n: number): Span | undefined {
    const start = this.starts[n - 1]
    if (start === undefined) return undefined
    const raw = this.text.slice(start, this.starts[n] ?? this.text.length)
    const text = raw.trim()
    if (!text) return undefined
    const from = start + raw.indexOf(text)
    return [from, from + text.length]
  }
  /** A span with the space around it removed. */
  trim([s, e]: Span): Span {
    while (s < e && /\s/.test(this.text[s]!)) s++
    while (e > s && /\s/.test(this.text[e - 1]!)) e--
    return [s, e]
  }
}

/**
 * The coverage rows of a source file, one for each test that ran
 * code in it. With `entry`, only those of that entry of the `runs`
 * key.
 */
const rangesOf = (
  db: DatabaseSync,
  file: string,
  entry?: string,
): { tfile: string; test: string; ranges: number[] }[] => {
  // The coverage of a test file that is gone is not coverage. The
  // store has its rows until the next run ends.
  const there = new Map<string, boolean>()
  const exists = (tfile: string): boolean => {
    let is = there.get(tfile)
    if (is === undefined) there.set(tfile, (is = existsSync(join(projectRoot(), tfile))))
    return is
  }
  return (
    db
      .prepare(
        // The rows of a different environment count if they are of
        // the file as it is now.
        // With no entry, '*' matches each row.
        `select tfile, test, ranges from coverage where file = ? and ? in (entry, '*')
         union all select tfile, test, ranges from other_coverage where file = ? and hash = ? and ? in (entry, '*')
         order by tfile, test`,
      )
      .all(file, entry ?? '*', file, fileHash(file), entry ?? '*') as { tfile: string; test: string; ranges: string }[]
  )
    .filter(r => exists(r.tfile))
    .map(r => ({ ...r, ranges: JSON.parse(r.ranges) as number[] }))
}

/** The environments with stored coverage of a different content of `file`. That coverage does not count. */
export const oldEnvs = (db: DatabaseSync, file: string): string[] =>
  (
    db
      .prepare('select distinct env from other_coverage where file = ? and hash != ? order by env')
      .all(file, fileHash(file)) as { env: string }[]
  ).map(r => r.env)

/** True if the store has coverage of `file` as it is now, or coverage of the last run of a test. */
export const hasCoverage = (db: DatabaseSync, file: string): boolean => rangesOf(db, file).length > 0

export interface Uncovered {
  file: string
  line: number
  column: number
  /** The first line of the code that did not run. */
  text: string
  /** The whole line of the source where the range starts. */
  sourceLine: string
  /** Lines in the range after the first. */
  moreLines: number
  /** The line and column after the end of the range. Both start at 1. */
  end: { line: number; column: number }
  /** The reason of a `ubq: not measured:` comment for the range. */
  notMeasured?: string
}

/**
 * The reason of `// ubq: not measured: <reason>` in `text`. A
 * comment with no reason does not count.
 */
const notMeasured = (text: string): string | undefined =>
  [...text.matchAll(/\bubq: not measured:[ \t]*([^\n]*?)[ \t]*(?:\*\/|$)/gm)].find(m => m[1])?.[1]

/**
 * Files of the project that have coverage rows and are not test
 * files. With `others`, also the files of a different package that
 * an `include` pattern names with `../`. The reports do not list
 * them.
 */
export const coveredFiles = (db: DatabaseSync, others = false): string[] =>
  (
    db
      .prepare(
        // A file can run only in a different environment.
        `select distinct file from (select file from coverage union select file from other_coverage)
         where file not in (select tfile from coverage union select tfile from other_coverage) order by file`,
      )
      .all() as { file: string }[]
  )
    .map(r => r.file)
    // The store keeps the coverage of a file that is gone.
    .filter(file => (others || !file.startsWith('../')) && existsSync(join(projectRoot(), file)))

/** The ranges that `ubq uncovered` lists in `files`. */
export const uncoveredRanges = (db: DatabaseSync, files: string[]): UncoveredRange[] =>
  files
    .filter(f => !isHelper(f) && !isBuild(f) && existsSync(join(projectRoot(), f)) && !stale(db, f))
    .flatMap(f => uncovered(db, f).filter(u => !u.notMeasured))
    .map(({ file, line, column, text, moreLines }) => ({ file, line, column, text, moreLines }))

/** A file that can have code. */
const CODE = /\.([cm]?[jt]s|[jt]sx)$/

/**
 * The files of a git diff that have code, that no test loads, and
 * that are not test files, test helpers, or build files.
 */
export const unloadedChanges = (db: DatabaseSync, diff: Map<string, unknown>): string[] => {
  const covered = new Set(coveredFiles(db))
  const tests = new Set(testFiles(db))
  return [...diff.keys()].filter(
    f =>
      CODE.test(f) && !covered.has(f) && !tests.has(f) && !isHelper(f) && !isBuild(f) && fileHash(f) && !notLoaded(f),
  )
}

/**
 * The reason of a `ubq: not measured:` comment before the first
 * code of a file: no test can load the file, such as the entry of
 * a browser worker (Q36).
 */
const notLoaded = (file: string): string | undefined =>
  notMeasured(/^(\s*(#!.*|\/\/.*|\/\*[\s\S]*?\*\/)?(\n|$))*/.exec(readFileSync(join(projectRoot(), file), 'utf8'))![0])

/** The test files of the store, and of the coverage that it merged. */
export const testFiles = (db: DatabaseSync): string[] =>
  (
    db.prepare('select tfile from test_file union select tfile from other_coverage order by tfile').all() as {
      tfile: string
    }[]
  ).map(r => r.tfile)

/** True if `file` changed after a test recorded coverage of it. */
export const stale = (db: DatabaseSync, file: string): boolean => {
  const now = fileHash(file)
  return (db.prepare('select distinct hash from coverage where file = ?').all(file) as { hash: string }[]).some(
    r => r.hash !== now,
  )
}

/** The code in `file` that no test ran. */
export const uncovered = (db: DatabaseSync, file: string): Uncovered[] => {
  const hit: Span[] = []
  const miss: Span[] = []
  // Many tests can have the same coverage of a file.
  const rows = db
    .prepare(
      `select distinct ranges from (select ranges from coverage where file = ?
       union all select ranges from other_coverage where file = ? and hash = ?)`,
    )
    .all(file, file, fileHash(file)) as { ranges: string }[]
  for (const row of rows) {
    const ranges = JSON.parse(row.ranges) as number[]
    for (let i = 0; i < ranges.length; i += 3) (ranges[i + 2] ? hit : miss).push([ranges[i]!, ranges[i + 1]!])
  }
  const source = new Source(file)
  const out: Uncovered[] = []
  for (const span of subtract(union(miss), union(hit))) {
    const [s, e] = source.trim(span)
    if (s === e) continue
    const lines = source.text.slice(s, e).split('\n')
    const at = source.at(s)
    const sourceLine = source.text.slice(source.starts[at.line - 1], source.starts[at.line] ?? source.text.length)
    // The comment is on a line of its own above the range, or on one
    // of the first two lines of the range: a block starts with `{`
    //.
    const above = at.line > 1 ? source.text.slice(source.starts[at.line - 2], source.starts[at.line - 1]) : ''
    const first = source.text.slice(
      source.starts[at.line - 1],
      source.starts[at.line + (lines.length > 1 ? 1 : 0)] ?? source.text.length,
    )
    const reason = (/^\s*(\/\/|\/\*)/.test(above) && notMeasured(above)) || notMeasured(first)
    out.push({
      file,
      ...at,
      text: lines[0]!.trimEnd(),
      sourceLine,
      moreLines: lines.length - 1,
      end: source.at(e),
      ...(reason && { notMeasured: reason }),
    })
  }
  return out
}

export interface Covers {
  /** IDs of the tests that ran the line. */
  tests: string[]
  /** Test files that ran the line while they loaded. */
  loads: string[]
}

/** The tests that ran line `line` of `file`. */
export const covers = (db: DatabaseSync, file: string, line: number): Covers => {
  const span = new Source(file).line(line)
  if (!span) throw new UsageError(`${file}:${line} has no code`)
  const rows = rangesOf(db, file).filter(({ ranges }) => {
    for (let i = 0; i < ranges.length; i += 3)
      if (ranges[i + 2] && ranges[i]! < span[1] && ranges[i + 1]! > span[0]) return true
    return false
  })
  return {
    // A test can have a row for each environment.
    tests: [...new Set(rows.flatMap(r => (r.test ? [r.test] : [])))],
    loads: [...new Set(rows.flatMap(r => (r.test ? [] : [r.tfile])))],
  }
}

/**
 * The tests that ran a line of `groups` in `file`, each with one
 * such line. Not the code that runs while a file loads.
 */
export const testsOfLines = (db: DatabaseSync, file: string, groups: [number, number][]): Map<string, number> => {
  const source = new Source(file)
  const spans: [line: number, span: Span][] = []
  for (const [first, last] of groups)
    for (let n = first; n <= Math.min(last, source.starts.length); n++) {
      const span = source.line(n)
      if (span) spans.push([n, span])
    }
  const out = new Map<string, number>()
  for (const { test, ranges } of rangesOf(db, file)) {
    if (!test) continue
    for (const [n, [s, e]] of spans) {
      let ran = false
      for (let i = 0; !ran && i < ranges.length; i += 3)
        ran = ranges[i + 2]! > 0 && ranges[i]! < e && ranges[i + 1]! > s
      if (ran) {
        // A test has a row for each environment: one line is enough.
        if (!out.has(test)) out.set(test, n)
        break
      }
    }
  }
  return out
}

/**
 * For each test of `ids`: the count of characters of code that it
 * ran in files that are not its test file or test helpers. A small
 * count is a test of a small part of the program.
 */
export const testReach = (db: DatabaseSync, ids: string[]): Map<string, number> => {
  const out = new Map<string, number>(ids.map(id => [id, 0]))
  const rows = db.prepare('select tfile, file, ranges from coverage where test = ?')
  for (const id of ids)
    for (const r of rows.all(id) as { tfile: string; file: string; ranges: string }[]) {
      if (r.file === r.tfile || isHelper(r.file)) continue
      const ranges = JSON.parse(r.ranges) as number[]
      for (let i = 0; i < ranges.length; i += 3)
        if (ranges[i + 2]) out.set(id, out.get(id)! + ranges[i + 1]! - ranges[i]!)
    }
  return out
}

/**
 * The tests that ran the code at offset `at` of `file`. More exact
 * than a line: a line can have a function that no test called.
 */
export const coversAt = (db: DatabaseSync, file: string, at: number, entry?: string): Covers => {
  const rows = rangesOf(db, file, entry).filter(({ ranges }) => {
    // The segments do not overlap.
    for (let i = 0; i < ranges.length; i += 3) if (ranges[i]! <= at && at < ranges[i + 1]!) return ranges[i + 2]! > 0
    return false
  })
  return {
    // A test can have a row for each environment.
    tests: [...new Set(rows.flatMap(r => (r.test ? [r.test] : [])))],
    loads: [...new Set(rows.flatMap(r => (r.test ? [] : [r.tfile])))],
  }
}

/** Test files whose last run did not have full coverage. Not a file that is gone. */
export const incomplete = (db: DatabaseSync): { tfile: string; coverage: string }[] =>
  (
    db.prepare("select tfile, coverage from test_file where coverage != 'full' order by tfile").all() as {
      tfile: string
      coverage: string
    }[]
  ).filter(({ tfile }) => tfile && existsSync(join(projectRoot(), tfile)))

export interface TestRow {
  run: number
  id: string
  file: string
  line: number | null
  status: 'pass' | 'fail' | 'skip'
  ms: number
  asserts: number
  reason: string | null
  failure: Failure | null
  /** For a test that ran again, for `--repeat` or for a retry: how often it ran, and how often it failed. */
  repeats: number | null
  fails: number | null
}

const testRow = (r: Record<string, unknown>): TestRow =>
  ({ ...r, failure: r.failure ? JSON.parse(r.failure as string) : null }) as TestRow

/** The number of the last run, or undefined if the store is empty. */
export const lastRun = (db: DatabaseSync): number | undefined =>
  (db.prepare('select max(id) id from run').get() as { id: number | null }).id ?? undefined

/**
 * The last run of each entry of the `runs` key, in the order of the
 * key. With no such key, the last run.
 */
export const lastRuns = (db: DatabaseSync): number[] => {
  const names = config().runs?.map(entry => entry.name)
  if (!names) return [lastRun(db)].filter(run => run !== undefined)
  const last = db.prepare('select max(id) id from run where entry = ?')
  return names.flatMap(name => (last.get(name) as { id: number | null }).id ?? [])
}

/** The run before `run` of the same entry, or undefined if none. */
export const runBefore = (db: DatabaseSync, run: number): number | undefined =>
  (
    db
      .prepare('select max(id) id from run where id < ? and entry = (select entry from run where id = ?)')
      .get(run, run) as { id: number | null }
  ).id ?? undefined

/** The last run of all tests: its command names no file, no test, and no selection. */
export const lastFullRun = (db: DatabaseSync): number | undefined =>
  (db.prepare('select id, command from run order by id desc').all() as { id: number; command: string }[]).find(run =>
    (JSON.parse(run.command) as string[]).slice(1).every(arg => /^(--seed|--max-time|--update|\d+)$/.test(arg)),
  )?.id

/**
 * The variables of the environment of a run that differ from the
 * run before it, as one line. Undefined if none differ, or if no
 * run is before it.
 */
export const envChange = (db: DatabaseSync, run: number): string | undefined => {
  // The run before it of the same entry.
  const rows = db
    .prepare(
      'select id, env from run where id <= ? and entry = (select entry from run where id = ?) order by id desc limit 2',
    )
    .all(run, run) as {
    id: number
    env: string
  }[]
  if (rows.length < 2 || rows[0]!.id !== run) return undefined
  const [now, before] = rows.map(r => JSON.parse(r.env) as Record<string, string>) as [
    Record<string, string>,
    Record<string, string>,
  ]
  const names = [...RUN_ENV, 'ubq'].filter(name => now[name] !== before[name])
  if (!names.length) return undefined
  const show = (env: Record<string, string>): string =>
    names
      .map(name =>
        env[name] === undefined ? `${name} not set` : name === 'ubq' ? `ubq ${env[name]}` : `${name}=${env[name]}`,
      )
      .join(', ')
  return `environment: ${show(now)}. In run ${rows[1]!.id}: ${show(before)}`
}

export interface RunRow {
  id: number
  /** The entry of the `runs` key, or ''. */
  entry: string
  pass: number | null
  fail: number | null
  errors: number | null
  skip: number | null
  unselected: number | null
  code: number | null
}

/** The counts of a run, as the summary line has them: `1 error, 2 failed, 10 passed, 1 skipped`, or `12 tests` for a pass. */
export const runCounts = (row: RunRow): string[] => {
  const parts = row.code
    ? [`${row.fail} failed`, `${row.pass} passed`]
    : row.pass || !row.skip
      ? [counted`${row.pass} test|tests`]
      : []
  if (row.errors) parts.unshift(counted`${row.errors} error|errors`)
  if (row.skip) parts.push(`${row.skip} skipped`)
  if (row.unselected) parts.push(`${row.unselected} not selected`)
  return parts
}

export const runRow = (db: DatabaseSync, run: number): RunRow | undefined =>
  db.prepare('select id, entry, pass, fail, errors, skip, unselected, code from run where id = ?').get(run) as
    | RunRow
    | undefined

/** The failed tests of a run. */
export const failures = (db: DatabaseSync, run: number): TestRow[] =>
  db.prepare("select * from test where run = ? and status = 'fail' order by id").all(run).map(testRow)

export const fileErrors = (db: DatabaseSync, run: number): { file: string; failure: Failure }[] =>
  (
    db.prepare('select file, failure from file_error where run = ?').all(run) as {
      file: string
      failure: string
    }[]
  ).map(r => ({ file: r.file, failure: JSON.parse(r.failure) }))

/** The last error of a test file, and its run. Undefined if the file has none. */
export const lastFileError = (db: DatabaseSync, file: string): { run: number; failure: Failure } | undefined => {
  const row = db.prepare('select run, failure from file_error where file = ? order by run desc limit 1').get(file) as
    | { run: number; failure: string }
    | undefined
  return row && { run: row.run, failure: JSON.parse(row.failure) }
}

/**
 * The type errors of a run. With `other`, those of the files that
 * a run of a selection did not use.
 */
export const typeErrors = (db: DatabaseSync, run: number, other = false): TypeCheckError[] =>
  (db.prepare('select error from type_error where run = ? order by rowid').all(run) as { error: string }[])
    .map(r => JSON.parse(r.error) as TypeCheckError)
    .filter(error => !!error.other === other)

/** The last stored result of a test in each entry of the `runs` key, oldest first. */
export const lastResults = (db: DatabaseSync, id: string): (TestRow & { entry: string })[] =>
  db
    .prepare(
      `select t.*, r.entry from test t join run r on r.id = t.run
       where t.run in (select max(t.run) from test t join run r on r.id = t.run where t.id = ? group by r.entry)
       and t.id = ? order by t.run`,
    )
    .all(id, id)
    .map(row => testRow(row) as TestRow & { entry: string })

/** The console output of a test in a run. */
export const outputOf = (db: DatabaseSync, run: number, id: string): string =>
  (db.prepare('select text from output where test = ? and run = ? order by rowid').all(id, run) as { text: string }[])
    .map(r => r.text)
    .join('')

/** The files that a test ran code in, in the entry `entry` of the `runs` key. */
export const filesOf = (db: DatabaseSync, id: string, entry = ''): string[] =>
  (
    db.prepare('select distinct file from coverage where test = ? and entry = ? order by file').all(id, entry) as {
      file: string
    }[]
  ).map(r => r.file)

export interface HistoryRow {
  run: number
  /** The entry of the `runs` key, or ''. */
  entry: string
  /** Start of the run, in milliseconds since 1970. */
  time: number
  status: TestRow['status']
  ms: number
  failure: Failure | null
  /** Runtime and code digest. Null if the code of the run is not known. */
  code: string | null
  /** For a test that ran again, for `--repeat` or for a retry: how often it ran, and how often it failed. */
  repeats: number | null
  fails: number | null
  /** The git commit of the run. */
  commit: string | null
}

/** The results of a test in each stored run, oldest first. */
export const history = (db: DatabaseSync, id: string): HistoryRow[] =>
  (
    db
      .prepare(
        "select t.run, r.entry, r.time, t.status, t.ms, t.failure, r.runtime || ' ' || t.code code, t.repeats, t.fails, r.commit_hash [commit] from test t join run r on r.id = t.run where t.id = ? order by t.run",
      )
      .all(id) as Record<string, unknown>[]
  ).map(r => ({ ...r, failure: r.failure ? JSON.parse(r.failure as string) : null }) as HistoryRow)

export type Flake = { pass: number; fail: number } | { run: number; repeats: number; fails: number }

/**
 * The newest evidence that a test is flaky: a run with `--repeat` or
 * with retries in which the test failed some times, or two runs in which the test
 * ran the same code on the same runtime, and passed in one and
 * failed in the other.
 */
export const flake = (rows: HistoryRow[]): Flake | undefined => {
  const last = new Map<string, { pass?: number; fail?: number }>()
  let found: Flake | undefined
  for (const r of rows) {
    if (r.repeats && r.fails && r.fails < r.repeats) found = { run: r.run, repeats: r.repeats, fails: r.fails }
    if (r.code === null || r.status === 'skip') continue
    // Two entries can have a different environment.
    const key = `${r.entry} ${r.code}`
    const seen = last.get(key) ?? {}
    last.set(key, seen)
    seen[r.status] = r.run
    if (seen.pass !== undefined && seen.fail !== undefined && !(found && 'run' in found && found.run === r.run))
      found = { pass: seen.pass, fail: seen.fail }
  }
  return found
}

/** IDs of stored tests in the group or file `id`. */
export const testsUnder = (db: DatabaseSync, id: string): string[] =>
  (
    db
      .prepare('select distinct id from test where substr(id, 1, ?) = ? order by id')
      .all(id.length + 3, id + ' > ') as { id: string }[]
  ).map(r => r.id)

export interface Change {
  id: string
  /** Undefined if the test did not run in that run. */
  from: TestRow['status'] | undefined
  to: TestRow['status']
  /** The failure in run `b`. */
  failure: Failure | null
}

export interface RunDiff {
  /** Tests with a different status, and tests that fail in `b` and did not run in `a`. */
  changes: Change[]
  same: number
  onlyA: number
  onlyB: number
  /** Files with a file error in `b` and not in `a`. */
  newErrors: string[]
  /** Files with a file error in `a` and not in `b`. */
  goneErrors: string[]
}

/** What changed from run `a` to run `b`. */
export const diffRuns = (db: DatabaseSync, a: number, b: number): RunDiff => {
  const of = (run: number) =>
    new Map(
      (
        db.prepare('select id, status, failure from test where run = ?').all(run) as {
          id: string
          status: TestRow['status']
          failure: string | null
        }[]
      ).map(r => [r.id, r]),
    )
  const [ta, tb] = [of(a), of(b)]
  const diff: RunDiff = { changes: [], same: 0, onlyA: 0, onlyB: 0, newErrors: [], goneErrors: [] }
  for (const [id, to] of tb) {
    const from = ta.get(id)
    if (from?.status === to.status) diff.same++
    else {
      if (!from) diff.onlyB++
      if (from || to.status === 'fail')
        diff.changes.push({
          id,
          from: from?.status,
          to: to.status,
          failure: to.failure ? JSON.parse(to.failure) : null,
        })
    }
  }
  for (const id of ta.keys()) if (!tb.has(id)) diff.onlyA++
  // New failures first, then fixed tests, then the rest.
  // ubq: not measured: no diff test has a fixed test and more
  const rank = (c: Change): number => (c.to === 'fail' ? 0 : c.from === 'fail' ? 1 : 2)
  // ubq: not measured: no diff test has two changes of one rank
  diff.changes.sort((x, y) => rank(x) - rank(y) || (x.id < y.id ? -1 : 1))
  const errors = (run: number) => new Set(fileErrors(db, run).map(e => e.file))
  const [ea, eb] = [errors(a), errors(b)]
  diff.newErrors = [...eb].filter(f => !ea.has(f)).sort()
  diff.goneErrors = [...ea].filter(f => !eb.has(f)).sort()
  return diff
}

/** The tests of a run that are not skipped, slowest first. */
export const slowest = (db: DatabaseSync, run: number): { id: string; ms: number }[] =>
  db.prepare("select id, ms from test where run = ? and status != 'skip' order by ms desc, id").all(run) as {
    id: string
    ms: number
  }[]
