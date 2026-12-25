// `spy` and `spyOn`.
import { TEST_CONSOLE } from './capture.ts'
import { changed, cleanup } from './fixtures.ts'
import { counted } from './counted.ts'
import { isPromise } from './real.ts'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
/** A function with any arguments and any result. */
type AnyFn = (...args: any[]) => any

/**
 * The arguments of a call of the function `F`: the types of its
 * parameters. The code under test can pass more arguments than the
 * function has parameters, so each value can follow them, if the
 * function has no rest parameter. For a spy with no type, and for a
 * function with overloads that have different parameters,
 * `unknown[]`.
 */
type Args<F> = F extends { (...args: infer A): unknown; (...args: infer B): unknown }
  ? [A, B] extends [B, A]
    ? number extends B['length']
      ? 0 extends 1 & B[0]
        ? unknown[]
        : B
      : [...B, ...unknown[]]
    : unknown[]
  : unknown[]

/**
 * One call of a spy: its arguments, and its result. `error` is present,
 * and `result` is not, if the call threw. `this` is the `this` value
 * of the call. It is not enumerable: `assert.deepEqual` of a call
 * with `{ args, result }` does not see it. `args` has the types of
 * the parameters of the function, and then `unknown` for each
 * argument after them. For a spy with no type, and for a function
 * with overloads, `args` is `unknown[]`: test the type of an
 * argument before you read a property of it.
 */
export interface SpyCall<F extends AnyFn> {
  args: Args<F>
  result?: ReturnType<F>
  error?: unknown
  readonly this?: unknown
}

/**
 * The function that replaces `F`. For a spy, it is a function with
 * no `calls`.
 */
type Impl<F> = F extends { calls: unknown[] } & AnyFn ? (...args: Parameters<F>) => ReturnType<F> : F

/**
 * A function that records each call in `calls`, and then calls
 * `impl`. It has the type of the function that it replaces. To
 * change what the spy does, set `impl`: `s.impl = () => 2`. The
 * change stays until the code sets `impl` again. For a change of
 * one call only, add a function to `next`: `s.next.push(() => 3)`.
 * Each call takes the first function of `next`, if there is one,
 * and not `impl`.
 */
export type Spy<F extends AnyFn = AnyFn> = F & { calls: SpyCall<F>[]; impl: Impl<F> | undefined; next: Impl<F>[] }

/** The `spy` function, and `spy.results`. */
export interface SpyFunction {
  /**
   * A function that records each call in `calls`, and then calls
   * `impl`. With no `impl`, it takes any arguments and returns
   * `undefined`.
   *
   * ```ts
   * const send = spy((to: string) => to.length)
   * notify(send)
   * assert.wasCalledTimes(send, 1)
   * assert.wasCalledWith(send, ['ann'])
   * ```
   *
   * For a result that changes, set `impl`: `s.impl = () => 2`.
   */
  <F extends AnyFn = AnyFn>(impl?: F): Spy<F>
  /**
   * A spy with a list of results: call 1 gives the first one, call
   * 2 the second one. A result that is an Error instance is
   * thrown. A call after the last result throws.
   *
   * ```ts
   * const read = spy.results('a', 'b', new Error('no more'))
   * assert.equal(read(), 'a')
   * assert.equal(read(), 'b')
   * assert.throws(() => read(), /no more/)
   * ```
   *
   * For an async function, the results are promises. A promise
   * that is rejected in the list is not an unhandled rejection.
   *
   * ```ts
   * const load = spy.results(Promise.resolve(user), Promise.reject(new Error('gone')))
   * ```
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  results<R>(...results: (R | Error)[]): Spy<(...args: any[]) => R>
  /**
   * Forgets the calls of each spy of the test file. `impl` and
   * `next` of each spy stay. For one spy: `s.calls.length = 0`.
   *
   * ```ts
   * beforeEach(() => spy.clear())
   * ```
   */
  clear(): void
}

/** Each spy of the process that is in use. */
const spies = new Set<WeakRef<{ calls: unknown[] }>>()
const clear = (): void => {
  for (const ref of spies) {
    const made = ref.deref()
    if (made) made.calls.length = 0
    // ubq: not measured: only after the engine collects a spy
    else spies.delete(ref)
  }
}

const make = <F extends AnyFn = AnyFn>(impl?: F): Spy<F> => {
  if (impl !== undefined && typeof impl !== 'function') throw new TypeError('spy() needs a function, or no argument')
  const calls: SpyCall<F>[] = []
  const fn = function (this: unknown, ...args: Parameters<F>): ReturnType<F> {
    const call = Object.defineProperty({ args } as unknown as SpyCall<F>, 'this', { value: this })
    calls.push(call)
    try {
      const impl = made.next.length ? made.next.shift() : made.impl
      return (call.result = impl?.apply(this, args) as ReturnType<F>)
    } catch (error) {
      call.error = error
      throw error
    }
  }
  // Code under test can read `length` and `name`, as `bind` does.
  if (impl)
    Object.defineProperties(fn, {
      length: { value: impl.length, configurable: true },
      name: { value: impl.name, configurable: true },
    })
  const made = Object.assign(fn as unknown as F, { calls, impl: impl as Impl<F> | undefined, next: [] as Impl<F>[] })
  spies.add(new WeakRef(made))
  return made
}

const results = <R>(...list: (R | Error)[]): Spy<() => R> => {
  // The code under test handles the rejection when it gets the
  // promise, which can be after Node reports it as not handled.
  for (const one of list) if (isPromise(one)) one.catch(() => {})
  let next = 0
  return make(() => {
    if (next === list.length)
      throw new Error(
        counted`call ${next + 1} of a spy that has ${list.length} result|results. Give spy.results() a result for each call.`,
      )
    const one = list[next++]
    if (one instanceof Error) throw one
    return one as R
  })
}

export const spy: SpyFunction = Object.assign(make, { results, clear })

/**
 * The keys of `T` whose values are functions. The type of the value
 * can have `undefined` in it, as an optional method has.
 */
type MethodKeys<T> = { [K in keyof T]-?: NonNullable<T[K]> extends AnyFn ? K : never }[keyof T]

/**
 * The spy of `spyOn`. `restore()` puts the original method back
 * before the test ends. The spy keeps its calls.
 */
export type MethodSpy<F extends AnyFn = AnyFn> = Spy<F> & { restore: () => void }

/**
 * Replaces the method `key` of `object` with a spy. The spy calls
 * `impl`, or the original method. The original comes back when the
 * test ends. A second `spyOn` on the same key wraps the first: with no `impl`,
 * the first spy also records the call.
 *
 * ```ts
 * const log = spyOn(console, 'log', () => {})
 * greet('ann')
 * assert.wasCalledWith(log, ['hello, ann'])
 * ```
 *
 * For code that needs the original before the test ends, call
 * `restore()` of the spy: `log.restore()`.
 */
export const spyOn = <T extends object, K extends MethodKeys<T>>(
  object: T,
  key: K,
  impl?: Impl<T[K]>,
): MethodSpy<Extract<T[K], AnyFn>> => {
  // The console of a test file: the spy is on the global
  // console, which the code under test calls.
  const owner = object === (globalThis as Record<symbol, unknown>)[TEST_CONSOLE] ? (globalThis.console as T) : object
  const original = owner[key]
  if (typeof original !== 'function') throw new TypeError(`spyOn: ${String(key)} is not a function of the object`)
  const own = Object.getOwnPropertyDescriptor(owner, key)
  const restore = (): void => {
    if (own) Object.defineProperty(owner, key, own)
    else delete owner[key]
    changed(owner, key)
  }
  const replacement = Object.assign(spy((impl ?? original) as Extract<T[K], AnyFn>), { restore })
  cleanup(restore)
  // The original can be on the prototype, or have no setter.
  Object.defineProperty(owner, key, {
    value: replacement,
    configurable: true,
    writable: true,
    enumerable: own?.enumerable ?? false,
  })
  changed(owner, key)
  return replacement
}
