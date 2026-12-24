// Reads the vitest config of a project that tests a Cloudflare
// Worker with the vitest plugin, for `ubq convert` and `ubq
// doctor`: the wrangler config, the test files, the test values of
// the bindings, and the setup files of each project in it. Also
// reads the `define` values of a vite or vitest config.
// The config is code. This reads its text, and does not run it.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'
import { type Config, isParallel, type Parallel, type Run } from './config.ts'
import type { Node } from './instrument.ts'

type Parse = (source: string, file: string) => Node
type Children = (node: Node) => Node[]

export interface WorkersProject {
  /** An entry for the `workers` key of the ubq configuration. */
  entry: NonNullable<Config['workers']>[number]
  /** Paths of the setup files, from the project root. */
  setupFiles: string[]
  /** What a person must do by hand. */
  notes: string[]
}

const NAMES = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map(ext => `vitest.config.${ext}`)

class NotPlain extends Error {}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** The value of a literal in the code. Throws `NotPlain` for other code. */
const plain = (node: Node): unknown => {
  if (node.type === 'Literal') return node.value
  if (node.type === 'TemplateLiteral' && !(node.expressions as Node[]).length)
    return ((node.quasis as Node[])[0]!.value as { cooked: string }).cooked
  if (node.type === 'UnaryExpression' && node.operator === '-') return -(plain(node.argument as Node) as number)
  if (node.type === 'ArrayExpression') return (node.elements as Node[]).map(plain)
  if (node.type === 'ObjectExpression')
    return Object.fromEntries(
      (node.properties as Node[]).map(p => {
        const key = keyOf(p)
        if (key === undefined) throw new NotPlain()
        return [key, plain(p.value as Node)]
      }),
    )
  throw new NotPlain()
}

const keyOf = (property: Node): string | undefined => {
  if (property.type !== 'Property' || property.computed) return undefined
  const key = property.key as Node & { name?: string }
  // ubq: not measured: a key that is not computed is a name or a literal
  return key.type === 'Identifier' ? key.name : key.type === 'Literal' ? String(key.value) : undefined
}

/** The value node of a key of an object in the code. */
const get = (object: Node | undefined, key: string): Node | undefined =>
  object?.type === 'ObjectExpression'
    ? ((object.properties as Node[]).find(p => keyOf(p) === key)?.value as Node | undefined)
    : undefined

/**
 * The Workers projects of the vitest config at the project root.
 * Undefined if there is no such config, or if it has no options of
 * the Workers plugin.
 */
export const vitestWorkers = (
  root: string,
  parse: Parse,
  children: Children,
): { file: string; projects: WorkersProject[] } | undefined => {
  const file = NAMES.find(name => existsSync(join(root, name)))
  if (!file) return undefined
  let program: Node
  try {
    program = parse(readFileSync(join(root, file), 'utf8'), join(root, file))
  } catch {
    return undefined
  }
  /** A path of the vitest config, as a path from the project root with `/`. */
  const fromRoot = (path: string): string => relative(root, resolve(root, path)).split(sep).join('/')
  const projects: WorkersProject[] = []
  const walk = (node: Node, objects: Node[]): void => {
    if (node.type === 'ObjectExpression') {
      const wrangler = get(node, 'wrangler')
      const miniflare = get(node, 'miniflare')
      // The options of the plugin: `cloudflareTest({ wrangler, miniflare })`,
      // or `poolOptions: { workers: { wrangler, miniflare } }`.
      if (wrangler?.type === 'ObjectExpression' || miniflare?.type === 'ObjectExpression') {
        // The test options of the same project: the nearest object
        // around the plugin options that has `test`, or that is `test`.
        let test: Node | undefined
        for (const outer of [...objects].reverse()) {
          test = get(outer, 'test') ?? (get(outer, 'poolOptions') ? outer : undefined)
          if (test) break
        }
        const notes: string[] = []
        const text = (value: Node | undefined, what: string): string[] => {
          if (!value) return []
          try {
            const found = plain(value)
            return (Array.isArray(found) ? found : [found]).filter((one): one is string => typeof one === 'string')
          } catch {
            notes.push(`${what} in ${file} is not plain text. Give it by hand.`)
            return []
          }
        }
        const config = text(get(wrangler, 'configPath'), 'wrangler.configPath')[0]
        const include = text(get(test, 'include'), 'test.include').map(fromRoot)
        const vars: Record<string, unknown> = {}
        const bindings = get(miniflare, 'bindings')
        for (const property of bindings?.type === 'ObjectExpression' ? (bindings.properties as Node[]) : []) {
          const key = keyOf(property)
          try {
            if (key === undefined) throw new NotPlain()
            vars[key] = plain(property.value as Node)
          } catch {
            // The plugin got the migrations of D1 as a binding. ubq has `migrate`.
            if (!/readD1Migrations|MIGRATIONS/.test(key ?? ''))
              notes.push(
                `the binding ${key ?? '(a computed key)'} of miniflare.bindings in ${file} is not a plain value. Add it to "vars" by hand.`,
              )
          }
        }
        // The other options of miniflare: ubq uses the wrangler config.
        for (const property of miniflare?.type === 'ObjectExpression' ? (miniflare.properties as Node[]) : []) {
          const key = keyOf(property)
          if (key === 'bindings') continue
          notes.push(
            `${key === undefined ? 'a computed key of miniflare' : `miniflare.${key}`} in ${file} is not in the ubq configuration. ubq uses the wrangler config.` +
              (key === 'serviceBindings'
                ? ' A service binding to a Worker that is not this one answers fetch with 503. To test code that uses the service, give the handler an env object with your own value for that binding.'
                : ''),
          )
        }
        if (!config)
          notes.push(
            `no wrangler.configPath in ${file} for this project. Give the path of the wrangler config in "config".`,
          )
        if (!include.length) notes.push(`no test.include in ${file} for this project. Check the globs in "include".`)
        const folder = config ? posix.dirname(fromRoot(config)) : '.'
        projects.push({
          entry: {
            config: config ? fromRoot(config) : 'wrangler.jsonc',
            include: include.length ? include : [folder === '.' ? '**/*.test.ts' : `${folder}/**/*.test.ts`],
            ...(Object.keys(vars).length && { vars }),
          },
          setupFiles: text(get(test, 'setupFiles'), 'test.setupFiles').map(fromRoot),
          notes,
        })
      }
      objects = [...objects, node]
    }
    for (const child of children(node)) walk(child, objects)
  }
  walk(program, [])
  return projects.length ? { file, projects } : undefined
}

const CONFIGS = [...NAMES, ...NAMES.map(name => name.replace('vitest', 'vite'))]

/**
 * The folder of the vitest and vite configs of the project at root:
 * the root, or else the root of the workspaces above it, if that
 * folder has a config. The search ends at the first folder above
 * the root that has a `package.json`.
 */
export const configFolder = (root: string): string => {
  const has = (dir: string): boolean => CONFIGS.some(name => existsSync(join(dir, name)))
  if (has(root)) return root
  for (let dir = dirname(root); dir !== dirname(dir); dir = dirname(dir)) {
    if (!existsSync(join(dir, 'package.json'))) continue
    let workspaces: unknown
    try {
      workspaces = (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { workspaces?: unknown }).workspaces
    } catch {
      return root
    }
    return (workspaces || existsSync(join(dir, 'pnpm-workspace.yaml'))) && has(dir) ? dir : root
  }
  return root
}

/** A test tool that gives its functions as globals. */
export type GlobalsTool = 'jest' | 'vitest' | 'mocha'
export const GLOBALS_TOOLS: GlobalsTool[] = ['jest', 'vitest', 'mocha']

/**
 * The test tool of the test files in `folder` that import no test
 * tool: the project shows it. The search goes from the folder up.
 * In each folder, a config file of a tool gives the answer, or else
 * a dependency of the `package.json`. The search ends at the
 * project root, or at the root of the workspaces above it.
 * The result has more than one name if a folder shows more than
 * one tool, and is empty if no folder shows one.
 */
export const globalsTool = (folder: string, root: string): GlobalsTool[] => {
  let above = relative(root, folder).startsWith('..')
  for (let dir = folder; ; dir = dirname(dir)) {
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch {
      // ubq: not measured: the folder of a file that the command read
    }
    let pkg: Record<string, unknown> = {}
    try {
      pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>
    } catch {
      // The folder has no package.json that is JSON.
    }
    // Above the project root, only the root of its workspaces
    // counts, and the search ends there.
    const last = above && names.includes('package.json')
    if (last && !pkg.workspaces && !names.includes('pnpm-workspace.yaml')) return []
    const text = (name: string): string => readFileSync(join(dir, name), 'utf8')
    const config = new Set<GlobalsTool>()
    for (const name of names)
      if (/^vitest\.(config|workspace)\./.test(name)) config.add('vitest')
      else if (name.startsWith('vite.config.') && /\btest\s*:/.test(text(name))) config.add('vitest')
      else if (name.startsWith('jest.config.')) config.add('jest')
      else if (/^\.mocharc(\.|$)/.test(name)) config.add('mocha')
    if (pkg.jest) config.add('jest')
    if (pkg.mocha) config.add('mocha')
    if (config.size) return [...config].sort()
    const deps = { ...(pkg.dependencies as object), ...(pkg.devDependencies as object) }
    const found = GLOBALS_TOOLS.filter(tool => tool in deps || (tool === 'jest' && 'react-scripts' in deps))
    if (found.length) return found
    if (last || dir === dirname(dir)) return []
    if (dir === root) above = true
  }
}

/** True for a count of retries. */
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0

/** The value for the `parallel` key of a count of workers. Undefined if it is not plain. */
const plainParallel = (node: Node): Parallel | undefined =>
  node.type === 'Literal' && typeof node.value !== 'boolean' && isParallel(node.value) ? node.value : undefined

/** The note for a count of workers that is not plain, or that is for one project only. */
const parallelNote = (file: string): string =>
  `${file} has a count of workers that is not a plain value, or that is for one project. ubq has one count for all test files: "parallel" in "ubq" in package.json, such as "parallel": 4 or "parallel": "50%". For one run, such as in CI, set it in the environment: UBQ_PARALLEL=4`

/**
 * The config that the scripts of the `package.json` at root give to
 * vitest: `vitest run --config vitest.config.unit.ts`. Empty if
 * the scripts name no config, or more than one.
 */
const scriptConfigs = (root: string): string[] => {
  let scripts: unknown
  try {
    scripts = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts?: unknown }).scripts
  } catch {
    return []
  }
  const named = new Set<string>()
  for (const script of Object.values(scripts ?? {}))
    if (typeof script === 'string' && /\bvitest\b/.test(script))
      for (const [, file] of script.matchAll(/\s(?:--config|-c)[=\s]\s*["']?([^\s"']+)/g))
        named.add(resolve(root, file!))
  return named.size === 1 ? [...named] : []
}

/** Keys of `test` in a vitest config that ubq has an other form for, with what to do. */
const OTHER_KEYS: Record<string, string> = {
  globalSetup:
    'ubq has no global setup file. For a command before, while, and after the tests, use the "pretest", "service", and "posttest" keys: ubq guide service',
  reporters:
    'ubq has one form of output. For a JUnit XML file, add to "ubq" in package.json: "junit": "results.xml". See: ubq guide ci',
  fakeTimers:
    'The clock of fakeClock() replaces each timer function and Date. If the config has a toFake list, a test that needs a real timer function must keep it before it makes the clock: const { setTimeout } = globalThis.',
  typecheck:
    'ubq checks the types of each test file in each run, and of the files of type tests (*.test-d.ts). The "typecheck" key of ubq is true, false, or "warn".',
}

/** Keys of a Playwright config that ubq has an other form for, with what to do. */
const PLAYWRIGHT_KEYS: Record<string, string> = {
  globalSetup: OTHER_KEYS.globalSetup!,
  globalTeardown: OTHER_KEYS.globalSetup!,
  reporter: OTHER_KEYS.reporters!,
}

/** The note for a count of retries that is not a plain number. */
const retryNote = (file: string): string =>
  `${file} has a count of retries that is not a plain number. A test that fails runs again with "retries" in "ubq" in package.json, such as "retries": 2. It can be in an entry of "runs", for a run in CI only.`

/**
 * The `define` values of the vitest and vite configs of the project
 * (in the folder of configFolder), as JSON values for the `define` key of the ubq
 * configuration. Undefined if no config has `define`, and no
 * config spreads a config from a different file.
 */
export const viteDefine = (
  root: string,
  parse: Parse,
  children: Children,
  /** The setup files that have a note of their own: those of a Workers project. */
  noted: string[] = [],
):
  | {
      define: Record<string, unknown>
      env: Record<string, string>
      notes: string[]
      /** `test.environment`, if it is a DOM. */
      environment?: 'jsdom' | 'happy-dom'
      /** `test.retry`, for the `retries` key. */
      retries?: number
      /** `test.maxWorkers` or `test.fileParallelism`, for the `parallel` key. */
      parallel?: Parallel
      /** The entries of the `runs` key, from `test.projects`. */
      runs?: Run[]
    }
  | undefined => {
  const define: Record<string, unknown> = {}
  const env: Record<string, string> = {}
  const runs: Run[] = []
  const notes: string[] = []
  let environment: 'jsdom' | 'happy-dom' | undefined
  let retries: number | undefined
  let parallel: Parallel | undefined
  let found = false
  const dir = configFolder(root)
  for (const at of new Set([...CONFIGS.map(name => join(dir, name)), ...scriptConfigs(root)])) {
    if (!existsSync(at)) continue
    /** The config, as a path from the project root. */
    const file = relative(root, at).split(sep).join('/')
    let program: Node
    try {
      program = parse(readFileSync(at, 'utf8'), at)
    } catch {
      continue
    }
    let spread = false
    let plugins = false
    let limit: unknown
    /** The names of `test.env` with a value that is not plain text, and of the aliases for imports. */
    const hard: string[] = []
    const alias: string[] = []
    /** The setup files, as paths from the project root. */
    const setup: string[] = []
    /** The keys of `test` that have a note in OTHER_KEYS. */
    const others = new Set<string>()
    const names = (object: Node | undefined): string[] =>
      object?.type === 'ObjectExpression'
        ? (object.properties as Node[]).map(p => keyOf(p) ?? 'a computed key')
        : object
          ? ['not a plain object']
          : []
    /** The projects of `test.projects`, each as an entry of the `runs` key. */
    const projects = (list: Node): void => {
      for (const one of list.elements as (Node | null)[]) {
        // ubq does the work of the Workers plugin: the `workers` key.
        const workers = (n: Node): boolean =>
          (n.type === 'ObjectExpression' && !!(get(n, 'wrangler') ?? get(n, 'miniflare'))) || children(n).some(workers)
        if (one && workers(one)) continue
        const test = one?.type === 'ObjectExpression' ? get(one, 'test') : undefined
        try {
          if (!one || one.type !== 'ObjectExpression' || (test && test.type !== 'ObjectExpression'))
            throw new NotPlain()
          const value = (key: string): unknown => {
            const node = get(test, key)
            return node && plain(node)
          }
          const named = value('name')
          const name = typeof named === 'object' && named ? (named as { label?: unknown }).label : named
          if (typeof name !== 'string' || !/^[\w.-]+$/.test(name)) throw new NotPlain()
          const base = value('root') ?? (get(one, 'root') && plain(get(one, 'root')!))
          const paths = (key: string): string[] | undefined => {
            const list = value(key)
            if (list === undefined) return undefined
            if (!Array.isArray(list) || !list.every(item => typeof item === 'string')) throw new NotPlain()
            return list.map(path =>
              relative(root, resolve(dir, typeof base === 'string' ? base : '.', path))
                .split(sep)
                .join('/'),
            )
          }
          const include = paths('include')
          const exclude = paths('exclude')
          const given = value('env')
          if (given !== undefined && (typeof given !== 'object' || !given || Array.isArray(given))) throw new NotPlain()
          const timeout = value('testTimeout')
          if (timeout !== undefined && typeof timeout !== 'number') throw new NotPlain()
          const again = value('retry')
          if (again !== undefined && !isCount(again)) throw new NotPlain()
          runs.push({
            name,
            ...(include && { include }),
            ...(exclude && { exclude }),
            ...(given !== undefined && {
              env: Object.fromEntries(Object.entries(given).map(([key, v]) => [key, String(v)])),
            }),
            ...(timeout !== undefined && { timeout }),
            ...(again !== undefined && { retries: again }),
          })
        } catch {
          notes.push(
            `a project of test.projects in ${file} is not a plain object with a name, or it has a value that is not plain. Add it to "runs" in "ubq" in package.json by hand: { "name": ..., "include": [...], "exclude": [...], "env": {...}, "timeout": ..., "retries": ... }.`,
          )
        }
      }
    }
    /** The lists of `test.projects`. */
    /** Adds the values of a `define` object of the config `file`. */
    const readDefine = (values: Node, file: string): void => {
      found = true
      for (const property of values.properties as Node[]) {
        const key = keyOf(property)
        if (key === undefined || !/^[A-Za-z_$][\w$]*$/.test(key)) {
          notes.push(
            `${key ?? 'a computed key'} of define in ${file} is not a global name. ubq sets only global names. Set it in the test by hand.`,
          )
          continue
        }
        const value = property.value as Node
        try {
          // Vite reads a string as code: 'true', '"text"'.
          // `JSON.stringify(value)` gives the same code.
          const callee = value.callee as Node | undefined
          const stringify =
            value.type === 'CallExpression' &&
            callee?.type === 'MemberExpression' &&
            (callee.object as Node & { name?: string }).name === 'JSON' &&
            (callee.property as Node & { name?: string }).name === 'stringify'
          const plainValue = stringify ? plain((value.arguments as Node[])[0]!) : plain(value)
          define[key] = typeof plainValue === 'string' && !stringify ? JSON.parse(plainValue) : plainValue
        } catch {
          notes.push(`the value of ${key} in the define of ${file} is not a plain value. Add it to "define" by hand.`)
        }
      }
    }
    const lists = new Set<Node>()
    const walk = (node: Node, project = false): void => {
      project ||= lists.has(node)
      if (node.type === 'SpreadElement' && (node.argument as Node).type === 'Identifier') spread = true
      const list = node.type === 'ObjectExpression' ? get(node, 'plugins') : undefined
      // ubq does the work of the Workers plugin.
      const known = (e: Node | null): boolean =>
        e?.type === 'CallExpression' && (e.callee as Node & { name?: string }).name === 'cloudflareTest'
      if (list && !(list.type === 'ArrayExpression' && (list.elements as (Node | null)[]).every(known))) plugins = true
      // The env and the time limit of a project are in its entry of `runs`.
      const given = project ? undefined : get(get(node, 'test'), 'env')
      if (given?.type === 'ObjectExpression')
        for (const property of given.properties as Node[]) {
          const key = keyOf(property)
          const value = property.value as Node | undefined
          if (key !== undefined && value?.type === 'Literal' && value.value !== null && typeof value.value !== 'object')
            env[key] = String(value.value)
          else hard.push(key ?? 'a computed key')
        }
      else if (given) hard.push('not a plain object')
      alias.push(...names(get(get(node, 'test'), 'alias')), ...names(get(get(node, 'resolve'), 'alias')))
      for (const key of Object.keys(OTHER_KEYS)) if (get(get(node, 'test'), key)) others.add(key)
      const files = get(get(node, 'test'), 'setupFiles')
      if (files)
        try {
          for (const one of [plain(files)].flat()) {
            const path = relative(root, resolve(dir, String(one)))
              .split(sep)
              .join('/')
            if (!noted.includes(path)) setup.push(path)
          }
        } catch {
          setup.push('not plain text')
        }
      const kind = get(get(node, 'test'), 'environment')
      if (kind?.type === 'Literal' && (kind.value === 'jsdom' || kind.value === 'happy-dom')) environment = kind.value
      const timeout = !project && node.type === 'ObjectExpression' ? get(node, 'testTimeout') : undefined
      if (timeout?.type === 'Literal' && typeof timeout.value === 'number') limit = timeout.value
      const again = project ? undefined : get(get(node, 'test'), 'retry')
      if (again)
        try {
          const count = plain(again)
          if (!isCount(count)) throw new NotPlain()
          if (count) retries = count
        } catch {
          notes.push(retryNote(file))
        }
      const serial = get(get(node, 'test'), 'fileParallelism')
      const workers = get(get(node, 'test'), 'maxWorkers')
      if (serial?.value === false && !project) parallel = false
      else if (workers) {
        const count = project ? undefined : plainParallel(workers)
        if (count === undefined) notes.push(parallelNote(file))
        else parallel ??= count
      } else if (serial && serial.value !== true) notes.push(parallelNote(file))
      const values = node.type === 'ObjectExpression' ? get(node, 'define') : undefined
      if (values?.type === 'ObjectExpression') readDefine(values, file)
      const many = get(get(node, 'test'), 'projects')
      if (many?.type === 'ArrayExpression') {
        lists.add(many)
        projects(many)
      }
      for (const child of children(node)) walk(child, project)
    }
    walk(program)
    if (plugins)
      notes.push(
        `${file} has plugins. ubq has no plugins: it runs the source files as they are. If a plugin changes the code that the tests run, tell the user.`,
      )
    // A config that this one imports can have the plugins: the
    // shared config of a monorepo.
    const seen = new Set([at])
    const shared = (from: string, program: Node): string | undefined => {
      for (const node of program.body as Node[]) {
        const name = node.type === 'ImportDeclaration' ? String((node.source as { value?: unknown }).value) : ''
        if (!name.startsWith('.')) continue
        const base = resolve(dirname(from), name)
        const path = ['', '.ts', '.mts', '.js', '.mjs', '.cts', '.cjs'].map(end => base + end).find(isFile)
        if (!path || seen.has(path)) continue
        seen.add(path)
        let next: Node
        try {
          next = parse(readFileSync(path, 'utf8'), path)
        } catch {
          continue
        }
        const has = (n: Node): boolean => {
          const list = n.type === 'ObjectExpression' ? get(n, 'plugins') : undefined
          return (
            (!!list && !(list.type === 'ArrayExpression' && !(list.elements as unknown[]).length)) ||
            children(n).some(has)
          )
        }
        const found = has(next) ? path : shared(path, next)
        if (found) return found
      }
      return undefined
    }
    const other = plugins ? undefined : shared(at, program)
    if (other)
      notes.push(
        `${file} imports ${relative(root, other).split(sep).join('/')}, which has plugins. ubq has no plugins: it runs the source files as they are. If a plugin changes the code that the tests run (it removes a block, or adds an import), tell the user: that source needs a form with no plugin, such as a condition that the code tests while it runs.`,
      )
    if (limit !== undefined)
      notes.push(
        `${file} has testTimeout: ${limit}. The time limit of a test in ubq is 5000 ms. To keep the limit of the old config, add to "ubq" in package.json: "timeout": ${limit}`,
      )
    if (hard.length)
      notes.push(
        `${file} has values in test.env that are not plain text (${hard.join(', ')}). Add them to "env" in "ubq" in package.json by hand.`,
      )
    if (alias.length)
      notes.push(
        `${file} has an alias for imports (${alias.join(', ')}). Add each one to "alias" in "ubq" in package.json, such as "alias": { "$lib/*": "./src/lib/*" }: a target that starts with "./" is a path from the project root. Or use a name that the runtime finds: a relative path, the "imports" key of package.json, or a package of the workspace.`,
      )
    for (const key of others) notes.push(`${file} has ${key}. ${OTHER_KEYS[key]}`)
    if (setup.length)
      notes.push(
        `${file} has setup files (${setup.join(', ')}). ubq has no setup files. Import each file in each test file that needs it: a hook at the top level of the file is then a hook of that test file.`,
      )
    // The config spreads a config of a different file, such as the
    // shared config of a monorepo: its define values apply.
    if (spread && !found) {
      const visited = new Set([at])
      const follow = (from: string, program: Node): void => {
        for (const node of program.body as Node[]) {
          const name = node.type === 'ImportDeclaration' ? String((node.source as { value?: unknown }).value) : ''
          if (!name.startsWith('.')) continue
          const base = resolve(dirname(from), name)
          const path = ['', '.ts', '.mts', '.js', '.mjs', '.cts', '.cjs'].map(end => base + end).find(isFile)
          if (!path || visited.has(path)) continue
          visited.add(path)
          let next: Node
          try {
            next = parse(readFileSync(path, 'utf8'), path)
          } catch {
            continue
          }
          const read = (n: Node): void => {
            const values = n.type === 'ObjectExpression' ? get(n, 'define') : undefined
            if (values?.type === 'ObjectExpression') readDefine(values, relative(root, path).split(sep).join('/'))
            for (const child of children(n)) read(child)
          }
          read(next)
          follow(path, next)
        }
      }
      follow(at, program)
    }
    if (spread && !found)
      notes.push(
        `${file} spreads a config from a different file. If that config has define, add its values to "ubq.define" in package.json, such as { "__DEBUG_BUILD__": true }.`,
      )
  }
  return found ||
    notes.length ||
    Object.keys(env).length ||
    environment ||
    retries ||
    parallel !== undefined ||
    runs.length
    ? {
        define,
        env,
        notes,
        ...(retries && { retries }),
        ...(parallel !== undefined && { parallel }),
        ...(environment && { environment }),
        ...(runs.length && { runs }),
      }
    : undefined
}

/**
 * The DOM of a jest config: `testEnvironment` in the `jest` key of
 * `package.json`, or in a `jest.config` file of the project root.
 * The file is read as text: `'jsdom'`, `'jest-environment-jsdom'`,
 * and a package with one of the two names in its name.
 */
export const jestEnvironment = (root: string): 'jsdom' | 'happy-dom' | undefined => {
  const texts: string[] = []
  for (const name of ['package.json', ...['js', 'cjs', 'mjs', 'ts', 'json'].map(end => `jest.config.${end}`)])
    try {
      texts.push(readFileSync(join(root, name), 'utf8'))
    } catch {
      // The project does not have this file.
    }
  for (const text of texts) {
    const value = /['"]?testEnvironment['"]?\s*:\s*(['"])([^'"\n]+)\1/.exec(text)?.[2]
    const kind = value && /happy-dom|jsdom/.exec(value)?.[0]
    if (kind) return kind as 'jsdom' | 'happy-dom'
  }
  return undefined
}

/**
 * What a project with tests of Playwright Test must set by hand:
 * notes from the `playwright.config` file at the project root.
 * ubq does not read that file.
 */
export const playwrightNotes = (root: string, parse: Parse, children: Children): string[] => {
  const notes: string[] = []
  for (const file of NAMES.map(name => name.replace('vitest', 'playwright'))) {
    if (!existsSync(join(root, file))) continue
    const source = readFileSync(join(root, file), 'utf8')
    let program: Node
    try {
      program = parse(source, join(root, file))
    } catch {
      continue
    }
    const browser: { url?: string; command?: string | string[]; timeout?: number; trace?: true } = {}
    const text = (node: Node | undefined): string | undefined => {
      try {
        const value = node && plain(node)
        return typeof value === 'string' ? value : undefined
      } catch {
        return undefined
      }
    }
    /** The address of the server, if the config has no base URL. */
    let server: string | undefined
    /** The count of workers. */
    let workers: Node | undefined
    /** The count of retries, or the note for one that is not a plain number. */
    let retries: number | string | undefined
    const keys = new Set<string>()
    const walk = (node: Node): void => {
      for (const key of Object.keys(PLAYWRIGHT_KEYS)) if (get(node, key)) keys.add(key)
      // A failed test keeps a trace with each value but 'off'.
      const trace = text(get(node, 'trace'))
      if (trace && trace !== 'off') browser.trace = true
      browser.url ??= text(get(node, 'baseURL'))
      // One server, or a list of servers.
      const servers = get(node, 'webServer')
      const list = servers?.type === 'ArrayExpression' ? (servers.elements as Node[]) : [servers]
      server ??= list.map(one => text(get(one, 'url'))).find(Boolean)
      const commands = list.map(one => text(get(one, 'command'))).filter(one => one !== undefined)
      if (commands.length) browser.command ??= commands.length === 1 ? commands[0] : commands
      const limit = list.map(one => get(one, 'timeout')).find(one => typeof one?.value === 'number')
      if (limit) browser.timeout ??= limit.value as number
      workers ??= get(node, 'workers')
      const again = get(node, 'retries')
      if (again) retries = again.type === 'Literal' && isCount(again.value) ? again.value : retryNote(file)
      for (const child of children(node)) walk(child)
    }
    walk(program)
    browser.url ??= server
    notes.push(
      browser.url
        ? `ubq does not read ${file}. For the address of the pages and the server of the tests, add to "ubq" in package.json: "browser": ${JSON.stringify(browser)}`
        : `ubq does not read ${file}. If the tests load pages from a server, add its address to "ubq" in package.json: "browser": { "url": "http://localhost:3000", "command": "npm run dev" }`,
    )
    if (browser.trace && !browser.url)
      notes.push(
        `${file} has trace. To keep a trace of each failed test, add to "ubq" in package.json: "browser": { "trace": true }`,
      )
    for (const key of keys) notes.push(`${file} has ${key}. ${PLAYWRIGHT_KEYS[key]}`)
    if (retries)
      notes.push(
        typeof retries === 'string'
          ? retries
          : `${file} has retries: ${retries}. To run a test that fails again, add to "ubq" in package.json: "retries": ${retries}`,
      )
    const count = workers && plainParallel(workers)
    if (count === 1)
      notes.push(
        `${file} has workers: 1. If the test files share a server and cannot run at the same time, add to "ubq" in package.json: "parallel": false`,
      )
    else if (count !== undefined)
      notes.push(
        `${file} has workers: ${JSON.stringify(count)}. To run that many test files at once, add to "ubq" in package.json: "parallel": ${JSON.stringify(count)}`,
      )
    else if (workers) notes.push(parallelNote(file))
    const others = [/firefox/i.test(source) && 'firefox', /webkit|safari/i.test(source) && 'webkit'].filter(
      name => name !== false,
    )
    if (others.length)
      notes.push(
        `${file} names a browser that is not Chromium. To run the tests in each browser, add to "ubq" in package.json: "runs": ${JSON.stringify([{ name: 'chromium' }, ...others.map(name => ({ name, browser: { type: name } }))])}. Then run: npx ubq browser install`,
      )
  }
  return notes
}

/**
 * The D1 bindings that a vitest setup file applies migrations to
 * (`applyD1Migrations(env.DB, ...)`), and true if the file does no
 * other work.
 */
export const setupMigrations = (source: string): { bindings: string[]; only: boolean } => {
  const call = /(?:await\s+)?applyD1Migrations\(\s*[\w.]*?\.(\w+)\s*,[^)]*\)\s*;?/g
  const bindings = [...source.matchAll(call)].map(m => m[1]!)
  const rest = source
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '')
    .replace(/^\s*import\b[^;\n]*(?:\n[^;\n]*)*?from\s*['"][^'"]+['"]\s*;?/gm, '')
    .replace(/^\s*import\s*['"][^'"]+['"]\s*;?/gm, '')
    .replace(call, '')
  return { bindings: [...new Set(bindings)], only: bindings.length > 0 && !rest.trim() }
}
