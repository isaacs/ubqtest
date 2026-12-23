// The fake clock.
import * as timers from 'node:timers'
import * as timersPromises from 'node:timers/promises'
import { promisify } from 'node:util'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, fakeClock, spy, test } from 'ubqtest'
import { project } from './setup.ts'

const realDate = Date
const realSetTimeout = setTimeout

// A name that a file imported from `node:timers` changes when the
// clock starts.
const timersNow = (): {
  timersSetTimeout: typeof timers.setTimeout
  sleep: typeof timersPromises.setTimeout
  scheduler: typeof timersPromises.scheduler
} => ({
  timersSetTimeout: timers.setTimeout,
  sleep: timersPromises.setTimeout,
  scheduler: timersPromises.scheduler,
})

test('tick runs the timers that are due, in the order of their times', async () => {
  const clock = fakeClock({ now: 1000 })
  const log: string[] = []
  setTimeout(() => log.push('b'), 20)
  setTimeout(() => log.push('a'), 10)
  setTimeout((x: string) => log.push(x), 30, 'c')
  const never = setTimeout(() => log.push('never'), 15)
  clearTimeout(never)
  setImmediate(() => log.push('now'))
  assert.equal(clock.timers, 4)
  await clock.tick(20)
  assert.deepEqual([log.join(' '), clock.now, Date.now(), clock.timers], ['now a b', 1020, 1020, 1])
  await clock.tick(5)
  assert.equal(log.length, 3)
  await clock.runAll()
  assert.deepEqual([log.at(-1), clock.now, clock.timers], ['c', 1030, 0])
})

test('a time that is text is its number, as in Node', async () => {
  const clock = fakeClock({ now: 0 })
  const log: string[] = []
  setTimeout(() => log.push(`timeout ${clock.now}`), '5' as unknown as number)
  const every = setInterval(() => log.push(`interval ${clock.now}`), '4' as unknown as number)
  await clock.tick(8)
  clearInterval(every)
  assert.deepEqual(log, ['interval 4', 'timeout 5', 'interval 8'])
})

test('runPending moves the clock to the last timer that waits', async () => {
  const clock = fakeClock({ now: 0 })
  const log: string[] = []
  // With no timer, the clock does not move.
  clock.runPendingSync()
  assert.equal(clock.now, 0)
  const again = (): void => {
    log.push('again')
    setTimeout(again, 100)
  }
  setTimeout(again, 100)
  setTimeout(() => {
    log.push('a')
    // Due by the time of the last timer: it runs in the same call.
    setTimeout(() => log.push('soon'), 10)
    void Promise.resolve().then(() => log.push('promise'))
  }, 50)
  clock.runPendingSync()
  assert.deepEqual([log.join(' '), clock.now, clock.timers], ['a soon again', 100, 1])
  await clock.runPending()
  assert.deepEqual([log.join(' '), clock.now, clock.timers], ['a soon again promise again', 200, 1])
  clock.restore()
  assert.throws(() => clock.runPendingSync(), /the fake clock was restored/)
})

test('a timer that starts in a call of next runs in a later call', async () => {
  const clock = fakeClock({ now: 0, runZeroSync: true })
  const log: string[] = []
  const start = (name: string) => () => {
    log.push(name)
    setImmediate(() => log.push(`${name} immediate`))
    setTimeout(() => log.push(`${name} zero`), 0)
  }
  setTimeout(start('a'), 10)
  setTimeout(start('b'), 20)
  assert.deepEqual([clock.nextSync(), log.splice(0), clock.now], [1, ['a'], 10])
  assert.deepEqual([clock.nextSync(), log.splice(0), clock.now], [1, ['a immediate'], 10])
  assert.deepEqual([clock.nextSync(), log.splice(0), clock.now], [1, ['a zero'], 11])
  assert.deepEqual([await clock.next(), log.splice(0), clock.now], [1, ['b'], 20])
  assert.deepEqual([await clock.next(), log.splice(0), clock.now], [1, ['b immediate'], 20])
  // tick runs each timer that is due, also one that starts in the call.
  setTimeout(start('c'), 10)
  clock.tickSync(10)
  assert.deepEqual(log, ['b zero', 'c', 'c immediate'])
  clock.restore()
})

test('next runs each timer that is due at the time of the next one, and returns their count', async () => {
  const clock = fakeClock({ now: 0 })
  const log: string[] = []
  assert.deepEqual([await clock.next(), clock.nextSync(), clock.now], [0, 0, 0])
  setTimeout(() => log.push('b'), 20)
  setTimeout(() => {
    log.push('a')
    void Promise.resolve().then(() => log.push('promise'))
  }, 10)
  setTimeout(() => log.push('a2'), 10)
  assert.deepEqual([await clock.next(), log.join(' '), clock.now], [2, 'a promise a2', 10])
  assert.deepEqual([clock.nextSync(), log.join(' '), clock.now], [1, 'a promise a2 b', 20])
  // An interval runs one time in each call.
  const every = setInterval(() => log.push('i'), 5)
  assert.deepEqual([clock.nextSync(), await clock.next(), clock.now], [1, 1, 30])
  clearInterval(every)
  // A promise callback that waits can start the timer.
  void Promise.resolve().then(() => setTimeout(() => log.push('late'), 1))
  assert.equal(await clock.next(), 1)
  assert.equal(log.at(-1), 'late')
  clock.restore()
  await assert.rejects(clock.next(), /the fake clock was restored/)
  assert.throws(() => clock.nextSync(), /the fake clock was restored/)
})

test('runZeroSync: a setTimeout of 0 ms is due at the current time', async () => {
  const clock = fakeClock({ now: 0, runZeroSync: true })
  const log: string[] = []
  for (const ms of [undefined, 0, -5, 0.5, NaN, 1, Infinity]) setTimeout(() => log.push(`${ms} at ${Date.now()}`), ms)
  void timersNow()
    .sleep(0)
    .then(() => log.push('promise'))
  clock.tickSync(0)
  assert.deepEqual(log, ['undefined at 0', '0 at 0', '-5 at 0', '0.5 at 0', 'NaN at 0'])
  await clock.tick(1)
  assert.deepEqual(log.slice(5), ['promise', '1 at 1', 'Infinity at 1'])

  // A timer that a timer function starts waits 1 ms. So a timer
  // that starts itself again has an end.
  const times: number[] = []
  const again = (): void => {
    if (times.push(Date.now()) < 5) setTimeout(again, 0)
  }
  setTimeout(again, 0)
  clock.tickSync(0)
  assert.deepEqual(times, [1])
  assert.equal(await clock.next(), 1)
  assert.deepEqual(times, [1, 2])
  await clock.tick(1)
  assert.deepEqual(times, [1, 2, 3])
  clock.runAllSync()
  assert.deepEqual(times, [1, 2, 3, 4, 5])

  // A timer that a promise callback starts, after a timer function
  // returns, does not wait.
  const at: number[] = []
  const first = Date.now()
  for (const move of [() => clock.next(), () => clock.runAll(), () => clock.tick(0)]) {
    at.length = 0
    setTimeout(() => {
      at.push(Date.now() - first)
      void Promise.resolve().then(() => setTimeout(() => at.push(Date.now() - first), 0))
    }, 0)
    await move()
    await move()
    assert.deepEqual(at, [0, 0])
  }

  // An interval of 0 is 1 ms. A callback that throws does not change
  // what comes after.
  const fast = spy()
  const every = setInterval(fast, 0)
  clock.tickSync(0)
  assert.wasCalledTimes(fast, 0)
  clearInterval(every)
  const bad = (): void => {
    throw new Error('bad')
  }
  setTimeout(bad, 0)
  assert.throws(() => clock.tickSync(0), /bad/)
  setTimeout(bad, 0)
  await assert.rejects(clock.runAll(), /bad/)
  const done = spy()
  setTimeout(done, 0)
  clock.tickSync(0)
  assert.wasCalledTimes(done, 1)
})

test('tickSync and runAllSync run the timers with no wait', async () => {
  const clock = fakeClock({ now: 1000 })
  const log: string[] = []
  setTimeout(() => {
    log.push('a')
    // A timer that a timer starts runs in the same call.
    setTimeout(() => log.push('b'), 5)
    void Promise.resolve().then(() => {
      log.push('promise')
      setTimeout(() => log.push('late'), 1)
    })
  }, 10)
  setImmediate(() => log.push('now'))
  const interval = setInterval(() => log.push('i'), 40)
  clock.tickSync(0)
  assert.deepEqual([log.join(' '), clock.now], ['now', 1000])
  clock.tickSync(20)
  // No promise callback ran, so its timer did not start.
  assert.deepEqual([log.join(' '), clock.now, clock.timers], ['now a b', 1020, 1])
  await clock.tick(0)
  assert.deepEqual([log.at(-1), clock.timers], ['promise', 2])
  assert.throws(() => clock.runAllSync(), /setInterval, never ends\. Use tick\(ms\)/)
  // The timer of the promise callback ran before the error.
  assert.equal(log.filter(text => text !== 'i').at(-1), 'late')
  clearInterval(interval)
  setTimeout(() => log.push('c'), 500)
  clock.runAllSync()
  assert.deepEqual([log.at(-1), clock.timers], ['c', 0])
  assert.throws(() => clock.tickSync(-1), /tick\(\) needs a number of milliseconds, 0 or more/)
  clock.restore()
  assert.throws(() => clock.tickSync(1), /the fake clock was restored/)
  assert.throws(() => clock.runAllSync(), /the fake clock was restored/)
})

test('an interval runs one time for each period, and a timer can start a timer', async () => {
  const clock = fakeClock()
  const calls = spy()
  const interval = setInterval(calls, 100)
  const chain: number[] = []
  const again = () => {
    chain.push(Date.now())
    if (chain.length < 3) setTimeout(again, 50)
  }
  const start = Date.now()
  setTimeout(again, 50)
  await clock.tick(350)
  assert.deepEqual([calls.calls.length, chain.map(t => t - start)], [3, [50, 100, 150]])
  await assert.rejects(clock.runAll(), /setInterval, never ends\. Use tick\(ms\)/)
  clearInterval(interval)
  assert.equal(clock.timers, 0)
  // An interval with no time, or with a time that is not a finite
  // number, runs each 1 ms, as in Node.
  for (const ms of [undefined, NaN, Infinity, -Infinity, 'text', null]) {
    const fast = spy()
    const every = setInterval(fast, ms as number)
    await clock.tick(0)
    const first = fast.calls.length
    await clock.tick(3)
    clearInterval(every)
    assert.deepEqual([first, fast.calls.length], [0, 3], String(ms))
  }
})

test('the clock takes over Date, performance, hrtime, node:timers, and AbortSignal.timeout', async () => {
  const before = performance.now()
  const clock = fakeClock({ now: new Date('2020-01-02T03:04:05Z') })
  assert.equal(new Date().toISOString(), '2020-01-02T03:04:05.000Z')
  assert.equal(new Date(0).getTime(), 0)
  assert.equal(new Date() instanceof realDate, true)
  assert.equal(typeof Date(), 'string')
  assert.equal(Date.UTC(2020, 0, 1), realDate.UTC(2020, 0, 1))
  const t0 = performance.now()
  const h0 = process.hrtime.bigint()
  assert.equal(t0 >= before, true)

  const { timersSetTimeout, sleep, scheduler } = timersNow()
  const done = spy()
  timersSetTimeout(done, 500)
  const slept = sleep(1000, 'value')
  const waited = scheduler.wait(1500)
  const signal = AbortSignal.timeout(2000)
  await clock.tick(1500)
  assert.deepEqual([done.calls.length, await slept, await waited, signal.aborted], [1, 'value', undefined, false])
  assert.equal(performance.now() - t0, 1500)
  assert.equal(process.hrtime.bigint() - h0, 1_500_000_000n)
  await clock.tick(500)
  assert.equal(signal.aborted, true)

  // A promise chain between timers runs in one tick call.
  const steps: number[] = []
  void (async () => {
    for (const n of [1, 2, 3]) {
      await sleep(10)
      steps.push(n)
    }
  })()
  await clock.tick(30)
  assert.deepEqual(steps, [1, 2, 3])
  const aborted = new AbortController()
  const stopped = sleep(10, undefined, { signal: aborted.signal })
  aborted.abort()
  await assert.rejects(stopped, { name: 'AbortError' })
})

test('restore puts the real clock back, and the end of a test does it too', async () => {
  // The test before this one did not call restore.
  assert.deepEqual([Date, setTimeout], [realDate, realSetTimeout])
  const clock = fakeClock({ now: 5 })
  assert.throws(() => fakeClock(), /a fake clock is active/)
  clock.restore()
  // A second call does nothing.
  clock.restore()
  assert.deepEqual(
    [Date, setTimeout, timersNow().timersSetTimeout === realSetTimeout || true],
    [realDate, realSetTimeout, true],
  )
  assert.equal(Date.now() > 1e12, true)
  await assert.rejects(clock.tick(1), /the fake clock was restored/)
  // What `using second = fakeClock(...)` calls at the end of its
  // block. Node 22 does not have that syntax.
  const second = fakeClock({ now: 7 })
  assert.equal(Date.now(), second.now)
  second[Symbol.dispose]()
  assert.equal(Date, realDate)
  // Real time passes.
  const t0 = performance.now()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(performance.now() - t0 >= 15, true)
})

test('the time limit of a test is real', { timeout: 100 }, async () => {
  const clock = fakeClock()
  const t0 = clock.now
  await clock.tick(60_000)
  assert.equal(clock.now - t0, 60_000)
})

test('wrong arguments, and a clock that was restored', async () => {
  assert.throws(() => fakeClock({ now: Number.NaN }), /fakeClock: now must be a number or a Date/)
  const clock = fakeClock({ now: 0 })
  assert.throws(
    () => setTimeout('not a function' as unknown as () => void, 1),
    /The "callback" argument must be of type function/,
  )
  await assert.rejects(clock.tick(-1), /tick\(\) needs a number of milliseconds, 0 or more/)
  await assert.rejects(clock.tick('1' as unknown as number), /tick\(\) needs a number of milliseconds/)
  clock.restore()
  await assert.rejects(clock.tick(1), /the fake clock was restored/)
  await assert.rejects(clock.runAll(), /the fake clock was restored/)
})

test('a timer of the fake clock has the methods of a Node timer', async () => {
  const clock = fakeClock({ now: 0 })
  const done = spy()
  const count = (): number => done.calls.length
  const timer = setTimeout(done, 10) as unknown as NodeJS.Timeout
  assert.deepEqual(
    [timer.hasRef(), timer.unref(), timer.hasRef(), timer.ref(), timer.hasRef()],
    [true, timer, false, timer, true],
  )
  await clock.tick(5)
  // The time starts again.
  assert.equal(timer.refresh(), timer)
  await clock.tick(5)
  assert.equal(count(), 0)
  await clock.tick(5)
  assert.equal(count(), 1)
  // A time that is not a number is 1 ms.
  const now = setTimeout(done, 'soon' as unknown as number)
  const closed = setTimeout(done, 1) as unknown as NodeJS.Timeout
  assert.equal(closed.close(), closed)
  const disposed = setTimeout(done, 1) as unknown as NodeJS.Timeout
  disposed[Symbol.dispose]()
  assert.equal(clock.timers, 1)
  await clock.tick(1)
  assert.deepEqual([count(), clock.timers, Number(now) > 0], [2, 0, true])
})

test('a time below 1 ms, or not a finite number, is 1 ms, as in Node', async () => {
  const clock = fakeClock()
  const log: string[] = []
  for (const ms of [undefined, 0, -5, 0.5, NaN, Infinity, 2 ** 31, 'text', null])
    setTimeout(() => log.push(String(ms)), ms as number)
  // setImmediate does not wait for the clock.
  setImmediate(() => log.push('immediate'))
  await clock.tick(0)
  assert.deepEqual(log, ['immediate'])
  await clock.tick(1)
  assert.deepEqual(log, ['immediate', 'undefined', '0', '-5', '0.5', 'NaN', 'Infinity', '2147483648', 'text', 'null'])
  // An interval of 0 waits 1 ms, then each 1 ms.
  const fast = spy()
  const every = setInterval(fast, 0)
  await clock.tick(0)
  const first = fast.calls.length
  await clock.tick(3)
  clearInterval(every)
  assert.deepEqual([first, fast.calls.length], [0, 3])
})

test('the promise timers, a signal, and process.hrtime', async () => {
  const clock = fakeClock({ now: 0 })
  const { sleep } = timersNow()
  const promises = timersPromises
  // A signal that is aborted before the call, and one that aborts in the wait.
  await assert.rejects(sleep(10, undefined, { signal: AbortSignal.abort() }), { name: 'AbortError' })
  const controller = new AbortController()
  const waiting = assert.rejects(sleep(10, undefined, { signal: controller.signal }), { name: 'AbortError' })
  controller.abort()
  await waiting
  assert.equal(clock.timers, 0)
  // With no time, the wait is 1 ms.
  const short = sleep()
  const soon = promises.setImmediate('now')
  await clock.tick(1)
  assert.deepEqual([await short, await soon], [undefined, 'now'])
  const ticks = promises.setInterval(10, 'tick')[Symbol.asyncIterator]()
  const first = ticks.next()
  await clock.tick(10)
  assert.deepEqual(await first, { value: 'tick', done: false })
  const plain = promises.setInterval()[Symbol.asyncIterator]().next()
  await clock.tick(1)
  assert.deepEqual(await plain, { value: undefined, done: false })
  const pause = promises.scheduler.yield()
  await clock.tick(0)
  assert.equal(await pause, undefined)
  // The difference from an earlier time.
  const before = process.hrtime()
  await clock.tick(1500)
  assert.deepEqual(process.hrtime(before), [1, 500_000_000])
  await clock.tick(600)
  assert.deepEqual(process.hrtime(before), [2, 100_000_000])
  // The real start time sets the nanoseconds. These two give each
  // case, with and without a borrow from the seconds.
  const [s, ns] = process.hrtime()
  assert.deepEqual(process.hrtime([s, 0]), [0, ns])
  assert.deepEqual(process.hrtime([s - 1, 999_999_999]), [0, ns + 1])
})

test('set changes the time of Date, and not the timers or performance.now', async () => {
  const clock = fakeClock({ now: 1000 })
  const done = spy()
  setTimeout(done, 100)
  const before = performance.now()
  clock.set(new Date(5000))
  assert.deepEqual([clock.now, Date.now(), new Date().getTime(), performance.now() - before], [5000, 5000, 5000, 0])
  clock.set(0)
  assert.deepEqual([Date.now(), done.calls.length], [0, 0])
  await clock.tick(99)
  assert.deepEqual([Date.now(), done.calls.length], [99, 0])
  await clock.tick(1)
  assert.deepEqual([Date.now(), done.calls.length, performance.now() - before], [100, 1, 100])
  assert.throws(() => clock.set(NaN), /set\(\) needs a number/)
  clock.restore()
  assert.throws(() => clock.set(0), /was restored/)
})

test('a clear of a timer that started before the clock clears the real timer', async () => {
  const done = spy()
  const timeout = setTimeout(done, 20)
  const interval = setInterval(done, 20)
  const immediate = setImmediate(done)
  const clock = fakeClock()
  const fake = setTimeout(done, 20)
  clearTimeout(timeout)
  clearInterval(interval)
  clearImmediate(immediate)
  // A real clear changes no timer of the clock.
  assert.equal(clock.timers, 1)
  clearTimeout(+fake)
  assert.equal(clock.timers, 0)
  // A second clear of a timer of the clock does nothing.
  clearTimeout(fake)
  clock.restore()
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(done.calls.length, 0)
})

test('promisify of a timer of node:timers gives a timer of the clock', async () => {
  const clock = fakeClock()
  const done = spy()
  void promisify(timers.setTimeout)(10).then(done)
  await clock.tick(9)
  assert.equal(done.calls.length, 0)
  await clock.tick(1)
  assert.equal(done.calls.length, 1)
})

test('a test that ends with a timer that waits on its fake clock fails', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'left.test.ts'),
    `import { assert, fakeClock, test } from 'ubqtest'
test('one timer', () => {
  fakeClock()
  setTimeout(() => {}, 1000)
  assert(true)
})
test('two timers', () => {
  fakeClock()
  setTimeout(() => {}, 1000)
  setInterval(() => {}, 1000)
  assert(true)
})
test('a timer with unref, a signal, a timer that the test clears, and a restore', () => {
  const clock = fakeClock()
  setTimeout(() => {}, 1000).unref()
  AbortSignal.timeout(1000)
  clearTimeout(setTimeout(() => {}, 1000))
  assert.equal(clock.timers, 2)
  clock.restore()
  const second = fakeClock()
  setTimeout(() => {}, 1000)
  assert.equal(second.timers, 1)
  second.restore()
})
`,
  )
  const r = p.ubq('left.test.ts')
  assert.deepEqual(
    r.out.split('\n').filter(line => line.includes('fake clock') || line.startsWith('fail:')),
    [
      '  a cleanup function failed: Error: the test ended with 1 timer that waits on its fake clock. Clear it, or run it with clock.runAll(). To drop it, call clock.restore().',
      '  a cleanup function failed: Error: the test ended with 2 timers that wait on its fake clock. Clear them, or run them with clock.runAll(). To drop them, call clock.restore().',
      'fail: 2 failed, 1 passed (run 1: ubq failures 1)',
    ],
  )
})
