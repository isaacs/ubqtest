// The types reject wrong calls, and the compile error names the fix.
import { spawnSync } from 'node:child_process'
import { any, assert, type MockOf, type Pattern, type Spy, spy, spyOn, test } from 'ubqtest'

const root = new URL('..', import.meta.url)
// The `tsc` command file is a JavaScript program. Windows cannot
// start it with no runtime. Node, and not the runtime of this test:
// the command starts a program for the CPU of its runtime.
const tsc = (...args: string[]) =>
  spawnSync('node', ['node_modules/typescript/bin/tsc', '--pretty', 'false', ...args], {
    cwd: root,
    encoding: 'utf8',
  })

test('the project has no compile errors', () => {
  assert.equal(tsc().stdout, '')
})

const r = tsc('-p', 'test/fixtures/tsconfig.bad.json')
const errors = r.stdout.split('\n').filter(l => /^\S.*error TS/.test(l))

test('each wrong call in types-bad.ts is a compile error', () => {
  const lines = errors.map(l => +/\((\d+),/.exec(l)![1]!)
  assert.deepEqual(
    lines,
    [
      5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 18, 22, 25, 27, 28, 32, 33, 34, 35, 36, 37, 38, 39, 42, 43, 45, 48, 49,
      51, 52,
    ],
  )
})

test('the error for a wrong guess names the fix', () => {
  for (const hint of [
    'Use test(name, { skip: \\"reason\\" }, fn)',
    'ubq has no .only. Select tests on the command line: ubq <file>:<line>',
    'Use a for loop around test()',
    'Use test(name, { fails: \\"reason\\" }, fn)',
    'Use assert(value)',
    'Use assert.equal (it is always strict)',
    'Use assert.deepEqual (it is always strict)',
    'A function in a pattern must be (value: unknown) => boolean. To compare a function as a value, use any.deepEqual(fn)',
  ])
    assert(r.stdout.includes(hint), hint)
})

test('a wrong mock of mockImport is an error at the mock, not at the module under test', () => {
  assert(!r.stdout.includes('No overload matches this call'), r.stdout)
  assert.match(r.stdout, /types-bad\.ts\(22,37\): error TS2322: Type '\(id: string\) => /)
})

// The project compile check above also checks the types in these
// tests.
test('a mock object can leave out keys in an object of an export', () => {
  const mock: MockOf<{ config: { db: { host: string; port: number }; name: string }; go: (n: number) => string }> = {
    config: { db: { port: 1 } },
  }
  assert.deepEqual(mock, { config: { db: { port: 1 } } })
})

test('a mock with a spread of a module that has an export of a DOM type', () => {
  // The type of a DOM object has itself in it at each depth.
  const real = { WINDOW: globalThis as typeof globalThis & Window, id: (n: number) => n }
  const mock: MockOf<typeof real> = { ...real, id: spy(real.id) }
  assert.equal(mock.WINDOW, real.WINDOW)
})

test('assert.equal does not narrow: a second check of a value that the code changed is not a type error', () => {
  const state: { owner?: number; kind: 'new' | 'done' } = { kind: 'new' }
  const run = (): void => {
    state.owner = 5
    state.kind = 'done'
  }
  assert.equal(state.owner, undefined)
  assert.equal(state.kind, 'new')
  run()
  assert.equal(state.owner, 5)
  assert.equal(state.kind, 'done')
  // A truthy check narrows.
  const shape = { kind: 'circle', r: 2 } as { kind: 'circle'; r: number } | { kind: 'square'; side: number }
  assert(shape.kind === 'circle')
  const r: number = shape.r
  assert.equal(r, 2)
})

test('a spy with no implementation takes any arguments, and fits a typed callback', () => {
  const counted = spy()
  counted(1, 'x')
  assert.deepEqual(counted.calls.at(-1)?.args, [1, 'x'])
  type Send = (event: { id: string }, retries: number) => { id: string } | null
  const options: { send: Send } = { send: spy(event => event) }
  assert.deepEqual(options.send({ id: 'a' }, 1), { id: 'a' })
  const send = spy()
  const typed: { send: Send } = { send }
  typed.send({ id: 'a' }, 1)
  assert.deepEqual(send.calls[0]?.args, [{ id: 'a' }, 1])
})

// A JSON type has itself in it, in an array and in an object.
type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

test('a pattern for a value of a recursive JSON type', () => {
  const body: Json = JSON.parse('{"xs":[{"a":1}],"n":2}')
  assert.match(body, { xs: [{ a: 1 }] })
  assert.match(body, { xs: [{ a: (v: unknown) => v === 1 }], n: 2 })
  assert.matchOnly(body, { xs: [{ a: 1 }], n: (v: unknown) => v === 2 })
  const list: Json = [1, 'a']
  assert.match(list, [1, /a/])
  // A tuple has a pattern for each place.
  const pair: [number, { name: string }] = [1, { name: 'ann' }]
  assert.match(pair, [1, { name: /^a/ }])
})

test('an array in the arguments of wasCalledWith, and a pattern in a variable', () => {
  const s = spy((names: string[]): void => void names)
  s(['a', 'b'])
  assert.wasCalledWith(s, [['a', 'b']])
  assert.wasCalledWith(s, [[/a/, any.string]])
  const one = spy((_names: string | string[]) => {})
  one(['a'])
  assert.wasCalledWith(one, [['a']])
  const optional = spy((_names?: readonly string[]) => {})
  optional(['a'])
  assert.wasCalledWith(optional, [['a']])
  assert.match([['a']] as [string[]], [['a']])
  const pattern: Pattern<[string[]]> = [['a', 'b']]
  assert.wasCalledWith(s, pattern)
  const list: Pattern<Json[]> = [1]
  assert.match([1] as Json[], list)
})

test('wasCalledWith takes more arguments than the spy has parameters', () => {
  const beforeSend = spy(() => null)
  ;(beforeSend as (...args: unknown[]) => null)({ id: 1 }, { hint: true })
  assert.wasCalledWith(beforeSend, [any.objectWith({ id: 1 }), any.object])
  const send = spy((to: string, retries?: number) => to.length + (retries ?? 0))
  ;(send as (...args: unknown[]) => number)('ann', 1, { more: true })
  assert.wasCalledWith(send, [/^a/, 1, { more: true }])
})

test('the args of a call have the types of the parameters, then unknown', () => {
  const send = spy((event: { id: string }, retries?: number) => event.id.length + (retries ?? 0))
  ;(send as (...args: unknown[]) => number)({ id: 'ann' }, 2, 'more')
  const [call] = send.calls
  assert(call)
  assert.equal(call.args[0].id, 'ann')
  assert.type<typeof call.args, [event: { id: string }, retries?: number, ...unknown[]]>()
  assert.deepEqual(call.args, [{ id: 'ann' }, 2, 'more'])
  // A rest parameter has the type of each argument after it.
  const rest = spy((...names: string[]) => names.length)
  assert.type<(typeof rest.calls)[0]['args'], string[]>()
  // A spy with no type.
  const free = spy()
  assert.type<(typeof free.calls)[0]['args'], unknown[]>()
  const results = spy.results(1)
  assert.type<(typeof results.calls)[0]['args'], unknown[]>()
  // Overloads with different parameters.
  const on = spy() as unknown as Spy<{ (hook: 'flush', fn: () => void): void; (hook: 'close'): void }>
  assert.type<(typeof on.calls)[0]['args'], unknown[]>()
})

test('spyOn takes a method whose type has undefined in it', () => {
  const hooks: { before: ((n: number) => number) | undefined; after?: (n: number) => number } = {
    before: n => n,
    after: n => n,
  }
  const before = spyOn(hooks, 'before')
  const after = spyOn(hooks, 'after', n => n + 1)
  assert.equal(hooks.before?.(1), 1)
  assert.equal(hooks.after?.(1), 2)
  assert.wasCalledWith(before, [1])
  assert.wasCalledWith(after, [1])
})

// A union of tuples with unions of tuples in them, as the envelope
// type of an event transport is.
type Item<T extends string, P> = [{ type: T; length?: number }, P]
type Envelope<H, I> = [H, I[]]
type Body = { level?: 'info' | 'error'; message?: string; tags?: { [key: string]: string | number } }
type Sent =
  | Envelope<{ id?: string; at?: string }, Item<'event', Body> | Item<'file', string | Uint8Array> | Item<'note', Body>>
  | Envelope<{ at?: string }, Item<'session', { sid: string }> | Item<'sessions', { attrs: string[] }>>
  | Envelope<{ at?: string }, Item<'report', { discarded: { reason: string; n: number }[] }>>
  | [{ id?: string }, [Item<'replay', Body>, Item<'recording', string | Uint8Array>]]

test('the type check of a wasCalledWith pattern for a large union of tuples is fast', () => {
  const send = spy((sent: Sent) => sent)
  send([{ id: 'a' }, [[{ type: 'note' }, { level: 'info' }]]])
  assert.wasCalledWith(send, [[{ id: 'a' }, [[{ type: 'note' }, { level: 'info' }]]]])
})

test('any.objectWith takes a value of an interface type', () => {
  interface Options {
    org?: string
    disable?: boolean
  }
  const options: Options = { org: 'a' }
  assert.matchOnly({ org: 'a', more: 1 }, any.objectWith(options))
})

test('rejects takes a PromiseLike, and gives a value that is not an Error', async () => {
  const later: PromiseLike<number> = {
    // oxlint-disable-next-line unicorn/no-thenable
    then: (_, no) => Promise.reject(new TypeError('no')).then(undefined, no),
  }
  assert.equal((await assert.rejects(later, TypeError)).message, 'no')
  await assert.rejects(() => later, /^no$/)
  // A RegExp tests the text of a value that is not an Error.
  const FULL = Symbol('full')
  const value: unknown = await assert.rejects(Promise.reject(FULL), /^Symbol\(full\)$/)
  assert.equal(value, FULL)
})

test('rejects with no expected value gives the reason, as unknown', async () => {
  const reason = await assert.rejects(Promise.reject('stopped'))
  assert.type<typeof reason, unknown>()
  assert.equal(reason, 'stopped')
  assert.equal(await assert.rejects(() => Promise.reject(7)), 7)
  // An expected value of undefined is not that form.
  assert.throws(
    () => assert.rejects(Promise.resolve(), undefined as unknown as RegExp),
    /needs the expected error as its second argument/,
  )
})

test('assert.rejects and assert.throws take a class that is not an Error class', async () => {
  class Redirect {
    to: string
    constructor(to: string) {
      this.to = to
    }
  }
  const value = await assert.rejects(Promise.reject(new Redirect('/login')), Redirect)
  assert(value instanceof Redirect)
  assert.throws(() => {
    throw new Redirect('/')
  }, Redirect)
})
