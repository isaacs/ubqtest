// `ubq review`: the changes to the tests that a person must look at
//. An agent that must make tests pass can remove a test, skip
// it, remove its assertions, or change an expected value to the
// value that the code now gives. Each is easy to miss in a large
// diff. This command reads the diff, the test files at the base
// commit and now, and the coverage of the store.
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, posix } from 'node:path'
import { config, isBuild, isHelper, UsageError } from './config.ts'
import { convertSource } from './convert.ts'
import { patternImports, restorePlan } from './convert-restore.ts'
import { changedLines, diffOption } from './git.ts'
import type { Node } from './instrument.ts'
import { projectRoot } from './project.ts'
import { lineDiff } from './since.ts'
import { stale, testFiles, testsOfLines } from './query.ts'
import { snapshotEntries } from './snapshot.ts'
import { openStore } from './store.ts'
import { counted } from './counted.ts'
import { globalsTool } from './vitest-config.ts'

// The source is `.ts`, and the bundle is `.js`.
const INSTRUMENT = import.meta.url.endsWith('.ts') ? './instrument.ts' : './instrument.js'

/** A file that can have code. */
const CODE = /\.([cm]?[jt]s|[jt]sx)$/
const SNAPSHOT = /^ubq-snapshots\/(.+)\.snap$/
/** The most files that a note names. */
const FILES = 10
/** The most lines of one kind that an item shows. */
const SHOWN = 3

/** A test, as the source of its file defines it. */
interface Defined {
  line: number
  /** The reason of `skip`, or the source of its condition. */
  skip?: string
  /** The source of each assertion call, with its space made one space. */
  asserts: string[]
  /** For each assertion: its syntax tree as text. Two forms of the same code have the same one. */
  shapes: string[]
  /** The source of the test function, for a test with a new name. */
  body: string
  /**
   * True for a test of a test function that is a parameter of a
   * callback: the function that calls the callback can give the
   * test a different name, or make more than one test of it.
   */
  loose?: true
}

/** The functions of ubq that set up a test: a hook, a mock, a clock. */
const SETUP = new Set([
  'beforeAll',
  'beforeEach',
  'afterAll',
  'afterEach',
  'mockImport',
  'fakeClock',
  'env',
  'spyOn',
  'stub',
])
/** The names that a callback gives to a test function that it gets as a parameter. */
const TEST_PARAM = /^(test|it)$/

/**
 * A call of `test` in a wrapper function: the indexes of the
 * arguments of the wrapper that give the name and the function of
 * the test, and the text that the wrapper adds to the name.
 */
interface Wrapped {
  name: number
  prefix: string
  suffix: string
  fn: number
  options?: number
}

const git = (...args: string[]): { ok: boolean; out: string } => {
  const { spawnSync } = process.getBuiltinModule('node:child_process')
  const r = spawnSync('git', args, { cwd: projectRoot(), encoding: 'utf8', maxBuffer: 1 << 28 })
  // ubq: not measured: git is on the path in each test
  if (r.error) throw new UsageError(`ubq review needs git: ${r.error.message}`)
  return { ok: r.status === 0, out: r.stdout }
}

/** The text of a file at a commit. The diff names only files that the commit has. */
const atCommit = (commit: string, file: string): string => git('show', `${commit}:./${file}`).out

/** The text of a file now. The diff names only files that are there. */
const now = (file: string): string => readFileSync(join(projectRoot(), file), 'utf8')

/** The nodes that give a value a type, and do not change it. */
const CASTS = new Set(['TSAsExpression', 'TSNonNullExpression'])

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/**
 * The syntax tree of a node as text, with no positions, no quote
 * marks of the source, and no type arguments: they do not change
 * what the code does. The type arguments of a call with no other
 * arguments, such as `assert.type<A, B>()`, are its check, and stay.
 * A cast (`x as T`) and a non-null mark (`x!`) are only their value.
 */
const shapeOf = (node: Node): string =>
  JSON.stringify(node, function (this: Node, key, value: unknown) {
    for (let cast = false; ; cast = true) {
      const type = (value as Node | null)?.type as string
      // `(a?.b as T)?.c` is `a?.b?.c`: the two chains are one.
      const joins =
        cast && type === 'ChainExpression' && this.optional === true && (key === 'object' || key === 'callee')
      if (!CASTS.has(type) && !joins) break
      value = (value as Node).expression
    }
    if (key === 'typeArguments') return (this.arguments as Node[] | undefined)?.length ? undefined : value
    // The parser leaves out `optional` of a call with type arguments.
    if (key === 'optional' && value === false) return undefined
    return key === 'start' || key === 'end' || key === 'loc' || key === 'raw' || typeof value === 'bigint'
      ? undefined
      : value
  })

/**
 * The tests that a test file defines, by test ID, and the text of
 * its comments. Only tests with a name that is plain text, in groups
 * with such names: the ID of a name with `${}` is not known before
 * the file runs.
 */
/**
 * The roles of the names of a test file of a different tool (vitest,
 * jest, node:test, bun:test, mocha), imported or global.
 */
const OLD_ROLES: Record<string, string> = {
  test: 'test',
  it: 'test',
  describe: 'describe',
  suite: 'describe',
  expect: 'expect',
  expectTypeOf: 'expect',
  assertType: 'expect',
  assert: 'assert',
}

/**
 * The tests of the file. With `old`, the tests and assertions of a
 * test file of a different tool: each `expect(value)` call is one
 * assertion. `load` gives the text of a module that the file
 * imports, to find its wrapper functions.
 */
const parsed = (
  file: string,
  source: string,
  load: (path: string) => string | undefined,
  old = false,
): {
  tests: Map<string, Defined>
  comments: string[]
  constant: { line: number; text: string }[]
  /** The syntax tree of each call of a function of `SETUP` that is in no other such call. */
  setup: string[]
} => {
  const out = new Map<string, Defined>()
  const setup: string[] = []
  const comments: string[] = []
  /** Each `assert` of ubq with a constant truthy value: it cannot fail. */
  const constant: { line: number; text: string }[] = []
  const { parse, children } = createRequire(import.meta.url)(INSTRUMENT) as typeof import('./instrument.ts')
  let tree: Node
  try {
    tree = parse(source, file, comments)
  } catch {
    return { tests: out, comments: [], constant, setup }
  }
  const text = (node: Node): string => source.slice(node.start, node.end)
  const lineOf = (offset: number): number => source.slice(0, offset).split('\n').length
  /** The role of a name in a module: from its imports from 'ubqtest', or of a different tool. */
  const rolesOf = (root: Node, roles = new Map<string, string>()): ((node: Node) => string | undefined) => {
    for (const node of children(root))
      if (node.type === 'ImportDeclaration' && (old || (node.source as Node & { value: string }).value === 'ubqtest'))
        for (const spec of node.specifiers as (Node & { imported?: { name: string }; local: { name: string } })[])
          if (spec.imported) roles.set(spec.local.name, old ? OLD_ROLES[spec.imported.name]! : spec.imported.name)
    return node =>
      node.type !== 'Identifier'
        ? undefined
        : roles.has(node.name as string)
          ? roles.get(node.name as string)
          : old
            ? OLD_ROLES[node.name as string]
            : undefined
  }
  /** The roles of the names of the file. */
  const roles = new Map<string, string>()
  const role = rolesOf(tree, roles)
  const nameOf = (node: Node | undefined): string | undefined => {
    if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
    const quasis = node?.quasis as (Node & { value: { cooked: string } })[] | undefined
    if (node?.type === 'TemplateLiteral' && quasis?.length === 1) return quasis[0]!.value.cooked
    return undefined
  }
  /**
   * The functions of a module that call `test` with a name and a
   * function from their own arguments, by name. Not the functions
   * that they call. `helpers` are the names of its other functions
   * that have an assertion: a call of one is an assertion.
   */
  const wrappersOf = (root: Node): { found: Map<string, Wrapped[]>; helpers: Set<string>; extended: Set<string> } => {
    const roleIn = rolesOf(root)
    const found = new Map<string, Wrapped[]>()
    const helpers = new Set<string>()
    /** The names with the result of `test.extend()` of a different tool: each is a test function. */
    const extended = new Set<string>()
    const asserts = (n: Node): boolean => {
      const callee = n.callee as Node
      const kind =
        n.type === 'CallExpression' && roleIn(callee.type === 'MemberExpression' ? (callee.object as Node) : callee)
      return kind === 'assert' || kind === 'expect' || children(n).some(asserts)
    }
    for (let node of children(root)) {
      if (node.type === 'ExportNamedDeclaration' && node.declaration) node = node.declaration as Node
      const pairs: [Node, Node | undefined][] =
        node.type === 'FunctionDeclaration'
          ? [[node.id as Node, node]]
          : node.type === 'VariableDeclaration'
            ? (node.declarations as Node[]).map(d => [d.id as Node, d.init as Node | undefined])
            : []
      for (const [id, fn] of pairs) {
        const from = fn?.type === 'CallExpression' ? (fn.callee as Node) : undefined
        if (
          old &&
          from?.type === 'MemberExpression' &&
          (from.property as Node).name === 'extend' &&
          (roleIn(from.object as Node) === 'test' || extended.has((from.object as Node).name as string))
        )
          extended.add(id.name as string)
        if (!fn || !/Function/.test(fn.type)) continue
        const params = (fn.params as Node[]).map(p => p.name)
        const at = (n: Node | undefined): number => (n?.type === 'Identifier' ? params.indexOf(n.name) : -1)
        // The argument that gives the name, and the text around it.
        const nameAt = (n: Node | undefined): [number, string, string] => {
          const quasis = n?.quasis as (Node & { value: { cooked: string } })[] | undefined
          if (n?.type === 'TemplateLiteral' && quasis!.length === 2)
            return [at((n.expressions as Node[])[0]), quasis![0]!.value.cooked, quasis![1]!.value.cooked]
          const suffix = n?.type === 'BinaryExpression' && n.operator === '+' ? nameOf(n.right as Node) : undefined
          if (suffix !== undefined) return [at(n!.left as Node), '', suffix]
          return [at(n), '', '']
        }
        // The argument that the function of the test calls.
        const called = (n: Node): number => {
          if (n.type === 'CallExpression' && at(n.callee as Node) >= 0) return at(n.callee as Node)
          let i = -1
          children(n).some(c => (i = called(c)) >= 0)
          return i
        }
        const calls: Wrapped[] = []
        const find = (n: Node): void => {
          if (n.type === 'CallExpression' && roleIn(n.callee as Node) === 'test') {
            const args = n.arguments as Node[]
            const [name, prefix, suffix] = nameAt(args[0])
            const last = args.at(-1)!
            const fnAt = args.length < 2 ? -1 : at(last) >= 0 ? at(last) : called(last)
            const options = args.length > 2 ? at(args[1]) : -1
            if (name >= 0 && fnAt >= 0) calls.push({ name, prefix, suffix, fn: fnAt, ...(options >= 0 && { options }) })
            return
          }
          for (const c of children(n)) find(c)
        }
        find(fn.body as Node)
        if (calls.length) found.set(id.name as string, calls)
        else if (asserts(fn.body as Node)) helpers.add(id.name as string)
      }
    }
    return { found, helpers, extended }
  }
  // The wrappers and the assertion helpers of the file, and those
  // that it imports from a path. A helper of `import()` is known by
  // the name of its export.
  const { found: wrappers, helpers, extended } = wrappersOf(tree)
  for (const name of extended) roles.set(name, 'test')
  const imports = (node: Node): void => {
    const from = (node.source as (Node & { value?: unknown }) | undefined)?.value
    if (node.type === 'ImportDeclaration' || node.type === 'ImportExpression') {
      if (typeof from !== 'string' || !from.startsWith('.')) return
      const path = posix.join(posix.dirname(file), from)
      const ext = ['', '.ts', '.js'].find(e => load(path + e) !== undefined)
      if (ext === undefined) return
      let of: ReturnType<typeof wrappersOf>
      try {
        of = wrappersOf(parse(load(path + ext)!, path))
      } catch {
        return
      }
      if (node.type === 'ImportExpression') for (const name of of.helpers) helpers.add(name)
      else
        for (const spec of node.specifiers as (Node & { imported?: { name: string }; local: { name: string } })[]) {
          const name = spec.imported?.name as string
          if (of.found.has(name)) wrappers.set(spec.local.name, of.found.get(name)!)
          if (of.helpers.has(name)) helpers.add(spec.local.name)
          if (of.extended.has(name)) roles.set(spec.local.name, 'test')
        }
      return
    }
    for (const child of children(node)) imports(child)
  }
  imports(tree)
  const skipOf = (options: Node | undefined): string | undefined => {
    if (options?.type !== 'ObjectExpression') return undefined
    for (const p of options.properties as (Node & { key: Node; value: Node })[]) {
      if (p.type !== 'Property' || (p.key.name ?? p.key.value) !== 'skip') continue
      if (p.value.type === 'Literal')
        return typeof p.value.value === 'string' && p.value.value ? p.value.value : undefined
      return `when ${oneLine(text(p.value))}`
    }
    return undefined
  }
  /** The nodes of each `expect(value).a.b()` chain that is an assertion. */
  const chained = new Set<Node>()
  /** True if the node is a chain that starts with an `expect()` call, or that call. */
  const expects = (node: Node): boolean => {
    const chain: Node[] = []
    for (let n = node; ;) {
      chain.push(n)
      const next = (n.type === 'CallExpression' ? n.callee : n.object) as Node
      if (n.type === 'CallExpression' && role(next) === 'expect') break
      if (next.type !== 'MemberExpression' && next.type !== 'CallExpression') return false
      n = next
    }
    for (const n of chain) chained.add(n)
    return true
  }
  const assertsIn = (node: Node, found: Node[]): Node[] => {
    if (node.type === 'CallExpression' && !chained.has(node)) {
      const callee = node.callee as Node
      const target = callee.type === 'MemberExpression' ? (callee.object as Node) : callee
      // An assertion inside this one is a part of it.
      if (
        role(target) === 'assert' ||
        (callee.type === 'Identifier' && helpers.has(callee.name as string)) ||
        expects(node)
      ) {
        found.push(node)
        return found
      }
      // An assertion in passes() does not fail the test.
      if (!old && role(callee) === 'passes') return found
    }
    for (const child of children(node)) assertsIn(child, found)
    return found
  }
  const constants = (node: Node): void => {
    const first = (node.arguments as Node[] | undefined)?.[0]
    if (
      !old &&
      node.type === 'CallExpression' &&
      role(node.callee as Node) === 'assert' &&
      first?.type === 'Literal' &&
      first.value
    )
      constant.push({ line: lineOf(node.start), text: oneLine(text(node)) })
    for (const child of children(node)) constants(child)
  }
  /** True for a file of the tool that the parse is for: a file of ubq imports it. */
  const ours =
    old ||
    children(tree).some(
      node => node.type === 'ImportDeclaration' && (node.source as Node & { value: string }).value === 'ubqtest',
    )
  /** The count of callbacks around the node that get the test function as a parameter. */
  let callbacks = 0
  const define = (id: string, call: Node, fn: Node, skip: string | undefined): void => {
    const asserts = assertsIn(fn, [])
    out.set(id, {
      line: lineOf(call.start),
      ...(skip && { skip }),
      ...(callbacks && { loose: true }),
      asserts: asserts.map(one => oneLine(text(one))),
      shapes: asserts.map(shapeOf),
      body: oneLine(text(fn)),
    })
  }
  const visit = (node: Node, prefix: string, skip: string | undefined): void => {
    if (node.type === 'CallExpression') {
      const callee = node.callee as Node
      const args = node.arguments as Node[]
      // A call of a wrapper: a test for each call of `test` in it.
      const wrapped = callee.type === 'Identifier' ? wrappers.get(callee.name as string) : undefined
      if (wrapped) {
        for (const w of wrapped) {
          const name = nameOf(args[w.name])
          if (name !== undefined && args[w.fn])
            define(
              `${prefix} > ${w.prefix}${name}${w.suffix}`,
              node,
              args[w.fn]!,
              skipOf(w.options === undefined ? undefined : args[w.options]) ?? skip,
            )
        }
        return
      }
      // `it.skip`, `test.only`, `describe.concurrent` of a different tool.
      const modifier =
        old && callee.type === 'MemberExpression' && !callee.computed ? (callee.property as Node).name : undefined
      const kind = role(modifier ? (callee.object as Node) : callee)
      if (kind === 'test' || kind === 'describe') {
        const name = nameOf(args[0])
        const fn = args.at(-1)
        if (name === undefined || !fn || args.length < 2) return
        const own = (modifier === 'skip' ? 'skip' : undefined) ?? skipOf(args.length > 2 ? args[1] : undefined) ?? skip
        const id = `${prefix} > ${name}`
        if (kind === 'describe') return visit(fn, id, own)
        return define(id, node, fn, own)
      }
    }
    // A callback that gets the test function as a parameter, from a
    // function that makes tests: `(run, test) => { test(name, fn) }`.
    const given =
      ours && /Function(Expression|Declaration)$/.test(node.type)
        ? (node.params as Node[]).find(p => p.type === 'Identifier' && TEST_PARAM.test(p.name as string))
        : undefined
    const before = given && roles.get(given.name as string)
    if (given) {
      roles.set(given.name as string, 'test')
      callbacks++
    }
    for (const child of children(node)) visit(child, prefix, skip)
    if (given) {
      callbacks--
      if (before === undefined) roles.delete(given.name as string)
      else roles.set(given.name as string, before)
    }
  }
  visit(tree, file, undefined)
  constants(tree)
  // The calls that set up a test. A call in a hook is a part of the hook.
  const sets = new Set<string>()
  for (const node of children(tree))
    if (node.type === 'ImportDeclaration' && (node.source as Node & { value: string }).value === 'ubqtest')
      for (const spec of node.specifiers as (Node & { imported?: { name: string }; local: { name: string } })[])
        if (spec.imported && SETUP.has(spec.imported.name)) sets.add(spec.local.name)
  const setups = (node: Node): void => {
    if (node.type === 'CallExpression' && sets.has((node.callee as Node).name as string))
      return void setup.push(shapeOf(node))
    for (const child of children(node)) setups(child)
  }
  if (sets.size) setups(tree)
  return { tests: out, comments, constant, setup }
}

/** The items of `a` that `b` does not have, with each copy counted. */
const minus = (a: string[], b: string[]): string[] => {
  const left = [...b]
  return a.filter(item => {
    const at = left.indexOf(item)
    if (at < 0) return true
    left.splice(at, 1)
    return false
  })
}

/**
 * The assertions of `a` that `b` does not have, by their syntax
 * trees: a change of only the format of the code is no change.
 */
const lost = (a: Defined, b: Defined): number[] => {
  const left = [...b.shapes]
  return a.shapes.flatMap((shape, i) => {
    const at = left.indexOf(shape)
    if (at < 0) return [i]
    left.splice(at, 1)
    return []
  })
}

/**
 * True if the syntax tree `b` is the tree `a` with more keys that
 * have the value `undefined` in its object literals, and no other
 * difference.
 */
const moreKeys = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) && Array.isArray(b)) {
    let i = 0
    for (const item of b as (Node & { value?: Node })[]) {
      if (i < a.length && moreKeys(a[i], item)) i++
      else if (item?.type !== 'Property' || item.value?.type !== 'Identifier' || item.value.name !== 'undefined')
        return false
    }
    return i === a.length
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return a === b
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every(k => moreKeys((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  )
}

/**
 * The assertions of a test that changed: those that went away, and
 * the new ones. Not a pair that differs only by new keys with the
 * value `undefined`: `keys` is the count of such pairs.
 */
const changes = (t: Defined, n: Defined): { gone: string[]; fresh: string[]; keys: number } => {
  const gone = lost(t, n)
  const fresh = lost(n, t)
  let keys = 0
  for (let g = 0; g < gone.length; g++) {
    const before = JSON.parse(t.shapes[gone[g]!]!)
    const f = fresh.findIndex(i => moreKeys(before, JSON.parse(n.shapes[i]!)))
    if (f < 0) continue
    fresh.splice(f, 1)
    gone.splice(g--, 1)
    keys++
  }
  return { gone: gone.map(i => t.asserts[i]!), fresh: fresh.map(i => n.asserts[i]!), keys }
}

/** The reasons of the `ubq: not measured:` comments. */
const reasons = (comments: string[]): string[] =>
  comments.flatMap(c => {
    const m = /^\s*ubq: not measured:[ \t]*(.*)/.exec(c)
    return m ? [m[1]!.trim()] : []
  })

/** The kinds of items, in the order of the report. */
const KINDS = [
  'configuration',
  'removed',
  'skipped',
  'fewer assertions',
  'assertions changed',
  'cannot fail',
  'snapshot removed',
  'snapshot changed',
  'not measured',
]

/** The most characters of one assertion that an item shows. */
const WIDTH = 200
/** The characters of the start of a long assertion that an item shows before its changed part. */
const HEAD = 40

/**
 * The index in `a` of its first difference from `b`. A space next to
 * a punctuation mark, and a comma before a closing bracket, are no
 * difference: a formatter adds and removes them.
 */
const firstDifference = (a: string, b: string): number => {
  const skip = (t: string, i: number): number => {
    while (
      (t[i] === ' ' && !(/[\w$]/.test(t[i - 1]!) && /[\w$]/.test(t[i + 1]!))) ||
      (t[i] === ',' && /^ ?[\])}]/.test(t.slice(i + 1, i + 3)))
    )
      i++
    return i
  }
  let i = skip(a, 0)
  for (let j = skip(b, 0); i < a.length && a[i] === b[j]; i = skip(a, i + 1)) j = skip(b, j + 1)
  return i
}

/**
 * An assertion in no more than `WIDTH` characters: a long one is its
 * start, and its text from its first difference from `other`.
 */
const cut = (text: string, other = ''): string => {
  if (text.length <= WIDTH) return text
  const at = firstDifference(text, other) - HEAD
  const part = at <= HEAD ? text.slice(0, WIDTH) : `${text.slice(0, HEAD)} … ${text.slice(at, at + WIDTH - HEAD)}`
  return `${part}${at + WIDTH - HEAD < text.length || at <= HEAD ? ' …' : ''} (${text.length} characters)`
}

/** The lines of an item for the assertions of one side. Each long one shows where it differs from the one at its place on the other side. */
const lines = (sign: string, items: string[], others: string[]): string[] =>
  items
    .slice(0, SHOWN)
    .map((item, i) => `  ${sign} ${cut(item, others[i])}`)
    .concat(items.length > SHOWN ? [`  ${sign} and ${items.length - SHOWN} more`] : [])

export const reviewCommand = (args: string[], out: (line: string) => void): number => {
  const rest = [...args]
  const given = diffOption(rest)
  if (rest.length) throw new UsageError(`ubq review takes --diff=<commit>, not: ${rest.join(' ')}`)
  const { items, notes, from } = reviewItems(given)
  for (const item of items) for (const line of item) out(line)
  for (const note of notes) out(note)
  // A note says that the review is not complete: not "nothing to do".
  if (items.length) out(counted`review: ${items.length} change|changes to review, since ${from}`)
  else if (!notes.length) out('review: nothing to do')
  return items.length ? 1 : 0
}

/**
 * The changes to the tests that a person must look at, from where the
 * branch left `given` (default: the last commit): each item is its
 * lines, the kinds that can hide the most first. `notes` say what the
 * review could not know.
 */
export const reviewItems = (given: string | undefined): { items: string[][]; notes: string[]; from: string } => {
  const ref = given ?? 'HEAD'
  // From the commit where the branch left `ref`: the newer commits of
  // `ref` are not changes of this branch.
  const fork = git('merge-base', ref, 'HEAD')
  if (!fork.ok) throw new UsageError(`ubq review needs a git commit. Not a commit here: ${ref}`)
  const base = fork.out.trim()
  const from = ref === 'HEAD' ? 'the last commit' : ref

  // Each changed file: its name at the base, and its name now.
  const pairs: [before: string | undefined, after: string | undefined][] = []
  const fields = git('diff', '--name-status', '-z', '-M', '--relative', base, '--', '.').out.split('\0')
  for (let i = 0; i + 1 < fields.length;) {
    const status = fields[i++]!
    if (status.startsWith('R')) pairs.push([fields[i++], fields[i++]])
    else if (status === 'D') pairs.push([fields[i++], undefined])
    else if (status === 'A') pairs.push([undefined, fields[i++]])
    else {
      const file = fields[i++]
      pairs.push([file, file])
    }
  }
  // Git for Windows lists the files in a junction to a folder: files
  // of that folder, under a second name.
  const inLink = (path: string): boolean => {
    for (let dir = dirname(path); dir !== '.'; dir = dirname(dir))
      if (lstatSync(join(projectRoot(), dir)).isSymbolicLink()) return true
    return false
  }
  for (const file of git('ls-files', '-z', '--others', '--exclude-standard').out.split('\0'))
    if (file && !inLink(file)) pairs.push([undefined, file])
  // A link to a folder is a file for git.
  const isFile = (path: string): boolean => statSync(join(projectRoot(), path)).isFile()
  const files = pairs.flatMap(([before, after]): typeof pairs =>
    after === undefined || isFile(after) ? [[before, after]] : before === undefined ? [] : [[before, undefined]],
  )

  const items: string[][] = []
  const notes: string[] = []
  /** The count of files that existed at the base with no ubq tests, and have ubq tests now. */
  let converted = 0
  /** The assertions with new keys that have the value `undefined` and no other change, and their tests. */
  const stricter = { asserts: 0, tests: 0 }
  const count = (keys: number): void => {
    stricter.asserts += keys
    if (keys) stricter.tests++
  }
  /**
   * The changed files with tests of the last run that review cannot
   * compare: the count of these tests, and of the tests of the base
   * that are in them by name. Review does not list such a test as
   * removed.
   */
  const blind: { name: string; tests: number; gone: number }[] = []

  // Changed code: the tests that ran its changed lines.
  const diff = changedLines(base)
  const store = existsSync(join(projectRoot(), '.ubq', 'runs.db')) ? openStore() : undefined
  /** For each test, the first changed line of code that it ran. */
  const ranChanged = new Map<string, string>()
  const old: string[] = []
  /** For each changed test file, the IDs of the tests of its last run. */
  const ran = new Map<string, string[]>()
  if (store) {
    // Test code is not the code that a test checks.
    const tests = new Set(testFiles(store.db))
    const last = store.db.prepare(
      'select id from test where file = ? and run = (select max(run) from test where file = ?)',
    )
    for (const [before, after] of files)
      if (before !== undefined && after !== undefined && tests.has(after))
        ran.set(
          after,
          (last.all(after, after) as { id: string }[]).map(r => r.id),
        )
    for (const [file, groups] of diff) {
      if (!CODE.test(file) || tests.has(file) || isHelper(file) || !isFile(file)) continue
      if (stale(store.db, file)) {
        old.push(file)
        continue
      }
      for (const [test, line] of testsOfLines(store.db, file, groups))
        if (!ranChanged.has(test)) ranChanged.set(test, `${file}:${line}`)
    }
    store.close()
  }

  const texts = new Map<string, string>()
  /** The text of a file at the base. */
  const baseText = (path: string): string => {
    if (!texts.has(path)) texts.set(path, atCommit(base, path))
    return texts.get(path)!
  }
  /** Reads a module once: undefined if it is not a file. */
  const reader = (read: (path: string) => string | undefined): ((path: string) => string | undefined) => {
    const cache = new Map<string, string | undefined>()
    return path => {
      if (!cache.has(path)) cache.set(path, read(path))
      return cache.get(path)
    }
  }
  const fromBase = reader(path => {
    const r = git('cat-file', 'blob', `${base}:./${path}`)
    return r.ok ? r.out : undefined
  })
  const fromNow = reader(path => {
    try {
      return now(path)
    } catch {
      return undefined
    }
  })
  /** The plans of `ubq convert` for the code files of the diff, as they were at the base. */
  let plans: { drop: Map<string, Set<number>>; patterned: Map<string, Set<string>> } | undefined
  /**
   * The tests of a test file of a different tool, as `ubq convert`
   * makes them from its text at the base. Empty if the command
   * cannot convert the file.
   */
  const made = (path: string, text: string): { tests: Map<string, Defined>; setup: string[] } => {
    const { parse, children } = createRequire(import.meta.url)(INSTRUMENT) as typeof import('./instrument.ts')
    const root = projectRoot()
    const full = join(root, path)
    try {
      if (!plans) {
        const sources = new Map(
          files.flatMap(([b]): [string, string][] =>
            b !== undefined && CODE.test(b) ? [[join(root, b), baseText(b)]] : [],
          ),
        )
        plans = { drop: restorePlan(sources, parse, children), patterned: patternImports(sources, parse, children) }
      }
      const tools = globalsTool(dirname(full), root)
      const result = convertSource(
        text,
        full,
        parse,
        children,
        [],
        plans.drop.get(full),
        tools.length === 1 ? tools[0] : undefined,
        plans.patterned.get(full),
      )
      if (result) return parsed(path, result.code, fromBase, true)
    } catch {
      // The command cannot read the file.
    }
    return { tests: new Map(), setup: [] }
  }
  /** The test files with a hook, a mock, or a clock that changed. */
  const setups: string[] = []
  /** The count of `expect.assertions(n)` and `expect.hasAssertions()` calls of the converted files at the base. */
  let counts = 0
  /** Adds the file if its setup calls are not those of `before`. */
  const setupChanged = (file: string, before: string[], after: string[]): void => {
    if (minus(before, after).length || minus(after, before).length) setups.push(file)
  }

  for (const [before, after] of files) {
    const name = after ?? before!
    const textBefore = before === undefined ? undefined : baseText(before)
    const textNow = after === undefined ? undefined : now(after)

    // A snapshot that changed, or that went away.
    const snap = SNAPSHOT.exec(name)
    if (snap) {
      const was = snapshotEntries(textBefore ?? '')
      const is = snapshotEntries(textNow ?? '')
      // The file of an entry of the `runs` key has its name at the end.
      const testOf = (run: string): string => snap[1]!.slice(0, -run.length - 1)
      const run = config().runs?.find(
        ({ name }) => snap[1]!.endsWith(`.${name}`) && existsSync(join(projectRoot(), testOf(name))),
      )?.name
      const test = run ? testOf(run) : snap[1]!
      for (const [key, value] of was) {
        const id = `${test} > ${key}${run ? ` (run ${run})` : ''}`
        if (!is.has(key)) items.push([`snapshot removed: ${id}`])
        else if (is.get(key) !== value)
          items.push([`snapshot changed: ${id}. To see it: git diff ${base.slice(0, 7)} -- ${name}`])
      }
      continue
    }

    // The configuration can leave tests out.
    if (name === 'package.json') {
      const key = (text: string | undefined): string[] => {
        try {
          return (JSON.stringify(JSON.parse(text!).ubq, null, 2) ?? '(none)').split('\n')
        } catch {
          return ['(not JSON)']
        }
      }
      const was = key(textBefore)
      const is = key(textNow)
      const hunks = lineDiff(was, is)
      if (!hunks.length) continue
      // Each line of the key, as in a diff.
      const lines = ['configuration: the "ubq" key of package.json changed (- before, + now)']
      let i = 0
      for (const [from, to, newFrom, newTo] of hunks) {
        for (; i < from; i++) lines.push(`    ${was[i]}`)
        for (; i < to; i++) lines.push(`  - ${was[i]}`)
        for (let j = newFrom; j < newTo; j++) lines.push(`  + ${is[j]}`)
      }
      for (; i < was.length; i++) lines.push(`    ${was[i]}`)
      items.push(lines)
      continue
    }

    if (!CODE.test(name)) continue
    const then = before === undefined ? undefined : parsed(before, textBefore!, fromBase)
    const is = after === undefined ? undefined : parsed(after, textNow!, fromNow)
    // A test that a different function makes, or with a name that is
    // not plain text: the source at the base and now does not show it.
    // A test of a callback with the test function as a parameter
    // has the name in the source as a part of its name in the run.
    const loose = [...(is?.tests ?? [])].flatMap(([id, t]) => (t.loose ? [id.split(' > ')] : []))
    const shown = (id: string): boolean => {
      const parts = id.split(' > ')
      return loose.some(names => names.length === parts.length && names.every((part, i) => parts[i]!.includes(part)))
    }
    const unseen = (ran.get(name) ?? []).filter(
      id => !is!.tests.has(id) && !then!.tests.has(before + id.slice(name.length)) && !shown(id),
    )
    const hidden = { name, tests: unseen.length, gone: 0 }
    if (unseen.length) blind.push(hidden)
    /**
     * True if a test that the source does not show now has each
     * part of the ID in its ID, in the same sequence: the test of
     * `describe.each` that is now the test of a loop.
     */
    const inLoop = (id: string): boolean => {
      const found = unseen.some(other => {
        const parts = other.split(' > ')
        let at = 0
        return id.split(' > ').every(part => (at = parts.indexOf(part, at) + 1))
      })
      if (found) hidden.gone++
      return found
    }
    // `assert(true)`: it counts as an assertion, and checks nothing.
    const constants = (then?.constant ?? []).map(c => c.text)
    for (const c of is?.constant ?? []) {
      const at = constants.indexOf(c.text)
      if (at < 0) items.push([`cannot fail: ${c.text} (${after}:${c.line})`])
      else constants.splice(at, 1)
    }
    // A comment that marks program code as not measured. Not
    // in test code: no list of uncovered code has it.
    if (!then?.tests.size && !is?.tests.size && !isHelper(name) && !isBuild(name))
      for (const reason of minus(reasons(is?.comments ?? []), reasons(then?.comments ?? [])))
        items.push([`not measured: ${name}: ${reason || '(no reason)'}`])
    // A file that had no ubq tests and has them now: a test file
    // of a different tool before. Its tests are compared by ID.
    // Its assertions are compared with those that `ubq convert`
    // makes from the old file: a difference is a change that a
    // person or an agent made after the command. If the command
    // cannot convert the file, the assertions are compared by
    // count: the forms differ.
    if (then && !then.tests.size && is?.tests.size) {
      const tool = parsed(before!, textBefore!, fromBase, true).tests
      const { tests: exact, setup } = made(before!, textBefore!)
      if (exact.size) setupChanged(after!, setup, is.setup)
      counts += textBefore!.match(/\bexpect\.(assertions|hasAssertions)\(/g)?.length ?? 0
      const source = exact.size ? exact : tool
      // An `expect` call that the command left is an assertion in
      // the two texts.
      const current = exact.size ? parsed(after!, textNow!, fromNow, true).tests : is.tests
      if (!source.size) converted++
      const ids = new Set([...source.keys()].map(oldId => after + oldId.slice(before!.length)))
      const added = [...current].filter(([id]) => !ids.has(id))
      // A test with a new name: the same letters and digits, such
      // as a name that had ` > ` in it.
      const letters = (id: string): string => id.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
      const names = new Set([...source.keys()].map(oldId => letters(oldId.slice(before!.length))))
      for (const [oldId, t] of source) {
        const id = after + oldId.slice(before!.length)
        // Or the test has the body that the command makes, and no
        // old test has its letters and digits.
        const match = current.has(id)
          ? -1
          : added.findIndex(
              ([newId, a]) =>
                letters(newId) === letters(id) ||
                (exact.size > 0 && a.body === t.body && !names.has(letters(newId.slice(after!.length)))),
            )
        const [newId, n] = match < 0 ? [id, current.get(id)] : added.splice(match, 1)[0]!
        if (!n && !inLoop(id)) {
          // The line of the test in the old file.
          const line = tool.get(oldId)?.line
          items.push([
            `removed: ${id} (${before}${line ? `:${line}` : ''} in ${base.slice(0, 7)}, before the conversion)`,
          ])
        }
        if (!n) continue
        const at = `${after}:${n.line}`
        const label = newId === id ? id : `${newId} (was ${id.slice(after!.length + 3)})`
        if (n.skip && !t.skip) items.push([`skipped: ${label} (${at}), skip: ${n.skip}`])
        const { gone, fresh, keys } = exact.size ? changes(t, n) : { gone: [], fresh: [], keys: 0 }
        count(keys)
        if (n.asserts.length < t.asserts.length || gone.length)
          items.push([
            n.asserts.length < t.asserts.length
              ? `fewer assertions: ${label} (${at}), ${t.asserts.length} before the conversion, ${n.asserts.length} now`
              : `assertions changed: ${label} (${at}), - what ubq convert makes of the old test, + now`,
            ...lines('-', gone, fresh),
            ...lines('+', fresh, gone),
          ])
      }
      continue
    }
    if (!then?.tests.size) continue
    if (is) setupChanged(after!, then.setup, is.setup)
    // The IDs of the tests at the base, with the name of the file now.
    const was = new Map([...then.tests].map(([id, t]) => [after ? after + id.slice(before!.length) : id, t]))
    // A file that went away defines no tests.
    const tests = is?.tests ?? new Map<string, Defined>()
    const added = [...tests].filter(([id]) => !was.has(id))
    for (const [id, t] of was) {
      // A test with a new name has the same body, or each assertion of the old test.
      const match = tests.has(id)
        ? -1
        : added.findIndex(([, a]) => a.body === t.body || (t.asserts.length > 0 && !minus(t.asserts, a.asserts).length))
      const [newId, n] = match < 0 ? [id, tests.get(id)] : added.splice(match, 1)[0]!
      if (!n) {
        if (!inLoop(id)) items.push([`removed: ${id} (${before}:${t.line} in ${base.slice(0, 7)})`])
        continue
      }
      const at = `${after}:${n.line}`
      const label = newId === id ? id : `${newId} (was ${id.slice(after!.length + 3)})`
      if (n.skip && !t.skip) items.push([`skipped: ${label} (${at}), skip: ${n.skip}`])
      const { gone, fresh, keys } = changes(t, n)
      count(keys)
      if (!gone.length) continue
      const code = ranChanged.get(newId)
      const why = code ? `. The test runs code that changed: ${code}` : ''
      const head =
        n.asserts.length < t.asserts.length
          ? `fewer assertions: ${label} (${at}), ${t.asserts.length} before, ${n.asserts.length} now${why}`
          : `assertions changed: ${label} (${at})${why}`
      items.push([head, ...lines('-', gone, fresh), ...lines('+', fresh, gone)])
    }
  }

  if (stricter.asserts)
    notes.push(
      counted`note: ${stricter.asserts} assertion|assertions in ${stricter.tests} test|tests has|have new keys with the value undefined in its|their expected value|values, and no other change. The list does not have it|them.`,
    )
  if (setups.length)
    notes.push(
      counted`note: in ${setups.length} test file|files, a hook, a mock, a stub, or a fake clock changed, or is new or gone. Review shows only tests and assertions. Read the diff of the setup of ${setups.length > 1 ? 'these files' : 'this file'}: ${setups.slice(0, FILES).join(', ')}${setups.length > FILES ? counted`, and ${setups.length - FILES} more file|files` : ''}.`,
    )
  if (counts)
    notes.push(
      counted`note: the test files of ${from} had ${counts} call|calls of expect.assertions or expect.hasAssertions. ubq has no count of assertions for a test: a test with no assertion fails. If such a test has an assertion in a callback, look that the test waits for the callback.`,
    )
  if (converted)
    notes.push(
      counted`note: ${converted} file|files had no ubq tests at ${from}, and has|have them now. ubq review found no test of a different tool with a name that is plain text in these files, so it did not compare their tests. Compare the count of tests that pass with the count of the old tool.`,
    )
  if (blind.length) {
    const tests = blind.reduce((sum, b) => sum + b.tests, 0)
    // The files with the most tests first.
    const files = blind
      .sort((a, b) => b.tests - a.tests)
      .slice(0, FILES)
      .map(
        b => `${b.name} (${b.tests}${b.gone ? counted`, with the name|names of ${b.gone} test|tests of ${from}` : ''})`,
      )
    if (blind.length > FILES) files.push(counted`and ${blind.length - FILES} more file|files`)
    const gone = blind.reduce((sum, b) => sum + b.gone, 0)
    notes.push(
      counted`note: in ${blind.length} changed file|files, ubq review did not compare ${tests} test|tests of the last run: a function other than test makes it|them, or its|their name|names is|are not plain text. Read the diff of these tests: ${files.join(', ')}.` +
        (gone
          ? counted` Review does not list ${gone} test|tests of ${from} as removed: the source does not show it|them now, and tests that review did not compare have its|their name|names.`
          : ''),
    )
  }
  if (old.length)
    notes.push(
      `note: code changed after the last run of its tests in ${old.join(', ')}, so review does not know which tests run the changed lines. Run: ubq --changed`,
    )
  else if (!store)
    notes.push('note: no run is stored, so review does not know which tests run the changed code. Run: ubq')
  // The kinds that can hide the most come first.
  const rank = (item: string[]): number => KINDS.indexOf(item[0]!.slice(0, item[0]!.indexOf(':')))
  return { items: items.sort((a, b) => rank(a) - rank(b)), notes, from }
}
