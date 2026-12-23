// Type casts in the files of one run of `ubq convert`. The old tool
// gave `any` where ubq gives a type: the arguments of a spy call are
// `unknown[]`, a spy has the type of its implementation, and `stub`
// takes the full type of the value that it replaces. The command
// runs the type checker on the converted files, and adds a cast at
// each of these forms that has a type error:
//
//   s.calls[0]!.args                -> (s.calls[0]!.args as any[])
//   s.calls.map(call => call.args)  -> (... as any[][])
//   const [[a]] = s.calls.map(...)  -> (... as any)
//   assert.wasCalledWith(s, [a])    -> assert.wasCalledWith(s, [a] as any)
//   { load: spy(...) }              -> { load: spy(...) as any }
//   stub(globalThis, 'fetch', v)    -> stub(globalThis, 'fetch', v as any)
//
// A name that gets its value from `args` is a part of the form: an
// error at `first` in `const [first] = s.calls[0]!.args; first.id`
// gives the cast to `args`. Each statement with a cast gets a TODO.
import { readFileSync, writeFileSync } from 'node:fs'
import type { Node } from './instrument.ts'
import { rel } from './project.ts'
import { typeCheck } from './typecheck.ts'

type Parse = (source: string, file: string) => Node
type Children = (node: Node) => Node[]

/** The TODO of each statement with a cast. A search finds each one. */
export const CAST_TODO = 'TODO(ubq): ubq convert added a type cast. The old tool gave the type any here.'

/** Node types that need `()` before `as`. */
const LOOSE =
  /^(ArrowFunctionExpression|ConditionalExpression|AssignmentExpression|SequenceExpression|YieldExpression)$/

const nameOf = (node: Node | undefined): string | undefined =>
  node?.type === 'Identifier' ? (node as unknown as { name: string }).name : undefined

/** A form that can get a cast. */
interface Form {
  node: Node
  /** The text before and after the node. */
  cast: [string, string]
  /** The ranges where a type error of the form can be. */
  ranges: [number, number][]
  /** Names that get their value from the form, and the range where they are. */
  names?: { names: string[]; start: number; end: number }
  /** True if an error at a use of a name gets the cast at the use. */
  use?: boolean
  /** The statement of the form. */
  statement: Node
}

/** Parents of a node that need no `()` around `node as any`. */
const PLAIN = /^(Property|AssignmentExpression|VariableDeclarator|CallExpression|NewExpression|ArrayExpression)$/

/**
 * The forms of one file, and the uses of names: the place of the
 * type error of a use, and the use as a form.
 */
const formsOf = (
  program: Node,
  source: string,
  children: Children,
): { forms: Form[]; uses: Map<number, Form & { name: string }> } => {
  const forms: Form[] = []
  const uses = new Map<number, Form & { name: string }>()
  const walk = (node: Node, path: Node[]): void => {
    const parent = path.at(-1)
    const all = [...path, node]
    const statement = all.findLast((_, i) => i && Array.isArray(all[i - 1]!.body))!
    const add = (cast: [string, string], ranges: [number, number][] = [[node.start, node.end]], on = node): Form => {
      const form = { node: on, cast, ranges, statement }
      forms.push(form)
      return form
    }
    // The error of a value in a place with a type is at the key,
    // the name, or the target of the assignment.
    const slot =
      parent &&
      ((parent.type === 'Property' && parent.value === node) ||
      (parent.type === 'AssignmentExpression' && parent.right === node) ||
      (parent.type === 'VariableDeclarator' && parent.init === node && !!(parent.id as Node).typeAnnotation)
        ? parent
        : (parent.type === 'CallExpression' || parent.type === 'NewExpression') &&
            (parent.arguments as Node[]).includes(node)
          ? node
          : undefined)
    const name = nameOf(node)
    if (name !== undefined && parent) {
      const key =
        (parent.type === 'MemberExpression' && parent.property === node && !parent.computed) ||
        (parent.type === 'Property' && parent.key === node && !parent.shorthand)
      const shorthand = parent.type === 'Property' && parent.shorthand
      const cast: [string, string] = shorthand
        ? ['', `: ${name} as any`]
        : PLAIN.test(parent.type) && !(parent.callee === node)
          ? ['', ' as any']
          : ['(', ' as any)']
      const use = { node, cast, ranges: [], statement, name }
      // The place of the slot is the place of the use, also if a
      // name of the slot starts there.
      if (!key && !uses.has(node.start)) uses.set(node.start, use)
      if (!key && slot) uses.set(slot.start, use)
    }
    if (node.type === 'MemberExpression' && !node.computed && nameOf(node.property as Node) === 'args') {
      // `s.calls[0]!.args`, `s.calls[0]?.args`, `s.calls.at(-1)?.args`
      let call = node.object as Node
      if (call.type === 'TSNonNullExpression') call = call.expression as Node
      const list = call.type === 'CallExpression' ? (call.callee as Node) : call
      const calls = list.type === 'MemberExpression' ? (list.object as Node) : undefined
      if (
        calls?.type === 'MemberExpression' &&
        !calls.computed &&
        nameOf(calls.property as Node) === 'calls' &&
        (call.type === 'MemberExpression' ? !!list.computed : nameOf(list.property as Node) === 'at')
      )
        add(['(', ' as any[])'])
    } else if (
      node.type === 'CallExpression' &&
      source.slice(node.start, node.end).endsWith('.calls.map(call => call.args)')
    ) {
      // `const [[first]] = s.calls.map(call => call.args)`: with
      // noUncheckedIndexedAccess, the error is at `[first]`, and
      // `as any[][]` does not stop it.
      const id = parent?.type === 'VariableDeclarator' && parent.init === node ? (parent.id as Node) : undefined
      if (id?.type === 'ArrayPattern' && (id.elements as (Node | null)[]).some(e => e?.type === 'ArrayPattern'))
        add(
          ['(', ' as any)'],
          [
            [id.start, id.end],
            [node.start, node.end],
          ],
        )
      else add(['(', ' as any[][])'])
    } else if (node.type === 'CallExpression' && nameOf(node.callee as Node) === 'spy' && parent) {
      // An error in the arguments of the spy is not an error of its
      // place. A spy in a name with no type has its errors at the
      // uses of the name, and each such use gets the cast.
      const args = node.arguments as Node[]
      if (slot)
        add(
          ['', ' as any'],
          [
            [slot.start, args[0]?.start ?? node.end],
            [args.at(-1)?.end ?? node.end, slot.end],
          ],
        )
      else if (parent.type === 'VariableDeclarator' && parent.init === node) add(['', ''], []).use = true
    } else if (node.type === 'CallExpression' && nameOf(node.callee as Node) === 'stub') {
      const value = (node.arguments as Node[])[2]
      const loose = !!value && LOOSE.test(value.type)
      if (value) add([loose ? '(' : '', loose ? ') as any' : ' as any'], [[value.start, value.end]], value)
    } else if (
      node.type === 'CallExpression' &&
      source.slice(node.start, node.end).startsWith('assert.wasCalledWith(') &&
      (node.arguments as Node[])[1]?.type === 'ArrayExpression'
    ) {
      // The arguments must fit the parameters of the spy.
      const args = (node.arguments as Node[])[1]!
      add(['', ' as any'], [[args.start, args.end]], args)
    } else if (node.type === 'VariableDeclarator' && node.init) {
      // `const [first] = s.calls[0]!.args`: an error at `first`, or
      // at a use of it, is an error of `args`.
      const names: string[] = []
      const bind = (n: Node | undefined): void => {
        if (!n) return
        if (n.type === 'Identifier') names.push(nameOf(n)!)
        else if (n.type === 'ArrayPattern') (n.elements as Node[]).forEach(bind)
        else if (n.type === 'ObjectPattern')
          for (const p of n.properties as Node[]) bind((p.value ?? p.argument) as Node)
        else bind((n.left ?? n.argument) as Node)
      }
      bind(node.id as Node)
      const block = path.findLast(n => Array.isArray(n.body))!
      const found = forms.length
      for (const child of children(node)) walk(child, all)
      for (
        let head = node.init as Node | undefined;
        head;
        head = (head.object ?? head.expression) as Node | undefined
      ) {
        const form = forms.slice(found).find(f => f.node === head)
        if (form) form.names = { names, start: node.start, end: block.end }
        if (form || !/^(MemberExpression|TSNonNullExpression|ChainExpression)$/.test(head.type)) break
      }
      return
    }
    for (const child of children(node)) walk(child, all)
  }
  walk(program, [])
  return { forms, uses }
}

/**
 * The file of each type error of the files (absolute paths), as a
 * path from the project root. Undefined if the project has no type
 * checker.
 */
export const typeErrors = async (files: string[]): Promise<(string | undefined)[] | undefined> =>
  (await typeCheck(false, files.map(rel))?.errors)?.map(e => e.at?.file)

/**
 * Adds a cast at each form of the files (absolute paths of
 * TypeScript files) that has a type error. Returns the count of
 * casts, of their TODO comments, and of the type errors that are
 * left, or undefined if the project has no type checker.
 */
export const addCasts = async (
  files: string[],
  parse: Parse,
  children: Children,
): Promise<{ casts: number; comments: number; left: number } | undefined> => {
  const check = typeCheck(false, files.map(rel))
  if (!check) return undefined
  const errors = await check.errors
  let count = 0
  let comments = 0
  for (const path of files) {
    const at = errors.filter(e => e.at?.file === rel(path)).map(e => e.at!)
    if (!at.length) continue
    const source = readFileSync(path, 'utf8')
    const starts = [0]
    for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) starts.push(i + 1)
    const { forms, uses } = formsOf(parse(source, path), source, children)
    // An error is of the deepest form with the error in its range.
    // With no such form, it is of the form that gives the name of
    // the use at the error.
    const cast = new Set<Form>()
    for (const { line, column } of at) {
      const offset = starts[line - 1]! + column - 1
      const use = uses.get(offset)
      const named =
        use &&
        forms.findLast(
          ({ names }) =>
            names && use.node.start >= names.start && use.node.start < names.end && names.names.includes(use.name),
        )
      const form =
        forms.findLast(form => form.ranges.some(([start, end]) => offset >= start && offset < end)) ??
        (named?.use ? use : named)
      if (form) cast.add(form)
    }
    if (!cast.size) continue
    const edits: { at: number; text: string }[] = []
    const lines = new Set<number>()
    for (const form of cast) {
      edits.push({ at: form.node.start, text: form.cast[0] }, { at: form.node.end, text: form.cast[1] })
      const line = source.lastIndexOf('\n', form.statement.start - 1) + 1
      if (lines.has(line)) continue
      lines.add(line)
      edits.push({ at: line, text: `${/^[ \t]*/.exec(source.slice(line, form.statement.start))![0]}// ${CAST_TODO}\n` })
    }
    let code = source
    for (const edit of edits.sort((a, b) => b.at - a.at))
      code = code.slice(0, edit.at) + edit.text + code.slice(edit.at)
    writeFileSync(path, code)
    count += cast.size
    comments += lines.size
  }
  const after = count ? await typeCheck(false, files.map(rel))!.errors : errors
  return { casts: count, comments, left: after.length }
}
