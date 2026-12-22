// `ubq convert --undefined-keys [run]`: adds each key with the value
// `undefined` that a failure of a run names to the expected value in
// the source.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { UsageError } from './config.ts'
import { formatFiles, INSTRUMENT } from './convert.ts'
import { counted } from './counted.ts'
import type { Node } from './instrument.ts'
import { projectRoot } from './project.ts'
import { failures, lastRun, runRow } from './query.ts'
import { openStore } from './store.ts'

/** A failed assertion, and the paths of the keys that its expected value does not have. */
export interface KeyPlace {
  line: number
  column: number
  keys: string[]
}

/** The steps of a path, such as `.in.list[0]["a b"]`: a key is text, and an index is a number. */
const steps = (path: string): (string | number)[] =>
  [...path.matchAll(/\.([A-Za-z_$][\w$]*)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]/g)].map(m =>
    m[1] !== undefined ? m[1] : m[2] !== undefined ? +m[2] : (JSON.parse(m[3]!) as string),
  )

/**
 * The value that a pattern has at the place of a node: `x as T` is
 * `x`, and `any.objectWith(x)` and `any.deepEqual(x)` are `x`.
 */
const inner = (node: Node | null | undefined): Node | undefined => {
  if (!node) return undefined
  if (/^(TS(As|Satisfies|NonNull)|Parenthesized)Expression$/.test(node.type)) return inner(node.expression as Node)
  if (node.type === 'CallExpression') {
    const callee = node.callee as Node
    const args = node.arguments as Node[]
    const name = (n: Node): unknown => (n.type === 'Identifier' ? n.name : undefined)
    if (
      callee.type === 'MemberExpression' &&
      name(callee.object as Node) === 'any' &&
      /^(objectWith|deepEqual)$/.test(String(name(callee.property as Node))) &&
      args.length === 1
    )
      return inner(args[0])
  }
  return node
}

const keyOf = (property: Node): unknown => {
  if (property.type !== 'Property' || property.computed) return undefined
  const key = property.key as Node
  return key.type === 'Identifier' ? key.name : key.value
}

/** The node that an object literal or an array literal has at a step. */
const step = (node: Node | undefined, at: string | number): Node | undefined => {
  if (typeof at === 'number') {
    if (node?.type !== 'ArrayExpression') return undefined
    const elements = node.elements as (Node | null)[]
    // After a spread, the index of an element is not known.
    return elements.slice(0, at + 1).some(e => e?.type === 'SpreadElement') ? undefined : inner(elements[at])
  }
  if (node?.type !== 'ObjectExpression') return undefined
  const found = (node.properties as Node[]).find(p => keyOf(p) === at)
  return found && inner(found.value as Node)
}

/**
 * The source with `key: undefined` in the expected value of each
 * place, for each key of the place. `skipped` has each key that has
 * no object literal for it in the source, as `line path`.
 */
export const addUndefinedKeys = (
  source: string,
  file: string,
  places: KeyPlace[],
  parse: (source: string, file: string) => Node,
  children: (node: Node) => Node[],
): { code: string; added: number; skipped: string[] } => {
  const lineStarts = [0]
  for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) lineStarts.push(i + 1)
  // The place of a failure is the name of the assertion function:
  // `deepEqual` of `assert.deepEqual(...)`, or `assert` of
  // `assert(...)`.
  const calls = new Map<number, Node>()
  const walk = (node: Node): void => {
    const callee = node.type === 'CallExpression' ? (node.callee as Node) : undefined
    if (callee) calls.set((callee.type === 'MemberExpression' ? (callee.property as Node) : callee).start, node)
    children(node).forEach(walk)
  }
  walk(parse(source, file))
  /** The calls of `isDeepEqual` and `isMatchOnly` in a node. */
  const compares = (node: Node): Node[] => [
    ...(node.type === 'CallExpression' && /^is(DeepEqual|MatchOnly)$/.test(String((node.callee as Node).name))
      ? [node]
      : []),
    ...children(node).flatMap(compares),
  ]
  /** The expected value of an assertion. For `assert(value)`: of the one comparison in the value. */
  const expectedOf = (call: Node | undefined): Node | undefined => {
    if (call && (call.callee as Node).type !== 'MemberExpression') {
      const found = compares(call)
      call = found.length === 1 ? found[0] : undefined
    }
    return inner((call?.arguments as Node[] | undefined)?.[1])
  }
  const targets = new Map<Node, Set<string>>()
  const skipped: string[] = []
  for (const place of places) {
    const expected = expectedOf(calls.get((lineStarts[place.line - 1] ?? NaN) + place.column - 1))
    for (const path of place.keys) {
      const all = steps(path)
      const key = all.pop()
      const target = all.reduce(step, expected)
      if (target?.type !== 'ObjectExpression' || typeof key !== 'string') {
        skipped.push(`${place.line} ${path}`)
        continue
      }
      if ((target.properties as Node[]).some(p => keyOf(p) === key)) continue
      targets.set(target, (targets.get(target) ?? new Set()).add(key))
    }
  }
  const edits: [at: number, text: string][] = []
  let added = 0
  for (const [target, keys] of targets) {
    const texts = [...keys].map(k => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: undefined`)
    added += texts.length
    const last = (target.properties as Node[]).at(-1)
    if (!last) {
      edits.push([target.start + 1, ` ${texts.join(', ')} `])
      continue
    }
    // In an object of many lines, each key has its own line.
    const lineStart = source.lastIndexOf('\n', last.start) + 1
    const many = source.slice(target.start, target.end).includes('\n')
    const between = many ? `,\n${/^[ \t]*/.exec(source.slice(lineStart))![0]}` : ', '
    edits.push([last.end, texts.map(text => between + text).join('')])
  }
  let code = source
  for (const [at, text] of edits.sort((a, b) => b[0] - a[0])) code = code.slice(0, at) + text + code.slice(at)
  return { code, added, skipped }
}

/** `ubq convert --undefined-keys [run]`. Prints the report with `out`. Returns the exit code. */
export const undefinedKeysCommand = (args: string[], out: (text: string) => void): number => {
  if (args.length > 1 || (args[0] && !/^\d+$/.test(args[0])))
    throw new UsageError('ubq convert --undefined-keys takes a run number, or no argument for the last run')
  const root = projectRoot()
  if (!existsSync(join(root, '.ubq', 'runs.db'))) throw new UsageError('no run. Run: ubq')
  const { db } = openStore()
  // ubq: not measured: a store that exists has a run
  const run = args[0] ? +args[0] : (lastRun(db) ?? 0)
  const row = runRow(db, run)
  if (!row) throw new UsageError(`run ${run} is not in the store`)
  const { parse, children } = createRequire(import.meta.url)(INSTRUMENT) as typeof import('./instrument.ts')
  /** The count of new keys in each changed file. */
  const added = new Map<string, number>()
  let skipped: string[] = []
  let last = row.id
  let runs = 0
  for (;;) {
    const places = new Map<string, KeyPlace[]>()
    for (const { failure } of failures(db, last)) {
      if (!failure?.undefinedKeys || !failure.at) continue
      const { file, line, column } = failure.at
      places.set(file, [...(places.get(file) ?? []), { line, column, keys: failure.undefinedKeys }])
    }
    skipped = []
    let round = 0
    for (const [file, list] of [...places].sort()) {
      const path = join(root, file)
      // In the order of the file, not of the names of the tests.
      list.sort((a, b) => a.line - b.line || a.column - b.column)
      const result = addUndefinedKeys(readFileSync(path, 'utf8'), file, list, parse, children)
      skipped.push(...result.skipped.map(text => `${file}:${text}`))
      if (!result.added) continue
      writeFileSync(path, result.code)
      added.set(file, (added.get(file) ?? 0) + result.added)
      round += result.added
    }
    if (!round) break
    // A failure names the keys of the first failed assertion of
    // its test. A new run shows the next one.
    // ubq: not measured: the tests of Deno run the built package
    spawnSync(process.execPath, [...(process.versions.deno ? ['run', '-A'] : []), process.argv[1]!, '--failed'], {
      cwd: root,
      stdio: 'ignore',
    })
    const next = lastRun(db)
    // ubq: not measured: each run is in the store
    if (next === undefined || next === last) break
    last = next
    runs++
  }
  for (const [file, count] of added) out(counted`added ${count} key|keys to ${file}`)
  if (skipped.length)
    out(
      counted`not added: ${skipped.length} key|keys. At each place, the expected value is not an object literal in the call of assert.deepEqual, assert.matchOnly, assert.wasCalledWith, isDeepEqual, or isMatchOnly, or the file changed after run ${last}: ${skipped.join(', ')}`,
    )
  // After the last run: a place of a failure is a place in the file as it was in that run.
  const formatted = added.size ? formatFiles(root, [...added.keys()]) : undefined
  if (formatted) out(`note: ${formatted}`)
  const total = [...added.values()].reduce((a, b) => a + b, 0)
  const left = runRow(db, last)!.fail
  out(
    total
      ? counted`convert: ${total} key|keys with the value undefined added in ${added.size} file|files, with ${runs} run|runs of the failed tests. ${left ? counted`In run ${last}, ${left} test|tests failed for an other cause: ubq failures ${last}` : `Each of them passes in run ${last}.`}`
      : `convert: no failure of run ${last} names a key that this command can add`,
  )
  return 0
}
