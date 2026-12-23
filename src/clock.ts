// `fakeClock`: a clock that the test moves. It replaces the timers
// and the clocks of the process until the test ends.
import * as nodeModule from 'node:module'
import { cleanup } from './fixtures.ts'
import {
  clearImmediate as realClearImmediate,
  clearInterval as realClearInterval,
  clearTimeout as realClearTimeout,
  setImmediate as realSetImmediate,
} from './real.ts'

/** The clock that `fakeClock()` returns. */
export interface FakeClock {
  /** The time of the clock, in milliseconds since 1970. */
  readonly now: number
  /** The count of timers that wait. */
  readonly timers: number
  /**
   * Moves the clock forward by `ms`. Each timer that is due runs, in
   * the order of its time. Promise callbacks run after each timer.
   * `tick(0)` runs only the `setImmediate` callbacks, and with
   * `runZeroSync` the timers of 0 ms.
   */
  tick(ms: number): Promise<void>
  /**
   * As `tick`, with no wait: no promise callback runs before the
   * call returns. A timer that a promise callback starts does not
   * run in this call.
   */
  tickSync(ms: number): void
  /**
   * Moves the clock to the time of the next timer, and runs each
   * timer that is due at that time. Promise callbacks run after each
   * timer. A timer that starts in the call, such as a `setImmediate`
   * in a timer callback, runs in a later call. Returns the count of
   * timers that ran: 0 if no timer waits, and then the clock does
   * not move.
   */
  next(): Promise<number>
  /** As `next`, with no wait: no promise callback runs before the call returns. */
  nextSync(): number
  /**
   * Sets the time of `Date`, forward or back, and runs no timer.
   * `performance.now()`, `process.hrtime()`, and the timers do not
   * change: a timer runs after the same count of milliseconds.
   */
  set(time: number | Date): void
  /** Moves the clock from timer to timer until no timer waits. */
  runAll(): Promise<void>
  /** As `runAll`, with no wait: no promise callback runs before the call returns. */
  runAllSync(): void
  /**
   * Moves the clock to the time of the last timer that waits now. A
   * timer that starts in this call runs only if it is due by that
   * time. So a timer that starts itself again runs one time.
   */
  runPending(): Promise<void>
  /** As `runPending`, with no wait: no promise callback runs before the call returns. */
  runPendingSync(): void
  /**
   * Puts the real timers and clocks back, and drops each timer that
   * waits. The end of the test does this too, and then a timer that
   * waits fails the test.
   */
  restore(): void
  /** The same as `restore()`, for `using clock = fakeClock()`. */
  [Symbol.dispose](): void
}

/** The options of `fakeClock`. */
export interface FakeClockOptions {
  /** The time at the start. The default is the real time. */
  now?: number | Date
  /**
   * `true`: a `setTimeout` of 0 ms is due at the current time of the
   * clock, as in vitest, jest, and sinon, so `tick(0)` runs it. One
   * that a timer function starts waits 1 ms, as in those tools: a
   * timer that starts itself again has an end. The default is the
   * behavior of Node: a time of 0 is 1 ms.
   */
  runZeroSync?: boolean
}

interface Timer {
  id: number
  at: number
  fn: (...args: unknown[]) => void
  args: unknown[]
  /** For `setInterval`: the time between calls. */
  every?: number
  /** True after `unref()`: the timer does not keep a process alive. */
  loose?: boolean
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

let active: FakeClock | undefined

const abortError = (signal: AbortSignal): Error =>
  Object.assign(new Error('The operation was aborted', { cause: signal.reason }), {
    name: 'AbortError',
    code: 'ABORT_ERR',
  })

/**
 * Replaces the timers and the clocks of the process with a clock
 * that moves only when the test moves it. The real ones come back
 * when the test ends, or at `clock.restore()`.
 *
 * ```ts
 * const clock = fakeClock()
 * const done = spy()
 * setTimeout(done, 1000)
 * await clock.tick(1000)
 * assert.equal(done.calls.length, 1)
 * ```
 */
export const fakeClock = (options: FakeClockOptions = {}): FakeClock => {
  if (active) throw new Error('a fake clock is active. Call restore() on it before the next fakeClock() call.')
  const RealDate = Date
  const start = options.now === undefined ? RealDate.now() : +options.now
  if (!Number.isFinite(start)) throw new TypeError('fakeClock: now must be a number or a Date')
  // Before each change, so that a call after the end of its test
  // changes nothing.
  cleanup(() => {
    if (restored) return
    // A real timer that a test leaves keeps the process alive, which
    // is an error of the file. A fake one must not hide that.
    const left = [...timers.values()].filter(timer => !timer.loose).length
    clock.restore()
    if (left)
      throw new Error(
        `the test ended with ${left} ${left === 1 ? 'timer that waits' : 'timers that wait'} on its fake clock. Clear ${left === 1 ? 'it' : 'them'}, or run ${left === 1 ? 'it' : 'them'} with clock.runAll(). To drop ${left === 1 ? 'it' : 'them'}, call clock.restore().`,
      )
  })
  let now = start
  // The time of `Date` minus `now`. Only set() changes it.
  let offset = 0
  // Above the ID of a real timer, so that a number names only one
  // timer.
  let ids = 2 ** 40
  const timers = new Map<number, Timer>()
  const handles = new WeakSet<object>()

  // As in Node: a time below 1 ms, above the largest time, or not a
  // number, is 1 ms. A time that is text, from code with no types, is
  // its number.
  const time = (ms?: number): number => (+ms! >= 1 && +ms! <= 2 ** 31 - 1 ? +ms! : 1)
  /** The count of timer functions that run now. */
  let moving = 0
  /** The time of a `setTimeout`. */
  const timeout = (ms?: number): number => (options.runZeroSync && !moving && !(+ms! >= 1) ? 0 : time(ms))
  let restored = false
  const add = (fn: unknown, delay: number, args: unknown[], every?: number): Any => {
    if (typeof fn !== 'function') throw new TypeError('The "callback" argument must be of type function')
    const timer: Timer = { id: ++ids, at: now + delay, fn: fn as Timer['fn'], args }
    if (every !== undefined) timer.every = every
    timers.set(timer.id, timer)
    // The form of a Node timer object.
    const handle = {
      ref: () => {
        timer.loose = false
        return handle
      },
      unref: () => {
        timer.loose = true
        return handle
      },
      hasRef: () => !timer.loose,
      refresh: () => {
        timer.at = now + delay
        return handle
      },
      close: () => {
        timers.delete(timer.id)
        return handle
      },
      [Symbol.toPrimitive]: () => timer.id,
      [Symbol.dispose]: () => void timers.delete(timer.id),
    }
    handles.add(handle)
    return handle
  }
  // A handle that is not of this clock is of a real timer, which
  // started before the clock.
  const clear =
    (real: (handle: Any) => void) =>
    (handle: unknown): void => {
      const own = timers.delete(+(handle as number))
      if (!own && !handles.has(handle as object)) real(handle)
    }

  const fakes = {
    setTimeout: (fn: unknown, ms?: number, ...args: unknown[]) => add(fn, timeout(ms), args),
    setInterval: (fn: unknown, ms?: number, ...args: unknown[]) => add(fn, time(ms), args, time(ms)),
    setImmediate: (fn: unknown, ...args: unknown[]) => add(fn, 0, args),
    clearTimeout: clear(realClearTimeout),
    clearInterval: clear(realClearInterval),
    clearImmediate: clear(realClearImmediate),
  }

  /** A promise that a fake timer resolves, as in `node:timers/promises`. */
  const wait = <T>(delay: number, value: T, options?: { signal?: AbortSignal }): Promise<T> =>
    new Promise((resolve, reject) => {
      const signal = options?.signal
      if (signal?.aborted) return reject(abortError(signal))
      const handle = add(() => resolve(value), delay, [])
      signal?.addEventListener(
        'abort',
        () => {
          handle.close()
          reject(abortError(signal))
        },
        { once: true },
      )
    })
  const promiseFakes = {
    setTimeout: (ms?: number, value?: unknown, options?: { signal?: AbortSignal }) => wait(timeout(ms), value, options),
    setImmediate: (value?: unknown, options?: { signal?: AbortSignal }) => wait(0, value, options),
    async *setInterval(ms?: number, value?: unknown, options?: { signal?: AbortSignal }) {
      for (;;) yield await wait(time(ms), value, options)
    },
  }

  // `promisify` of a timer reads its promise form from this key.
  const custom = Symbol.for('nodejs.util.promisify.custom')
  Object.defineProperty(fakes.setTimeout, custom, { value: promiseFakes.setTimeout })
  Object.defineProperty(fakes.setImmediate, custom, { value: promiseFakes.setImmediate })

  const FakeDate = function (this: unknown, ...args: unknown[]) {
    if (!new.target) return new RealDate(now + offset).toString()
    return Reflect.construct(RealDate, args.length ? args : [now + offset], new.target)
  } as unknown as DateConstructor
  Object.setPrototypeOf(FakeDate, RealDate)
  ;(FakeDate as Any).prototype = RealDate.prototype
  FakeDate.now = () => now + offset

  const realPerformanceNow = performance.now
  // A whole number, so that a tick of whole milliseconds moves
  // `performance.now()` by exactly that amount.
  const origin = Math.ceil(realPerformanceNow.call(performance))
  const hrtime = ((previous?: [number, number]): [number, number] => {
    const ms = origin + (now - start)
    const at: [number, number] = [Math.floor(ms / 1e3), Math.round((ms % 1e3) * 1e6)]
    if (!previous) return at
    const nanos = at[1] - previous[1]
    return nanos < 0 ? [at[0] - previous[0] - 1, nanos + 1e9] : [at[0] - previous[0], nanos]
  }) as typeof process.hrtime
  hrtime.bigint = () => BigInt(Math.round((origin + (now - start)) * 1e6))

  // Replaces `object[key]` and returns the function that puts the
  // old value back.
  const undo: (() => void)[] = []
  const replace = (object: Any, key: string, value: unknown): void => {
    const old = Object.getOwnPropertyDescriptor(object, key)
    try {
      Object.defineProperty(object, key, {
        value,
        configurable: true,
        writable: true,
        enumerable: old?.enumerable ?? true,
      })
      // ubq: not measured: the runtimes of the tests permit each change
    } catch {
      // The runtime does not permit a change of this one.
      return
    }
    undo.push(() => {
      if (old) Object.defineProperty(object, key, old)
      else delete object[key]
    })
  }

  for (const [key, fn] of Object.entries(fakes)) replace(globalThis, key, fn)
  replace(globalThis, 'Date', FakeDate)
  replace(performance, 'now', () => origin + (now - start))
  replace(process, 'hrtime', hrtime)
  replace(AbortSignal, 'timeout', (ms: number) => {
    const controller = new AbortController()
    // As the real one, this timer does not keep a process alive.
    add(
      () => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')),
      time(ms),
      [],
    ).unref()
    return controller.signal
  })
  // `import { setTimeout } from 'node:timers'` has its own names.
  // On Bun and Deno, `timers.ts` is in place of the module for the
  // project files. It reads these two objects.
  const timersModule = process.getBuiltinModule('node:timers') as Any
  for (const [key, fn] of Object.entries(fakes)) replace(timersModule, key, fn)
  const promises = process.getBuiltinModule('node:timers/promises') as Any
  for (const [key, fn] of Object.entries(promiseFakes)) replace(promises, key, fn)
  if (promises.scheduler) {
    replace(promises.scheduler, 'wait', (ms: number, options?: { signal?: AbortSignal }) =>
      wait(time(ms), undefined, options),
    )
    replace(promises.scheduler, 'yield', () => wait(0, undefined))
  }
  replace(timersModule, 'promises', promises)
  nodeModule.syncBuiltinESMExports?.()

  /** Lets promise callbacks run. This uses the real event loop. */
  const settle = (): Promise<void> => new Promise(resolve => realSetImmediate(resolve))

  /**
   * The timer that is due first at or before `limit`. With `last`,
   * only a timer that is not newer than the timer with that id.
   */
  const next = (limit: number, last = Infinity): Timer | undefined => {
    let first: Timer | undefined
    for (const timer of timers.values())
      if (timer.id <= last && timer.at <= limit && (!first || timer.at < first.at)) first = timer
    return first
  }
  const run = (timer: Timer): void => {
    now = Math.max(now, timer.at)
    if (timer.every === undefined) timers.delete(timer.id)
    else timer.at += timer.every
    moving++
    try {
      timer.fn(...timer.args)
    } finally {
      moving--
    }
  }

  /** Moves the clock to `target`. Returns the count of timers that ran. */
  const moveTo = async (target: number, last?: number): Promise<number> => {
    let count = 0
    for (let timer = next(target, last); timer; timer = next(target, last)) {
      run(timer)
      count++
      await settle()
    }
    now = target
    return count
  }
  /** As `moveTo`, with no wait. */
  const moveToSync = (target: number, last?: number): number => {
    let count = 0
    for (let timer = next(target, last); timer; timer = next(target, last)) {
      run(timer)
      count++
    }
    now = target
    return count
  }

  /** The time after a tick of `ms`. */
  const after = (ms: number): number => {
    if (restored) throw new Error('the fake clock was restored. Make a new one with fakeClock().')
    if (typeof ms !== 'number' || !(ms >= 0)) throw new TypeError('tick() needs a number of milliseconds, 0 or more')
    return now + ms
  }
  /** The timers of runAll(), in the order of their times. */
  const all = function* (): Generator<Timer> {
    if (restored) throw new Error('the fake clock was restored. Make a new one with fakeClock().')
    let count = 0
    for (let timer = next(Infinity); timer; timer = next(Infinity)) {
      if (++count > 10_000)
        throw new Error(
          'runAll() ran 10000 timers and more timers wait. A timer that starts itself again, or setInterval, never ends. Use tick(ms).',
        )
      yield timer
    }
  }
  /** The milliseconds from now to the last timer that waits. */
  const last = (): number => Math.max(now, ...[...timers.values()].map(timer => timer.at)) - now
  const clock: FakeClock = {
    get now() {
      return now + offset
    },
    get timers() {
      return timers.size
    },
    async tick(ms) {
      const target = after(ms)
      await settle()
      await moveTo(target)
    },
    tickSync(ms) {
      moveToSync(after(ms))
    },
    async next() {
      after(0)
      await settle()
      const timer = next(Infinity)
      return timer ? moveTo(Math.max(now, timer.at), ids) : 0
    },
    nextSync() {
      after(0)
      const timer = next(Infinity)
      return timer ? moveToSync(Math.max(now, timer.at), ids) : 0
    },
    set(time) {
      if (restored) throw new Error('the fake clock was restored. Make a new one with fakeClock().')
      const to = +time
      if (!Number.isFinite(to)) throw new TypeError('set() needs a number of milliseconds since 1970, or a Date')
      offset = to - now
    },
    async runAll() {
      await settle()
      for (const timer of all()) {
        run(timer)
        await settle()
      }
    },
    runAllSync() {
      for (const timer of all()) run(timer)
    },
    runPending() {
      return clock.tick(last())
    },
    runPendingSync() {
      clock.tickSync(last())
    },
    restore() {
      if (restored) return
      restored = true
      active = undefined
      for (let fn = undo.pop(); fn; fn = undo.pop()) fn()
      nodeModule.syncBuiltinESMExports?.()
      timers.clear()
    },
    [Symbol.dispose]() {
      clock.restore()
    },
  }
  active = clock
  return clock
}
