// Project configuration: the `ubq` key of the project's
// `package.json`. See docs/config.md.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, matchesGlob, resolve, sep } from 'node:path'
import { projectRoot } from './project.ts'
import { workerd } from './workerd.ts'

export interface Config {
  /** Glob patterns for test files, from the project root. */
  include?: string[]
  /** Glob patterns for files that are not test files. */
  exclude?: string[]
  /** Glob patterns for files that are part of the tests, and are not test files. */
  helpers?: string[]
  /** Glob patterns for build output and build tools, which are not source of the program. */
  build?: string[]
  /** The default time limit of a test, in milliseconds. */
  timeout?: number
  /** How many times a test that failed runs again, at most. */
  retries?: number
  /** False turns off the rerun of a test that timed out. */
  hangRerun?: boolean
  /** True adds inspector coverage on Bun, with places from a guess. */
  bunInspectorCoverage?: boolean
  /** The browser of `ubqtest/browser`, and the server of its pages. */
  browser?: BrowserConfig
  /** How many test files run at once, at most: a count, or a part of the CPUs. False is 1. */
  parallel?: Parallel
  /** A command that prepares the checkout of `--baseline`, such as a build. */
  baseline?: string
  /** Test files that run in workerd, each group with its wrangler config. */
  workers?: { config: string; include: string[]; vars?: Record<string, unknown> }[]
  /** Global values that the source reads, as the `define` of vite gives them. */
  define?: Record<string, unknown>
  /** The compiler for source that Node cannot run with only its types removed. */
  transform?: 'typescript' | 'swc'
  /** A module of the project whose default export makes the code of a file from its source. */
  compile?: string
  /** The version of the decorators proposal that swc compiles a decorator of JavaScript to. */
  decoratorVersion?: '2022-03' | '2023-11'
  /** Values of the environment for each test process, as `test.env` of vitest gives them. */
  env?: Record<string, string>
  /** Export conditions for the imports of each test process, such as "browser". */
  conditions?: string[]
  /** Import names and the module that each one loads, as `resolve.alias` of vite gives them. */
  alias?: Record<string, string>
  /** Environment variables that a test can leave changed: the old value comes back after each test, with no failure. */
  restoreEnv?: string[]
  /** False: a run does not check the types. "warn": a type error does not fail the run. */
  typecheck?: boolean | 'warn'
  /** The old form of `"typecheck": false`. */
  skipTypecheck?: boolean
  /** "full": a run of all tests fails if code ran in no test. */
  coverage?: 'full'
  /** The DOM of the test files, or of those that `include` names. */
  dom?: Dom
  /** A file, from the project root, that gets the JUnit XML of each run. */
  junit?: string
  /** A command that runs to its end before the tests of a run. */
  pretest?: string
  /** A command that runs after the tests of a run. */
  posttest?: string
  /** A command that runs while the tests run. Its first line on stdout is `UBQ_SERVICE_OUTPUT` of each test process. */
  service?: string
  /**
   * Runs of the tests, each with its own files, environment, and time limit. The other keys are the default of each.
   * In `package.json`, the value can be the path of a module whose default export is the list.
   */
  runs?: Run[]
}

/** The `browser` key: the address of the pages, the commands of their server, the browser, and the options of its start. */
export interface BrowserConfig {
  url?: string
  command?: string | string[]
  type?: BrowserName
  launch?: Record<string, unknown>
  /** The time that the commands have to answer at `url`, in milliseconds. */
  timeout?: number
  /** `'allow'`: an error that a page does not catch does not fail the test. */
  pageErrors?: 'allow'
  /** True: a failed test keeps a Playwright trace of each of its pages. */
  trace?: boolean
}

/** A browser that Playwright can start. */
export type BrowserName = 'chromium' | 'firefox' | 'webkit'

/** An entry of the `runs` key. */
export interface Run {
  name: string
  include?: string[]
  exclude?: string[]
  env?: Record<string, string>
  conditions?: string[]
  timeout?: number
  retries?: number
  browser?: BrowserConfig
}

/** The `dom` key: the package that makes the DOM, the test files that get it, and the address of the page. */
export interface Dom {
  package: 'jsdom' | 'happy-dom'
  include?: string[]
  url?: string
}

/** An error in the command or in the configuration. Exit code 4. */
export class UsageError extends Error {}

const globs = (v: unknown): boolean => Array.isArray(v) && v.length > 0 && v.every(s => typeof s === 'string' && s)

/**
 * True for a value of the `browser` key. With `part`, the value is
 * of an entry of `runs`: its `url` can be the top-level one.
 */
const browser = (v: unknown, part = false): boolean => {
  if (typeof v !== 'object' || !v || Array.isArray(v)) return false
  const { url, command, type, launch, timeout, pageErrors, trace, ...more } = v as Record<string, unknown>
  return (
    (url === undefined ? part || command === undefined : typeof url === 'string' && URL.canParse(url)) &&
    (command === undefined || (typeof command === 'string' && !!command) || globs(command)) &&
    (type === undefined || type === 'chromium' || type === 'firefox' || type === 'webkit') &&
    (launch === undefined || (typeof launch === 'object' && !!launch && !Array.isArray(launch))) &&
    (timeout === undefined || (Number.isInteger(timeout) && (timeout as number) > 0)) &&
    (pageErrors === undefined || pageErrors === 'allow') &&
    (trace === undefined || typeof trace === 'boolean') &&
    Object.keys(v).length > 0 &&
    !Object.keys(more).length
  )
}

const workers = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every(entry => {
    if (typeof entry !== 'object' || !entry || Array.isArray(entry)) return false
    const { config, include, vars, ...more } = entry as Record<string, unknown>
    const object = vars === undefined || (typeof vars === 'object' && !!vars && !Array.isArray(vars))
    return typeof config === 'string' && !!config && globs(include) && object && !Object.keys(more).length
  })

const textValues = (v: unknown): boolean =>
  typeof v === 'object' && !!v && !Array.isArray(v) && Object.values(v).every(value => typeof value === 'string')

export type Parallel = boolean | number | `${string}%`

/** True for a value of the `parallel` key. */
export const isParallel = (v: unknown): v is Parallel =>
  typeof v === 'boolean' ||
  (Number.isInteger(v) && (v as number) > 0) ||
  (typeof v === 'string' && /^\d+(\.\d+)?%$/.test(v) && parseFloat(v) > 0)

/** The form of a value of the `parallel` key, for an error message. */
export const PARALLEL_FORM = 'true, false, a count of test files, such as 4, or a percentage of the CPUs, such as "50%"'

const retries = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0

const runs = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.length > 0 &&
  new Set(v.map(entry => (entry as Run | undefined)?.name)).size === v.length &&
  v.every(entry => {
    if (typeof entry !== 'object' || !entry || Array.isArray(entry)) return false
    const {
      name,
      include,
      exclude,
      env,
      conditions,
      timeout,
      retries: again,
      browser: page,
      ...more
    } = entry as Record<string, unknown>
    return (
      typeof name === 'string' &&
      /^[\w.-]+$/.test(name) &&
      (include === undefined || globs(include)) &&
      (exclude === undefined || globs(exclude)) &&
      (env === undefined || textValues(env)) &&
      (conditions === undefined || globs(conditions)) &&
      (timeout === undefined || (typeof timeout === 'number' && timeout > 0)) &&
      (again === undefined || retries(again)) &&
      (page === undefined || browser(page, true)) &&
      !Object.keys(more).length
    )
  })

const RUNS_FORM =
  'a list of objects, each with a unique "name" (letters, digits, "_", "-", "."), and "include", "exclude", "env", "conditions", "timeout", "retries", and "browser" in the form of the top-level keys, such as [{ "name": "bun", "env": { "RUNTIME": "bun" } }]'

const dom = (v: unknown): boolean => {
  if (typeof v !== 'object' || !v || Array.isArray(v)) return false
  const { package: name, include, url, ...more } = v as Record<string, unknown>
  return (
    (name === 'jsdom' || name === 'happy-dom') &&
    (include === undefined || globs(include)) &&
    (url === undefined || (typeof url === 'string' && URL.canParse(url))) &&
    !Object.keys(more).length
  )
}

const define = (v: unknown): boolean =>
  typeof v === 'object' && !!v && !Array.isArray(v) && Object.keys(v).every(name => /^[A-Za-z_$][\w$]*$/.test(name))

/** True for a value of the `alias` key: a name and its target have one `*` at most, and a target has one only if its name has. */
const alias = (v: unknown): boolean =>
  textValues(v) &&
  Object.entries(v as Record<string, string>).every(
    ([name, target]) =>
      !!name && !!target && name.split('*').length <= 2 && target.split('*').length <= (name.includes('*') ? 2 : 1),
  )

const KEYS: Record<keyof Config, [check: (v: unknown) => boolean, form: string]> = {
  include: [globs, 'a list of glob patterns, such as ["test/**/*.test.ts"]'],
  exclude: [globs, 'a list of glob patterns, such as ["test/slow/**"]'],
  helpers: [
    v => Array.isArray(v) && v.every(s => typeof s === 'string' && s),
    'a list of glob patterns, such as ["src/testing/**"]. An empty list means that no file is a test helper',
  ],
  build: [
    v => Array.isArray(v) && v.every(s => typeof s === 'string' && s),
    'a list of glob patterns, such as ["build/**", "tools/**"]. An empty list means that each file is source of the program',
  ],
  timeout: [v => typeof v === 'number' && v > 0, 'a number of milliseconds, such as 5000'],
  retries: [retries, 'a whole number, 0 or more, such as 2'],
  hangRerun: [v => typeof v === 'boolean', 'true or false'],
  bunInspectorCoverage: [v => typeof v === 'boolean', 'true or false'],
  browser: [
    browser,
    'an object with "url", and "command" if ubq must start the server (a command, or a list of commands), "timeout" (milliseconds for the server to start), "type" ("chromium", "firefox", or "webkit") and "launch" (the launch options of Playwright) for the browser, "pageErrors" ("allow"), and "trace" (true or false), such as { "url": "http://localhost:5173", "command": "npm run dev" }',
  ],
  parallel: [isParallel, PARALLEL_FORM],
  baseline: [v => typeof v === 'string' && !!v, 'a command, such as "npm run build"'],
  workers: [
    workers,
    'a list of objects with "config" and "include", and "vars" for test values, such as [{ "config": "wrangler.jsonc", "include": ["test/**/*.test.ts"] }]',
  ],
  define: [
    define,
    'an object of names and JSON values, such as { "__DEBUG_BUILD__": true }. Each name is a global name: a dot is not permitted',
  ],
  transform: [v => v === 'typescript' || v === 'swc', '"typescript" or "swc"'],
  compile: [
    v => typeof v === 'string' && !!v,
    'the path of a module from the project root, such as "./test/compile.ts". Its default export is a function (source, file) that returns the code of the file, or undefined for no change',
  ],
  decoratorVersion: [v => v === '2022-03' || v === '2023-11', '"2022-03" or "2023-11"'],
  env: [textValues, 'an object of names and text values, such as { "MODE": "dev" }'],
  conditions: [globs, 'a list of export conditions, such as ["browser"]'],
  alias: [
    alias,
    'an object of import names and the module that each one loads, such as { "$lib/*": "./src/lib/*", "solid-js": "solid-js-2" }. A name has one "*" at most, and its target has one only if the name has. A target that starts with "./" is a path from the project root',
  ],
  restoreEnv: [globs, 'a list of names of environment variables, such as ["NODE_ENV"]'],
  typecheck: [v => typeof v === 'boolean' || v === 'warn', 'true, false, or "warn"'],
  skipTypecheck: [v => typeof v === 'boolean', 'true or false'],
  coverage: [v => v === 'full', '"full"'],
  dom: [
    dom,
    'an object with "package" ("jsdom" or "happy-dom"), and "include" for the test files that get the DOM, and "url" for the address of the page, such as { "package": "jsdom", "include": ["src/**/*.test.tsx"] }',
  ],
  junit: [v => typeof v === 'string' && !!v, 'a path from the project root, such as "results.xml"'],
  pretest: [v => typeof v === 'string' && !!v, 'a command, such as "docker compose up -d --wait"'],
  posttest: [v => typeof v === 'string' && !!v, 'a command, such as "docker compose down"'],
  service: [
    v => typeof v === 'string' && !!v,
    'a command that writes one line to stdout when it is ready, such as "node test/server.ts"',
  ],
  runs: [
    v => (typeof v === 'string' && !!v) || runs(v),
    `${RUNS_FORM}, or the path of a module whose default export is such a list, such as "./ubq-runs.ts"`,
  ],
}

/**
 * The keys that a variable of the environment can replace for one
 * run, such as in one job of CI: each key whose value is not a list
 * or an object. `parallel` has `UBQ_PARALLEL`, which the slots read.
 */
const ENV_KEYS = [
  'timeout',
  'retries',
  'hangRerun',
  'bunInspectorCoverage',
  'baseline',
  'transform',
  'compile',
  'decoratorVersion',
  'typecheck',
  'skipTypecheck',
  'coverage',
  'junit',
  'pretest',
  'posttest',
  'service',
] as const

/** The variable of a key: `UBQ_HANG_RERUN` for `hangRerun`. */
const envName = (key: string): string => `UBQ_${key.replace(/[A-Z]/g, letter => `_${letter}`).toUpperCase()}`

/** The variables of the environment that replace a key of the configuration. */
export const CONFIG_ENV = ENV_KEYS.map(envName)

/**
 * `all` with the keys that the environment gives: the value of
 * `UBQ_<KEY>` as JSON, or as text if it is not JSON or not a
 * correct value as JSON. `null` removes the key. An empty variable
 * changes nothing.
 */
const withEnv = (all: Config, env: Record<string, string | undefined> = process.env): Config => {
  const out: Record<string, unknown> = { ...all }
  for (const key of ENV_KEYS) {
    const text = env[envName(key)]
    if (!text) continue
    if (text === 'null') {
      delete out[key]
      continue
    }
    const [check, form] = KEYS[key]
    let json: unknown = text
    try {
      json = JSON.parse(text)
    } catch {
      // Text with no quotes, such as a path.
    }
    const value = [json, text].find(check)
    if (value === undefined)
      throw new UsageError(`${envName(key)} must be ${form}, or null for no value, not ${JSON.stringify(text)}`)
    out[key] = value
  }
  return out as Config
}

/**
 * `all` with the `conditions` key in `NODE_OPTIONS` of its `env`
 * key. A test process of Node reads them there, and `conditionsEnv`
 * gives them to Bun and Deno.
 */
const withConditions = (all: Config): Config =>
  all.conditions
    ? {
        ...all,
        env: {
          ...all.env,
          NODE_OPTIONS: [all.env?.NODE_OPTIONS, ...all.conditions.map(name => `--conditions=${name}`)]
            .filter(Boolean)
            .join(' '),
        },
      }
    : all

/**
 * The name of the entry of the `runs` key that this process runs,
 * or '' for a project with no such key.
 */
export const runName = (): string => process.env.UBQ_RUN ?? ''

/** Sets the entry of the `runs` key that this process runs. */
export const setRun = (name: string): void => {
  if (name) process.env.UBQ_RUN = name
  else delete process.env.UBQ_RUN
  cached = undefined
}

/**
 * Reads `--run <name>` from `args`, and sets the entry. Returns the
 * other arguments.
 */
export const takeRun = (args: string[]): string[] => {
  const at = args.indexOf('--run')
  if (at < 0) return args
  const name = args[at + 1]
  if (!name || name.startsWith('--'))
    throw new UsageError('--run needs the name of an entry of the "runs" key, such as: ubq --run bun')
  setRun(name)
  return args.toSpliced(at, 2)
}

/**
 * The results of `fn` for each entry of the `runs` key, with the
 * entry set while it runs. One result for this process's own entry,
 * or for a project with no such key.
 */
export const eachEntry = <T>(fn: () => T): T[] => {
  const own = runName()
  const names = own ? [own] : (config().runs?.map(entry => entry.name) ?? [''])
  try {
    return names.map(name => {
      setRun(name)
      return fn()
    })
  } finally {
    setRun(own)
  }
}

let cached: Config | undefined

export const config = (): Config => {
  if (cached) return cached
  const host = workerd()
  if (host) return (cached = host.config)
  let pkg: { ubq?: unknown }
  try {
    pkg = JSON.parse(readFileSync(join(projectRoot(), 'package.json'), 'utf8'))
  } catch {
    // No package.json, or one that is not JSON: no configuration.
    return (cached = {})
  }
  return (cached = withConditions(entryConfig(withEnv(checkConfig(pkg.ubq ?? {})), runName())))
}

/** The `typecheck` key, or its value from the old `skipTypecheck` key. */
export const typecheckMode = ({ typecheck, skipTypecheck }: Config = config()): boolean | 'warn' =>
  typecheck ?? !skipTypecheck

let roots: { of: Config; dirs: string[] } | undefined

/**
 * The folders whose files have coverage: the project root, and the
 * folder of each package that an `include` pattern names with
 * `../` (the nearest folder with a package.json, from the start of
 * the pattern). The coverage of such a package is for
 * `ubq --changed` only. A folder that has the project root in it
 * is not one of them.
 */
export const coverageRoots = (): string[] => {
  const of = config()
  if (roots?.of === of) return roots.dirs
  const root = projectRoot()
  const dirs = [root]
  for (const pattern of of.include ?? []) {
    if (!/^\.\.[\\/]/.test(pattern)) continue
    // The folders of the pattern before its first glob character.
    const parts = pattern.split(/[\\/]/)
    const glob = parts.findIndex(part => /[*?[{]/.test(part))
    let dir = resolve(root, ...parts.slice(0, glob < 0 ? -1 : glob))
    while (!existsSync(join(dir, 'package.json')) && dirname(dir) !== dir) dir = dirname(dir)
    if (existsSync(join(dir, 'package.json')) && !(root + sep).startsWith(dir + sep) && !dirs.includes(dir))
      dirs.push(dir)
  }
  roots = { of, dirs }
  return dirs
}

/** True for a file whose coverage a test process records. */
export const hasCoverageRoot = (path: string): boolean =>
  !path.includes(`${sep}node_modules${sep}`) && coverageRoots().some(dir => path.startsWith(dir + sep))

/**
 * The configuration of the entry `name` of the `runs` key: its keys
 * replace the top-level keys, and its `env` and `browser` add to
 * the top-level ones. With no name, the configuration as it is.
 */
export const entryConfig = (all: Config, name: string): Config => {
  if (!name) return all
  const entry = all.runs?.find(run => run.name === name)
  if (!entry)
    throw new UsageError(
      all.runs
        ? `no entry "${name}" in "ubq.runs" in package.json. The names are: ${all.runs.map(run => run.name).join(', ')}`
        : `no "ubq.runs" key in package.json for the run "${name}"`,
    )
  const { name: _, env, browser, ...keys } = entry
  return {
    ...all,
    ...keys,
    ...(env && { env: { ...all.env, ...env } }),
    ...(browser && { browser: { ...all.browser, ...browser } }),
  }
}

/**
 * The value of "ubq" in package.json, as a Config. Throws a
 * UsageError for a key or a value that is not correct.
 */
export const checkConfig = (raw: unknown): Config => {
  if (typeof raw !== 'object' || !raw || Array.isArray(raw))
    throw new UsageError('"ubq" in package.json must be an object')
  for (const [key, value] of Object.entries(raw)) {
    const known = KEYS[key as keyof Config]
    if (!known)
      throw new UsageError(
        `unknown key "${key}" in "ubq" in package.json. The keys are: ${Object.keys(KEYS).join(', ')}`,
      )
    if (!known[0](value)) throw new UsageError(`"ubq.${key}" in package.json must be ${known[1]}`)
  }
  let all = raw as Config
  // The path of a module that computes the list.
  if (typeof all.runs === 'string') {
    const path = all.runs as string
    let list: unknown
    try {
      const { createRequire } = process.getBuiltinModule('node:module')
      list = (createRequire(import.meta.url)(resolve(projectRoot(), path)) as { default?: unknown }).default
    } catch (error) {
      throw new UsageError(
        `"ubq.runs" in package.json names the module ${path}, which did not load: ${(error as Error).message}`,
      )
    }
    if (!runs(list))
      throw new UsageError(
        `the default export of ${path}, which "ubq.runs" in package.json names, must be ${RUNS_FORM}`,
      )
    all = { ...all, runs: list as Run[] }
  }
  for (const entry of all.runs ?? [])
    if (entry.browser?.command && !entry.browser.url && !all.browser?.url)
      throw new UsageError(
        `the entry "${entry.name}" of "ubq.runs" in package.json has a "browser" with "command" and no "url", and the top-level "browser" has no "url". Add "url" to one of them: ubq waits for that address`,
      )
  return all
}

/**
 * The module that an import of `specifier` loads by the `alias`
 * key: a full path for a target in the project, or the name of the
 * target as it is, such as a package. Undefined for a name that the
 * key does not have. The first entry that matches wins.
 */
export const aliasOf = (specifier: string, all = config().alias): string | undefined => {
  for (const name in all) {
    const star = name.indexOf('*')
    const [start, end] = star < 0 ? [name, ''] : [name.slice(0, star), name.slice(star + 1)]
    if (
      star < 0
        ? specifier !== name
        : specifier.length < start.length + end.length || !specifier.startsWith(start) || !specifier.endsWith(end)
    )
      continue
    const target = all[name]!.replace('*', specifier.slice(start.length, specifier.length - end.length))
    return /^\.\.?\//.test(target) ? resolve(projectRoot(), target) : target
  }
  return undefined
}

// `from '...'`, `import '...'`, `import('...')`, `require('...')`
const IMPORTS = /(\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])([^'"\n]+)\2/g

/**
 * Source with the target of the `alias` key in place of each import
 * name that the key has. It is for Bun, which gives a plugin no
 * import of a name that is not a path.
 */
export const withAlias = (source: string, all = config().alias): string =>
  all
    ? source.replace(IMPORTS, (text: string, head: string, quote: string, specifier: string) => {
        const to = aliasOf(specifier, all)
        // A path of Windows has `\`, which starts an escape in a string.
        return to === undefined ? text : `${head}${quote}${to.replaceAll('\\', '/')}${quote}`
      })
    : source

/** What to do about the variable that turned off the coverage check before ubq 2. */
export const OLD_COVERAGE_CHECK =
  'ubq does not read UBQ_COVERAGE_CHECK. In place of UBQ_COVERAGE_CHECK=0, set UBQ_COVERAGE=null: it removes the "coverage" key for one run. Remove each other UBQ_COVERAGE_CHECK.'

/** The function of the `compile` key: the code of a file from its source, or undefined for no change. */
export type Compile = (source: string, file: string) => string | undefined

let hook: Compile | undefined | null = null

/**
 * The function of the module that the `compile` key names, or
 * undefined with no key. While the module loads, there is none: the
 * module and what it imports run as they are.
 */
export const compileHook = (): Compile | undefined => {
  if (hook !== null) return hook
  hook = undefined
  const path = config().compile
  if (!path) return undefined
  let made: unknown
  try {
    const { createRequire } = process.getBuiltinModule('node:module')
    made = (createRequire(import.meta.url)(resolve(projectRoot(), path)) as { default?: unknown }).default
  } catch (error) {
    throw new UsageError(
      `"ubq.compile" in package.json names the module ${path}, which did not load: ${(error as Error).message}`,
    )
  }
  if (typeof made !== 'function')
    throw new UsageError(
      `the default export of ${path}, which "ubq.compile" in package.json names, must be a function (source, file) that returns the code of the file, or undefined`,
    )
  return (hook = made as Compile)
}

/** The `dom` key, if the test file `file` gets a DOM. `file` is a path from the project root. */
export const domOf = (file: string): Dom | undefined => {
  const key = config().dom
  return key && (key.include?.some(pattern => matchesGlob(file, pattern)) ?? true) ? key : undefined
}

/**
 * Sets each value of the `define` key on `globalThis`, and each
 * value of the `env` key in the environment. A test process does
 * this before the test file loads, and the library does it again
 * for a test file that runs as a plain program.
 */
export const setDefines = (): void => {
  for (const [name, value] of Object.entries(config().define ?? {}))
    (globalThis as Record<string, unknown>)[name] = value
  // `NODE_OPTIONS` keeps the options of the shell and of ubq.
  const options = nodeOptions() ?? process.env.NODE_OPTIONS
  Object.assign(process.env, config().env, options !== undefined && { NODE_OPTIONS: options })
}

/**
 * `NODE_OPTIONS` for a test process: the value that this process
 * has, then the value of the `env` key. Undefined if the key has no
 * value, or if this process has it: the runner starts each test
 * process with it.
 */
export const nodeOptions = (
  own = config().env?.NODE_OPTIONS,
  now = process.env.NODE_OPTIONS ?? '',
): string | undefined => (own && !now.includes(own) ? `${now} ${own}`.trim() : undefined)

/**
 * The variables that give a Bun or Deno test process the export
 * conditions of `NODE_OPTIONS` of the `env` key (`--conditions=x`,
 * `-C x`), after the values that `env` has: Bun reads them from
 * `BUN_OPTIONS`, and Deno from `DENO_CONDITIONS`. Undefined on Node,
 * which reads `NODE_OPTIONS`, or with no condition.
 */
export const conditionsEnv = (
  own = config().env?.NODE_OPTIONS ?? '',
  runtime = process.versions.bun ? 'bun' : process.versions.deno ? 'deno' : 'node',
  env: Record<string, string | undefined> = process.env,
): Record<string, string> | undefined => {
  const names = [...own.matchAll(/(?:^|\s)(?:--conditions|-C)(?:=|\s+)(\S+)/g)].map(m => m[1]!)
  if (!names.length || runtime === 'node') return undefined
  return runtime === 'deno'
    ? { DENO_CONDITIONS: [env.DENO_CONDITIONS, ...names].filter(Boolean).join(',') }
    : { BUN_OPTIONS: [env.BUN_OPTIONS, ...names.map(name => `--conditions=${name}`)].filter(Boolean).join(' ') }
}

/**
 * With no `helpers` key: a file in a folder with the name `test`,
 * `tests`, or `__tests__`, at each depth. A regular expression does
 * not load the glob code of Node, which costs time at the end of
 * each run.
 */
const HELPERS = /(^|\/)(test|tests|__tests__)\//

/**
 * True for a test helper: a file that is part of the tests and is
 * not a test file, such as a setup module or the scenario of an
 * end-to-end test. A helper is not code of the program, so it is
 * not in the list of code that no test runs. `file` is a path from
 * the project root.
 */
export const isHelper = (file: string): boolean =>
  // ubq: not measured: child-preload.ts loads this module before counters start
  config().helpers?.some(pattern => matchesGlob(file, pattern)) ?? HELPERS.test(file)

/**
 * With no `build` key: the common names for build output and for
 * the scripts of a project, the folders `dist` and `scripts` at the
 * root, and the config file of a tool, such as `vite.config.ts`.
 */
const BUILD = /^(dist|scripts)\/|(^|\/)[^/]+\.config\.[cm]?[jt]s$/

/**
 * True for a file that is not source of the program: the output of
 * a build, or a tool that makes the build. Such a file is not in
 * the list of code that no test runs. If a built file has a source
 * map, its coverage is coverage of the source files.
 */
export const isBuild = (file: string): boolean =>
  // ubq: not measured: child-preload.ts loads this module before counters start
  config().build?.some(pattern => matchesGlob(file, pattern)) ?? BUILD.test(file)
