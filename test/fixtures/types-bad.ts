// Each call here must be a compile error. See test/types.ts.
import { assert, isMatch, mockImport, spy, spyOn, test } from 'ubqtest'
import { parse } from './src/shape.ts'

test.skip('x', () => {})
test.only('x', () => {})
test.todo('x')
test.each([1])('x', () => {})
test('types', () => {
  assert.ok(parse('c'))
  assert.strictEqual(1, 1)
  assert.deepStrictEqual(1, 1)
  assert.equal(parse('c')?.kind, 'triangle')
  assert.deepEqual(parse('c'), { kind: 'circle', r: '1' })
  assert.throws(() => parse('c'))
  assert.match(parse('c'), { r: 'one' })
  const shape = parse('c')
  shape.kind
})
test('mocks', async () => {
  await mockImport(() => import('./src/greet.ts'), [
    [() => import('./src/db.ts'), { fetchUser: async (id: string) => ({ id: 1, name: 'x' }) }],
  ])
  await mockImport(() => import('./src/greet.ts'), [
    [() => import('./src/db.ts'), { nope: 1 }],
  ])
  spyOn({ n: 1, f: () => 1 }, 'n')
  spyOn({ n: 1, f: () => 1 }, 'f', () => 'one')
})
test('patterns', async () => {
  const cb = (a: string) => a.length
  assert.match({ cb }, { cb })
  assert.match({ cb } as unknown, { cb })
  assert.match({ cb } as unknown, { list: [{ at: new Date(), cb }] })
  assert.match({ n: 1 }, { n: (v: number) => v > 0 })
  assert.match({ n: 1 }, { n: (v: unknown) => v })
  assert.throws(() => {}, { cb })
  await assert.rejects(Promise.resolve(), { cb })
  await assert.eventually(() => 1 as unknown, { cb })
})
test('isMatch', () => {
  isMatch({ n: 1 }, { n: (v: number) => v > 0 })
  isMatch({ n: 1 }, { m: 1 })
})
test.fails('x', () => {})
test('spy assertions', () => {
  const s = spy((a: string) => a)
  assert.wasCalledWith(s, [1])
  assert.wasCalledTimes(() => {}, 1)
  const cb = (a: string) => a.length
  assert.wasCalledWith(s, ['a', cb])
  assert.match([cb] as unknown, [cb, cb] as ((a: string) => number)[])
})
