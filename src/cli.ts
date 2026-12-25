#!/usr/bin/env node
// The `ubq` command: runs tests, and answers questions about stored
// runs.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { SKILL_DIRS } from './agents.ts'
import { doctor } from './doctor.ts'
import { mutate } from './mutate.ts'
import { testdirPath } from './fixtures.ts'
import { changedLines, diffOption, gitIgnored } from './git.ts'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { projectRoot, rel } from './project.ts'
import {
  coveredFiles,
  covers,
  diffRuns,
  failures,
  fileErrors,
  filesOf,
  envChange,
  flake,
  hasCoverage,
  oldEnvs,
  history,
  incomplete,
  lastFileError,
  lastResults,
  lastRuns,
  lastFullRun,
  lastRun,
  outputOf,
  runCounts,
  runBefore,
  runRow,
  type RunRow,
  slowest,
  stale,
  testsUnder,
  typeErrors,
  uncovered,
  unloadedChanges,
} from './query.ts'
import { annotation, inActions } from './annotate.ts'
import { paint } from './color.ts'
import { sinceLine, textSink } from './sink-text.ts'
import { isBuild, isHelper, runName, setRun, takeRun } from './config.ts'
import { installArgs } from './browser-server.ts'
import { run, UsageError } from './runner.ts'
import { openStore, ubqVersion } from './store.ts'
import { counted } from './counted.ts'

/** A line of code for one runtime or one system. */
const ELSEWHERE =
  /process\.platform|process\.versions\.(bun|deno)|typeof (Bun|Deno)\b|\bDeno\.|\bBun\.|['"](win32|darwin|linux)['"]/

const USAGE = `usage:
  ubq                        run all test files (names that end in .test.ts, .test.js, ...)
  ubq <file or folder>...    run these test files, and the test files in these folders
  ubq run <file or folder>... the same. A path with the name of a ubq command (diff, sql, ...) needs this form
  ubq <file>:<line>          run the test at that line
  ubq '<test id>'            run one test, or all tests of a group
  ubq --failed               run the tests that failed in their last run
  ubq --changed              run the tests that ran code that has changed, new and changed test files, and the tests that failed in their last run
  ubq --changed <file or folder>...  the same, and only in these test files (also with --failed)
  ubq --watch [file or folder]...  run ubq --changed now, and again after each change to a file of the project, until Ctrl-C
  ubq --exclude <pattern> ...  leave these test files out of the run: a file, a folder, or a glob pattern from the current folder. More than one --exclude is permitted
  ubq --update [file or test id]...  run these tests, or all tests, and write their snapshots (assert.snapshot)
  ubq --seed <n> ...         run the test files in the order of an older run (the files run in a random order)
  ubq --repeat <n> ...       run the selected tests n times, and count the failures of each test
  ubq --max-time <ms> ...    stop the run after that time: each file that did not end is an error
  ubq --shard <i>/<n> ...    run part i of n of the selected test files, for a split over CI jobs
  ubq --run <name> ...       run one entry of the "runs" key (also: ubq mutate --run <name> ...)
  ubq --baseline <commit> ...  run the selected tests, and show only the failures that a clean checkout of the git commit does not have
  ubq failures [run]         the failures of a run (default: the last run)
  ubq show <test id>         the last result of one test
  ubq show --junit [run]     a run as JUnit XML, for CI tools that read test results (default: the last run)
  ubq history <test id>      the result of one test in each stored run
  ubq diff [run] [run]       the tests with a different status in two runs (default: the last run and the run before it)
  ubq slow [run]             the slowest tests of a run (default: the last run of all tests)
  ubq uncovered [file]       code that no test ran
  ubq merge <store>...       adds the coverage of other stores (a project folder, a .ubq folder, or a runs.db file), such as the stores of CI jobs on other systems
  ubq uncovered --diff       code that no test ran, in the lines that differ from the last git commit (--diff=<commit>: from that commit)
  ubq covers <file>:<line>   the tests that ran a line
  ubq mutate <file>[:<line>] a mutation check: makes small changes to the file, one at a time, and lists each change that no test fails for
  ubq mutate --diff          a mutation check of the lines that differ from the last git commit (--diff=<commit>: from that commit)
  ubq sql <query>            a read-only SQL query on .ubq/runs.db, as JSON lines
  ubq server                 starts a background server that makes runs faster: it keeps test processes ready. ubq server stop stops it
  ubq --version              the version of ubq
  ubq guide [topic|all]      how to write and run tests, for the installed version: the core, and the list of topics. A topic prints one section
  ubq guide convert          how to move a project from a different test tool to ubq
  ubq convert [--dry] [--from <tool>] <files or folders>  changes the test files of tap, tape, ava, node:test, vitest, jest, bun:test, Deno.test, mocha, or Playwright Test to ubq, and writes a TODO(ubq) comment for each change that it cannot make
  ubq convert --undefined-keys [run]  adds each key with the value undefined that a failure of the run names to the expected value in the source (default: the last run)
  ubq convert --transform=<name>  sets up a compiler (typescript or swc) for source that Node cannot run with only its types removed
  ubq browser install [--run <name>]  downloads the browsers of the configuration (default: Chromium) for tests that use 'ubqtest/browser', if they are not there. Needs the playwright-core package
  ubq doctor                 checks the setup of the project, and states the fix for each problem
  ubq check                  checks that the last result of each test is a pass, that it is the result of the code as it is now, and that each line that differs from the last git commit ran in a test (--diff=<commit>: from that commit). On a pass, it lists the changes to the tests to look at: put its output at the end of your last message. --hook: as the stop hook of a coding agent
  ubq review                 the changes to the tests that a person must look at: removed and skipped tests, fewer or changed assertions (and if the test runs changed code), changed snapshots, new "ubq: not measured:" comments, and changes to the configuration. From the last git commit (--diff=<commit>: from where the branch left that commit)
  ubq status                 the runs in progress: the files that run, the test that runs in each, and for how long
  ubq lsp                    a language server for editors, over stdio: shows the code that no test ran and the failures of the last run, and names the tests of a line on hover
  ubq nvim                   writes the Neovim plugin for ubq lsp to the configuration of Neovim (0.12 or later)
  ubq skill [agent|folder]   writes the use-ubq skill to the skill folders of the project and of the agent that runs the command, or to the folder of the named agent (${SKILL_DIRS.flatMap(([names]) => names).join(', ')}). --hook: also adds ubq check --hook to .claude/settings.json, as the stop hook of Claude Code. Ask the user first
`

const out = (text: string): void => void process.stdout.write(text + '\n')

/** The stop hook of Claude Code: the agent cannot end its turn while `ubq check` finds a problem. */
/** The command of the hook before this one. `ubq skill` puts the new command in its place. */
const OLD_HOOK = 'npx --no ubq check --hook'
/**
 * The command of the hook. In a project that does not have the
 * package, such as one that removed ubq, it does nothing: `npx`
 * there asks the registry for a package with the name `ubq`. The
 * command line of ubq is in the folder of the main file of the
 * package. The text has no `$`, and only `"` and `'` as quotes, so
 * that each shell gives it to Node as it is.
 */
const HOOK =
  `node -e "const p=require('path');let m;try{m=require.resolve('ubqtest')}catch{process.exit(0)}` +
  `process.exit(require('child_process').spawnSync(process.execPath,[p.join(m,'..','cli'+p.extname(m)),'check','--hook'],{stdio:'inherit'}).status??1)"`
const stopEntry = { hooks: [{ type: 'command', command: HOOK, timeout: 120 }] }

/**
 * Adds the stop hook to the settings of Claude Code, if `add` and
 * they do not have it. A hook of an older ubq gets the new command.
 * With no hook and no `add`: a note that tells the agent to ask the
 * user.
 */
const stopHook = (path: string, add: boolean): void => {
  type Hooks = { hooks?: { command?: string }[] }[]
  let settings: { hooks?: { Stop?: Hooks } } = {}
  const note = `note: ubq can add a stop hook to ${rel(path)}. While ubq check finds a problem, the agent cannot end its turn. Ask the user if they want it. If they do: npx ubq skill --hook`
  try {
    settings = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      if (!add) return out(note)
      out(`${rel(path)} is not JSON, so it has no stop hook. Add "Stop": ${JSON.stringify(stopEntry)} to its "hooks"`)
      return
    }
  }
  const stop = ((settings.hooks ??= {}).Stop ??= [])
  const hooks = stop.flatMap(e => e.hooks ?? [])
  if (hooks.some(h => h.command === HOOK)) return
  const old = hooks.find(h => h.command === OLD_HOOK)
  // A hook with a different command that runs the check is of the user.
  if (!old && hooks.some(h => h.command?.includes('ubq check'))) return
  if (!old && !add) return out(note)
  if (old) old.command = HOOK
  else stop.push(stopEntry)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(settings, null, 2) + '\n')
  out(
    `wrote ${rel(path)}: a stop hook of Claude Code. While ubq check finds a problem, the agent cannot end its turn. The hook does nothing in a project that does not have ubqtest. To remove it, delete its entry in "hooks.Stop" of that file`,
  )
}

/**
 * The part of the guide for `ubq guide [topic]`: with no
 * topic, the core, which ends with the table of topics. `all` is
 * the whole guide. The table names the section of each topic.
 */
const guidePart = (text: string, topic: string | undefined): string => {
  const end = text.indexOf('\n## ', text.indexOf('\n## Topics\n') + 1)
  if (!topic) return text.slice(0, end).trimEnd()
  if (topic === 'all') return text.trimEnd()
  const topics = new Map([...text.matchAll(/^\| `ubq guide (\S+)` \| ([^|]+?) \|/gm)].map(m => [m[1]!, m[2]!]))
  const heading = topics.get(topic)
  if (!heading)
    throw new UsageError(
      `no topic "${topic}" in the guide. The topics are: ${[...topics.keys(), 'all', 'convert'].join(', ')}`,
    )
  const start = text.indexOf(`\n## ${heading}\n`) + 1
  const next = text.indexOf('\n## ', start)
  return text.slice(start, next < 0 ? undefined : next).trimEnd()
}

const QUERIES = ['failures', 'show', 'history', 'diff', 'slow', 'uncovered', 'covers', 'sql', 'mutate']
/** The first words that are a command, not a path. */
const COMMANDS = [
  ...QUERIES,
  'help',
  'guide',
  'doctor',
  'convert',
  'skill',
  'browser',
  'server',
  'merge',
  'status',
  'check',
  'review',
  'lsp',
  'nvim',
]

const main = async (args: string[]): Promise<number> => {
  const [command, ...rest] = args
  // `ubq <command> --help` prints the lines of that command. A run
  // takes each option, so its help is all of the text.
  if (command === 'help' || args.includes('--help') || args.includes('-h')) {
    const named = command !== 'help' && COMMANDS.includes(command!)
    const lines = USAGE.split('\n').filter(line => named && line.startsWith(`  ubq ${command} `))
    out(lines.length ? ['usage:', ...lines, 'all commands: ubq --help'].join('\n') : USAGE.trimEnd())
    return 0
  }
  // `ubq run` takes only paths and options, so that a folder with
  // the name of a command can run.
  if (command === 'run') return run(rest)
  if (command && COMMANDS.includes(command) && existsSync(command))
    process.stderr.write(`note: "${command}" is a ubq command. To run the tests in ./${command}: ubq run ${command}\n`)
  if (command === '--version') {
    out(ubqVersion())
    return 0
  }
  if (command === 'guide') {
    // The guides are at the package root. The bundle is there too.
    const read = (name: string): string =>
      readFileSync(new URL(import.meta.url.endsWith('.ts') ? `../${name}` : `./${name}`, import.meta.url), 'utf8')
    if (rest[0] === 'convert') out(read('CONVERT.md').trimEnd())
    else out(guidePart(read('GUIDE.md'), rest[0]))
    return 0
  }
  if (command === 'doctor') return doctor(out) ? 1 : 0
  if (command === 'convert' && rest[0] === '--undefined-keys')
    return (await import('./convert-keys.ts')).undefinedKeysCommand(rest.slice(1), out)
  if (command === 'convert') return (await import('./convert.ts')).convertCommand(rest, out)
  if (command === 'skill') {
    // The skill is at the package root. The bundle is there too.
    const from = new URL(
      import.meta.url.endsWith('.ts') ? '../skills/use-ubq/SKILL.md' : './skills/use-ubq/SKILL.md',
      import.meta.url,
    )
    const root = projectRoot()
    const dirs = new Set<string>()
    // `ubq skill cursor`, `ubq skill .myagent/skills`
    const hook = rest.includes('--hook')
    const names = rest.filter(arg => arg !== '--hook')
    for (const arg of names) {
      const known = SKILL_DIRS.find(([names]) => names.includes(arg))
      if (!known && !/[\\/]/.test(arg))
        throw new UsageError(
          `unknown agent "${arg}". The agents are: ${SKILL_DIRS.flatMap(([names]) => names).join(', ')}. A folder also works: ubq skill .myagent/skills`,
        )
      dirs.add(known?.[2] ?? rel(resolve(arg)))
    }
    if (!names.length) {
      // The skill folders that the project has: `.claude/skills`,
      // `.cursor/skills`, `.agents/skills`.
      for (const name of readdirSync(root))
        if (name.startsWith('.') && existsSync(join(root, name, 'skills'))) dirs.add(`${name}/skills`)
      // The folder of the agent that runs this command. More than
      // one agent sets AI_AGENT: it names a folder only if no other
      // variable does.
      const set = (general: boolean): string[] =>
        SKILL_DIRS.filter(([, variables]) =>
          variables.some(name => (name === 'AI_AGENT') === general && process.env[name]),
        ).map(([, , dir]) => dir)
      for (const dir of set(false).length ? set(false) : set(true)) dirs.add(dir)
      if (!dirs.size) dirs.add('.claude/skills')
    }
    for (const dir of [...dirs].sort()) {
      const to = join(root, dir, 'use-ubq')
      mkdirSync(to, { recursive: true })
      writeFileSync(join(to, 'SKILL.md'), readFileSync(from))
      out(`wrote ${rel(join(to, 'SKILL.md'))}`)
    }
    if (hook || dirs.has('.claude/skills')) stopHook(join(root, '.claude', 'settings.json'), hook)
    return 0
  }
  if (command === 'nvim') {
    // Neovim knows the folder of its configuration, with
    // NVIM_APPNAME and XDG_CONFIG_HOME.
    const config = spawnSync(
      'nvim',
      ['--headless', '--clean', '--cmd', "lua io.stdout:write(vim.fn.stdpath('config'))", '--cmd', 'qa!'],
      { encoding: 'utf8' },
    ).stdout
    if (!config)
      throw new UsageError('nvim is not on the PATH. ubq nvim asks nvim for the folder of its configuration.')
    // The plugin is at the package root. The bundle is there too.
    const from = new URL(import.meta.url.endsWith('.ts') ? '../nvim/' : './nvim/', import.meta.url)
    for (const file of ['lsp/ubq.lua', 'plugin/ubq.lua']) {
      const to = join(config, file)
      mkdirSync(dirname(to), { recursive: true })
      writeFileSync(to, readFileSync(new URL(file, from)))
      out(`wrote ${to}`)
    }
    return 0
  }
  if (command === 'browser') {
    const words = takeRun(rest)
    if (words.length !== 1 || words[0] !== 'install')
      throw new UsageError('the command is: ubq browser install [--run <name>]')
    // The package of the project, so that the browser has the
    // version that the package needs.
    let cli: string
    try {
      cli = join(
        dirname(createRequire(join(projectRoot(), 'package.json')).resolve('playwright-core/package.json')),
        'cli.js',
      )
    } catch {
      throw new UsageError(
        'the project does not have the playwright-core package. Run: npm install --save-dev playwright-core',
      )
    }
    const install = [cli, 'install', ...installArgs()]
    // ubq: not measured: the test of this command runs it on Node
    if (process.versions.deno) install.unshift('run', '-A')
    const { status } = spawnSync(process.execPath, install, { stdio: 'inherit' })
    // ubq: not measured: the status is null only after a signal
    return status ?? 1
  }
  if (command === 'server') return (await import('./server.ts')).serverCommand(rest, out)
  if (command === 'merge') return (await import('./merge.ts')).mergeCommand(rest, out)
  if (command === 'lsp') return (await import('./lsp.ts')).lsp()
  if (command === 'status') return (await import('./status.ts')).status(out)
  if (command === 'check') return (await import('./check.ts')).check(rest, out)
  if (command === 'review') return (await import('./review.ts')).reviewCommand(rest, out)
  if (!command || !QUERIES.includes(command)) return run(args)
  // A word that starts with `--` is not a file or a test.
  const option =
    command === 'sql'
      ? undefined
      : rest.find(
          a =>
            a.startsWith('--') &&
            !/^--diff(=|$)/.test(a) &&
            !(command === 'show' && a === '--junit') &&
            !(command === 'mutate' && a === '--run'),
        )
  if (option) throw new UsageError(`unknown option of ubq ${command}: ${option}`)
  if (!existsSync(join(projectRoot(), '.ubq', 'runs.db'))) throw new UsageError('no run. Run: ubq')
  const { db } = openStore()
  const arg = (name: string): string => {
    if (!rest[0]) throw new UsageError(`ubq ${command} needs ${name}`)
    return rest[0]
  }
  const file = (path: string): string => rel(resolve(path))
  /** The \`testdir\` folder that a failed test left. */
  const kept = (t: { file: string; id: string }): string[] => {
    const dir = testdirPath(t.file, t.id)
    return existsSync(dir) ? [rel(dir)] : []
  }

  /** Prints the failures of a run. Returns its exit code. */
  const showFailures = (row: RunRow): number => {
    const sink = textSink(text => void process.stdout.write(text), true)
    for (const e of fileErrors(db, row.id)) sink({ type: 'file-error', ...e })
    for (const t of failures(db, row.id)) {
      sink({
        type: 'test-start',
        id: t.id,
        timeout: 0,
        ...(t.line !== null && { at: { file: t.file, line: t.line, column: 1 } }),
      })
      sink({
        type: 'test-end',
        id: t.id,
        status: 'fail',
        ms: t.ms,
        asserts: t.asserts,
        failure: t.failure!,
        ...(kept(t).length && { kept: kept(t) }),
      })
    }
    const types = typeErrors(db, row.id)
    const others = typeErrors(db, row.id, true)
    for (const e of [...types, ...others]) sink(e)
    const env = envChange(db, row.id)
    if (env) out(env)
    if (row.code === null) out(`run ${row.id} did not end`)
    else {
      // The same parts as the last line of the run.
      const parts = runCounts(row)
      if (types.length) parts.push(counted`${types.length} type error|errors`)
      if (others.length) parts.push(counted`${others.length} type error|errors in other files`)
      out(`${paint(row.code ? 'fail' : 'pass')}: ${parts.join(', ')} (run ${row.id})`)
    }
    return row.code ?? 1
  }

  switch (command) {
    case 'failures': {
      const runs = rest[0] ? [+rest[0]] : lastRuns(db)
      const rows = runs.map(run => runRow(db, run))
      if (!rows.length || !rows.every(row => row))
        throw new UsageError(`run ${rest[0] ?? '(last)'} is not in the store`)
      let code = 0
      const own = runName()
      try {
        for (const row of rows as RunRow[]) {
          // The rerun lines name the entry of the run.
          setRun(row.entry)
          if (row.entry) out(`run ${row.entry}:`)
          const end = showFailures(row)
          code ||= end
        }
      } finally {
        setRun(own)
      }
      return code
    }

    case 'show': {
      if (rest[0] === '--junit') {
        const run = rest[1] ? +rest[1] : lastRun(db)
        if (run === undefined || !runRow(db, run))
          throw new UsageError(`run ${rest[1] ?? '(last)'} is not in the store`)
        process.stdout.write((await import('./junit.ts')).junit(db, run))
        return 0
      }
      const id = rest.join(' ')
      if (!id) throw new UsageError('ubq show needs a test id')
      const results = lastResults(db, id)
      if (!results.length) {
        // A file that did not load has no result for its tests.
        const file = id.split(' > ')[0]!
        const e = lastFileError(db, file)
        const at = e?.failure.at && `\n  at ${e.failure.at.file}:${e.failure.at.line}:${e.failure.at.column}`
        throw new UsageError(
          `no stored result for test: ${id}` +
            (e ? `\n  ${file} had an error in run ${e.run}: ${e.failure.message}${at ?? ''}` : ''),
        )
      }
      const own = runName()
      try {
        for (const t of results) {
          // The commands name the entry of the result.
          setRun(t.entry)
          if (t.entry) out(`run ${t.entry}:`)
          out(`${paint(t.status)} ${t.id}`)
          out(counted`  run ${t.run}, ${t.asserts} assertion|assertions, ${t.ms.toFixed(1)} ms`)
          const env = envChange(db, t.run)
          if (env) out(`  ${env}`)
          if (t.repeats) out(counted`  failed ${t.fails} of ${t.repeats} time|times`)
          if (t.line !== null) out(`  test at ${t.file}:${t.line}`)
          if (t.reason) out(`  skip reason: ${t.reason}`)
          if (t.failure) {
            out(`  ${t.failure.message}`)
            if (t.failure.at) out(`  at ${t.failure.at.file}:${t.failure.at.line}:${t.failure.at.column}`)
            if (t.failure.diff) out('  ' + t.failure.diff.replaceAll('\n', '\n  '))
            if (t.failure.pending) out(`  still open: ${t.failure.pending.join(', ')}`)
            for (const o of t.failure.opened ?? [])
              out(`  ${o.type} opened at ${o.at.file}:${o.at.line}:${o.at.column}`)
            if (t.failure.since) out(`  ${sinceLine(t.failure.since, t.id)}`)
            if (t.line !== null) out(`  rerun: ${t.entry ? `ubq --run ${t.entry}` : 'ubq'} ${t.file}:${t.line}`)
          }
          for (const dir of kept(t)) out(`  testdir: ${dir}`)
          const text = outputOf(db, t.run, id).trimEnd()
          if (text) out('  output:\n  | ' + text.replaceAll('\n', '\n  | '))
          const files = filesOf(db, id, t.entry)
          if (files.length) out(`  ran code in: ${files.join(', ')}`)
        }
      } finally {
        setRun(own)
      }
      return 0
    }

    case 'history': {
      const id = rest.join(' ')
      if (!id) throw new UsageError('ubq history needs a test id')
      const rows = history(db, id)
      if (!rows.length) {
        const tests = testsUnder(db, id)
        if (!tests.length) throw new UsageError(`no stored result for test: ${id}`)
        const more = tests.length > 10 ? `\n  and ${tests.length - 10} more` : ''
        throw new UsageError(
          `${id} is not a test. It contains these tests:\n  ${tests.slice(0, 10).join('\n  ')}${more}`,
        )
      }
      const width = String(rows.at(-1)!.run).length
      for (const r of rows) {
        const time = new Date(r.time).toISOString().slice(0, 19).replace('T', ' ') + 'Z'
        const rate = r.repeats ? counted`failed ${r.fails} of ${r.repeats} time|times` : ''
        const first = r.failure?.message.split('\n')[0]
        const message = rate || first ? `  ${[rate, first].filter(Boolean).join(': ')}` : ''
        out(
          `run ${String(r.run).padStart(width)}  ${time}  ${r.entry ? r.entry + '  ' : ''}${r.commit ? r.commit.slice(0, 7) + '  ' : ''}${paint(r.status)}  ${r.ms.toFixed(1).padStart(7)} ms${message}`,
        )
      }
      const count = (status: string): number => rows.filter(r => r.status === status).length
      const skipped = count('skip') ? `, ${count('skip')} skipped` : ''
      out(counted`${count('fail')} failed, ${count('pass')} passed${skipped} in ${rows.length} run|runs`)
      const f = flake(rows)
      if (f)
        out(
          'run' in f
            ? counted`flaky: the test failed ${f.fails} of ${f.repeats} time|times in run ${f.run}`
            : `flaky: the test passed in run ${f.pass} and failed in run ${f.fail}, and the code that it loaded was the same in the two runs`,
        )
      return 0
    }

    case 'diff': {
      if (rest.length > 2) throw new UsageError('ubq diff takes two run numbers at most')
      const last = lastRun(db)
      const given = rest.map(text => {
        if (!/^\d+$/.test(text)) throw new UsageError(`ubq diff needs run numbers, not: ${text}`)
        return +text
      })
      const b = given[1] ?? last
      // The run before `b` of the same entry, if the command does
      // not name a run.
      const a = given[0] ?? (b === undefined ? undefined : runBefore(db, b))
      for (const run of [a, b])
        if (run == null || !runRow(db, run)) {
          const first = (db.prepare('select min(id) id from run').get() as { id: number | null }).id
          const have = first == null ? 'the store has no runs' : `the store has runs ${first} to ${last}`
          throw new UsageError(
            run == null ? `ubq diff needs two runs, and ${have}` : `run ${run} is not in the store: ${have}`,
          )
        }
      if (a === b) throw new UsageError(`ubq diff needs two different runs, not run ${a} two times`)
      const d = diffRuns(db, a!, b!)
      for (const file of d.newErrors) out(`${paint('ERROR')} ${file} (no error in run ${a})`)
      for (const c of d.changes) {
        out(`${paint(c.to)} ${c.id} (${c.from ? `was ${c.from}` : 'did not run'} in run ${a})`)
        if (c.to === 'fail' && c.failure) out(`  ${c.failure.message.split('\n')[0]}`)
      }
      for (const file of d.goneErrors) out(`no error ${file} (was ERROR in run ${a})`)
      const failed = d.changes.filter(c => c.to === 'fail').length
      const fixed = d.changes.filter(c => c.from === 'fail' && c.to === 'pass').length
      const other = d.changes.length - failed - fixed
      const changed = [
        ...(failed ? [counted`${failed} new failure|failures`] : []),
        ...(fixed ? [`${fixed} fixed`] : []),
        ...(other ? [`${other} other changes`] : []),
        ...(d.newErrors.length ? [`${d.newErrors.length} new file errors`] : []),
        ...(d.goneErrors.length ? [`${d.goneErrors.length} file errors gone`] : []),
      ]
      const only = [
        ...(d.onlyA ? [`${d.onlyA} only in run ${a}`] : []),
        ...(d.onlyB ? [`${d.onlyB} only in run ${b}`] : []),
      ]
      // The count of tests with the same status is news only next to a change.
      const parts =
        changed.length || only.length ? [...changed, ...(d.same ? [`${d.same} the same`] : []), ...only] : []
      out(`run ${a} to run ${b}: ${parts.length ? parts.join(', ') : 'no changes'}`)
      for (const run of [a!, b!]) if (runRow(db, run)!.code === null) out(`note: run ${run} did not end`)
      const bad = failed + d.newErrors.length
      if (bad) out(`details: ubq failures ${b}`)
      return bad ? 1 : 0
    }

    case 'slow': {
      const SHOWN = 10
      // A run of one file has few tests. The last run of all tests
      // answers the question for the project.
      const run = rest[0] ? +rest[0] : (lastFullRun(db) ?? lastRun(db))
      if (run === undefined || !runRow(db, run)) throw new UsageError(`run ${rest[0] ?? '(last)'} is not in the store`)
      const tests = slowest(db, run)
      for (const t of tests.slice(0, SHOWN)) out(`${t.ms.toFixed(1).padStart(8)} ms  ${t.id}`)
      const sum = (rows: { ms: number }[]): string => rows.reduce((n, t) => n + t.ms, 0).toFixed(1)
      out(
        counted`the ${Math.min(SHOWN, tests.length)} slowest of ${tests.length} test|tests took ${sum(tests.slice(0, SHOWN))} ms of ${sum(tests)} ms (run ${run})`,
      )
      return 0
    }

    case 'uncovered': {
      const commit = diffOption(rest)
      const diff = commit === undefined ? undefined : changedLines(commit)
      const covered = coveredFiles(db)
      // A test helper is not code of the program. A file that
      // the command names is in the list in each case.
      // The same is true for build output and build tools.
      // A file that git ignores is output of a build or of a test.
      const ignored = rest[0] ? undefined : gitIgnored(projectRoot())
      const output = (f: string): boolean => isBuild(f) || ignored!(f)
      let files = rest[0] ? [file(rest[0])] : covered.filter(f => !isHelper(f) && !output(f))
      const helperFiles = rest[0] ? [] : covered.filter(isHelper)
      const builtFiles = rest[0] ? [] : covered.filter(f => !isHelper(f) && output(f))
      const helpers = helperFiles.length
      const built = builtFiles.length
      /** Ranges in code for one runtime or one system. */
      let elsewhere = 0
      if (rest[0] && !covered.includes(files[0]!)) throw new UsageError(`no test loaded ${files[0]}`)
      /** Changed files with code that no test loads. */
      const unloaded = diff && !rest[0] ? unloadedChanges(db, diff) : []
      if (diff) {
        files = files.filter(f => diff.has(f))
        // The places of the stored coverage must be the places of the file.
        for (const f of files)
          if (stale(db, f))
            throw new UsageError(`${f} changed after the last run of its tests. Run them first: ubq --changed`)
      }
      let total = 0
      const actions = inActions()
      /** Ranges with a `ubq: not measured:` comment. */
      let notMeasured = 0
      /** Files with a range in the list. */
      const listed = new Set<string>()
      /** Files whose stored coverage is all of a different content, from a different environment. */
      const old: string[] = []
      /** Files that changed after the last run of their tests: the stored places are not their places. */
      const changed: string[] = []
      for (const f of files) {
        if (!hasCoverage(db, f)) {
          old.push(f)
          continue
        }
        if (stale(db, f)) {
          changed.push(f)
          continue
        }
        for (const u of uncovered(db, f)) {
          if (diff && !diff.get(f)!.some(([first, last]) => first <= u.line + u.moreLines && last >= u.line))
            // ubq: not measured: no diff test has a range out of it
            continue
          if (u.notMeasured) {
            notMeasured++
            continue
          }
          total++
          listed.add(f)
          if (ELSEWHERE.test(u.sourceLine)) elsewhere++
          const more = u.moreLines ? counted` (+${u.moreLines} line|lines)` : ''
          // In GitHub Actions, also in the view of the changes.
          if (actions)
            process.stdout.write(
              annotation(
                'warning',
                { file: u.file, line: u.line, column: u.column, endLine: u.line + u.moreLines },
                'ran in no test',
                `${u.text}${more}`,
              ),
            )
          out(`${u.file}:${u.line}:${u.column}  ${u.text}${more}`)
        }
      }
      for (const f of unloaded) {
        if (actions) process.stdout.write(annotation('warning', { file: f }, 'no test loads this file', f))
        out(`${f}  no test loads this file`)
      }
      for (const f of old) out(`${f}  the stored coverage is of a different content of this file. Run the tests again.`)
      for (const f of changed) out(`${f}  changed after the last run of its tests. Run them first: ubq --changed`)
      const weak = incomplete(db)
      if (!total && !unloaded.length && !old.length && !changed.length)
        // With coverage that is not complete, "none" is not known.
        out(weak.length ? 'uncovered: none in the coverage of the store, which is not complete' : 'uncovered: none')
      else if (diff) {
        const none = unloaded.length ? counted`, ${unloaded.length} changed file|files that no test loads` : ''
        out(counted`${total} uncovered range|ranges in the changed lines of ${files.length} file|files${none}`)
      } else if (rest[0]) out(counted`${total} uncovered range|ranges in ${files[0]}`)
      // A file with no uncovered range is not in the list.
      else
        out(
          counted`${total} uncovered range|ranges in ${listed.size} of the ${files.length} file|files that tests ran` +
            (helpers || built
              ? ` (${[helpers && counted`${helpers} test helper|helpers`, built && counted`${built} build file|files`].filter(Boolean).join(' and ')} ${helpers + built === 1 ? 'is' : 'are'} not in this list: ${[...helperFiles, ...builtFiles].slice(0, 10).join(', ')}${helpers + built > 10 ? `, and ${helpers + built - 10} more` : ''})`
              : ''),
        )
      if (notMeasured)
        out(counted`${notMeasured} range|ranges with a "ubq: not measured:" comment is|are not in this list`)
      // One run cannot run such code. The reader must know the way.
      if (elsewhere)
        out(
          counted`note: ${elsewhere} of these ranges is|are on a line that names a runtime or a system (process.platform, Bun, Deno). A run on one runtime and one system cannot run each of them. Run the tests in each environment, and merge the stores: see: ubq guide runtimes`,
        )
      // A range can be in the list only because the file changed
      // after the run in a different environment.
      const past = [...listed].filter(f => oldEnvs(db, f).length)
      if (past.length)
        out(
          counted`note: for ${past.length} of the files in this list, the store has coverage from ${[...new Set(past.flatMap(f => oldEnvs(db, f)))].join(' and ')} of a different content of the file: ${past.join(', ')}. That coverage does not count. Run the tests there again.`,
        )
      if (weak.length) {
        const names = weak.map(w => `${w.tfile} (${w.coverage})`).join(', ')
        out(
          counted`note: coverage is not complete for ${weak.length} test file|files: ${names}. Code can be missing from this list. For full coverage, run the file with ubq: ubq <test file>`,
        )
      }
      // For a check in CI: code of the program that no test runs.
      return total || unloaded.length || old.length || changed.length ? 1 : 0
    }

    case 'covers': {
      const m = /^(.*):(\d+)$/.exec(arg('<file>:<line>'))
      if (!m) throw new UsageError('ubq covers needs <file>:<line>')
      const f = file(m[1]!)
      const c = covers(db, f, +m[2]!)
      for (const t of c.tests) out(t)
      for (const t of c.loads) out(`${t} (while the file loads)`)
      if (!c.tests.length && !c.loads.length) out(`no test ran ${f}:${m[2]}`)
      return 0
    }

    case 'mutate':
      return mutate(db, rest, out)

    case 'sql': {
      db.exec('pragma query_only = on')
      const query = arg('a query')
      let rows: unknown[]
      try {
        rows = db.prepare(query).all()
      } catch (error) {
        const { message } = error as Error
        if (!/no such (column|table)/.test(message)) throw new UsageError(message)
        // A wrong name: the names that the store has.
        const tables = db.prepare("select name from sqlite_master where type = 'table' order by name").all() as {
          name: string
        }[]
        const columns = (table: string): string =>
          (db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).map(c => c.name).join(', ')
        throw new UsageError(
          `${message}\nThe tables and their columns:\n${tables.map(t => `  ${t.name}(${columns(t.name)})`).join('\n')}`,
        )
      }
      for (const row of rows) out(JSON.stringify(row))
      return 0
    }
  }
  // ubq: not measured: each name in QUERIES has a case above
  throw new UsageError(`unknown command: ${command}`)
}

// A reader that closes the pipe early, as `ubq uncovered | head`
// does, is not an error.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    // ubq: not measured: only a defect in ubq gives a different error
    if (error.code !== 'EPIPE') throw error
  })
}

try {
  // A run of one file in this process sets its own exit code.
  process.exitCode ||= await main(process.argv.slice(2))
} catch (error) {
  const usage = error instanceof UsageError
  // ubq: not measured: only a defect in ubq gives a different error
  process.stderr.write(`ubq: ${usage ? error.message : (error as Error).stack}\n`)
  process.exitCode = 4
}
