// The run store: one SQLite file at `.ubq/runs.db` in the project.
import { clearTimeout, setTimeout } from './real.ts'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { DatabaseSync } from './sqlite.ts'
import { mergeRanges } from './coverage.ts'
import { DID_NOT_EXIT, type Failure, type RunStart, type Sink, type TestId, type UbqEvent } from './events.ts'
import { projectRoot, stateDir } from './project.ts'
import { checkConfig, config, CONFIG_ENV, entryConfig, runName } from './config.ts'

// `node:crypto` loads at the first hash: each test process loads this
// file, and the load of the module takes time.
const hash = (algorithm: 'sha1', data: string | Buffer): string =>
  process.getBuiltinModule('node:crypto').hash(algorithm, data)

export { stateDir }

// The JUnit report loads only for a project with the `junit` key.
const JUNIT = import.meta.url.endsWith('.ts') ? './junit.ts' : './junit.js'

const SCHEMA_VERSION = 12
const KEEP_RUNS = 50
const COMMIT_MS = 50

/**
 * The environment variables that can change a result. A run record
 * has the ones that are set.
 */
/** The version of ubq. */
export const ubqVersion = (): string => {
  // package.json is at the package root. The bundle is there too.
  const path = import.meta.url.endsWith('.ts') ? '../package.json' : './package.json'
  return (JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as { version: string }).version
}

export const RUN_ENV = [
  'NODE_OPTIONS',
  'NODE_ENV',
  'TZ',
  'LANG',
  'LC_ALL',
  'UBQ_BROWSER',
  'UBQ_PARALLEL',
  ...CONFIG_ENV,
]

/** The option that ubq adds to `NODE_OPTIONS` for a test process. */
const PRELOAD_OPTION = /(^|\s+)--require "[^"]*\/child-preload\.cjs"/g

/**
 * The variables of `RUN_ENV` that are set in `env`. `NODE_OPTIONS`
 * does not have the option that ubq adds for its test processes:
 * a run of one file writes its record from such a process.
 */
export const runEnv = (env: Record<string, string | undefined>): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const name of RUN_ENV) {
    const value = name === 'NODE_OPTIONS' ? env[name]?.replace(PRELOAD_OPTION, '').trim() || undefined : env[name]
    if (value !== undefined) out[name] = value
  }
  return out
}

// `coverage` holds the last coverage of each test, not one copy for
// each run. `tfile` is the test file. A row with an empty `test` is
// code that ran while `tfile` loaded. `ranges` is a JSON array of
// flat triples (start, end, count), as in the `coverage` event. One
// row for each test and file keeps the table and its index small.
// `hash` is the content hash of `file` at the time of the run.
// `ubq --changed` compares it with the file as it is now.
//
// `other_coverage` holds the coverage of a test from a different
// environment: a runtime and a system, such as `bun-darwin`.
// A row goes there when a run in a new environment replaces it in
// `coverage`, and when `ubq merge` reads the store of a different
// machine. Only the commands that list coverage read it. `ubq
// --changed` uses `coverage`, which has the last run of each test.
//
// `test.code` is a digest of the content of each file in which the
// process of the test ran code, up to the end of the test. Two runs
// of a test with the same digest ran the same code. It is null if
// the run has no coverage for the test.
//
// `test.repeats` and `test.fails` are for a test that ran again, for
// `--repeat` or for the `retries` key: how often the test ran in the
// run, and how often it failed. The other columns are from the first
// failure. After a retry that passed, only `failure` and the output
// are from it.
const SCHEMA = `
create table run (
  id integer primary key,
  entry text not null,
  time integer not null,
  command text not null,
  cwd text not null,
  runtime text not null,
  platform text not null,
  ci integer not null,
  commit_hash text,
  seed integer,
  env text not null,
  ms real,
  pass integer, fail integer, errors integer, skip integer,
  unselected integer,
  code integer
);
create table test (
  run integer not null,
  id text not null,
  file text not null,
  line integer,
  status text not null,
  ms real not null,
  asserts integer not null,
  reason text,
  failure text,
  code text,
  repeats integer,
  fails integer,
  primary key (run, id)
) without rowid;
create table selection (
  entry text not null,
  file text not null,
  run integer not null,
  ids text not null,
  primary key (entry, file)
) without rowid;
create table file_error (
  run integer not null,
  file text not null,
  failure text not null
);
create table type_error (
  run integer not null,
  error text not null
);
create table output (
  run integer not null,
  file text not null,
  test text,
  stream text not null,
  text text not null
);
create index output_test on output (test, run);
create table coverage (
  entry text not null,
  tfile text not null,
  test text not null,
  file text not null,
  run integer not null,
  ranges text not null,
  hash text not null,
  primary key (entry, tfile, test, file)
) without rowid;
create table test_file (
  entry text not null,
  tfile text not null,
  run integer not null,
  coverage text not null,
  hash text not null,
  inputs text not null,
  primary key (entry, tfile)
) without rowid;
create index coverage_file on coverage (file);
create table other_coverage (
  env text not null,
  entry text not null,
  tfile text not null,
  test text not null,
  file text not null,
  ranges text not null,
  hash text not null,
  primary key (env, entry, tfile, test, file)
) without rowid;
create index other_coverage_file on other_coverage (file);
create index test_file_run on test (file, run);
`

export interface Store {
  db: DatabaseSync
  /** Adds a run and returns its number. */
  newRun(start: RunStart): number
  /**
   * A sink that writes the events of run `run`. `flush` writes the
   * events that wait.
   */
  sink(run: number): Sink & { flush(): void }
  close(): void
}

/**
 * The environment of a run, as SQL on its row `r`: the name of the
 * runtime and of the system, such as `node-linux`.
 */
export const ENV =
  "(substr(r.runtime, 1, instr(r.runtime, ' ') - 1) || '-' || substr(r.platform, 1, instr(r.platform, ' ') - 1))"

const sourcePath = (hash: string): string => join(stateDir(), 'sources', hash)

/**
 * The content of a project file that had this hash when a test
 * recorded coverage of it. `--changed` finds the part of the file
 * that changed with it. Undefined if the store does not have it.
 */
export const storedSource = (hash: string): string | undefined => {
  try {
    return readFileSync(sourcePath(hash), 'utf8')
  } catch {
    return undefined
  }
}

/**
 * Stores the content of a project file under its hash, for the
 * coverage rows that `--changed` moves to the places of that
 * content.
 */
export const keepSource = (hash: string, text: string): void => {
  try {
    mkdirSync(join(stateDir(), 'sources'), { recursive: true })
    writeFileSync(sourcePath(hash), text)
    // ubq: not measured: no write of a source fails in the tests
  } catch {
    // `--changed` then selects by file, not by range.
  }
}

/** A coverage row of the code that ran while a test file loaded. */
export interface LoadRow {
  file: string
  hash: string
  ranges: string
}

/**
 * For each test file of this run: the load rows of the run before
 * that this run removed, of the files with different content.
 */
export const replacedLoads = new Map<string, LoadRow[]>()

/** Removes the stored content that no coverage row names. */
export const pruneSources = (db: DatabaseSync): void => {
  const used = new Set((db.prepare('select distinct hash from coverage').all() as { hash: string }[]).map(r => r.hash))
  try {
    for (const name of readdirSync(join(stateDir(), 'sources')))
      if (!used.has(name)) rmSync(sourcePath(name), { force: true })
    // ubq: not measured: each prune in the tests has a sources folder
  } catch {
    // No stored content.
  }
}

/** The content hash of a project file. Empty if the file does not exist. */
export const fileHash = (file: string): string => {
  try {
    return hash('sha1', readFileSync(join(projectRoot(), file)))
  } catch {
    return ''
  }
}

const LOCKS = [
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
]
/**
 * The hash of a lock file: of the packages that it installs, if
 * the file says them apart from its other data.
 *
 * - npm, with a `packages` key: the content of each package in
 *   `node_modules`, which is its integrity, or its version and its
 *   source if it has no integrity.
 * - `bun.lock`: its `packages` key.
 * - pnpm: the file without the range of each dependency.
 *
 * A change to the layout of such a file, to the version of the
 * project, or to a range of a `package.json` gives the same hash.
 * For each other lock file: the hash of the file.
 */
const lockHash = (file: string): string => {
  const name = basename(file)
  try {
    const text = readFileSync(join(projectRoot(), file), 'utf8')
    if (name === 'pnpm-lock.yaml') return hash('sha1', text.replace(/^ {8}specifier: .*\r?\n/gm, ''))
    const bun = name === 'bun.lock'
    if (bun || name.endsWith('.json')) {
      // `bun.lock` is JSON with a comma after each last item.
      const { packages } = JSON.parse(bun ? text.replace(/,(\s*[}\]])/g, '$1') : text) as {
        packages?: Record<string, { version?: string; resolved?: string; integrity?: string }>
      }
      if (packages)
        return hash(
          'sha1',
          JSON.stringify(
            Object.entries(packages)
              .filter(([path]) => bun || path.includes('node_modules/'))
              .map(([path, p]) => [path, bun ? p : (p.integrity ?? [p.version, p.resolved])])
              .sort(([a], [b]) => (a! < b! ? -1 : 1)),
          ),
        )
    }
  } catch {
    // No such file, or not JSON: the hash of the file.
  }
  return fileHash(file)
}

/** The keys of `package.json` that can change the result of a test. */
const PACKAGE_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies', 'type', 'imports', 'exports']
/**
 * The keys of the configuration that only name files, and `runs`:
 * a run has the keys of its own entry.
 */
const FILE_KEYS = new Set(['include', 'exclude', 'helpers', 'build', 'runs'])

/**
 * The files that can change the result of each test, and that no
 * test loads as code, each with a hash: the lock file of the
 * project or of the first folder above it with one (see
 * `lockHash`), the configuration in `package.json` (not the keys
 * that only name files), and `tsconfig.json`. The dependencies in
 * `package.json` count only with no lock file: the lock file says
 * which packages are installed.
 * The store has them for each test file, as JSON. `--changed` runs
 * a test file again if one is different.
 */
export const inputs = (): Record<string, string> => {
  const root = projectRoot()
  const out: Record<string, string> = {}
  let lock: string | undefined
  for (let dir = root; ; dir = dirname(dir)) {
    lock = LOCKS.find(name => existsSync(join(dir, name)))
    if (lock) {
      const file = relative(root, join(dir, lock)).replaceAll('\\', '/')
      out[file] = lockHash(file)
    }
    if (lock || dirname(dir) === dir) break
  }
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, unknown>
    const own = entryConfig(checkConfig(pkg.ubq ?? {}), runName())
    const ubq = Object.entries(own).filter(([key]) => !FILE_KEYS.has(key))
    const keys = PACKAGE_KEYS.map(key => (lock && key.endsWith('ependencies') ? null : (pkg[key] ?? null)))
    out['package.json'] = hash('sha1', JSON.stringify([...keys, ubq]))
    // The module of the `compile` key makes the code of each file.
    if (own.compile) {
      const file = relative(root, resolve(root, own.compile)).replaceAll('\\', '/')
      out[file] = fileHash(file)
    }
  } catch {
    // No package.json, or one that is not JSON.
  }
  const config = fileHash('tsconfig.json')
  if (config) out['tsconfig.json'] = config
  return out
}

export const openStore = (): Store => {
  const path = join(stateDir(), 'runs.db')
  const connect = (): DatabaseSync => {
    const db = new DatabaseSync(path, { timeout: 5000 })
    // The change to WAL mode does not wait for a lock. Processes
    // that make the store at the same time must try again.
    for (let tries = 0; ; tries++) {
      try {
        db.exec('pragma journal_mode = wal; pragma synchronous = normal')
        return db
        // ubq: not measured: no store of the tests is locked when it opens
      } catch (error) {
        if (tries === 100 || !/locked/.test((error as Error).message)) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
      }
    }
  }
  const version = (db: DatabaseSync): number =>
    (db.prepare('pragma user_version').get() as { user_version: number }).user_version
  const db = connect()
  if (version(db) !== SCHEMA_VERSION) {
    // Processes can start at the same time in a project with no
    // store, or with the store of a different ubq version. The one
    // that gets the write lock second must see that the tables are
    // there.
    db.exec('begin immediate')
    if (version(db) !== SCHEMA_VERSION) {
      // Stored runs are a record of past work, not a source of
      // truth: start again. The file stays, because a different
      // process can have it open.
      const old = db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'").all()
      for (const { name } of old) db.exec(`drop table "${name}"`)
      db.exec(`${SCHEMA} pragma user_version = ${SCHEMA_VERSION}`)
    }
    db.exec('commit')
  }

  return {
    db,
    close: () => db.close(),
    newRun(start) {
      const { lastInsertRowid } = db
        .prepare(
          'insert into run (entry, time, command, cwd, runtime, platform, ci, commit_hash, seed, env) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          runName(),
          start.time,
          JSON.stringify(start.command),
          start.cwd,
          `${start.runtime.name} ${start.runtime.version}`,
          `${start.platform} ${start.arch}`,
          +start.ci,
          start.commit ?? null,
          start.seed ?? null,
          // The version of ubq is with them: it can also change a result.
          JSON.stringify({ ...runEnv(process.env), ubq: ubqVersion() }),
        )
      db.prepare('delete from test where run <= ?').run(Number(lastInsertRowid) - KEEP_RUNS)
      db.prepare('delete from output where run <= ?').run(Number(lastInsertRowid) - KEEP_RUNS)
      db.prepare('delete from file_error where run <= ?').run(Number(lastInsertRowid) - KEEP_RUNS)
      db.prepare('delete from type_error where run <= ?').run(Number(lastInsertRowid) - KEEP_RUNS)
      db.prepare('delete from run where id <= ?').run(Number(lastInsertRowid) - KEEP_RUNS)
      return Number(lastInsertRowid)
    },
    sink(run) {
      const addTest = db.prepare(
        'insert or replace into test (run, id, file, line, status, ms, asserts, reason, failure, repeats, fails) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      const failTest = db.prepare("update test set status = 'fail', failure = ? where run = ? and id = ?")
      const getFailure = db.prepare('select failure from test where run = ? and id = ?')
      const addError = db.prepare('insert into file_error (run, file, failure) values (?, ?, ?)')
      const errorsOf = db.prepare('select rowid, failure from file_error where run = ? and file = ?')
      const setError = db.prepare('update file_error set failure = ? where rowid = ?')
      // The rows of the last state of a file are for the entry of
      // the `runs` key of this run.
      const entry = runName()
      const setSelection = db.prepare('insert or replace into selection (entry, file, run, ids) values (?, ?, ?, ?)')
      const setCode = db.prepare('update test set code = ? where run = ? and id = ?')
      // The run row exists from the start of the run.
      const env = (db.prepare(`select ${ENV} as env from run r where r.id = ?`).get(run) as { env: string }).env
      // Coverage of a test from a run in a different environment
      // stays, in `other_coverage`. The rows of this environment
      // there are older than this run.
      const keepSql = `insert or replace into other_coverage (env, entry, tfile, test, file, ranges, hash)
        select ${ENV}, c.entry, c.tfile, c.test, c.file, c.ranges, c.hash from coverage c join run r on r.id = c.run
        where ${ENV} != ? and c.entry = ? and c.tfile = ?`
      const keepTest = db.prepare(`${keepSql} and c.test = ?`)
      const keepGone = db.prepare(`${keepSql} and c.run < ?`)
      const dropOtherTest = db.prepare(
        'delete from other_coverage where env = ? and entry = ? and tfile = ? and test = ?',
      )
      const dropOtherFile = db.prepare('delete from other_coverage where env = ? and entry = ? and tfile = ?')
      const dropTest = db.prepare('delete from coverage where entry = ? and tfile = ? and test = ?')
      const dropTestCov = {
        run(tfile: string, test: string): void {
          keepTest.run(env, entry, tfile, test)
          dropOtherTest.run(env, entry, tfile, test)
          dropTest.run(entry, tfile, test)
        },
      }
      const dropGone = db.prepare('delete from coverage where entry = ? and tfile = ? and run < ?')
      // The coverage of the tests that a file does not have now.
      const NOT_IN = "c.test != '' and c.test not in (select value from json_each(?))"
      const keepMissing = db.prepare(`${keepSql} and ${NOT_IN}`)
      const dropMissing = db.prepare(`delete from coverage as c where c.entry = ? and c.tfile = ? and ${NOT_IN}`)
      const dropGoneCov = {
        run(tfile: string, before: number): void {
          keepGone.run(env, entry, tfile, before)
          dropOtherFile.run(env, entry, tfile)
          dropGone.run(entry, tfile, before)
        },
      }
      const oldLoad = db.prepare(
        "select file, hash, ranges from coverage where entry = ? and tfile = ? and test = '' and run < ?",
      )
      const addCov = db.prepare(
        'insert or replace into coverage (entry, tfile, test, file, run, ranges, hash) values (?, ?, ?, ?, ?, ?, ?)',
      )
      const covOf = db.prepare(
        'select file, ranges from coverage where entry = ? and tfile = ? and test = ? and run = ?',
      )
      /** The ranges of this run that no test has, by test file and file. */
      const outside = new Map<string, number[]>()
      const addOutput = db.prepare('insert into output (run, file, test, stream, text) values (?, ?, ?, ?, ?)')
      const setFile = db.prepare(
        'insert or replace into test_file (entry, tfile, run, coverage, hash, inputs) values (?, ?, ?, ?, ?, ?)',
      )
      let inputsNow: string | undefined
      const addTypeError = db.prepare('insert into type_error (run, error) values (?, ?)')
      const endRun = db.prepare(
        'update run set ms = ?, pass = ?, fail = ?, errors = ?, skip = ?, unselected = ?, code = ? where id = ?',
      )
      const lines = new Map<TestId, number | undefined>()
      const fileOf = (id: TestId): string => id.slice(0, id.indexOf(' > '))
      const json = (f: Failure | undefined): string | null => (f ? JSON.stringify(f) : null)
      // One hash for each file in a run.
      const hashes = new Map<string, string>()
      const hashOf = (file: string): string => {
        let h = hashes.get(file)
        if (h === undefined) hashes.set(file, (h = fileHash(file)))
        return h
      }
      // The content of each file with coverage, under its hash.
      const kept = new Set<string>()
      const keep = (file: string): string => {
        const h = hashOf(file)
        if (h && !kept.has(h)) {
          kept.add(h)
          try {
            if (!existsSync(sourcePath(h))) {
              mkdirSync(join(stateDir(), 'sources'), { recursive: true })
              copyFileSync(join(projectRoot(), file), sourcePath(h))
            }
            // ubq: not measured: no copy of a source fails in the tests
          } catch {
            // `--changed` then selects by file, not by range.
          }
        }
        return h
      }
      // The files that ran code while each test file loaded, and the
      // digest of their content.
      const loaded = new Map<string, { files: Map<string, string>; code: string }>()
      const digest = (files: Map<string, string>): string =>
        hash(
          'sha1',
          [...files]
            .map(([f, h]) => `${f}\0${h}`)
            .sort()
            .join('\n'),
        ).slice(0, 16)
      /** The digest for a test that ran code in `files`. */
      const codeOf = (tfile: string, files: string[]): string => {
        let load = loaded.get(tfile)
        if (!load) {
          const own = new Map([[tfile, hashOf(tfile)]])
          loaded.set(tfile, (load = { files: own, code: digest(own) }))
        }
        if (files.every(f => load.files.has(f))) return load.code
        const all = new Map(load.files)
        for (const f of files) all.set(f, hashOf(f))
        return digest(all)
      }
      let pending: UbqEvent[] = []
      let timer: ReturnType<typeof setTimeout> | undefined
      // Events wait here, and one short transaction writes them.
      // Other processes can read partial results, and a second
      // run in the same project does not wait long for the lock.
      const flush = (): void => {
        clearTimeout(timer)
        timer = undefined
        // ubq: not measured: each flush in the tests has events
        if (!pending.length) return
        const events = pending
        pending = []
        db.exec('begin immediate')
        for (const event of events) write(event)
        db.exec('commit')
      }
      const write = (event: UbqEvent): void => {
        switch (event.type) {
          case 'file-start': {
            // The rows of the load of the file in the run before, for
            // the files with different content now: the report of a
            // failure names the lines of them that changed.
            const old = (oldLoad.all(entry, event.file, run) as unknown as LoadRow[]).filter(
              row => hashOf(row.file) !== row.hash,
            )
            if (old.length) replacedLoads.set(event.file, old)
            dropTestCov.run(event.file, '')
            setFile.run(
              entry,
              event.file,
              run,
              event.coverage,
              hashOf(event.file),
              (inputsNow ??= JSON.stringify(inputs())),
            )
            break
          }
          case 'test-start':
            lines.set(event.id, event.at?.line)
            break
          case 'test-end':
            dropTestCov.run(fileOf(event.id), event.id)
            addTest.run(
              run,
              event.id,
              fileOf(event.id),
              // ubq: not measured: each test of the tests has a line
              lines.get(event.id) ?? null,
              event.status,
              event.ms,
              event.asserts,
              event.reason ?? null,
              json(event.failure),
              event.repeat?.runs ?? null,
              event.repeat?.fails ?? null,
            )
            break
          case 'output':
            addOutput.run(run, event.file, event.id ?? null, event.stream, event.text)
            break
          case 'late-failure':
            failTest.run(json(event.failure), run, event.id)
            break
          case 'hang': {
            const row = getFailure.get(run, event.id) as { failure: string | null } | undefined
            if (row?.failure)
              failTest.run(JSON.stringify({ ...JSON.parse(row.failure), opened: event.opened }), run, event.id)
            // The hang of a file: the error of its process has the places.
            for (const { rowid, failure } of errorsOf.all(run, event.id) as { rowid: number; failure: string }[])
              if ((JSON.parse(failure) as Failure).message.startsWith(DID_NOT_EXIT))
                setError.run(JSON.stringify({ ...JSON.parse(failure), opened: event.opened }), rowid)
            break
          }
          case 'file-error':
            if (!event.flaky) addError.run(run, event.file, json(event.failure))
            break
          case 'type-error':
            addTypeError.run(run, JSON.stringify(event))
            break
          case 'coverage': {
            const file = event.tfile
            // `.ubq` has the state of ubq, and builds that tests make:
            // not code of the project.
            const own = event.files.filter(f => !f.file.startsWith('.ubq/'))
            // The rows that the test has from its earlier event.
            const early = new Map(
              event.late
                ? (covOf.all(entry, file, event.id!, run) as { file: string; ranges: string }[]).map(row => [
                    row.file,
                    JSON.parse(row.ranges) as number[],
                  ])
                : [],
            )
            for (const f of own) {
              const had = early.get(f.file)
              let ranges = had ? mergeRanges(had, f.ranges) : f.ranges
              // A file has more than one event with no test: the
              // load of the file, each `beforeAll` and `afterAll`
              // hook, and the end of the file. They are one row.
              if (!event.id) {
                const key = `${file}\n${f.file}`
                const before = outside.get(key)
                if (before) ranges = mergeRanges(before, ranges)
                outside.set(key, ranges)
              }
              addCov.run(entry, file, event.id ?? '', f.file, run, JSON.stringify(ranges), keep(f.file))
            }
            const names = [...new Set([...early.keys(), ...own.map(f => f.file)])]
            if (event.id) setCode.run(codeOf(file, names), run, event.id)
            else {
              const files = new Map(loaded.get(file)?.files)
              for (const f of names) files.set(f, hashOf(f))
              files.set(file, hashOf(file))
              loaded.set(file, { files, code: digest(files) })
            }
            break
          }
          case 'file-end':
            // After a full run of a file, coverage from older runs
            // belongs to tests that no longer exist. The load row
            // is new in each run.
            if (!event.unselected) dropGoneCov.run(event.file, run)
            // A run of a part of a file: the tests that the file has now.
            if (event.ids) {
              const ids = JSON.stringify(event.ids)
              setSelection.run(entry, event.file, run, ids)
              keepMissing.run(env, entry, event.file, ids)
              dropMissing.run(entry, event.file, ids)
            }
            break
          case 'run-end': {
            // The coverage of a test file that is gone is not coverage.
            const tfiles = db
              .prepare(
                'select tfile from test_file union select tfile from coverage union select tfile from other_coverage',
              )
              .all() as { tfile: string }[]
            for (const { tfile } of tfiles)
              if (!existsSync(join(projectRoot(), tfile)))
                for (const table of ['coverage', 'other_coverage', 'test_file'])
                  db.prepare(`delete from ${table} where tfile = ?`).run(tfile)
            // Nor is the coverage of an entry of the `runs` key that
            // the configuration does not have now.
            const names = JSON.stringify(config().runs?.map(run => run.name) ?? [''])
            for (const table of ['coverage', 'other_coverage', 'test_file', 'selection'])
              db.prepare(`delete from ${table} where entry not in (select value from json_each(?))`).run(names)
            endRun.run(event.ms, event.pass, event.fail, event.errors, event.skip, event.unselected, event.code, run)
            break
          }
        }
      }
      const sink = (event: UbqEvent): void => {
        pending.push(event)
        if (event.type === 'run-end') {
          flush()
          // The file has the result of the last run.
          const report = config().junit
          if (report) {
            // Each entry of the `runs` key has its own file:
            // `results.xml` becomes `results.<entry>.xml`.
            const path = join(projectRoot(), entry ? report.replace(/(\.[^./]*)?$/, `.${entry}$1`) : report)
            mkdirSync(dirname(path), { recursive: true })
            const { junit } = process.getBuiltinModule('node:module').createRequire(import.meta.url)(
              JUNIT,
            ) as typeof import('./junit.ts')
            writeFileSync(path, junit(db, run))
          }
        } else timer ??= setTimeout(flush, COMMIT_MS).unref()
      }
      return Object.assign(sink, { flush })
    },
  }
}
