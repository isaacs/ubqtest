// Values as text, and the differences between two values.
import { inspect, isDeepStrictEqual } from 'node:util'
import { COUNTER_NAME } from './counters.ts'
import { counted } from './counted.ts'

const MAX_TEXT = 4000
const MAX_LINES = 40
const MAX_DIFFS = 8

/**
 * A value as text, with a limit of characters and of lines. A value
 * with many levels has few characters and many lines.
 */
export const show = (value: unknown, maxLines = MAX_LINES): string => {
  // The stack of an error is noise here. The failure has its own stack.
  if (value instanceof Error) return `${value.name}: ${value.message}`
  const text = inspect(value, {
    depth: 6,
    breakLength: 76,
    maxArrayLength: 40,
    maxStringLength: 1000,
    sorted: true,
  })
  const lines = text.split('\n')
  return lines.length > maxLines
    ? counted`${lines.slice(0, maxLines).join('\n')}\n… (${lines.length - maxLines} more line|lines)`
    : text.length > MAX_TEXT
      ? counted`${text.slice(0, MAX_TEXT)}… (${text.length - MAX_TEXT} more character|characters)`
      : text
}

/** A value as one line of text, with a limit of characters. */
export const showLine = (value: unknown, max = 200): string => {
  const text = show(value).replace(/\s*\n\s*/g, ' ')
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** One difference between an actual value and an expected value. */
export interface Diff {
  /** `.items[3].id`, or an empty string for the root. */
  path: string
  actual: string
  expected: string
  note?: string
}

/** Differences as indented text, one block for each. */
export const showDiffs = (diffs: Diff[], more = 0): string => {
  const out: string[] = []
  for (const d of diffs) {
    if (d.path) out.push(d.path)
    const pad = d.path ? '  ' : ''
    out.push(`${pad}actual:   ${indent(d.actual, pad.length + 10)}`)
    out.push(`${pad}expected: ${indent(d.expected, pad.length + 10)}`)
    if (d.note) out.push(`${pad}note: ${d.note}`)
  }
  if (more) out.push(counted`… and ${more} more difference|differences`)
  return out.join('\n')
}

const indent = (text: string, by: number): string => text.replaceAll('\n', '\n' + ' '.repeat(by))

const typeName = (v: unknown): string =>
  v === null
    ? 'null'
    : typeof v !== 'object'
      ? typeof v
      : (Object.getPrototypeOf(v)?.constructor?.name ?? 'null-prototype object')

/** The difference that makes `Object.is(actual, expected)` false. */
export const diffEqual = (actual: unknown, expected: unknown): Diff => {
  const d: Diff = { path: '', actual: show(actual), expected: show(expected) }
  if (typeof actual === 'string' && typeof expected === 'string') {
    let i = 0
    while (i < actual.length && actual[i] === expected[i]) i++
    // A space that is not ASCII, or a character with no width, looks
    // like a different character, or like nothing. Then each
    // character that is not ASCII shows as its code.
    const hidden = /[^\x20-\x7e]/.test((actual[i] ?? '') + (expected[i] ?? ''))
    const text = (s: string): string =>
      hidden
        ? JSON.stringify(s).replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
        : JSON.stringify(s)
    if (actual.length > 40 || expected.length > 40) {
      const from = Math.max(0, i - 20)
      d.actual = text(actual.slice(from, i + 200))
      d.expected = text(expected.slice(from, i + 200))
      d.note = `first difference at index ${i}; text shown from index ${from}`
    } else if (hidden) {
      d.actual = text(actual)
      d.expected = text(expected)
    }
  } else if (typeName(actual) !== typeName(expected)) {
    d.note = `types differ: ${typeName(actual)} and ${typeName(expected)}`
  } else if (typeof actual === 'object' && actual !== null && isDeepStrictEqual(actual, expected)) {
    d.note = 'same content, but not the same object. Use assert.deepEqual to compare content.'
  } else if (d.actual === d.expected) {
    d.note = 'the values print the same, but Object.is finds them different'
  }
  return d
}

const key = (k: string): string => (/^[A-Za-z_$][\w$]*$/.test(k) ? `.${k}` : `[${JSON.stringify(k)}]`)

/**
 * The pattern of each `any.objectWith` function. In a pattern, the
 * comparison reads the pattern, and does not call the function.
 */
export const OBJECT_WITH = new WeakMap<object, object>()

/**
 * The value of each `any.deepEqual` function. In a pattern, the
 * comparison is by the rules of `deepEqual` with that value.
 */
export const DEEP_EQUAL = new WeakMap<object, { value: unknown }>()

/** The text of a key or an element that a value does not have. */
export const MISSING = '(missing)'
const COUNTER = new RegExp(`${COUNTER_NAME}\\[\\d+\\]\\+\\+[;,]?\\s*`, 'g')

/** True for an object with the prototype of `{}` or with none. */
const plain = (v: object): boolean => {
  const p = Object.getPrototypeOf(v)
  return p === Object.prototype || p === null
}

/**
 * A copy of the value in which each object with no prototype, at a
 * key of a plain object or in an array, is a plain object.
 */
const withPrototypes = (value: unknown, copies = new Map<object, object>()): unknown => {
  if (typeof value !== 'object' || value === null) return value
  const done = copies.get(value)
  if (done) return done
  const list = Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype
  if (!list && !plain(value)) return value
  const copy: object = list ? [] : {}
  if (list) (copy as unknown[]).length = (value as unknown[]).length
  copies.set(value, copy)
  for (const k of Reflect.ownKeys(value)) {
    if (list && k === 'length') continue
    const d = Object.getOwnPropertyDescriptor(value, k) as PropertyDescriptor
    if ('value' in d) d.value = withPrototypes(d.value, copies)
    Object.defineProperty(copy, k, d)
  }
  return copy
}

/**
 * True if the two values are deeply equal, by the rules of
 * `assert.deepEqual`: the same structure, values, and prototypes. An
 * object with no prototype equals a plain object with the same
 * content.
 */
export const equalDeep = (a: unknown, b: unknown): boolean =>
  isDeepStrictEqual(a, b) || isDeepStrictEqual(withPrototypes(a), withPrototypes(b))

/**
 * The differences that make two values not deeply equal. If `partial`
 * is true, `expected` is a pattern for `assert.match`: extra keys in
 * `actual` are fine, a RegExp tests a string, and a function is a
 * predicate for the value at its place. `'only'` is the pattern of
 * `assert.matchOnly`: the same, and an extra key is a difference,
 * but not a key of an object at the place of `any.objectWith`.
 *
 * `undefinedKeys` has the path of each key with the value
 * `undefined` that `expected` does not have, with no limit.
 */
export const diffDeep = (
  actual: unknown,
  expected: unknown,
  partial: boolean | 'only' = false,
): { diffs: Diff[]; more: number; undefinedKeys: string[] } => {
  const diffs: Diff[] = []
  const undefinedKeys: string[] = []
  let more = 0
  const seen = new Set<unknown>()
  const add = (path: string, a: string, e: string, note?: string): void => {
    if (diffs.length < MAX_DIFFS) diffs.push({ path, actual: a, expected: e, ...(note && { note }) })
    else more++
  }
  const walk = (a: unknown, e: unknown, path: string, open = false): void => {
    if (Object.is(a, e)) return
    const exact = partial && typeof e === 'function' && DEEP_EQUAL.get(e)
    if (exact) {
      const d = diffDeep(a, exact.value)
      for (const one of d.diffs) add(path + one.path, one.actual, one.expected, one.note)
      more += d.more
      undefinedKeys.push(...d.undefinedKeys.map(k => path + k))
      return
    }
    const inner = partial && typeof e === 'function' && OBJECT_WITH.get(e)
    if (inner) {
      if (typeof a === 'object' && a !== null) return walk(a, inner, path, true)
      return add(path, show(a), show(e))
    }
    if (partial && e instanceof RegExp && typeof a === 'string') {
      if (!e.test(a)) add(path, show(a), show(e))
      return
    }
    if (partial && typeof e === 'function') {
      // The text of the function, with no coverage counters.
      const text = String(e).replace(COUNTER, '').replace(/\s+/g, ' ')
      const expected = text.length > 200 ? `${text.slice(0, 200)}...` : text
      let note = 'the function in the pattern returned false'
      try {
        const result: unknown = (e as (value: unknown) => unknown)(a)
        if (result === true) return
        if (result !== false)
          note = `a function in a pattern must return true or false, and this one returned ${show(result)}. To compare a function as a value, use any.deepEqual(fn).`
      } catch (error) {
        note = `the function in the pattern threw: ${error instanceof Error ? error.message : show(error)}`
      }
      return add(path, show(a), expected, note)
    }
    if (typeof a !== 'object' || typeof e !== 'object' || a === null || e === null) {
      const d = diffEqual(a, e)
      return add(path, d.actual, d.expected, d.note)
    }
    if (seen.has(a)) return
    seen.add(a)
    if (!partial && Object.getPrototypeOf(a) !== Object.getPrototypeOf(e) && !(plain(a) && plain(e))) {
      // The content can be equal, and the two then print the same.
      const [an, en] = [typeName(a), typeName(e)]
      return add(
        path,
        show(a),
        show(e),
        an !== en
          ? `types differ: ${an} and ${en}`
          : `prototypes differ: the two have the class name ${an}, from two contexts (node:vm, a frame, a worker) or from two instances of a module. To compare the content and not the prototypes, use assert.matchOnly`,
      )
    }
    if (Array.isArray(a) && Array.isArray(e)) {
      if (a.length !== e.length) add(`${path}.length`, String(a.length), String(e.length))
      const n = Math.min(a.length, e.length)
      // One list is the other with more elements at one place that
      // is not the end: only those elements are a difference.
      if (!partial && a.length !== e.length) {
        let start = 0
        while (start < n && equalDeep(a[start], e[start])) start++
        let end = 0
        while (end < n - start && equalDeep(a.at(-1 - end), e.at(-1 - end))) end++
        if (end && start + end === n) {
          // The note is on the first of them.
          const note = (i: number): string | undefined =>
            i === start
              ? `the other elements are equal. ${a.length + e.length - 2 * n > 1 ? `The elements from this index to ${start + a.length + e.length - 2 * n - 1} are` : 'This one is'} only in the ${a.length > n ? 'actual' : 'expected'} list.`
              : undefined
          for (let i = start; i < a.length - end; i++) add(`${path}[${i}]`, show(a[i]), MISSING, note(i))
          for (let i = start; i < e.length - end; i++) add(`${path}[${i}]`, MISSING, show(e[i]), note(i))
          return
        }
      }
      for (let i = 0; i < n; i++) walk(a[i], e[i], `${path}[${i}]`)
      for (let i = n; i < a.length; i++) add(`${path}[${i}]`, show(a[i]), MISSING)
      for (let i = n; i < e.length; i++) add(`${path}[${i}]`, MISSING, show(e[i]))
      return
    }
    if ((partial && plain(e)) || (plain(a) && plain(e))) {
      const ao = a as Record<string, unknown>
      const eo = e as Record<string, unknown>
      const keys =
        partial === true || open ? Object.keys(eo) : [...new Set([...Object.keys(ao), ...Object.keys(eo)])].sort()
      for (const k of keys) {
        if (!(k in ao) && !(partial && typeof eo[k] === 'function')) add(path + key(k), MISSING, show(eo[k]))
        else if (!(k in eo)) {
          if (ao[k] === undefined) undefinedKeys.push(path + key(k))
          add(path + key(k), show(ao[k]), MISSING)
        } else walk(ao[k], eo[k], path + key(k))
      }
      return
    }
    if (a instanceof Map && e instanceof Map) {
      for (const k of new Set([...a.keys(), ...e.keys()])) {
        const p = `${path}.get(${show(k)})`
        if (!a.has(k)) add(p, MISSING, show(e.get(k)))
        else if (!e.has(k)) add(p, show(a.get(k)), MISSING)
        else walk(a.get(k), e.get(k), p)
      }
      return
    }
    if (!isDeepStrictEqual(a, e)) {
      const note = typeName(a) !== typeName(e) ? `types differ: ${typeName(a)} and ${typeName(e)}` : undefined
      add(path, show(a), show(e), note)
    }
  }
  walk(actual, expected, '')
  return { diffs, more, undefinedKeys }
}
