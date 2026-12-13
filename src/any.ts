// The built-in functions for a pattern.
import { DEEP_EQUAL, diffDeep, equalDeep, OBJECT_WITH, show } from './format.ts'

/** A function in a pattern: it tests the value at its place. */
type Predicate = (value: unknown) => boolean

/**
 * A predicate that a failure shows by its name, not by its code:
 * as the text of the function, and in a value that `inspect`
 * prints, such as the arguments of `any.arrayWith`.
 */
const named = (name: string, test: Predicate): Predicate =>
  Object.defineProperties(test, {
    toString: { value: () => name },
    [Symbol.for('nodejs.util.inspect.custom')]: { value: () => name },
  })

/** The names that `typeof` returns. */
type TypeofName = 'string' | 'number' | 'bigint' | 'boolean' | 'symbol' | 'undefined' | 'object' | 'function'

/**
 * A value of the type, or an object that boxes such a value, as
 * `new String('a')` does.
 */
const type = (name: TypeofName, box: { [Symbol.hasInstance](value: unknown): boolean }): Predicate =>
  named(`any.${name}`, value => typeof value === name || value instanceof box)

/**
 * Functions for a pattern of `assert.match`, `assert.matchOnly`,
 * `isMatch`, and the other places that take a pattern. Each one
 * tests the value at its place.
 *
 * ```ts
 * assert.matchOnly(event, { id: any.number, at: any.instanceOf(Date) })
 * assert.match(res, { rows: any.arrayWith({ id: 7 }) })
 * ```
 */
export const any = {
  /** A number, or an object that boxes one: `new Number(1)`. */
  number: type('number', Number),
  /** A string, or an object that boxes one: `new String('a')`. */
  string: type('string', String),
  /** A boolean, or an object that boxes one: `new Boolean(true)`. */
  boolean: type('boolean', Boolean),
  /** A bigint, or an object that boxes one: `Object(1n)`. */
  bigint: type('bigint', BigInt),
  /** A symbol, or an object that boxes one: `Object(Symbol())`. */
  symbol: type('symbol', Symbol),
  function: named('any.function', value => typeof value === 'function'),
  /**
   * A value for which `typeof` gives the name. Not an object that
   * boxes a value: `any.typeof('string')` does not match
   * `new String('a')`, and `any.string` does.
   */
  typeof: (name: TypeofName): Predicate => named(`any.typeof(${JSON.stringify(name)})`, value => typeof value === name),
  /** An object or an array. Not `null`, and not a function. */
  object: named('any.object', value => typeof value === 'object' && value !== null),
  array: named('any.array', value => Array.isArray(value)),
  /** Each value but `null` and `undefined`. */
  defined: named('any.defined', value => value != null),
  /** A value that is an instance of the class. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  instanceOf: (type: abstract new (...args: any[]) => unknown): Predicate =>
    named(`any.instanceOf(${type.name})`, value => value instanceof type),
  /**
   * An array that has, for each pattern, an element that matches
   * it by the rules of `assert.match`: an object in a pattern is
   * partial. The array can have other elements, in each order.
   */
  arrayWith: (...patterns: unknown[]): Predicate =>
    named(
      `any.arrayWith(${patterns.map(pattern => show(pattern)).join(', ')})`,
      value =>
        Array.isArray(value) &&
        patterns.every(pattern => value.some(element => !diffDeep(element, pattern, true).diffs.length)),
    ),
  /**
   * An object that has each key of the pattern. The object can have
   * other keys. The values of the keys follow the rules of the
   * assertion: in `assert.matchOnly`, an object below this level
   * can have no other keys. A failure shows the path of each
   * difference.
   *
   * ```ts
   * assert.matchOnly(call.args, [any.objectWith({ type: 'event' }), { id: any.string }])
   * ```
   */
  objectWith: (pattern: Record<string, unknown>): Predicate => {
    const test: Predicate = named(
      `any.objectWith(${show(pattern)})`,
      value => !diffDeep(value, test, true).diffs.length,
    )
    OBJECT_WITH.set(test, pattern)
    return test
  },
  /**
   * A value that is deeply equal to `value`, by the rules of
   * `assert.deepEqual`. A function or a RegExp in `value` is a value
   * to compare, not a test. A failure shows the path of each
   * difference.
   *
   * ```ts
   * assert.wasCalledWith(on, ['click', any.deepEqual(handler)])
   * ```
   */
  deepEqual: (value: unknown): Predicate => {
    const test = named(`any.deepEqual(${show(value)})`, actual => equalDeep(actual, value))
    DEEP_EQUAL.set(test, { value })
    return test
  },
}
