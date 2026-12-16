// `ubq convert`: the text of `toMatchInlineSnapshot(text)` moves to
// the snapshot file of the test file.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Node } from './instrument.ts'
import { snapshotEntries, snapshotFile, snapshotFileText } from './snapshot.ts'

/** The value of a string, or of a template with no expressions. */
export const staticText = (node: Node | undefined): string | undefined => {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  const quasis = node?.quasis as (Node & { value: { cooked: string } })[] | undefined
  return node?.type === 'TemplateLiteral' && quasis?.length === 1 ? quasis[0]!.value.cooked : undefined
}

/**
 * The text without the indent that the old tool added: the same
 * steps as `stripSnapshotIndentation` of jest and vitest.
 */
const withoutIndent = (text: string): string => {
  const lines = text.split('\n')
  const indent = /^([^\S\n]*)\S/m.exec(text)?.[1]
  if (!indent || lines.length < 3 || lines[0]!.trim() || lines.at(-1)!.trim()) return text
  const inner = lines.slice(1, -1)
  if (inner.some(line => line && !line.startsWith(indent))) return text
  return ['', ...inner.map(line => line.slice(indent.length)), ''].join('\n')
}

/**
 * The text that `assert.snapshot` has for the value of an inline
 * snapshot. The old tools write a string in quotes. Undefined if
 * the text is not certain: ubq writes an object in a different form.
 */
export const inlineText = (snapshot: string): string | undefined => {
  const text = withoutIndent(snapshot).replace(/^\n([\s\S]*)\n$/, '$1')
  if (/^(-?\d+(\.\d+)?|true|false|null|undefined)$/.test(text)) return text
  const inner = /^"([\s\S]*)"$/.exec(text)?.[1]
  // Some versions write `\"` for a quote and `\\` for a backslash,
  // and others do not. This text can be from each of them.
  if (inner?.includes('\\') && /^([^"\\]|\\["\\])*$/.test(inner)) return undefined
  return inner
}

/** A call that became `assert.snapshot`: its place in the old text, and what its inline snapshot had. */
export interface SnapshotCall {
  start: number
  inline: boolean
  text: string | undefined
}

/**
 * The entries of the snapshot file for the calls of a converted
 * file, and the count of inline snapshots with no entry. An entry
 * needs the name of its test and its number in that test: the names
 * must be text, and the call must run one time, in the function of
 * the test.
 */
export const inlineEntries = (
  program: Node,
  children: (node: Node) => Node[],
  calls: SnapshotCall[],
): { entries: Map<string, string>; left: number } => {
  /** The key of each `assert.snapshot` call of the new text, in order. */
  const keys: (string | undefined)[] = []
  /** The count of calls in each test. NaN after a call with no certain number. */
  const counts = new Map<string, number>()
  const visit = (node: Node, names: (string | undefined)[], test: boolean, once: boolean): void => {
    if (node.type === 'CallExpression') {
      const callee = node.callee as Node & { name?: string; object?: Node; property?: Node }
      const args = node.arguments as Node[]
      if (callee.type === 'Identifier' && (callee.name === 'test' || callee.name === 'describe')) {
        const inner = [...names, staticText(args[0])]
        for (const arg of args)
          if (arg.type.includes('Function')) visit(arg.body as Node, inner, callee.name === 'test', true)
        return
      }
      if (
        callee.type === 'MemberExpression' &&
        // The command gives an `assert` of the file the name assertFn.
        /^assert(Fn)?$/.test((callee.object as { name?: string }).name ?? '') &&
        (callee.property as { name?: string }).name === 'snapshot'
      ) {
        const name = test && !names.includes(undefined) ? names.join(' > ') : undefined
        const n = name === undefined || !once ? NaN : (counts.get(name) ?? 0) + 1
        if (name !== undefined) counts.set(name, n)
        keys.push(n ? `${name} ${n}` : undefined)
      }
    }
    const repeats = node.type.includes('Function') || /^(For|While|DoWhile)/.test(node.type)
    for (const child of children(node)) visit(child, names, test, once && !repeats)
  }
  visit(program, [], false, false)
  const entries = new Map<string, string>()
  let left = 0
  // The file can have had assert.snapshot calls before. Then the
  // calls of the new text are not the calls of the list.
  const same = keys.length === calls.length
  calls
    .sort((a, b) => a.start - b.start)
    .forEach(({ inline, text }, i) => {
      const key = same ? keys[i] : undefined
      if (key !== undefined && text !== undefined) entries.set(key, text)
      else if (inline) left++
    })
  return { entries, left }
}

/** Adds entries to the snapshot file of a test file. */
export const addEntries = (root: string, file: string, entries: Map<string, string>): void => {
  const path = join(root, snapshotFile(file, ''))
  const old = existsSync(path) ? snapshotEntries(readFileSync(path, 'utf8')) : []
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, snapshotFileText(new Map([...old, ...entries])))
}
