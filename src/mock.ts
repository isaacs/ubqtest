// `mockImport`: a module with some of its dependencies replaced,
// in a new instance of what the mocks reach.
import { readFileSync } from 'node:fs'
import * as nodeModule from 'node:module'
import { dirname, isAbsolute, join, normalize, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { aliasOf } from './config.ts'
import { AssertionFailure } from './assert.ts'
import { SOURCE } from './counters.ts'
import { cleanup, watch } from './fixtures.ts'
import { current, hints } from './state.ts'
import { projectRoot, rel } from './project.ts'
import { callSite } from './stack.ts'
import { notInWorkerd } from './workerd.ts'
import { builtin, isFile, names } from './load-hook.ts'

// The part of the Bun API that this file uses.
declare const Bun: {
  resolveSync(specifier: string, from: string): string
  plugin(options: {
    name: string
    setup(build: {
      onResolve(
        options: { filter: RegExp },
        callback: (args: { path: string; importer: string }) => { path: string; namespace?: string } | undefined,
      ): void
      onLoad(
        options: { filter: RegExp; namespace?: string },
        callback: (args: { path: string }) => { contents: string; loader: string },
      ): void
    }): void
  }): void
}
const bun = !!process.versions.bun
const deno = !!process.versions.deno

/** A function that imports a module: `() => import('../src/a.ts')`. */
type Loader<M> = () => Promise<M>

// eslint-disable-next-line @typescript-eslint/no-explicit-any
/** A function with any arguments and any result. */
type AnyFn = (...args: any[]) => any

/**
 * A value of a mock: a function with the type of the real one, or
 * for a function with overloads, a function that fits the last
 * overload. An object can leave out keys, also in its objects. The
 * type of the real object is a member too: for a value of that
 * type, the checker then does not go into its keys, which have no
 * end in a type such as `Window`.
 */
type MockValue<T> = T extends AnyFn
  ? T | ((...args: Parameters<T>) => ReturnType<T>)
  : T extends object
    ? T | { [K in keyof T]?: MockValue<T[K]> }
    : T

/**
 * The exports that replace a module. Each one must have the type of
 * the real export. An object can leave out keys, also in its
 * objects: the code under test gets `undefined` for a key that is
 * not there. For a function with overloads, a function that fits
 * the last overload is correct too.
 */
export type MockOf<T> = { [K in keyof T]?: MockValue<T[K]> }

/** Set while a mock loader runs: the resolve hook writes the URL of the dependency. */
let capture: { url?: string } | undefined
/**
 * The file that `require` gets for a package, then the file that
 * `import` gets, if a mock loader named the package and the two
 * files are different. A mock of the package is for the two files.
 */
const twins = new Map<string, string>()
/** The file of a package, then the name of the package as a mock loader has it. */
const written = new Map<string, string>()
/** Mock number, then a mocked dependency, then the first project file with text that imports it. */
const readers = new Map<string, Map<string, string>>()
/** Set while the first module under test loads: the number of the mock, and each module under test. */
let pending: { id: string; subjects: string[] } | undefined
/** Mock number, then URL of the dependency, then the exports that replace it. */
const table = new Map<string, Map<string, Record<string, unknown>>>()
/** Mock number, then the mocked dependencies that an import of the instance got. */
const used = new Map<string, Set<string>>()
const KEY = Symbol.for('ubq.mocks')
let count = 0
let registered = false

const STUB = 'ubqstub:'
const MOCK = 'ubqmock:'
/**
 * The start of the key of a mock of a name that the runtime cannot
 * resolve or cannot load, such as `$app/stores`. The rest of the key
 * is the name, as the import has it. No real module exists, so the
 * mock is the full module.
 */
const NONE = 'ubqnone:'
/** A name that is a path. A path with no file is a mistake, and not a module to replace. */
const PATH = /^(?:\.\.?)?[\\/]|^file:|^[A-Za-z]:[\\/]/
/** The key of the mock of a name with no real module, if the mock list of `id` has one. */
const noneOf = (id: string, specifier: string): string | undefined =>
  table.get(id)?.has(NONE + specifier) ? NONE + specifier : undefined

/** Project code that a mock reaches gets a new instance. Packages and builtins do not. */
/** The folder of this library. With a link to the package, it is not in `node_modules`. */
const LIBRARY = new URL('.', import.meta.url).href
const ownCode = (url: string): boolean =>
  url.startsWith('file:') && !/[\\/]node_modules[\\/]/.test(url) && !url.startsWith(LIBRARY)

/** One import of a file: the name of the module, and the exports that the file uses. `'*'` is each export. */
interface Import {
  specifier: string
  names: Set<string> | '*'
  /**
   * From the scan: true for a statement that starts a line. Each
   * other text can be in a comment, a string, or a type.
   */
  first?: boolean
  /** From the parser: the start and the end of the name of the module in the source, with its quotes. */
  at?: [start: number, end: number]
  /** From the parser: true for an import statement, which loads the module when the file loads. */
  declared?: true
}

// `import a, { b as c } from 'x'`, `export { a } from 'x'`, `export * from 'x'`.
// Minified code has no space before `{` or `*`: `import{a}from'x'`.
const STATIC = /\b(?:import|export)(?:\s+|(?=[{*]))(type\s+)?([\w$\s{},*]+?)\s*from\s*(['"])([^'"\n]+)\3/g
// `import 'x'`
const EFFECT = /\bimport\s*(['"])([^'"\n]+)\1/g
// `import('x')`, `require('x')`
const DYNAMIC = /\b(?:import|require)\s*\(\s*(['"])([^'"\n]+)\1\s*[,)]/g

/**
 * The imports of a source text, found by their text. An import of
 * only types is not in the list: it loads no module. Text in a
 * comment, a string, or a type that looks like an import is in the
 * list. A plan reads a file with `parseImports`, which gives the
 * imports with no such text, before it makes a new instance for an
 * import that does not start a line.
 */
export const scanImports = (source: string): Import[] => {
  const found: Import[] = []
  const first = (index: number): boolean => index === 0 || source[index - 1] === '\n'
  for (const { 1: type, 2: clause, 4: specifier, index } of source.matchAll(STATIC)) {
    if (type) continue
    const names = new Set<string>()
    const [head, list] = clause!.split('{')
    if (head!.includes('*')) {
      found.push({ specifier: specifier!, names: '*', first: first(index) })
      continue
    }
    // `import a from`: not the `export` of `export { a } from`.
    if (/[\w$]/.test(head!)) names.add('default')
    for (const part of (list ?? '').replace('}', '').split(',')) {
      const [name, ...more] = part.trim().split(/\s+/)
      // `type A` is no export of the module. `type as b` is the export `type`.
      if (name && (name !== 'type' || !more.length || more[0] === 'as')) names.add(name)
    }
    found.push({ specifier: specifier!, names, first: first(index) })
  }
  for (const { 2: specifier, index } of source.matchAll(EFFECT))
    found.push({ specifier: specifier!, names: new Set(), first: first(index) })
  for (const [, , specifier] of source.matchAll(DYNAMIC)) found.push({ specifier: specifier!, names: '*' })
  return found
}

// The source is `.ts`, and the bundle is `.js`.
const INSTRUMENT = import.meta.url.endsWith('.ts') ? './instrument.ts' : './instrument.js'
type Parser = typeof import('./instrument.ts')
let parser: Parser | undefined
/** Loads the parser. With no parser, the imports are those of `scanImports`. */
export const loadParser = async (): Promise<void> => {
  // Not a literal, so that the bundle of this file does not get a copy.
  parser ??= await (import(new URL(INSTRUMENT, import.meta.url).href) as Promise<Parser>).catch(
    // ubq: not measured: the parser loads in each test
    () => undefined,
  )
}

/**
 * The imports of a source text, from its syntax tree. Slower than
 * `scanImports`, so only for the few files of an instance.
 * Undefined if the parser cannot read the source, or did not load.
 */
export const parseImports = (source: string, file: string): Import[] | undefined => {
  const found: Import[] = []
  type Named = { type: string; importKind?: string; exportKind?: string } & Record<
    'imported' | 'local',
    { name?: string; value?: string } | undefined
  >
  const add = (from: unknown, names: Import['names'], declared?: true): void => {
    const { type, value, start, end } = (from ?? {}) as { type?: string; value?: unknown; start: number; end: number }
    if (type === 'Literal' && typeof value === 'string')
      found.push({ specifier: value, names, at: [start, end], ...(declared && { declared }) })
  }
  const visit = (node: import('./instrument.ts').Node): void => {
    const kind = node.importKind ?? node.exportKind
    if (node.type === 'ImportDeclaration' || (node.type === 'ExportNamedDeclaration' && node.source)) {
      const specifiers = (node.specifiers as Named[]).filter(s => (s.importKind ?? s.exportKind) !== 'type')
      // `import type` loads no module. `import {} from` loads it.
      if (kind !== 'type')
        add(
          node.source,
          specifiers.some(s => s.type === 'ImportNamespaceSpecifier')
            ? '*'
            : new Set(
                specifiers.map(s => {
                  const name = s.type === 'ImportDefaultSpecifier' ? undefined : (s.imported ?? s.local)
                  return name ? (name.name ?? name.value)! : 'default'
                }),
              ),
          node.type === 'ImportDeclaration' || undefined,
        )
    } else if (node.type === 'ExportAllDeclaration') {
      if (kind !== 'type') add(node.source, '*')
    } else if (node.type === 'ImportExpression') add(node.source, '*')
    else if (node.type === 'TSImportEqualsDeclaration')
      add((node.moduleReference as { expression?: unknown }).expression, '*')
    else if (node.type === 'CallExpression' && (node.callee as { name?: string }).name === 'require')
      add((node.arguments as unknown[])[0], '*')
    for (const child of parser!.children(node)) visit(child)
  }
  try {
    visit(parser!.parse(source, file))
  } catch {
    return undefined
  }
  return found
}

/** The imports of each file that a plan read, by URL (Node, Deno) or by path (Bun). */
const scanned = new Map<string, Import[]>()
const importsOf = (key: string): Import[] => {
  let found = scanned.get(key)
  if (!found) {
    try {
      found = scanImports(readFileSync(key.startsWith('file:') ? fileURLToPath(key) : key, 'utf8'))
    } catch {
      // ubq: not measured: each module of a plan is a file that the runtime found
      found = []
    }
    scanned.set(key, found)
  }
  return found
}

/** The imports of each file that a plan or an instance read with the parser, by URL or by path. */
const parsed = new Map<string, Import[]>()
/** The imports of a file from its syntax tree, or from its text if the parser cannot read it. */
const exactOf = (key: string): Import[] => {
  let found = parsed.get(key)
  if (!found) {
    const file = key.startsWith('file:') ? fileURLToPath(key) : key
    try {
      found = parseImports(readFileSync(file, 'utf8'), file)
    } catch {
      // ubq: not measured: each module of a plan is a file that the runtime found
    }
    // ubq: not measured: the parser reads each file of the tests
    found ??= importsOf(key)
    parsed.set(key, found)
  }
  return found
}

/** Mock number, then the project modules that get a new instance. */
const fresh = new Map<string, Set<string>>()
/** The mock numbers of the calls with `fresh: true`. */
const whole = new Set<string>()
/**
 * True for a file of the project of the tests: in its folder, and
 * not in `node_modules`. A link to a package of the workspace is
 * project code, but its files are in a different folder.
 */
const inProject = (key: string): boolean => {
  const path = key.startsWith('file:') ? fileURLToPath(key) : key
  return path.startsWith(projectRoot() + sep) && !/[\\/]node_modules[\\/]/.test(path)
}
/** Mock number, then the file of the `mockImport` call: a URL, or a path on Bun. */
const callers = new Map<string, string>()
/**
 * Mock number, then the packages that the file of the `mockImport`
 * call imports with an import statement, and that are new in the
 * instance. Such a package is a link to a package of the
 * workspace. The file has one instance of it, and the code under
 * test has a different one.
 */
const split = new Map<string, string[]>()

/**
 * Finds the modules that get a new instance in mock `id`: each
 * mocked project module, and each project module that imports a
 * mock, directly or through other project modules. Each other
 * module, also a module under test, is the one that the test file
 * has: its state, its classes, and its objects are the same in the
 * test and in the code under test. With `fresh: true`, each module
 * of the project that the modules under test import is also new.
 * `resolve` gives the module of an import, and `own` is true for a
 * project module.
 */
const plan = (
  id: string,
  subjects: string[],
  resolve: (specifier: string, parent: string) => string | undefined,
  own: (key: string) => boolean,
): void => {
  const mocks = table.get(id)!
  /** A module, then each module that imports it, with the name in that import, and `first` of the import. */
  const importers = new Map<string, [importer: string, specifier: string, first?: boolean][]>()
  const seen = new Set(subjects)
  const nodes = [...subjects]
  for (const key of nodes)
    for (const { specifier, first } of importsOf(key)) {
      const found = noneOf(id, specifier) ?? resolve(specifier, key)
      if (found === undefined) continue
      // The file that `require` gets for a mocked package.
      const twin = mocks.has(found) ? undefined : twins.get(found)
      const dep = twin !== undefined && mocks.has(twin) ? twin : found
      importers.set(dep, [...(importers.get(dep) ?? []), [key, specifier, first]])
      if (!seen.has(dep) && own(dep)) {
        seen.add(dep)
        nodes.push(dep)
      }
    }
  const set = new Set<string>()
  const queue = [...mocks.keys()]
  for (const key of queue)
    for (const [importer, specifier, first] of importers.get(key) ?? [])
      // The text of a comment or of a type can look like an import.
      // Such text must not make a second instance of a module.
      if (!set.has(importer) && (first || exactOf(importer).some(i => i.specifier === specifier))) {
        set.add(importer)
        queue.push(importer)
      }
  if (whole.has(id)) for (const key of seen) if (inProject(key)) set.add(key)
  const read = new Map<string, string>()
  // The real exports of a mocked module are those of a new instance.
  for (const key of mocks.keys()) {
    set.add(key)
    const reader = importers.get(key)?.[0]?.[0]
    if (reader) read.set(key, reader)
  }
  readers.set(id, read)
  fresh.set(id, set)
  const caller = callers.get(id)
  // ubq: not measured: each mockImport call of the tests has a place in a file
  if (!caller) return
  const twice = exactOf(caller).filter(({ specifier, declared }) => {
    if (!declared || PATH.test(specifier)) return false
    const found = resolve(specifier, caller)
    return found !== undefined && own(found) && set.has(found)
  })
  split.set(id, [...new Set(twice.map(i => i.specifier))])
}

/**
 * The exports of dependency `dep` that the file `parent` uses and
 * the mock does not have, as the part of the URL of the mock
 * module: `'*'` for each export, or names with `,` between them.
 * With no name, the real dependency does not load.
 */
const needOf = (id: string, dep: string, parent: string, specifier: string): string => {
  const mock = table.get(id)!.get(dep)!
  const names = new Set<string>()
  const imports = exactOf(parent).filter(i => i.specifier === specifier)
  // An import that the scan did not find, such as one with a name from a variable.
  if (!imports.length || imports.some(i => i.names === '*')) return '*'
  for (const i of imports) for (const name of i.names as Set<string>) if (!(name in mock)) names.add(name)
  const need = [...names].sort().join(',')
  // The name of a module has a length limit on Bun. A long list is
  // in a table, and the name has its number.
  if (need.length <= 100) return need
  if (!longNeeds.includes(need)) longNeeds.push(need)
  return `~${longNeeds.indexOf(need)}`
}

/** The lists of names that are too long for the name of a module. */
const longNeeds: string[] = []

const NAME = /^[A-Za-z_$][\w$]*$/

/**
 * The source of the module that replaces dependency `dep` in mock
 * `id`, for a file that needs the exports `need` from the real
 * dependency. `real` is the name of the module with those exports.
 * Each export of the mock is a `let`: `spyOn` and `stub` on the mock
 * object change it in the instance too.
 */
const mockSource = (id: string, dep: string, part: string, real: string): string => {
  const need = part.startsWith('~') ? longNeeds[Number(part.slice(1))]! : part
  const keys = Object.keys(table.get(id)!.get(dep)!)
  const named = keys.filter(k => k !== 'default' && NAME.test(k))
  const missing = need === '*' ? [] : need.split(',').filter(k => k && k !== 'default' && NAME.test(k))
  const mocks = `globalThis[Symbol.for('ubq.mocks')]`
  if (dep.startsWith(NONE)) {
    const name = dep.slice(NONE.length)
    return [
      // The import statement needs each name, so each one is an
      // export. The module throws before the code under test runs.
      ...missing.map(k => `export let ${k}`),
      ...(missing.length
        ? [
            `throw new Error(${JSON.stringify(`the code under test imports ${missing.map(k => `"${k}"`).join(', ')} from ${name}. The mock does not have ${missing.length === 1 ? 'it' : 'them'}, and no real module has ${missing.length === 1 ? 'it' : 'them'}: the runtime cannot resolve or load ${name}, so the mock is the full module.`)})`,
          ]
        : []),
      `const __ubq_m = ${mocks}.get(${JSON.stringify(id)}).get(${JSON.stringify(dep)})`,
      ...named.map(k => `export let ${k} = __ubq_m.${k}`),
      `let __ubq_d = ${keys.includes('default') ? '__ubq_m.default' : '__ubq_m'}`,
      'export { __ubq_d as default }',
      `${mocks}.watch(__ubq_m, k => {`,
      ...named.map(k => `  if (k === ${JSON.stringify(k)}) ${k} = __ubq_m.${k}`),
      keys.includes('default') ? "  if (k === 'default') __ubq_d = __ubq_m.default" : '',
      '})',
    ].join('\n')
  }
  const realDefault = !keys.includes('default') && (need === '*' || need.split(',').includes('default'))
  // The real module loads for an export that the mock does not have.
  const loads = realDefault || need === '*' || missing.length > 0
  return [
    `const __ubq_m = ${mocks}.get(${JSON.stringify(id)}).get(${JSON.stringify(dep)})`,
    ...(loads
      ? [
          `import * as __ubq_real from ${JSON.stringify(real)}`,
          `${mocks}.check(__ubq_real, __ubq_m, ${JSON.stringify(nameOfMock(dep))})`,
        ]
      : []),
    ...(need === '*' ? [`export * from ${JSON.stringify(real)}`] : []),
    ...named.map(k => `export let ${k} = __ubq_m.${k}`),
    ...(missing.length ? [`export { ${missing.join(', ')} } from ${JSON.stringify(real)}`] : []),
    // `import fs from 'node:fs'` reads the names from the default
    // export: the real ones, with those of the mock on top.
    keys.includes('default')
      ? 'let __ubq_d = __ubq_m.default'
      : `let __ubq_d = ${realDefault ? `${mocks}.merge(__ubq_real.default, __ubq_m)` : '__ubq_m'}`,
    'export { __ubq_d as default }',
    `${mocks}.watch(__ubq_m, k => {`,
    ...named.map(k => `  if (k === ${JSON.stringify(k)}) ${k} = __ubq_m.${k}`),
    keys.includes('default')
      ? "  if (k === 'default') __ubq_d = __ubq_m.default"
      : realDefault
        ? '  if (__ubq_d !== __ubq_m && __ubq_d !== __ubq_real.default) __ubq_d[k] = __ubq_m[k]'
        : '',
    '})',
  ].join('\n')
}

/**
 * The default export of a partial mock: the real one, with the
 * exports of the mock on top. If it has none of them, it is the real
 * object, and not a copy: a copy of a Set, or of an object with
 * private fields, does not work.
 */
const merge = (real: unknown, mock: object): unknown =>
  real !== null && typeof real === 'object' && Object.keys(mock).some(key => key in real)
    ? Object.assign(Object.create(Object.getPrototypeOf(real) as object | null), real, mock)
    : (real ?? mock)

/**
 * Throws if the mock of the module `name` has a key that is not an
 * export of the real module `real`: most often a name with a
 * mistake in it, which replaces nothing. A CommonJS module has its
 * exports on its default export too. The check runs only when the
 * real module loads. A module that shows no export has no check:
 * Bun shows none for a CommonJS file of an instance.
 */
const check = (real: Record<string, unknown>, mock: object, name: string): void => {
  const whole = Object(real.default) as object
  // ubq: not measured: only Bun shows no export, in a child of the test
  if (!Object.keys(real).length) return
  const wrong = Object.keys(mock).filter(
    key => key !== 'default' && key !== '__esModule' && !(key in real) && !(key in whole),
  )
  if (wrong.length)
    throw new Error(
      `the mock of ${name} has ${wrong.length === 1 ? 'the key' : 'the keys'} ${wrong.map(key => `"${key}"`).join(', ')}, which ${wrong.length === 1 ? 'is not an export' : 'are not exports'} of the module. A mock replaces exports of the real module: a key that is not one replaces nothing.`,
    )
}

/** The source of an ES module with the exports of a CommonJS module of an instance. */
const facadeSource = (id: string, url: string): string => {
  const keys = Object.keys(table.get(id)!.get(url)!)
  return [
    `const m = globalThis[Symbol.for('ubq.mocks')].get(${JSON.stringify(id)}).get(${JSON.stringify(url)})`,
    ...keys.map(k => (k === 'default' ? 'export default m.default' : `export const ${k} = m[${JSON.stringify(k)}]`)),
    ...(keys.includes('default') ? [] : ['export default m']),
  ].join('\n')
}

const REQUIRE = Symbol.for('ubq.mockRequire')
/** Set while a CommonJS module of a mocked instance loads: the number of the mock. */
let loading: string | undefined
/** Mock number, then the path of a CommonJS file, then its module in that instance. */
const instances = new Map<string, Map<string, { exports: unknown }>>()
/** Mock number, then the files of the instance that are in the middle of their load. */
const started = new Map<string, Set<string>>()

type Require = NodeJS.Require

/**
 * The `require` of a CommonJS module in mocked instance `id`. Node
 * does not give the resolve hook the URL of the instance for a
 * `require`, and it keeps one module for each file. So this
 * function gives the mock of a mocked dependency, and loads a new
 * module for each project file, one time for each instance. A
 * `require` of the file `self` gives its module in the instance,
 * also if it has a mock.
 */
const mockRequire = (id: string, real: Require, self?: string): Require => {
  const mocks = table.get(id)!
  const made = instances.get(id) ?? instances.set(id, new Map()).get(id)!
  const busy = started.get(id) ?? started.set(id, new Set()).get(id)!
  const instance = (file: string): unknown => {
    const have = made.get(file)
    if (have) return have.exports
    // A cycle: the module that is in the middle of its load.
    if (busy.has(file)) return real.cache[file]!.exports
    const shared = real.cache[file]
    delete real.cache[file]
    const before = loading
    loading = id
    busy.add(file)
    try {
      return real(file)
    } finally {
      loading = before
      busy.delete(file)
      const mine = real.cache[file]
      if (mine) made.set(file, mine)
      // The module of the code that is not in the instance.
      if (shared) real.cache[file] = shared
      else delete real.cache[file]
    }
  }
  const required = (name: string): unknown => {
    let file: string
    try {
      file = real.resolve(name)
    } catch {
      const none = mocks.get(NONE + name)
      // The error of Node for a name that is no file.
      if (!none) return real(name)
      used.get(id)?.add(NONE + name)
      return none
    }
    // A module of the runtime has a name, and not a path.
    const url = isAbsolute(file) ? pathToFileURL(file).href : file.startsWith('node:') ? file : `node:${file}`
    const key = mocks.has(url) ? url : (twins.get(url) ?? url)
    const mock = file === self ? undefined : mocks.get(key)
    const project = isAbsolute(file) && CODE.test(file) && ownCode(url)
    if (!mock) return project && fresh.get(id)!.has(url) ? instance(file) : real(name)
    used.get(id)?.add(key)
    // An empty mock: the value of the module can be a function or a Set.
    if (!Object.keys(mock).length) return project ? instance(file) : real(name)
    // An export that the mock does not have is the real one. The
    // real module loads only if the code reads such an export.
    let rest: Record<PropertyKey, unknown> | undefined
    const other = (): Record<PropertyKey, unknown> =>
      (rest ??= Object((project ? instance(file) : real(name)) as object) as Record<PropertyKey, unknown>)
    return new Proxy(mock, {
      get: (target, key, receiver) =>
        key in target
          ? Reflect.get(target, key, receiver)
          : // `import x from` reads `default` only from a module with this mark.
            key === '__esModule' && 'default' in target
            ? true
            : other()[key],
    })
  }
  return Object.assign(required, real) as Require
}

// `from '...'`, `import '...'`, `import('...')`
const IMPORT = /(\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"\n]+)\2/g
const CODE = /\.[cm]?([jt]sx?)$/

/** On Bun, a module is a path. A project module is a code file that is not in a package. */
const ownPath = (path: string): boolean => CODE.test(path) && !/[\\/]node_modules[\\/]/.test(path)
/**
 * The module that Bun finds for a name. A path has one form: on
 * Windows, a name with `/` and a name with `\\` give the same key.
 */
const bunPath = (name: string, from: string): string => {
  const found = Bun.resolveSync(name, from)
  return isAbsolute(found) ? normalize(found) : found
}
const resolveBun = (specifier: string, parent: string): string | undefined => {
  try {
    return bunPath(aliasOf(specifier) ?? specifier, dirname(parent))
    // ubq: not measured: Bun resolves each import of the tests
  } catch {
    return undefined
  }
}
/** The mock number, the needed exports, and the dependency, from the name of a mock module. */
const mockParts = (name: string): [id: string, need: string, dep: string] => {
  const [id, need] = name.split(':', 2) as [string, string]
  return [id, need, name.slice(id.length + need.length + 2)]
}

// Bun gives the importer of a module with no query, so the resolve
// hook cannot know that the importer is a mocked instance. The load
// hook knows it. It writes the mock number into each import of the
// instance. On Bun, a mock is keyed by a path, not by a URL.
const registerBun = (): void => {
  const source = (globalThis as Record<symbol, unknown>)[Symbol.for(SOURCE)] as ((path: string) => string) | undefined
  Bun.plugin({
    name: 'ubqtest mocks',
    setup(build) {
      // Bun calls this hook for a relative or absolute path only.
      build.onResolve({ filter: /.*/ }, ({ path, importer }) => {
        const c = capture
        if (!c) return undefined
        // `resolveSync` calls this hook again.
        capture = undefined
        // A loader names its module, and must not load it.
        c.url = bunPath(path, dirname(importer))
        return { path: 'stub', namespace: 'ubqstub' }
      })
      build.onLoad({ filter: /.*/, namespace: 'ubqstub' }, () => ({ contents: '', loader: 'js' }))
      build.onLoad({ filter: /.*/, namespace: 'ubqmock' }, ({ path }) => {
        const [id, need, dep] = mockParts(path)
        return { contents: mockSource(id, dep, need, ownPath(dep) ? `${dep}?mock=${id}` : dep), loader: 'js' }
      })
      build.onLoad({ filter: /\?mock=\d+$/ }, ({ path }) => {
        const at = path.lastIndexOf('?')
        const file = path.slice(0, at)
        const id = path.slice(at + 6)
        /** The name in the instance of the module that `specifier` names, or undefined for the same name. */
        const renamed = (specifier: string): string | undefined => {
          let dep = noneOf(id, specifier)
          try {
            dep ??= bunPath(specifier, dirname(file))
            // ubq: not measured: Bun resolves each import of the tests
          } catch {
            return undefined
          }
          if (table.get(id)?.has(dep)) {
            used.get(id)?.add(dep)
            return `ubqmock:${id}:${needOf(id, dep, file, specifier)}:${dep}`
          }
          // A project module that imports a mock gets a new
          // instance. Packages and builtins do not.
          return ownPath(dep) && fresh.get(id)!.has(dep) ? `${specifier}?mock=${id}` : undefined
        }
        const text = source ? source(file) : readFileSync(file, 'utf8')
        const exact = parseImports(text, file)
        let contents = text
        if (exact)
          // From the end, so that each place stays correct.
          for (const { specifier, at } of exact.sort((a, b) => b.at![0] - a.at![0])) {
            const name = renamed(specifier)
            if (name) contents = contents.slice(0, at![0]) + JSON.stringify(name) + contents.slice(at![1])
          }
        // The parser cannot read the file: each text that looks like an import.
        // ubq: not measured: the parser reads each file of the tests
        else
          contents = text.replace(IMPORT, (all: string, head: string, quote: string, specifier: string) => {
            const name = renamed(specifier)
            // A path of Windows has `\\`, which starts an escape in a string.
            return name ? `${head}${quote}${name.replaceAll('\\', '\\\\')}${quote}` : all
          })
        // ubq: not measured: each mocked file has a code extension
        return { contents, loader: CODE.exec(file)?.[1] ?? 'js' }
      })
    },
  })
}

/**
 * On Bun, the path of the module that a loader imports, for an
 * import that the resolve hook of Bun does not get: a package, a
 * builtin, or a relative path with no extension. `from` is the
 * folder of the file that has the loader.
 */
const bare = (load: Loader<unknown>, from: string): string | undefined => {
  const m = /import\((['"])([^'"]+)\1\)/.exec(String(load))
  if (!m) return undefined
  try {
    const found = bunPath(m[2]!, from)
    if (isAbsolute(found) && !PATH.test(m[2]!)) written.set(found, m[2]!)
    return found
  } catch (error) {
    if (PATH.test(m[2]!)) throw error
    return NONE + m[2]!
  }
}

/** True if the runtime can load the module at `url`: a file that exists, or a kind of URL that the runtime reads. */
const canLoad = (url: string): boolean =>
  url.startsWith('file:') ? isFile(url) : /^(?:node|data|https?|npm|jsr):/.test(url)

const register = (): void => {
  if (registered) return
  if (!bun && typeof nodeModule.registerHooks !== 'function')
    // ubq: not measured: each runtime of the tests has registerHooks
    throw new Error('mockImport does not work on this runtime yet. It needs module.registerHooks.')
  registered = true
  ;(globalThis as Record<symbol, unknown>)[KEY] = Object.assign(table, { merge, check, watch })
  ;(globalThis as Record<symbol, unknown>)[REQUIRE] = mockRequire
  if (bun) return registerBun()
  nodeModule.registerHooks({
    resolve(specifier, context, next) {
      if (capture) {
        // A loader names its module, and must not load it.
        let url: string | undefined
        try {
          url = next(specifier, context).url
        } catch (error) {
          // A path with no file is a mistake.
          if (PATH.test(specifier)) throw error
        }
        // Deno gives the URL of a file that does not exist for a
        // name that it cannot resolve.
        if (url === undefined || !(PATH.test(specifier) || canLoad(url))) capture.url = NONE + specifier
        else capture.url = url
        if (capture.url === url && url.startsWith('file:') && !PATH.test(specifier)) {
          written.set(url, specifier)
          // `require.resolve` calls this hook again.
          capture = undefined
          try {
            const twin = pathToFileURL(nodeModule.createRequire(context.parentURL!).resolve(specifier)).href
            if (twin !== url) twins.set(twin, url)
          } catch {
            // The package has no file for `require`.
          }
        }
        return { url: `${STUB}${++count}`, shortCircuit: true }
      }
      const parent = context.parentURL
      const id = !pending && parent?.includes('?mock=') ? new URL(parent).searchParams.get('mock') : null
      const none = id ? noneOf(id, specifier) : undefined
      if (none) {
        used.get(id!)?.add(none)
        const need = needOf(id!, none, parent!.slice(0, parent!.lastIndexOf('?')), specifier)
        return { url: `${MOCK}${id}:${need}:${none}`, shortCircuit: true }
      }
      const result = next(specifier, context)
      if (pending) {
        const { id, subjects } = pending
        pending = undefined
        const at = (name: string, parentURL: string): string | undefined => {
          try {
            return next(name, { ...context, parentURL }).url
          } catch {
            // An import that names no file fails when its module loads.
            return undefined
          }
        }
        // Deno runs the other resolve hooks only at the first call of
        // `next`. So this hook does the search of the hook of
        // `counters-preload.ts`, for `./a` and `./a.js` of `./a.ts`.
        const find = (name: string, parentURL: string): string | undefined => {
          // The `alias` key, which that hook reads too.
          const to = deno ? aliasOf(name) : undefined
          const path = to !== undefined && isAbsolute(to)
          if (to !== undefined) name = path ? pathToFileURL(to).href : to
          const url = at(name, parentURL)
          // ubq: not measured: only Deno runs this search
          if (!deno || !url || isFile(url) || !(path || /^\.\.?(\/|$)/.test(name))) return url
          // ubq: not measured: only Deno runs this search
          for (const other of names(name)) {
            const found = at(other, parentURL)
            if (found && isFile(found)) return found
          }
          // ubq: not measured: only Deno runs this search
          return url
        }
        plan(id, subjects, find, ownCode)
        return fresh.get(id)!.has(result.url) ? { ...result, url: `${result.url}?mock=${id}` } : result
      }
      if (!id) return result
      if (table.get(id)?.has(result.url)) {
        used.get(id)?.add(result.url)
        const need = needOf(id, result.url, parent!.slice(0, parent!.lastIndexOf('?')), specifier)
        return { url: `${MOCK}${id}:${need}:${result.url}`, shortCircuit: true }
      }
      // A project module that imports a mock gets a new instance.
      // With `fresh: true`, so does each module of the project: an
      // `import()` with a name from a variable is not in the plan.
      return ownCode(result.url) && (fresh.get(id)!.has(result.url) || (whole.has(id) && inProject(result.url)))
        ? { ...result, url: `${result.url}?mock=${id}` }
        : result
    },
    load(url, context, next) {
      if (url.startsWith(STUB)) return { format: 'module', source: '', shortCircuit: true }
      if (!url.startsWith(MOCK)) {
        const result = (builtin(url, context) as ReturnType<typeof next> | undefined) ?? next(url, context)
        // For a `require` of a `.js` file in a package with no
        // `"type"`, Node gives no format: it finds it after this hook.
        const unknown = !!loading && (result.format ?? undefined) === undefined
        if ((result.format !== 'commonjs' && !unknown) || !ownCode(url)) return result
        const subject = /\?mock=(\d+)$/.exec(url)?.[1]
        if (subject) {
          // Node has one CommonJS module for each file, with no
          // regard to the query. This hook loads the module of the
          // instance, and gives a module with its exports.
          const file = fileURLToPath(url.slice(0, url.lastIndexOf('?')))
          const exports = mockRequire(subject, nodeModule.createRequire(file), file)(file)
          table.get(subject)!.set(url, (Object(exports) === exports ? exports : { default: exports }) as never)
          return { format: 'module', source: facadeSource(subject, url), shortCircuit: true }
        }
        if (!loading || typeof result.source !== 'string') return result
        // After the directive, if the code has one: it must stay first.
        // A file with no format can be an ES module, which has no `require`.
        const own = `${unknown ? "if (typeof require === 'function') " : ''}require = globalThis[Symbol.for('ubq.mockRequire')](${JSON.stringify(loading)}, require);`
        return { ...result, source: result.source.replace(/^\s*(?:(['"])use strict\1;?)?/, start => start + own) }
      }
      const [id, need, dep] = mockParts(url.slice(MOCK.length))
      const real = ownCode(dep) ? `${dep}?mock=${id}` : dep
      return { format: 'module', source: mockSource(id, dep, need, real), shortCircuit: true }
    },
  })
}

/**
 * The error for an import of `name` in the file at `path` that
 * names no file. Its stack has one frame: the import statement.
 */
const notFound = (name: string, path: string): Error => {
  // Node gives the full path of the file that is not there. Bun gives
  // the name as the import has it.
  // ubq: not measured: the tests of this file run on Node
  const shown = isAbsolute(name) ? rel(name) : name
  const error = new Error(`Cannot find module '${shown}' imported from ${rel(path)}`)
  const lines = readFileSync(path, 'utf8').split('\n')
  // The import names the file by its last part, with any path before it.
  // On Windows, the full path has `\`.
  const last = name.split(/[\\/]/).at(-1)!
  const line = lines.findIndex(text => /\b(import|from|require)\b/.test(text) && text.includes(last))
  // ubq: not measured: each import of the tests has its name on one line
  if (line >= 0)
    error.stack = `${error.name}: ${error.message}\n    at ${path}:${line + 1}:${lines[line]!.indexOf(last) + 1}`
  return error
}

/** The name of a mocked dependency, as a person wrote it: a module of the runtime, or a path of the project. */
const nameOfMock = (url: string): string =>
  written.has(url)
    ? written.get(url)!
    : url.startsWith(NONE)
      ? url.slice(NONE.length)
      : url.startsWith('file:')
        ? rel(fileURLToPath(url))
        : isAbsolute(url)
          ? rel(url)
          : url

const SHAPE = "must be an arrow function of the form () => import('...')"

/**
 * The module that a loader imports: a URL, or a path on Bun. The
 * module does not load. `from` is the folder of the file that has
 * the loader.
 */
const locate = async (load: Loader<unknown>, from: string): Promise<string | undefined> => {
  if (typeof load !== 'function') return undefined
  // On Bun, the text of the loader has the name. A call of the
  // loader would load a module that the resolve hook does not get.
  const found = bun ? bare(load, from) : undefined
  if (found) return found
  const named: { url?: string } = (capture = {})
  let loaded: Promise<unknown>
  try {
    loaded = load()
  } finally {
    capture = undefined
  }
  await loaded
  return named.url
}

/** The module of a loader, or the modules of a list of loaders. */
type Loaded<S> = S extends Loader<infer M> ? M : { -readonly [K in keyof S]: S[K] extends Loader<infer M> ? M : never }

/** The options of `mockImport`. */
export interface MockImportOptions {
  /**
   * True: each module of the project that the modules under test
   * import is a new instance, with its own state. A package, also a
   * link to a package of the workspace, is new only if it imports a
   * mock.
   */
  fresh?: boolean
}

/**
 * Loads a module with the dependencies in `mocks` replaced. A mock
 * gives only the exports to replace: each other export is the real
 * one. Only what a mock reaches is new: a project module that
 * imports a mock, directly or through other project modules, is a
 * new instance. Each other module, also a module under test, is the
 * one that the test file has, with the same state. For a new
 * instance of a module with no mock, give it an empty mock:
 * `[() => import('../src/a.ts'), {}]`. For a new instance of each
 * module of the project that the modules under test import, give
 * `{ fresh: true }` as the third argument. The mock of a name that the
 * runtime cannot resolve or cannot load, such as `$app/stores`, is
 * the full module.
 *
 * ```ts
 * const { greet } = await mockImport(() => import('../src/greet.ts'), [
 *   [() => import('../src/db.ts'), { fetchUser }],
 * ])
 * ```
 *
 * With a list of loaders, the modules are in one instance, and the
 * result is a list: `const [a, b] = await mockImport([() =>
 * import('../src/a.ts'), () => import('../src/b.ts')], mocks)`.
 *
 * At the top level of a file, the instance is for each test of
 * the file. To change a mock for one test, use `spyOn` or `stub`
 * on the mock object: the old value comes back when the test ends.
 * The instance reads each key of the mock one time, when it loads:
 * a getter of the mock does not run again.
 *
 * ```ts
 * const db = { fetchUser: spy(async (id: number) => ada) }
 * const { greet } = await mockImport(() => import('../src/greet.ts'), [[() => import('../src/db.ts'), db]])
 * test('no user', async () => {
 *   spyOn(db, 'fetchUser', async () => undefined)
 *   assert.equal(await greet(7), 'hello, stranger')
 * })
 * ```
 */
export function mockImport<
  const S extends Loader<unknown> | readonly Loader<unknown>[],
  const D extends readonly unknown[],
>(
  subject: S,
  mocks: { [K in keyof D]: readonly [Loader<D[K]>, MockOf<D[K]>] },
  options?: MockImportOptions,
): Promise<Loaded<S>>
export async function mockImport(
  subject: Loader<unknown> | readonly Loader<unknown>[],
  mocks: readonly (readonly [Loader<unknown>, object])[],
  options?: MockImportOptions,
): Promise<unknown> {
  notInWorkerd('mockImport')
  register()
  // After an `await`, the stack does not have the caller.
  const site = callSite()
  await loadParser()
  const from = bun && site ? dirname(join(projectRoot(), site.file)) : projectRoot()
  const id = String(++count)
  if (site) {
    const file = join(projectRoot(), site.file)
    callers.set(id, bun ? file : pathToFileURL(file).href)
  }
  if (options?.fresh) whole.add(id)
  const deps = new Map<string, Record<string, unknown>>()
  table.set(id, deps)
  for (const [load, exports] of mocks as unknown as [Loader<unknown>, Record<string, unknown>][]) {
    if (exports === null || typeof exports !== 'object')
      throw new TypeError('the second item of a mock must be an object with the exports that replace the module')
    const url = await locate(load, from)
    if (!url) throw new TypeError(`a mock loader ${SHAPE}`)
    deps.set(url, exports)
  }
  // A mock that no import of the instance got is a mistake, most
  // often a dependency that only a package imports. The check is
  // when the test ends: an import can be in a function.
  const wanted = [...deps.keys()]
  const got = new Set<string>()
  used.set(id, got)
  if (wanted.length)
    cleanup(() => {
      const unused = wanted.filter(url => !got.has(url))
      if (!unused.length) return
      const read = readers.get(id)
      // A mock that a project file names has a different cause.
      const far = unused.filter(url => !read?.has(url)).map(nameOfMock)
      const hint = [
        `the mock of ${unused.map(nameOfMock).join(', ')} replaced no import.`,
        ...unused.flatMap(url => {
          const file = read?.get(url)
          if (!file) return []
          // ubq: not measured: on Bun, a file that loads marks each mock that it names as used
          const path = file.startsWith('file:') ? fileURLToPath(file) : file
          const cause =
            deno && /\brequire\s*\(/.test(readFileSync(path, 'utf8'))
              ? // ubq: not measured: only Deno has this limit with this message
                'On Deno, a mock does not replace a module that the code loads with require: see "require" in ubq guide mock.'
              : 'The import is in code that did not run, or the runtime did not give it to the mock.'
          return [`${rel(path)} names ${nameOfMock(url)}, and the import got no mock. ${cause}`]
        }),
        ...(far.length
          ? [
              `No project module of the new instance imports ${far.length === unused.length ? (far.length === 1 ? 'it' : 'them') : far.join(', ')}. A mock does not go into a package of node_modules: if a package imports the module, make an instance of the package with the mock, and give that instance as the mock of the package. See "A dependency of a dependency" in ubq guide mock.`,
            ]
          : []),
        // A name with a mistake in it is also such a name.
        ...unused
          .filter(url => url.startsWith(NONE))
          .map(url => `The runtime cannot resolve or load ${nameOfMock(url)}: make sure that the name is correct.`),
      ].join(' ')
      // The test can have a failure from the code that ran with no
      // mock, such as a time limit. That failure gets the cause.
      const failure = current.getStore()?.failure
      if (failure) failure.message += `\nhint: ${hint}`
      else throw new AssertionFailure({ kind: 'cleanup', message: hint })
    })
  const one = typeof subject === 'function'
  try {
    const subjects: string[] = []
    for (const load of one ? [subject] : subject) {
      const found = await locate(load, from)
      if (!found) throw new TypeError(`the first argument of mockImport ${SHAPE}`)
      subjects.push(found)
    }
    // The mock of a module under test, such as an empty mock for a
    // new instance, is in use.
    for (const found of subjects) if (deps.has(found)) got.add(found)
    // A mock replaces the imports of a module, so a mock with exports
    // of a module under test does nothing.
    const mocked = subjects.find(found => Object.keys(deps.get(found) ?? {}).length)
    if (mocked)
      throw new TypeError(
        `${nameOfMock(mocked)} is a module under test, and its mock has exports. A mock replaces the imports of the modules under test, not a module under test. For a new instance of the module, give it an empty mock: {}.`,
      )
    /** The name to import of a module under test in this instance. */
    const instance = (found: string): string => (fresh.get(id)!.has(found) ? `${found}?mock=${id}` : found)
    let loaded: Promise<unknown>[]
    if (bun) {
      plan(id, subjects, resolveBun, ownPath)
      loaded = subjects.map(path => import(instance(path)) as Promise<unknown>)
    } else {
      // The resolve hook makes the plan: it can resolve an import.
      pending = { id, subjects }
      try {
        loaded = [import(subjects[0]!) as Promise<unknown>]
      } finally {
        pending = undefined
      }
      for (const url of subjects.slice(1)) loaded.push(import(instance(url)) as Promise<unknown>)
    }
    const modules = await Promise.all(loaded)
    const twice = split.get(id)
    if (twice?.length) {
      const hint = `${site!.file} has an import statement for ${twice.join(', ')}. mockImport made a new instance of each such package: a link to a package of the workspace is project code. The code under test has the new instance, with its own state. To use the same instance in the test, put the package in the list of modules under test. See "A package of the workspace" in ubq guide mock.`
      // In a test: for that test. Outside a test: for each test
      // of the file from now on.
      if (current.getStore())
        cleanup(() => {
          const failure = current.getStore()?.failure
          if (failure) failure.message += `\nhint: ${hint}`
        })
      else hints.push(hint)
    }
    return one ? modules[0] : modules
  } catch (error) {
    // An import in the new instance that names no file. The place of
    // the failure is that import, and the names are as in the project.
    const lost = /^Cannot find (?:module|package) '([^']+)' imported from (\S+?)(?:\?mock=\d+)?$/.exec(
      String((error as { message?: unknown } | null)?.message),
    )
    if (lost) throw notFound(lost[1]!, lost[2]!)
    // The code under test imports a name that the mock does not
    // have, and the real module does not have it.
    const message = error instanceof SyntaxError ? error.message : ''
    const node = /module '([^']+?)(?:\?mock=\d+)?' does not provide an export named '([^']+)'/.exec(message)
    const onBun = /export '([^']+)' not found in '([^']+?)(?:\?mock=\d+)?'/.exec(message)
    const [from, name] = node ? [node[1]!, node[2]!] : onBun ? [onBun[2]!, onBun[1]!] : []
    if (!name || !from || !deps.has(from)) throw error
    throw new Error(
      `the code under test imports "${name}" from ${nameOfMock(from)}. The mock does not have it, and the real module does not have it.`,
    )
  }
}
