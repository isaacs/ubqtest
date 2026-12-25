// The runner: starts a process for each test file, reads the events
// of each one, and feeds the sinks.
import { spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  closeSync,
  existsSync,
  globSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import * as nodeModule from 'node:module'
import { dirname, join, matchesGlob, resolve, sep } from 'node:path'
import type { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  conditionsEnv,
  config,
  domOf,
  nodeOptions,
  OLD_COVERAGE_CHECK,
  runName,
  takeRun,
  typecheckMode,
  UsageError,
} from './config.ts'
import { domProblem, setDom } from './dom.ts'
import { placeFromCache, prepareAll, transformer } from './counter-collector.ts'
import { coveredFiles, lastRun, runCounts, type RunRow, uncoveredRanges } from './query.ts'
import {
  DID_NOT_EXIT,
  EVENT_VERSION,
  type Failure,
  type FileEvent,
  type RunStart,
  type Sink,
  type TestStart,
  type UbqEvent,
} from './events.ts'
import { serverNote, type TestProcess, warmProcess } from './pool.ts'
import { debugProcess, GRACE_MS, LOADED, pausedStack, STOPPED, stuckMessage } from './probe.ts'
import { projectRoot, rel } from './project.ts'
import { textSink } from './sink-text.ts'
import { colors, person } from './color.ts'
import { counted } from './counted.ts'
import { type Checking, ownTypeErrors, TYPES } from './plain.ts'
import { startBrowserServer } from './browser-server.ts'
import { OWN_CONFIG, tsOptions } from './tsconfig.ts'
import { TYPE_TEST_FILE, typeCheck } from './typecheck.ts'
import { compare, runBaseline, type Baseline } from './baseline.ts'
import { headCommit, ignoredOf } from './git.ts'
import { hangReruns } from './hang.ts'
import { repeater } from './repeat.ts'
import { runWithRetries } from './retry.ts'
import { shuffle } from './shuffle.ts'
import { fileLimit, rootSlots, serveSlots } from './slots.ts'
import { fileHash, inputs, keepSource, openStore, pruneSources, stateDir, storedSource, type Store } from './store.ts'
import { statusSink } from './status.ts'
import { lineDiff, withSince } from './since.ts'

/** The one name pattern for test files. */
const TEST_FILES = '**/*.test.{ts,mts,cts,tsx,js,mjs,cjs,jsx}'

// The source is `.ts`, and the bundle is `.js`.
const EXT = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
const BUN_PRELOAD = new URL(`./bun-preload${EXT}`, import.meta.url)

/** On Node, the runner collects coverage with source counters. */
const NODE_PRELOAD = new URL(`./counters-preload${EXT}`, import.meta.url)

/** The arguments that make a test process collect full coverage. */
export const coverageArgs = (): string[] =>
  process.versions.bun
    ? ['--preload', fileURLToPath(BUN_PRELOAD)]
    : // Deno has no signal that starts the inspector, and the
      // inspector adds no time to the start of a process.
      process.versions.deno
      ? ['run', '-A', '--inspect=127.0.0.1:0', '--preload', NODE_PRELOAD.href]
      : // With port 0, SIGUSR1 starts the inspector on a free port.
        ['--inspect-port=0', '--import', NODE_PRELOAD.href]

/** The lines that a runtime prints when its inspector starts. */
const INSPECTOR = /Debugger listening on (ws:\/\/\S+)/
/** Each line that the inspector of Node writes to stderr: when it starts, and when the runner reads the stack of a stuck test. */
const INSPECTOR_LINES =
  /^(?:Debugger listening on ws:\/\/\S+|For help, see: \S+|Visit chrome:\S+[^\n]*|Debugger attached\.|Debugger ending on ws:\/\/\S+|Waiting for the debugger to disconnect\.\.\.)\r?\n/gm

/** A test file, and the lines that select tests in it. */
export interface Selected {
  /** Path from the project root. */
  file: string
  /** Lines that select tests. */
  lines: number[]
  /** Test IDs and group IDs that select tests. */
  ids: string[]
  // With no lines and no IDs, all tests of the file run.
}

export { UsageError }

/** Test files from command arguments, or all test files of the project. */
/**
 * The test files of the project. Not in `node_modules`, not in a
 * folder whose name starts with a dot, and not in a folder that has
 * its own `package.json`: that folder is a different project. With
 * no `include` key, not in the `dist` folder of the root: a build
 * of the test files is a second copy of each test.
 */
const testFiles = (): string[] => {
  const root = projectRoot()
  const { include, exclude = [] } = config()
  // The argument is a path from the root. A pattern can name files
  // of a different package with `../`: there `..` is not a folder
  // whose name starts with a dot, and a package.json is allowed.
  const skip = (path: string): boolean => {
    const outside = /^\.\.([\\/]|$)/.test(path)
    const inner = path.replace(/^(\.\.[\\/])*(\.\.$)?/, '')
    return /(^|[\\/])(node_modules$|\.)/.test(inner) || (!outside && existsSync(join(root, path, 'package.json')))
  }
  const find = (patterns: string[]): string[] =>
    globSync(patterns, { cwd: root, exclude: skip }).map(f => f.split('\\').join('/'))
  const files = new Set(include ? find(include) : find([TEST_FILES]).filter(file => !file.startsWith('dist/')))
  if (exclude.length) for (const file of find(exclude)) files.delete(file)
  return [...files].filter(f => !include || statSync(join(root, f)).isFile()).sort()
}

/**
 * The folders with their own `package.json` that have files of the
 * `include` key, or files with the name of a test file if the key
 * is absent. ubq does not take test files from them. Each folder
 * has the count of its files.
 */
export const otherProjects = (): Map<string, number> => {
  const root = projectRoot()
  const { include = [TEST_FILES] } = config()
  const dirs = new Map<string, number>()
  for (const file of globSync(include, { cwd: root, exclude: path => /(^|[\\/])(node_modules$|\.)/.test(path) })) {
    // The folder nearest to the root is the one that ubq skips.
    let outer: string | undefined
    for (let dir = dirname(file); dir !== '.'; dir = dirname(dir))
      if (existsSync(join(root, dir, 'package.json'))) outer = dir
    if (outer) {
      const dir = outer.split('\\').join('/')
      dirs.set(dir, (dirs.get(dir) ?? 0) + 1)
    }
  }
  return new Map([...dirs].sort())
}

/** The test files of the project, as a Set. */
export const testSet = (): Set<string> => new Set(testFiles())

/** The test files of the project that are in a folder. */
const under = (dir: string): string[] => {
  const root = projectRoot()
  if (dir === root) return testFiles()
  if (existsSync(join(dir, 'package.json')))
    throw new UsageError(
      `${rel(dir)} is a different project: it has its own package.json. Run ubq in that folder, or name its test files.`,
    )
  const prefix = rel(dir) + '/'
  return testFiles().filter(f => f.startsWith(prefix))
}

export const select = (args: string[]): Selected[] => {
  const root = projectRoot()
  if (!args.length) return under(root).map(file => ({ file, lines: [], ids: [] }))
  const byFile = new Map<string, Selected>()
  const entry = (file: string): Selected => {
    const e = byFile.get(file) ?? { file, lines: [], ids: [] }
    byFile.set(file, e)
    return e
  }
  for (const arg of args) {
    // A test ID starts with the path of its file from the project root.
    const sep = arg.indexOf(' > ')
    if (sep >= 0) {
      const file = arg.slice(0, sep)
      if (!existsSync(join(root, file))) throw new UsageError(`no such file: ${file}`)
      entry(file).ids.push(arg)
      continue
    }
    const m = /^(.*?)(?::(\d+))?$/.exec(arg)!
    const path = resolve(m[1]!)
    if (!existsSync(path)) throw new UsageError(`no such file: ${m[1]}`)
    if (statSync(path).isDirectory()) for (const file of under(path)) entry(file)
    else if (m[2]) entry(rel(path)).lines.push(+m[2])
    else entry(rel(path))
  }
  return [...byFile.values()]
}

/**
 * The last result of each test. A run of some tests of a file stores
 * only those tests, so each test has the result of its own last run.
 * A test that is not in the last run of all of its file (a run with
 * no tests not selected) is gone from the file. So is a test that a
 * later run of a part of the file did not find in the file. The one
 * parameter is the entry of the `runs` key: only its runs count.
 */
export const LAST_RESULTS = `with e(entry) as (select ?),
  own as (select t.* from test t join run r on r.id = t.run where r.entry = (select entry from e)),
  whole as (
    select t.file, max(t.run) run from own t join run r on r.id = t.run
    where r.unselected = 0 group by t.file),
  last as (select id, max(run) run from own group by id)
  select t.id, t.file, t.status from own t join last using (id, run)
  left join whole using (file) left join selection s on s.file = t.file and s.entry = (select entry from e)
  where t.run >= coalesce(whole.run, 0)
    and (s.run is null or t.run >= s.run or t.id in (select value from json_each(s.ids)))`

/**
 * The tests whose last result is a fail, and the files that had an
 * error in their last run.
 */
export const selectFailed = (store: Store): Selected[] => {
  const byFile = new Map<string, Selected>()
  const entry = runName()
  const tests = store.db.prepare(`select id, file from (${LAST_RESULTS}) where status = 'fail'`).all(entry) as {
    id: string
    file: string
  }[]
  for (const { id, file } of tests) {
    const e = byFile.get(file) ?? { file, lines: [], ids: [] }
    byFile.set(file, e)
    e.ids.push(id)
  }
  const errors = store.db
    .prepare(
      `select e.file from file_error e join run r on r.id = e.run where r.entry = ? group by e.file
       having max(e.run) >= coalesce(
         (select max(t.run) from test t join run o on o.id = t.run where t.file = e.file and o.entry = ?), 0)`,
    )
    .all(entry, entry) as { file: string }[]
  // A file error can stop tests before they run: run the full file.
  for (const { file } of errors) byFile.set(file, { file, lines: [], ids: [] })
  // Only the test files of the project count. A file that is gone
  // has no result to correct. A file that a person ran by its path,
  // and that a run of all tests does not run, was a trial.
  const set = testSet()
  return [...byFile.values()].filter(s => set.has(s.file))
}

const runtime = (): RunStart['runtime'] => {
  const v = process.versions
  return v.bun
    ? { name: 'bun', version: v.bun }
    : v.deno
      ? { name: 'deno', version: v.deno }
      : { name: 'node', version: v.node }
}

/** Process groups of the test processes that run now. */
const groups = new Set<number>()

/**
 * A process that kills the groups of the test processes if the
 * runner ends with no chance to do it, as on SIGKILL. It reads
 * `+pid` and `-pid` lines, and when its input closes, it kills the
 * groups that are left. It is in a process group of its own, so a
 * signal to the group of the runner does not stop it. Windows has
 * no process groups. No `--` in the kill command: the kill of dash
 * (the sh of Ubuntu) does not accept it.
 */
let guard: ReturnType<typeof spawn> | undefined
const GUARD =
  '/^\\+/ { live[substr($0, 2)] = 1 } /^-/ { delete live[substr($0, 2)] } END { for (pid in live) system("kill -9 -" pid " 2>/dev/null") }'
/**
 * With `UBQ_GUARD_TRACE=<file>`, the guard writes its start, each
 * line that it reads, the exit status of each kill, and its end to
 * the file. The runner writes each line that it sends. A test of
 * the guard reads the file.
 */
const TRACE = process.env.UBQ_GUARD_TRACE
const TRACED = `BEGIN { print "start" >> F; fflush(F) } { print >> F; fflush(F) } /^\\+/ { live[substr($0, 2)] = 1 } /^-/ { delete live[substr($0, 2)] } END { for (pid in live) { print "kill " pid " " system("kill -9 -" pid) >> F } print "end" >> F }`
/** Starts the guard, if the runner has none. */
const startGuard = (): void => {
  if (guard || process.platform === 'win32') return
  // ubq: not measured: the runner with a trace gets SIGKILL, and writes no coverage
  const program = TRACE ? ['-v', `F=${TRACE}`, TRACED] : [GUARD]
  guard = spawn('awk', program, { detached: true, stdio: ['pipe', 'ignore', 'ignore'] })
  // With no awk, or with a guard that something stopped, the run
  // goes on with no guard.
  // ubq: not measured: each test system has awk, and no test stops the guard
  guard.on('error', error => TRACE && appendFileSync(TRACE, `error ${error.message}\n`))
  // ubq: not measured: each test system has awk, and no test stops the guard
  guard.stdin!.on('error', error => TRACE && appendFileSync(TRACE, `stdin ${error.message}\n`))
  // The runner does not wait for the guard.
  guard.unref()
  ;(guard.stdin as { unref?: () => void }).unref?.()
}
const tellGuard = (line: string): void => {
  if (process.platform === 'win32') return
  // ubq: not measured: the runner with a trace gets SIGKILL, and writes no coverage
  if (TRACE) appendFileSync(TRACE, `send ${line}\n`)
  startGuard()
  guard!.stdin!.write(`${line}\n`)
}
export const addGroup = (pid: number): void => {
  onSignals()
  groups.add(pid)
  tellGuard(`+${pid}`)
}

export const killGroup = (pid: number): void => {
  const live = groups.delete(pid)
  if (live) tellGuard(`-${pid}`)
  try {
    // Windows has no process groups. `taskkill` stops a process and
    // the processes that it started, if the process is there.
    if (process.platform !== 'win32') process.kill(-pid, 'SIGKILL')
    else if (live) spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
  } catch {
    // The group has no processes.
  }
}
/** The steps that a signal runs after it stops the children, such as `posttest`. */
const atSignal: (() => unknown)[] = []
let listens = false
/**
 * The children are not in the process group of the runner, so a
 * signal from the terminal does not reach them. The listeners start
 * with the first child or step: a run of one file in the process of
 * the runner has none, and its test can emit a signal on `process`.
 */
const onSignals = (): void => {
  if (listens) return
  listens = true
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(signal, () => {
      for (const pid of groups) killGroup(pid)
      for (const step of atSignal.splice(0)) step()
      process.exit(signal === 'SIGINT' ? 130 : 143)
    })
}

/** A part of a file that changed: its start and end in the old content, and in the new content. */
type Change = [from: number, to: number, newFrom: number, newTo: number]

/** The offset where each line of a text starts, and its end. */
const lineStarts = (text: string): number[] => {
  const out = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) out.push(i + 1)
  out.push(text.length)
  return out
}

/** The parts that differ in two contents of a file, in their order. */
const changesOf = (old: string, now: string): Change[] => {
  const [a, b] = [lineStarts(old), lineStarts(now)]
  return lineDiff(old.split('\n'), now.split('\n')).map(([from, to, newFrom, newTo]): Change => {
    // The lines that differ, less the text that is the same at
    // their start and at their end.
    let [s, e, ns, ne] = [a[from]!, a[to]!, b[newFrom]!, b[newTo]!]
    while (s < e && ns < ne && old[s] === now[ns]) {
      s++
      ns++
    }
    while (e > s && ne > ns && old[e - 1] === now[ne - 1]) {
      e--
      ne--
    }
    return [s, e, ns, ne]
  })
}

/** The keys of a node of the syntax tree that give its place. */
const PLACE = new Set(['start', 'end', 'loc', 'range'])

/** True if two syntax trees are the same but for the places of their nodes. */
const sameTree = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  if (a instanceof RegExp) return String(a) === String(b)
  const keys = Object.keys(a).filter(key => !PLACE.has(key))
  return (
    keys.length === Object.keys(b).filter(key => !PLACE.has(key)).length &&
    keys.every(key => sameTree((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  )
}

/**
 * True if two contents of a source file have the same code: they
 * differ only in comments and in white space between the tokens.
 * Not with the `transform` or the `compile` key and not for a JSX
 * file: there a compiler can read a comment.
 */
export const sameCode = (old: string, now: string, file: string): boolean => {
  if (config().transform || config().compile || file.endsWith('sx')) return false
  try {
    // The parser loads only for a file that changed.
    const { parse } = nodeModule.createRequire(import.meta.url)(
      `./instrument${EXT}`,
    ) as typeof import('./instrument.ts')
    return sameTree(parse(old, file), parse(now, file))
  } catch {
    // Not source that the parser reads, such as JSON.
    return false
  }
}

/** True if a range with a count touches a change. */
const ranChange = (ranges: number[], changes: Change[]): boolean => {
  for (const [from, to] of changes) {
    // New text with nothing removed has no length in the old
    // content. A range that touches its place counts.
    const edge = from === to ? 1 : 0
    for (let i = 0; i < ranges.length; i += 3)
      if (ranges[i + 2]! > 0 && ranges[i]! < to + edge && ranges[i + 1]! > from - edge) return true
  }
  return false
}

/** The ranges of the old content as ranges of the new content. For ranges that did not run a change. */
const moved = (ranges: number[], changes: Change[]): number[] => {
  const at = (offset: number, end: boolean): number => {
    let shift = 0
    for (const [from, to, newFrom, newTo] of changes) {
      // New text at the end of a range is in that range: more
      // text after it then touches the range.
      if (offset < from || (offset === from && to > from)) break
      // ubq: not measured: the code after a range that did not run, ran
      if (offset < to) return end ? newTo : newFrom
      shift = newTo - to
    }
    return offset + shift
  }
  const out: number[] = []
  for (let i = 0; i < ranges.length; i += 3) {
    const start = Math.max(at(ranges[i]!, false), out.at(-2) ?? 0)
    const end = at(ranges[i + 1]!, true)
    if (end > start) out.push(start, end, ranges[i + 2]!)
  }
  return out
}

/**
 * The tests that a change can affect: a test that ran code that is
 * different now, all tests of a test file that is new or changed,
 * or whose coverage is not complete. `changed` lists the files that
 * differ.
 *
 * A test that did not run the changed part of a file stays as it
 * is. Its coverage in the store gets the places of the new content.
 */
export const selectChanged = (store: Store): { files: Selected[]; changed: string[]; fresh: string[] } => {
  const { db } = store
  const entry = runName()
  const now = new Map<string, string>()
  const hashNow = (file: string): string => {
    let h = now.get(file)
    if (h === undefined) now.set(file, (h = fileHash(file)))
    return h
  }
  /** Test files that run all their tests. */
  const whole = new Set<string>()
  const ids = new Map<string, Set<string>>()
  const changed = new Set<string>()
  // A file that a person ran by its path is not in this list, if a
  // run of all tests does not run it.
  const set = testSet()
  const known = (
    db.prepare('select tfile, coverage, hash, inputs from test_file where entry = ?').all(entry) as {
      tfile: string
      coverage: string
      hash: string
      inputs: string
    }[]
  ).filter(k => set.has(k.tfile))
  // The dependencies and the configuration: a change there can
  // change each test.
  const inputsNow = inputs()
  const differs = new Map<string, string[]>()
  const inputsChanged = (stored: string): string[] => {
    let names = differs.get(stored)
    if (!names) {
      const then = JSON.parse(stored) as Record<string, string>
      names = [...new Set([...Object.keys(then), ...Object.keys(inputsNow)])].filter(
        name => then[name] !== inputsNow[name],
      )
      differs.set(stored, names)
    }
    return names
  }
  /** Test files whose coverage has all the code that they ran. */
  const full = new Set<string>()
  for (const { tfile, coverage, hash, inputs } of known) {
    const names = inputsChanged(inputs)
    for (const name of names) changed.add(name)
    if (hashNow(tfile) !== hash) changed.add(tfile)
    else if (!names.length && coverage !== 'none') {
      if (coverage === 'full') full.add(tfile)
      continue
    }
    whole.add(tfile)
  }
  const pairs = db.prepare('select distinct file, hash from coverage where entry = ?').all(entry) as {
    file: string
    hash: string
  }[]
  const rowsOf = db.prepare('select tfile, test, ranges from coverage where entry = ? and file = ? and hash = ?')
  const update = db.prepare(
    'update coverage set ranges = ?, hash = ? where entry = ? and tfile = ? and test = ? and file = ?',
  )
  const drop = db.prepare('delete from coverage where entry = ? and tfile = ? and test = ? and file = ?')
  const dropFile = db.prepare('delete from coverage where entry = ? and file = ? and hash = ?')
  // A file that a test made and removed in a folder that git
  // ignores, such as a temp folder, is not code of the project.
  const gone = pairs.filter(p => p.hash && !hashNow(p.file)).map(p => p.file)
  const temp = gone.length ? ignoredOf(projectRoot(), gone) : new Set<string>()
  db.exec('begin')
  for (const { file, hash } of pairs) {
    if (hashNow(file) === hash) continue
    if (temp.has(file)) {
      dropFile.run(entry, file, hash)
      continue
    }
    const all = rowsOf.all(entry, file, hash) as { tfile: string; test: string; ranges: string }[]
    const rows = all.filter(row => set.has(row.tfile))
    // No run of the tests runs again a file that a person ran by
    // its path. Its coverage is of content that is gone.
    for (const row of all) if (!set.has(row.tfile)) drop.run(entry, row.tfile, row.test, file)
    // Only a file that a person ran by its path loaded this file.
    if (!rows.length) continue
    const old = storedSource(hash)
    let text: string | undefined
    try {
      text = readFileSync(join(projectRoot(), file), 'utf8')
    } catch {
      // The file went away.
    }
    const changes = old === undefined || text === undefined ? undefined : changesOf(old, text)
    // The rows of the tests that did not run the change get the
    // hash of the new content.
    if (changes) keepSource(hashNow(file), text!)
    // A change only in comments changes no result: the coverage
    // of each test gets the places of the new content.
    if (changes && !set.has(file) && sameCode(old!, text!, file)) {
      for (const row of rows)
        update.run(
          JSON.stringify(moved(JSON.parse(row.ranges) as number[], changes)),
          hashNow(file),
          entry,
          row.tfile,
          row.test,
          file,
        )
      continue
    }
    changed.add(file)
    for (const row of rows) {
      // Coverage that is not complete cannot show that a test did
      // not run the change.
      if (!full.has(row.tfile)) whole.add(row.tfile)
      if (whole.has(row.tfile)) continue
      const ranges = JSON.parse(row.ranges) as number[]
      const ran = !changes || ranChange(ranges, changes)
      if (!ran) update.run(JSON.stringify(moved(ranges, changes!)), hashNow(file), entry, row.tfile, row.test, file)
      // Code that ran while the test file loaded can change each test.
      else if (!row.test) whole.add(row.tfile)
      else ids.set(row.tfile, (ids.get(row.tfile) ?? new Set()).add(row.test))
    }
  }
  db.exec('commit')
  pruneSources(db)
  const old = new Set(known.map(k => k.tfile))
  /** Test files that never ran. */
  const fresh = under(projectRoot()).filter(file => !old.has(file))
  for (const file of fresh) whole.add(file)
  return {
    files: [...new Set([...whole, ...ids.keys()])]
      .filter(file => set.has(file))
      .sort()
      .map(file => ({ file, lines: [], ids: whole.has(file) ? [] : [...ids.get(file)!].sort() })),
    changed: [...changed].sort(),
    fresh: fresh.sort(),
  }
}

/**
 * A hint for an import of a name that the runtime does not find,
 * if a config of the project maps the name to a path: `paths` of a
 * tsconfig, or an alias of a vite config. The type checker or the
 * old test tool found the name, and the runtime does not.
 */
const aliasHint = (message: string): string => {
  const name = /Cannot find (?:package|module) '([^'./][^']*)'/.exec(message)?.[1]
  if (!name) return ''
  const root = projectRoot()
  const fix = (entry: string): string =>
    `Add the name to the "alias" key of "ubq" in package.json: "alias": { ${entry} }. Or use a name that the runtime finds: the "imports" key of package.json ("#name": "./path", and import "#name"), a package of the workspace, or a relative path.`
  for (const file of [OWN_CONFIG, 'tsconfig.json']) {
    let options: Record<string, unknown> = {}
    try {
      options = tsOptions(join(root, file))
    } catch {
      // No such config, or one that this code cannot read.
    }
    const paths = (options.paths ?? {}) as Record<string, unknown>
    const key = Object.keys(paths).find(k => k === name || (k.endsWith('/*') && name.startsWith(k.slice(0, -1))))
    if (key) {
      // The first target of the name, as a path from the project root.
      const first = String([paths[key]].flat()[0])
      const base = typeof options.baseUrl === 'string' ? options.baseUrl : '.'
      const target = `./${join(base, first).split(sep).join('/')}`
      return `\nhint: ${file} has "paths" for "${key}". The type checker reads "paths", and the runtime does not. ${fix(`${JSON.stringify(key)}: ${JSON.stringify(target)}`)}`
    }
  }
  for (const tool of ['vitest', 'vite'])
    for (const end of ['ts', 'mts', 'js', 'mjs']) {
      const file = `${tool}.config.${end}`
      try {
        if (/\balias\b/.test(readFileSync(join(root, file), 'utf8')))
          return `\nhint: ${file} has an alias for imports, and ubq does not read it. ${fix(`${JSON.stringify(name)}: "<the target of the alias>"`)}`
      } catch {
        // No such config.
      }
    }
  return ''
}

/**
 * The failure of a test file that did not load, from the text that
 * the runtime wrote: the line of the error, and its place if the
 * place is in the project. Undefined if the text has no such line.
 */
export const loadFailure = (text: string): Failure | undefined => {
  const root = projectRoot()
  // Deno writes colors. A URL becomes its path, with no `%20` for a
  // space. The path of a project file becomes relative.
  const plain = text
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/file:\/\/\S+/g, url => {
      try {
        return fileURLToPath(url)
      } catch {
        return url
      }
    })
    .replaceAll(root + sep, '')
    // A path of Windows in a message, as the paths of ubq.
    .replace(/[\w .-]+(\\[\w .-]+)+/g, path => path.replaceAll('\\', '/'))
  const error = /^(?:\w*Error\b[^\n]*?|error): (.+)$/m.exec(plain)
  if (!error) return undefined
  // A name can have spaces, but does not start with one.
  const at = /^(?:\s+at )?([^\s:()'"][^:()'"]*\.[cm]?[jt]sx?):(\d+)(?::(\d+))?$/m.exec(plain)
  // Node gives the fix for a name that a CommonJS package does not export.
  const viaDefault = /for example using:\s+(import [^\n]+)\n([^\n]+)/.exec(plain)
  const inProject = at && !at[1]!.startsWith('/') && !at[1]!.includes('node_modules') && !/^\w+:/.test(at[1]!)
  return {
    kind: 'error',
    message:
      `the test file did not load: ${error[1]}` +
      aliasHint(error[1]!) +
      (viaDefault ? ` Use the default export: ${viaDefault[1]} ${viaDefault[2]}` : '') +
      // Node removes types and makes no other change.
      (/strip-only mode/.test(error[1]!)
        ? '. Node runs only TypeScript syntax that can be erased. Change this syntax, or run `ubq doctor`: it has the other choices for the person who owns the project.'
        : '') +
      (/Unknown file extension "\.[jt]sx"/.test(error[1]!)
        ? '. Node does not run JSX. Run `ubq doctor`: it has the three choices for the person who owns the project.'
        : ''),
    ...(inProject && { at: { file: at[1]!, line: +at[2]!, column: +(at[3] ?? 1) } }),
  }
}

const WORKERS_HOST = fileURLToPath(new URL(`./workers-host${EXT}`, import.meta.url))
let workersFiles: Map<string, string> | undefined
/** The wrangler config of a test file that runs in workerd. Undefined for other files. */
const workersConfig = (file: string): string | undefined => {
  if (!workersFiles) {
    workersFiles = new Map()
    const root = projectRoot()
    for (const { config: path, include } of config().workers ?? [])
      for (const found of globSync(include, { cwd: root })) {
        const name = found.split('\\').join('/')
        if (!workersFiles.has(name)) workersFiles.set(name, join(root, path))
      }
  }
  return workersFiles.get(file)
}

/** The count of event files that this process made. */
let eventFiles = 0

/**
 * Runs one test file in a new process. Sends its events to `send`.
 * When `limit` aborts, the file stops with a file error that
 * names the reason of the signal.
 */
export const runFile = async (
  { file, lines, ids }: Selected,
  send: Sink,
  cacheDir: string,
  update = false,
  env: Record<string, string> = {},
  limit?: AbortSignal,
): Promise<void> => {
  const options = nodeOptions()
  const base = {
    ...process.env,
    NODE_COMPILE_CACHE: cacheDir,
    ...(options && { NODE_OPTIONS: options }),
    ...conditionsEnv(),
  }
  const job = {
    UBQ_CHILD: '1',
    UBQ_CAPTURE: '1',
    UBQ_FILE: file,
    UBQ_LINES: lines.join(','),
    UBQ_IDS: JSON.stringify(ids),
    ...(update && { UBQ_UPDATE: '1' }),
    ...env,
  }
  // Deno cannot write to a descriptor that it gets from its parent.
  // A Deno test process writes its events to a file, and the runner
  // reads the file while it grows.
  const eventsFile = process.versions.deno ? join(stateDir(), 'events', `${process.pid}-${++eventFiles}`) : undefined
  if (eventsFile) {
    mkdirSync(join(stateDir(), 'events'), { recursive: true })
    writeFileSync(eventsFile, '')
    Object.assign(job, { UBQ_EVENTS: eventsFile })
  }
  const path = join(projectRoot(), file)
  // The background server of the project has processes that are
  // started. With no server, the process starts here.
  const workers = workersConfig(file)
  if (workers) Object.assign(job, { UBQ_WORKERS_CONFIG: workers })
  const warm = workers ? undefined : await warmProcess({ file: path, base, job })
  // The start of a process blocks the runner. A runner that gets
  // SIGKILL while the guard starts leaves each test process that
  // it started before. So the guard starts first.
  startGuard()
  const child: TestProcess = workers
    ? // wrangler needs Node. The host process starts workerd.
      spawn(process.versions.bun || process.versions.deno ? 'node' : process.execPath, [WORKERS_HOST, path], {
        cwd: projectRoot(),
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
        env: { ...base, ...job },
      })
    : (warm ??
      spawn(process.execPath, [...coverageArgs(), path], {
        cwd: projectRoot(),
        // The child leads its own process group, so that one signal
        // stops it and all processes that its tests started.
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
        env: { ...base, ...job },
      }))
  return new Promise(done => {
    let ended = false
    /** True after the first event of the file. */
    let started = false
    /** True after the runner gave the file up. Its later events are not part of the run. */
    let stopped = false
    let open: string | undefined
    let watchdog: ReturnType<typeof setTimeout> | undefined
    // The test has a timer for its limit in its own process. If no
    // `test-end` came after that limit, the process is in a loop
    // that does not return.
    const stuck = async (start: TestStart): Promise<void> => {
      ended = stopped = true
      limit?.removeEventListener('abort', abort)
      // SIGUSR1 starts the inspector of Node. It ends a Deno process,
      // which has its inspector from the start.
      // Windows has no such signal. Node has a function there with
      // the same effect.
      // The process of a Workers test file is the host of workerd.
      // Its stack does not have the code of the test.
      if (!workers) {
        if (process.platform === 'win32') debugProcess(child.pid!)
        else if (!process.versions.deno) child.kill('SIGUSR1')
        // On a machine with much load, the inspector can take seconds
        // to start. A runtime with no such inspector waits the full time.
        for (let i = 0; i < 80 && !url; i++) await new Promise(r => setTimeout(r, 25))
      }
      const frames = url ? await pausedStack(url, child.pid!, projectRoot()) : []
      // With source counters, the columns are those of the changed source.
      const stack = frames.map(placeFromCache)
      // The events and the stderr of a process of the server come
      // through the server. With no stack, the report tells if the
      // server answers.
      const note = warm && !stack[0] ? ` ${await serverNote()}` : ''
      send({
        type: 'test-end',
        id: start.id,
        status: 'fail',
        ms: start.timeout + GRACE_MS,
        asserts: 0,
        failure: {
          kind: 'timeout',
          message: stuckMessage(start.timeout) + note,
          ...(stack[0] ? { at: stack[0], stack } : start.at && { at: start.at }),
        },
      })
      send({ type: 'file-error', file, failure: { kind: 'error', message: STOPPED } })
      send({ type: 'file-end', file, unselected: 0 })
      killGroup(child.pid!)
    }
    const abort = (): void => {
      ended = stopped = true
      clearTimeout(watchdog)
      const message = `${limit!.reason as string}, and stopped this file` + (open ? `, in test: ${open}` : '')
      send({ type: 'file-error', file, failure: { kind: 'error', message } })
      send({ type: 'file-end', file, unselected: 0 })
      killGroup(child.pid!)
    }
    limit?.addEventListener('abort', abort, { once: true })
    let buffer = ''
    const feed = (data: string): void => {
      buffer += data
      for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
        const event = JSON.parse(buffer.slice(0, i)) as FileEvent
        buffer = buffer.slice(i + 1)
        // ubq: not measured: no event comes after the stop in the tests
        if (stopped) continue
        started = true
        if (event.type === 'file-end') {
          ended = true
          limit?.removeEventListener('abort', abort)
        } else if (event.type === 'test-start') {
          open = event.id
          watchdog = setTimeout(stuck, event.timeout + GRACE_MS, event)
        } else if (event.type === 'test-end') {
          open = undefined
          clearTimeout(watchdog)
        }
        send(event)
      }
    }
    /** Reads the new part of the events file of a Deno process. */
    // ubq: not measured: poll runs only with an events file
    let poll = (): void => {}
    let polling: ReturnType<typeof setInterval> | undefined
    if (eventsFile) {
      const fd = openSync(eventsFile, 'r')
      const decoder = new StringDecoder('utf8')
      const chunk = Buffer.alloc(1 << 16)
      let at = 0
      poll = () => {
        for (let n = readSync(fd, chunk, 0, chunk.length, at); n > 0; n = readSync(fd, chunk, 0, chunk.length, at)) {
          at += n
          feed(decoder.write(chunk.subarray(0, n)))
        }
      }
      polling = setInterval(poll, 10)
      child.on('close', () => {
        clearInterval(polling)
        poll()
        closeSync(fd)
        rmSync(eventsFile, { force: true })
      })
    } else (child.stdio[3] as Readable).setEncoding('utf8').on('data', feed)
    // Text that did not go through the capture in the child: a
    // crash message from the runtime, or a child of the child.
    let stderr = ''
    /** The address of the inspector of the child. */
    let url: string | undefined
    child.stderr!.setEncoding('utf8').on('data', (text: string) => {
      // The inspector start message is not output of the test.
      url ??= INSPECTOR.exec(text)?.[1]
      text = text.replace(INSPECTOR_LINES, '')
      stderr += text
      if (!ended && text) send({ type: 'output', file, stream: 'stderr', text })
    })
    child.stdout!.setEncoding('utf8').on('data', (text: string) => {
      send({ type: 'output', file, stream: 'stdout', text })
    })
    addGroup(child.pid!)
    // Node gives `close` after each pipe of the child ended. The
    // runner must not depend on that: with no events read yet, a
    // file that ran looks like a file that did not load ubqtest.
    // So the end of the file waits for the end of the events too.
    const events = eventsFile ? undefined : (child.stdio[3] as Readable)
    let drained = !events || events.readableEnded
    let atDrain: (() => void) | undefined
    const drain = (): void => {
      drained = true
      atDrain?.()
    }
    events?.once('end', drain).once('close', drain).once('error', drain)
    const closed = (code: number | null, signal: NodeJS.Signals | null): void => {
      clearTimeout(watchdog)
      limit?.removeEventListener('abort', abort)
      // Processes that the tests started and did not stop. On
      // Windows, they stay: the process that started them is gone.
      if (process.platform === 'win32') groups.delete(child.pid!)
      killGroup(child.pid!)
      const load = started || stopped ? undefined : loadFailure(stderr)
      if (load) send({ type: 'file-error', file, failure: load })
      else if (!ended)
        send({
          type: 'file-error',
          file,
          failure: {
            kind: 'error',
            message:
              // With no event, the library did not load: an exit
              // of the library itself sends events.
              (started || signal
                ? `the test process ended before the file did (${signal ?? `exit code ${code}`})`
                : imports(file)
                  ? `the test process ended while the file loaded (exit code ${code}), before its first test. A module that the file imports ended the process, or the file did.`
                  : `the test process ended before the file loaded ubqtest (exit code ${code}). A test file must import 'ubqtest'.`) +
              (open ? `, in test: ${open}` : '') +
              (stderr.trim() ? `\n${stderr.trim().split('\n').slice(-12).join('\n')}` : ''),
          },
        })
      send({ type: 'exit', file, code, signal })
      done()
    }
    child.on('close', (code, signal) => {
      if (drained) return closed(code, signal)
      // ubq: not measured: each runtime of the tests ends the pipe
      const late = setTimeout(drain, 1000)
      atDrain = () => {
        atDrain = undefined
        clearTimeout(late)
        closed(code, signal)
      }
    })
  })
}

/** True if the text of a test file names the library. */
const imports = (file: string): boolean => {
  try {
    return /['"]ubqtest['"]/.test(readFileSync(join(projectRoot(), file), 'utf8'))
    // ubq: not measured: the runner started a process for a file that exists
  } catch {
    return false
  }
}

/**
 * The `packages` list of `pnpm-workspace.yaml`: the lines of the
 * form `  - 'apps/*'` below the `packages:` key. Undefined if the
 * root has no such file.
 */
const pnpmPackages = (root: string): string[] | undefined => {
  let text: string
  try {
    text = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')
  } catch {
    return undefined
  }
  const out: string[] = []
  let inList = false
  for (const line of text.split(/\r?\n/)) {
    const item = /^\s+-\s+(['"]?)(.+?)\1\s*(#.*)?$/.exec(line)
    if (/^packages\s*:/.test(line)) inList = true
    else if (inList && item) out.push(item[2]!)
    // A key at the start of a line ends the list.
    else if (/^\S/.test(line)) inList = false
  }
  return out
}

/**
 * The folders of the workspaces of the root that are projects: from
 * `workspaces` of `package.json` (npm, yarn, bun), or from
 * `pnpm-workspace.yaml`.
 */
export const workspaces = (): string[] => {
  const root = projectRoot()
  let field: unknown
  try {
    field = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { workspaces?: unknown }).workspaces
  } catch {
    return []
  }
  const listed = Array.isArray(field) ? field : (field as { packages?: unknown } | undefined)?.packages
  const all = (Array.isArray(listed) ? (listed as string[]) : pnpmPackages(root)) ?? []
  // A pattern with `!` leaves folders out.
  const patterns = all.filter(pattern => !pattern.startsWith('!'))
  const not = all.filter(pattern => pattern.startsWith('!')).map(pattern => pattern.slice(1))
  if (!patterns.length) return []
  return globSync(patterns, { cwd: root, exclude: not })
    .filter(dir => !dir.includes('node_modules') && existsSync(join(root, dir, 'package.json')))
    .map(dir => dir.split(sep).join('/'))
    .sort()
}

/**
 * Runs the command in each workspace, all at the same time.
 * They share the slots of one run. Each workspace has its own store,
 * and the paths of its report are from its own folder. The output
 * of each workspace is in the order of the list: the first one that
 * has not ended prints as it runs, and the others wait in memory.
 */
const runWorkspaces = async (folders: string[], args: string[]): Promise<number> => {
  const slots = await serveSlots(fileLimit())
  /** The output of each workspace that does not print yet. */
  const waiting = folders.map(() => [] as [NodeJS.WriteStream, Buffer][])
  const codes: (number | null | undefined)[] = folders.map(() => undefined)
  let shown = 0
  const show = (at: number, to: NodeJS.WriteStream, data: Buffer): void =>
    void (at === shown ? to.write(data) : waiting[at]!.push([to, data]))
  const next = (): void => {
    for (; shown < folders.length; shown++) {
      process.stdout.write(`workspace ${folders[shown]}:\n`)
      for (const [to, data] of waiting[shown]!.splice(0)) to.write(data)
      if (codes[shown] === undefined) return
    }
  }
  next()
  await Promise.all(
    folders.map(
      (folder, at) =>
        new Promise<void>(resolve => {
          const child = spawn(
            process.execPath,
            // ubq: not measured: the tests run the command line on Node
            [...(process.versions.deno ? ['run', '-A'] : []), process.argv[1]!, ...args],
            {
              cwd: join(projectRoot(), folder),
              stdio: ['ignore', 'pipe', 'pipe'],
              // The output goes through a pipe: it keeps the colors
              // of a terminal. UBQ_PARALLEL is the count of the
              // slots. With it, a workspace would not use its own
              // `parallel` key, such as false for a shared server.
              env: {
                ...process.env,
                UBQ_PARALLEL: undefined,
                UBQ_SLOTS: String(slots.port),
                ...(colors() && { UBQ_COLOR: '1' }),
              },
            },
          )
          child.stdout.on('data', (data: Buffer) => show(at, process.stdout, data))
          child.stderr.on('data', (data: Buffer) => show(at, process.stderr, data))
          child.on('close', code => {
            codes[at] = code
            if (at === shown) {
              shown++
              next()
            }
            resolve()
          })
        }),
    ),
  )
  slots.close()
  // Exit code 2: the workspace has no tests.
  const ran = codes.filter(code => code !== 2).length
  const failed = folders.filter((_, at) => codes[at] !== 0 && codes[at] !== 2)
  process.stdout.write(
    failed.length
      ? `workspaces: ${failed.length} of ${ran} failed: ${failed.join(', ')}. Run ubq in the folder of a workspace for its tests.\n`
      : `workspaces: ${ran} passed\n`,
  )
  return failed.length ? 1 : ran ? 0 : 2
}

/**
 * Runs the command for each entry of the `runs` key, one after the
 * other, each in its own process. The coverage check of
 * `"coverage": "full"` is for the coverage of all entries, after the
 * last one.
 */
const runEntries = async (names: string[], args: string[]): Promise<number> => {
  const fullCheck = config().coverage === 'full' && !args.length
  const codes: (number | null)[] = []
  /** The last run of the store before the first entry. Undefined with no store. */
  let before: number | undefined
  try {
    const store = openStore()
    before = lastRun(store.db) ?? 0
    store.close()
    // ubq: not measured: the tests have a store that opens
  } catch {
    // The total has no counts.
  }
  for (const name of names) {
    process.stdout.write(`run ${name}:\n`)
    const child = spawn(
      process.execPath,
      // ubq: not measured: the tests run the command line on Node
      [...(process.versions.deno ? ['run', '-A'] : []), process.argv[1]!, ...args],
      {
        stdio: 'inherit',
        env: { ...process.env, UBQ_RUN: name },
      },
    )
    codes.push(await new Promise<number | null>(resolve => child.on('close', resolve)))
  }
  // Exit code 2: the entry has no tests. 4: an error of the command.
  if (codes.includes(4)) return 4
  const ran = codes.filter(code => code !== 2).length
  const failed = names.filter((_, at) => codes[at] !== 0 && codes[at] !== 2)
  let uncovered = 0
  /** The sum of the counts of the entries: `Total: 1 failed, 4 passed`. */
  let total = ''
  if (ran && before !== undefined) {
    const store = openStore()
    if (fullCheck) uncovered = uncoveredRanges(store.db, coveredFiles(store.db)).length
    const sum = store.db
      .prepare(
        `select 0 id, '' entry, sum(pass) pass, sum(fail) fail, sum(errors) errors, sum(skip) skip,
           sum(unselected) unselected, max(code) code from run where id > ? and code is not null`,
      )
      .get(before) as unknown as RunRow
    if (sum.code !== null) total = `Total: ${runCounts(sum).join(', ')}`
    store.close()
  }
  process.stdout.write(
    (failed.length
      ? `runs: ${failed.length} of ${ran} failed: ${failed.join(', ')}. ${total && total + '. '}Run one with: ubq --run <name>\n`
      : `runs: ${ran} passed${total && '. ' + total}\n`) +
      (uncovered
        ? counted`${uncovered} range|ranges of code ran in no test of any run, and the configuration has "coverage": "full". See them: ubq uncovered\n`
        : ''),
  )
  return failed.length || uncovered ? 1 : ran ? 0 : 2
}

/**
 * Runs test files. Returns the exit code of the run. The service
 * stops and the `posttest` command runs also after a failure.
 */
export const run = async (args: string[]): Promise<number> => {
  const ends: (() => unknown)[] = []
  let code: number
  try {
    code = await runTests(args, ends)
  } finally {
    atSignal.length = 0
    // A step that gives false failed.
    for (const end of ends.reverse()) if ((await end()) === false) code = 4
  }
  return code
}

/** Runs test files. `ends` gets each step for after the tests. */
const runTests = async (args: string[], ends: (() => unknown)[]): Promise<number> => {
  if (args.includes('--watch')) {
    const rest = args.filter(a => a !== '--watch')
    const option = rest.find(a => a.startsWith('--') && a !== '--run' && !/^--exclude(=|$)/.test(a))
    if (option) throw new UsageError(`--watch takes files, folders, --exclude, and --run, and not: ${option}`)
    return (await import('./watch.ts')).watch(rest)
  }
  // Not in the process of an entry of `runs`: the run of all
  // entries has the note.
  if (process.env.UBQ_COVERAGE_CHECK !== undefined && !process.env.UBQ_RUN)
    process.stderr.write(`note: ${OLD_COVERAGE_CHECK}\n`)
  args = takeRun(args)
  // A wrong configuration is an error of the command, before any
  // test process starts.
  const { runs } = config()
  if (runs && !runName())
    return await runEntries(
      runs.map(entry => entry.name),
      args,
    )
  /** The slots of the root run, in the run of a workspace. */
  const slots = rootSlots()
  let repeat = 0
  let selection = args
  const at = args.indexOf('--repeat')
  if (at >= 0) {
    const count = args[at + 1] ?? ''
    if (!/^\d+$/.test(count) || +count < 2)
      throw new UsageError("--repeat needs a count of 2 or more, such as: ubq --repeat 20 '<test id>'")
    repeat = +count
    selection = args.toSpliced(at, 2)
  }
  let seed: number | undefined
  const seedAt = selection.indexOf('--seed')
  if (seedAt >= 0) {
    const text = selection[seedAt + 1] ?? ''
    if (!/^\d+$/.test(text)) throw new UsageError('--seed needs the number from a run, such as: ubq --seed 1234')
    seed = +text
    selection = selection.toSpliced(seedAt, 2)
  }
  let maxTime: number | undefined
  const maxAt = selection.indexOf('--max-time')
  if (maxAt >= 0) {
    const text = selection[maxAt + 1] ?? ''
    if (!/^\d+$/.test(text) || +text < 1)
      throw new UsageError('--max-time needs a time in milliseconds, such as: ubq --max-time 60000')
    maxTime = +text
    selection = selection.toSpliced(maxAt, 2)
  }
  const update = selection.includes('--update')
  if (update) {
    selection = selection.filter(a => a !== '--update')
    if (repeat || selection.some(a => a.startsWith('--')))
      throw new UsageError(
        "--update takes no other option: ubq --update, ubq --update <file>, or ubq --update '<test id>'",
      )
  }
  /** The part of the files that this run runs, of a split over CI jobs: [part, count]. */
  let shard: [number, number] | undefined
  const shardAt = selection.findIndex(a => a === '--shard' || a.startsWith('--shard='))
  if (shardAt >= 0) {
    const eq = selection[shardAt]!.indexOf('=')
    const text = eq < 0 ? (selection[shardAt + 1] ?? '') : selection[shardAt]!.slice(eq + 1)
    const m = /^(\d+)\/(\d+)$/.exec(text)
    if (!m || +m[1]! < 1 || +m[1]! > +m[2]!)
      throw new UsageError('--shard needs a part and a count of parts, such as: ubq --shard 1/4')
    shard = [+m[1]!, +m[2]!]
    selection = selection.toSpliced(shardAt, eq < 0 ? 2 : 1)
  }
  let baselineRef: string | undefined
  const base = selection.indexOf('--baseline')
  if (base >= 0) {
    baselineRef = selection[base + 1]
    if (!baselineRef || baselineRef.startsWith('--'))
      throw new UsageError('--baseline needs a git commit, such as: ubq --baseline HEAD')
    selection = selection.toSpliced(base, 2)
    if (repeat) throw new UsageError('--baseline does not go with --repeat')
  }
  /** The patterns of `--exclude`, as paths from the project root. */
  const excluded: string[] = []
  for (let i; (i = selection.findIndex(a => a === '--exclude' || a.startsWith('--exclude='))) >= 0;) {
    const eq = selection[i]!.indexOf('=')
    const pattern = eq < 0 ? (selection[i + 1] ?? '') : selection[i]!.slice(eq + 1)
    if (!pattern || pattern.startsWith('--'))
      throw new UsageError("--exclude needs a file, a folder, or a glob pattern, such as: ubq --exclude 'test/slow/**'")
    excluded.push(rel(resolve(pattern)).replace(/\/$/, ''))
    selection = selection.toSpliced(i, eq < 0 ? 2 : 1)
  }
  const flags = selection.filter(a => a.startsWith('--'))
  const rest = selection.filter(a => !a.startsWith('--'))
  for (const flag of flags)
    if (flag !== '--failed' && flag !== '--changed') throw new UsageError(`unknown option: ${flag}`)
  const atOnce = fileLimit()
  // A run of a selection does not run all code. The one-file path
  // has the same check (UBQ_FULL). With the `runs` key, the check is
  // after the last entry.
  const fullCheck =
    config().coverage === 'full' && !rest.length && !flags.length && !excluded.length && !shard && !config().runs
  // The root of a monorepo with no tests of its own: each workspace
  // is a project, and gets its own run of the command.
  if (!rest.length) {
    const folders = workspaces()
    if (folders.length && !select([]).length) return await runWorkspaces(folders, args)
  }
  let files: Selected[]
  if (flags.length) {
    if (flags.length > 1) throw new UsageError(`${flags[0]} takes no other option of its kind: ${flags[1]}`)
    // A path is a filter: only the files that it names can run.
    const only = rest.length ? select(rest) : undefined
    if (only?.some(s => s.lines.length || s.ids.length))
      throw new UsageError(`${flags[0]} takes files and folders, and no line and no test ID`)
    const paths = only && new Set(only.map(s => s.file))
    const inPaths = (s: { file: string }): boolean => !paths || paths.has(s.file)
    const store = openStore()
    if (flags[0] === '--failed') {
      files = selectFailed(store).filter(inPaths)
      store.close()
      if (!files.length) {
        process.stderr.write(`ubq: no failed tests${paths ? ' in the files of the command' : ''}\n`)
        return 0
      }
    } else {
      const { files: affected, changed, fresh } = selectChanged(store)
      // And each test that failed in its last run: it stopped at its
      // failure, so its coverage cannot show that the change is not
      // for it.
      const byFile = new Map(affected.map(selected => [selected.file, selected]))
      for (const failed of selectFailed(store)) {
        const has = byFile.get(failed.file)
        if (!has || !failed.ids.length) byFile.set(failed.file, failed)
        else if (has.ids.length) has.ids = [...new Set([...has.ids, ...failed.ids])].sort()
      }
      store.close()
      const all = [...byFile.keys()].sort().map(file => byFile.get(file)!)
      files = all.filter(inPaths)
      if (!files.length) {
        process.stderr.write(
          all.length
            ? 'ubq: no changes, no new tests, no failed tests in the files of the command\n'
            : changed.length
              ? `ubq: no tests for changes in ${changed.join(', ')}\n`
              : 'ubq: no changes, no new tests, no failed tests\n',
        )
        // Nothing to do is a good state. A change that no test
        // runs is not.
        return changed.length && !all.length ? 2 : 0
      }
      const list = (files: string[]): string =>
        files.slice(0, 10).join(', ') + (files.length > 10 ? `, and ${files.length - 10} more` : '')
      if (changed.length) process.stdout.write(`changed: ${list(changed)}\n`)
      const added = fresh.filter(file => inPaths({ file }))
      if (added.length) process.stdout.write(`new: ${list(added)}\n`)
    }
  } else {
    files = select(rest)
    // In an entry of the `runs` key, a file runs only if the entry
    // has it.
    if (runName() && rest.length) {
      const own = testSet()
      const all = files.length
      files = files.filter(f => own.has(f.file))
      if (all && !files.length) {
        process.stdout.write(`no test files: the run ${runName()} does not have the files of the command\n`)
        return 2
      }
    }
  }
  if (excluded.length)
    files = files.filter(
      f =>
        !excluded.some(
          pattern => f.file === pattern || f.file.startsWith(pattern + '/') || matchesGlob(f.file, pattern),
        ),
    )
  if (shard && files.length) {
    // Each job of the split must get the same parts: the order of
    // the paths is the same on each machine.
    const [part, count] = shard
    files = files.toSorted((a, b) => (a.file < b.file ? -1 : 1)).filter((_, i) => i % count === part - 1)
    process.env.UBQ_SHARD = `${part}/${count}`
    if (!files.length) {
      process.stderr.write(`ubq: shard ${part}/${count} has no test files: the selection has fewer files than shards\n`)
      return 0
    }
  }
  if (!files.length) {
    const others = rest.length ? [] : [...otherProjects().keys()]
    process.stderr.write(
      others.length
        ? `ubq: no test files. ${config().include ? 'The files of "include"' : 'The files with the name of a test file'} are in a different project (a folder with its own package.json): ${others.join(', ')}. Run ubq in that folder, or name its test files.\n`
        : 'ubq: no test files. A test file has a name that ends in .test.ts (or .test.js, .test.mts, ...), or is an argument: ubq <file>\n',
    )
    return 2
  }
  const cacheDir = join(stateDir(), 'compile-cache')

  // A test file with a DOM cannot load if the DOM cannot.
  const dom = files.map(f => domOf(f.file)).find(Boolean)
  const problem = dom && domProblem(dom)
  if (problem) throw new UsageError(problem)

  // The commands of the configuration, before and after the tests.
  const { pretest, service, posttest } = config()
  const setup = pretest || service || posttest ? await import('./service.ts') : undefined
  if (posttest) {
    ends.push(() => setup!.posttest(posttest))
    onSignals()
    atSignal.push(() => setup!.posttest(posttest))
  }
  if (pretest) setup!.pretest(pretest)

  // The server of the pages.
  await startBrowserServer(server => {
    addGroup(server)
    process.on('exit', () => killGroup(server))
  })

  // Each run of a TypeScript project also checks the types.
  // A Workers test file cannot load in this process.
  // This process started with no `NODE_OPTIONS` of the `env` key,
  // and on Bun and Deno with none of its export conditions.
  // `--repeat` counts each failure.
  const retries = repeat ? 0 : (config().retries ?? 0)
  const lone =
    files.length === 1 &&
    !repeat &&
    // A retry is a new process.
    !retries &&
    !baselineRef &&
    !workersConfig(files[0]!.file) &&
    !nodeOptions() &&
    !conditionsEnv() &&
    // The service and `posttest` must wait for the tests to end.
    !service &&
    !posttest &&
    // The summary of this process names the shard.
    !shard
  // A project with no cache of source with counters: a new copy of
  // the project, or a job in CI. One process makes the cache, before
  // the test processes start.
  // The compiler of the `transform` key. A project that does not
  // have it cannot run a test file.
  try {
    transformer()
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
  if (!lone && !existsSync(join(projectRoot(), '.ubq', 'counters')))
    prepareAll(files.map(f => join(projectRoot(), f.file)))
  const mode = typecheckMode()
  const partial = rest.length > 0 || flags.length > 0 || excluded.length > 0
  const checking = mode
    ? typeCheck(
        lone,
        files.map(f => f.file),
        partial,
      )
    : undefined
  if (checking && mode === 'warn')
    checking.errors = checking.errors.then(list => {
      // A file of type tests checks only types: its errors fail
      // the run. They come first: a run prints the first 20.
      const hard = list.filter(error => TYPE_TEST_FILE.test(String(error.at?.file)))
      return [
        ...hard.map(error => ({ ...error, warn: false as const })),
        ...list.filter(error => !hard.includes(error)).map(error => ({ ...error, warn: true as const })),
      ]
    })
  // The user named what to run. The type errors of files that the
  // run does not use are counted, and do not fail it.
  if (checking) checking.partial = partial
  // In the run of a workspace, the type checker uses a slot too. It
  // started already: it holds the slot from when it gets one.
  if (checking && slots) {
    const give = (): void => slots.give()
    void slots.take().then(() => checking.errors.then(give, give))
  }

  // One file runs in this process. It has the runner role for itself.
  if (lone) {
    // Its slot goes back when the process ends.
    await slots?.take()
    // The runner role of the library waits for the type check.
    if (checking) (globalThis as { [TYPES]?: Checking })[TYPES] = checking
    const { file, lines, ids } = files[0]!
    // Deno has no compile cache of this form.
    nodeModule.enableCompileCache?.(cacheDir)
    // On Bun, the load plugin must exist before the test file loads.
    if (process.versions.bun) await import(BUN_PRELOAD.href)
    else await import(NODE_PRELOAD.href)
    process.env.UBQ_FILE = file
    setDom(file)
    process.env.UBQ_CAPTURE = '1'
    process.env.UBQ_LINES = lines.join(',')
    process.env.UBQ_IDS = JSON.stringify(ids)
    if (update) process.env.UBQ_UPDATE = '1'
    if (fullCheck) process.env.UBQ_FULL = '1'
    process.argv[1] = join(projectRoot(), file)
    process.env.UBQ_COMMAND = JSON.stringify(['ubq', ...args])
    // A file with no import of the library has no reporter. If it
    // ends the process when it loads, the import fails. Such a file
    // runs again in a child process, which reports it.
    const exit = process.exit
    const listeners = process.listenerCount('uncaughtException')
    const loaded = () => process.listenerCount('uncaughtException') > listeners
    const early = ((code?: number) => {
      throw new Error(`the file called process.exit(${code ?? ''})`)
    }) as typeof process.exit
    process.exit = early
    // The library calls this when it loads, before the code of the
    // file: a spy of the file is then on the real function.
    const putBack = (): void => {
      if (process.exit === early) process.exit = exit
    }
    ;(globalThis as Record<symbol, unknown>)[Symbol.for(LOADED)] = putBack
    try {
      await import(pathToFileURL(join(projectRoot(), file)).href)
      // The library sets the exit code when the file ends.
      if (loaded()) return 0
    } catch (error) {
      // The library reports an error of the file, if the library
      // loaded. If not, the file runs again in a child process, which
      // gives the report of a file that did not load.
      if (process.emit('uncaughtException', error as Error)) return 0
    } finally {
      putBack()
    }
    checking?.wait()
    delete (globalThis as { [TYPES]?: Checking })[TYPES]
  }

  // The baseline runs first, so that the text of this run can leave
  // out the failures that the baseline has too.
  let baseline: Baseline | undefined
  if (baselineRef)
    baseline = await runBaseline(
      baselineRef,
      rest.length || flags.length || excluded.length || shard ? files.map(f => f.file) : undefined,
    )

  // The service starts after the baseline, which can start its own.
  if (service) {
    const { output, stop } = await setup!.startService(service)
    ends.push(stop)
    process.env.UBQ_SERVICE_OUTPUT = output
  }

  const t0 = performance.now()
  const start: RunStart = {
    type: 'run-start',
    v: EVENT_VERSION,
    time: Date.now(),
    command: ['ubq', ...args],
    cwd: process.cwd(),
    runtime: runtime(),
    platform: process.platform,
    arch: process.arch,
    ci: !!process.env.CI,
    seed: (seed ??= Math.floor(Math.random() * 1e6)),
    ...(shard && { shard: `${shard[0]}/${shard[1]}` }),
  }
  const commit = headCommit()
  if (commit) start.commit = commit
  // The reader of stdout can go away (`ubq | head`). The run goes
  // on, so that the store has its results.
  process.stdout.on('error', () => {})
  const write = (text: string): void => {
    started?.clear()
    process.stdout.write(text)
  }
  const text = textSink(write, false, warning => {
    started?.clear()
    process.stderr.write(warning)
  })
  const sinks: Sink[] = [
    !baseline
      ? text
      : event => {
          // The store has these failures. The text shows the new ones.
          if (event.type === 'test-end' && event.status === 'fail') {
            if (baseline.tests.get(event.id) === 'fail') return text({ ...event, status: 'pass', failure: undefined })
          } else if (event.type === 'late-failure') {
            if (baseline.tests.get(event.id) === 'fail') return
          } else if (event.type === 'file-error' && baseline.errors.has(event.file)) return
          text(event)
        },
  ]
  let store: Store | undefined
  let stored: ReturnType<Store['sink']> | undefined
  /** The status file of the run (`ubq status`). */
  let started: ReturnType<typeof statusSink> | undefined
  try {
    store = openStore()
    start.run = store.newRun(start)
    stored = store.sink(start.run)
    started = statusSink(
      files.length,
      person()
        ? // ubq: not measured: no test has a terminal
          line => process.stderr.write(`\r\x1b[K${line.slice(0, (process.stderr.columns || 80) - 1)}`)
        : undefined,
    )
    sinks.push(stored, started)
  } catch (error) {
    write(`note: this run is not stored: ${(error as Error).message}\n`)
  }

  const status = new Map<string, 'pass' | 'fail' | 'skip'>()
  let errors = 0
  const errorFiles = new Set<string>()
  let unselected = 0
  let flaky = 0
  /** Tests that timed out with something open. */
  const hung: string[] = []
  /** Files whose process did not exit. */
  const open: string[] = []
  /** The test files of the run, and the files that their tests ran. */
  const used = new Set(files.map(f => f.file))
  const send = (event: UbqEvent): void => {
    if (event.type === 'test-end') {
      status.set(event.id, event.status)
      if (event.status === 'pass' && event.failure) flaky++
      else if (event.failure?.kind === 'timeout' && event.failure.pending) hung.push(event.id)
    } else if (event.type === 'late-failure') status.set(event.id, 'fail')
    else if (event.type === 'file-error' && event.flaky) flaky++
    else if (event.type === 'file-error') {
      errors++
      errorFiles.add(event.file)
      if (event.failure.message.startsWith(DID_NOT_EXIT)) open.push(event.file)
    } else if (event.type === 'file-end') unselected += event.unselected
    else if (event.type === 'coverage') for (const { file } of event.files) used.add(file)
    if (store && start.run !== undefined) event = withSince(store.db, start.run, event)
    for (const sink of sinks) sink(event)
  }
  send(start)

  const ordered = shuffle(files, seed)
  // With --max-time, the files that run at that time stop, and the
  // files that wait do not start.
  const limit = new AbortController()
  const reason = `the run reached its time limit (--max-time ${maxTime} ms)`
  const deadline = maxTime === undefined ? undefined : setTimeout(() => limit.abort(reason), maxTime)
  const runAll = async (to: Sink): Promise<void> => {
    const queue = [...ordered]
    // One more than the CPUs: a test that waits for a timer or for a
    // child process uses no CPU while it waits.
    // The `parallel` key sets a different count: the test files share
    // something, such as one server, or start heavy processes.
    const jobs = Math.min(atOnce, queue.length)
    await Promise.all(
      Array.from({ length: jobs }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          if (limit.signal.aborted) {
            to({
              type: 'file-error',
              file: next.file,
              failure: { kind: 'error', message: `${reason} before this file started` },
            })
            continue
          }
          await slots?.take()
          started?.start(next.file)
          const runOnce = (what: Selected, sink: Sink): Promise<void> =>
            runFile(what, sink, cacheDir, update, {}, limit.signal)
          if (retries)
            await runWithRetries(
              next,
              retries,
              runOnce,
              to,
              event => started?.(event),
              () => limit.signal.aborted,
            )
          else await runOnce(next, to)
          slots?.give()
        }
      }),
    )
  }
  if (repeat) {
    // One repeat after the other, each as a usual run: two processes
    // of one test file at the same time can fail for that reason only.
    const all = repeater(repeat, send)
    for (let i = 0; i < repeat; i++) await runAll(all.collect)
    all.flush()
    write(all.summary() + '\n')
  } else {
    await runAll(send)
    // A hang rerun waits for the time limit of each test again.
    if (!limit.signal.aborted) for (const hang of hangReruns(hung, open)) send(hang)
  }
  clearTimeout(deadline)
  const allTypes = (await checking?.errors) ?? []
  const { own: typeErrors, others } = checking?.partial ? ownTypeErrors(allTypes, used) : { own: allTypes, others: [] }
  const otherTypes = others.length
  for (const error of [...typeErrors, ...others]) send(error)
  if (baseline) write(compare(baseline, status, errorFiles).join('\n') + '\n')
  // The order of the files can be the cause of a failure.
  if (ordered.length > 1 && ([...status.values()].includes('fail') || errorFiles.size))
    write(
      `For the same test order, run: ${runName() ? `ubq --run ${runName()}` : 'ubq'} ${shard ? `--shard ${shard.join('/')} ` : ''}--seed ${seed}\n`,
    )

  // The store has the coverage of the run before the count.
  stored?.flush()
  const tests = new Set(files.map(f => f.file))
  const ranges = stored
    ? uncoveredRanges(
        store!.db,
        [...used].filter(f => !tests.has(f)),
      )
    : []
  const uncovered = ranges.length
  const count = (s: string): number => [...status.values()].filter(v => v === s).length
  const fail = count('fail')
  const full = fullCheck && !!uncovered
  // A run with no test file ended above, with 2. Here, a file of the
  // command with no test that matches is an error of that file.
  const code = fail || errors || typeErrors.some(error => !error.warn) || full ? 1 : 0
  send({
    type: 'run-end',
    ms: performance.now() - t0,
    pass: count('pass'),
    fail,
    errors,
    skip: count('skip'),
    unselected,
    ...(flaky && { flaky }),
    ...(checking && { types: typeErrors.length }),
    ...(otherTypes && { otherTypes }),
    ...(uncovered && { uncovered }),
    ...(full && { full }),
    ...(full && uncovered < 5 && { ranges }),
    code,
  })
  store?.close()
  return code
}
