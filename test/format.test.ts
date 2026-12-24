// Values as text, and the differences between two values, for the
// report of a failed assertion.
import { runInNewContext } from 'node:vm'
import { assert, test } from 'ubqtest'
import { diffDeep, diffEqual, equalDeep, show, showDiffs } from '../src/format.ts'

test('show cuts a long text, and gives an error with no stack', () => {
  const long = show(
    'x'
      .repeat(5)
      .split('')
      .map(() => 'y'.repeat(900)),
  )
  assert.match(long, /… \(\d+ more characters\)$/)
  assert.equal(long.indexOf('…'), 4000)
  assert.equal(show(new TypeError('bad')), 'TypeError: bad')
  // A value with many levels: few characters, and many lines.
  const deep = Array.from({ length: 30 }, (_, id) => ({ id, in: { text: 'x'.repeat(70) } }))
  for (const [text, lines] of [
    [show(deep), 41],
    [show(deep, 12), 13],
  ] as const) {
    assert.equal(text.split('\n').length, lines)
    assert.match(text, /\n… \(\d+ more lines\)$/)
  }
})

test('diffEqual says why two values are not the same', () => {
  // A long text: the place of the first difference.
  const a = 'a'.repeat(50) + 'X' + 'b'.repeat(10)
  const e = 'a'.repeat(50) + 'Y' + 'b'.repeat(10)
  assert.deepEqual(diffEqual(a, e), {
    path: '',
    actual: JSON.stringify('a'.repeat(20) + 'X' + 'b'.repeat(10)),
    expected: JSON.stringify('a'.repeat(20) + 'Y' + 'b'.repeat(10)),
    note: 'first difference at index 50; text shown from index 30',
  })
  assert.deepEqual(diffEqual('a', 'b'), { path: '', actual: "'a'", expected: "'b'" })
  assert.deepEqual(diffEqual('ab', 'a'), { path: '', actual: "'ab'", expected: "'a'" })
  // A space that is not ASCII, and a character with no width.
  assert.deepEqual(diffEqual('a b', 'a\u00a0b'), { path: '', actual: '"a b"', expected: '"a\\u00a0b"' })
  assert.deepEqual(diffEqual('a\u200bb', 'ab'), { path: '', actual: '"a\\u200bb"', expected: '"ab"' })
  assert.deepEqual(diffEqual('x'.repeat(50) + '\u00a0', 'x'.repeat(50) + ' '), {
    path: '',
    actual: `"${'x'.repeat(20)}\\u00a0"`,
    expected: `"${'x'.repeat(20)} "`,
    note: 'first difference at index 50; text shown from index 30',
  })
  assert.equal(diffEqual(null, {}).note, 'types differ: null and Object')
  assert.equal(diffEqual(Object.create(null), {}).note, 'types differ: null-prototype object and Object')
  assert.equal(
    diffEqual({ a: 1 }, { a: 1 }).note,
    'same content, but not the same object. Use assert.deepEqual to compare content.',
  )
  assert.equal(diffEqual(0, -0).note, undefined)
  // Two symbols with the same description.
  assert.equal(
    diffEqual(Symbol('s'), Symbol('s')).note,
    'the values print the same, but Object.is finds them different',
  )
})

test('diffDeep gives the path to each difference', () => {
  const diffs = (a: unknown, e: unknown, partial = false): string[] =>
    diffDeep(a, e, partial).diffs.map(d => `${d.path}: ${d.actual} / ${d.expected}${d.note ? ` (${d.note})` : ''}`)
  // Arrays of different lengths, and a key that is not a name.
  assert.deepEqual(diffs({ 'a-b': [1, 2, 3], c: 1 }, { 'a-b': [1, 9], d: 2 }), [
    '["a-b"].length: 3 / 2',
    '["a-b"][1]: 2 / 9',
    '["a-b"][2]: 3 / (missing)',
    '.c: 1 / (missing)',
    '.d: (missing) / 2',
  ])
  assert.deepEqual(diffs([1], [1, 2]), ['.length: 1 / 2', '[1]: (missing) / 2'])
  // A Map, by key.
  assert.deepEqual(
    diffs(
      new Map([
        ['a', 1],
        ['b', 2],
      ]),
      new Map([
        ['a', 9],
        ['c', 3],
      ]),
    ),
    [".get('a'): 1 / 9", ".get('b'): 2 / (missing)", ".get('c'): (missing) / 3"],
  )
  // Objects of two classes, and two dates.
  class A {}
  class B {}
  assert.deepEqual(diffs(new A(), new B()), [': A {} / B {} (types differ: A and B)'])
  // A value of a different context: equal content, and a class with the same name.
  const far = runInNewContext('({ list: [1], at: { a: 1 } })') as { list: number[]; at: object }
  const note = (name: string): string =>
    `prototypes differ: the two have the class name ${name}, from two contexts (node:vm, a frame, a worker) or from two instances of a module. To compare the content and not the prototypes, use assert.matchOnly`
  assert.deepEqual(diffs(far.list, [1]), [`: [ 1 ] / [ 1 ] (${note('Array')})`])
  assert.deepEqual(diffs({ at: far.at }, { at: { a: 1 } }), [`.at: { a: 1 } / { a: 1 } (${note('Object')})`])
  // The fix that the note names.
  assert.deepEqual(diffDeep(far, { list: [1], at: { a: 1 } }, 'only').diffs, [])
  // In a pattern, a class instance that is not the same class.
  assert.deepEqual(diffDeep(new A(), new B(), true).diffs[0]?.note, 'types differ: A and B')
  // An object with no prototype equals a plain object.
  assert.deepEqual(diffs({ at: Object.create(null) }, { at: {} }), [])
  assert.deepEqual(diffs({ at: Object.assign(Object.create(null), { a: 1 }) }, { at: { a: 2 } }), ['.at.a: 1 / 2'])
  assert.deepEqual(diffs(new Date(0), new Date(1)), [': 1970-01-01T00:00:00.000Z / 1970-01-01T00:00:00.001Z'])
  assert.deepEqual(diffs(new Set([1]), new Set([1])), [])
  // An object that has itself in it is compared one time.
  const loop: { self?: unknown; n: number } = { n: 1 }
  loop.self = loop
  const other: { self?: unknown; n: number } = { n: 2 }
  other.self = loop
  assert.deepEqual(diffs(loop, other), ['.n: 1 / 2'])
  // A pattern: a RegExp for a string, and extra keys are fine.
  assert.deepEqual(diffs({ name: 'abc', more: 1 }, { name: /^x/ }, true), [".name: 'abc' / /^x/"])
  assert.deepEqual(diffs({ name: 'abc' }, { name: /^a/ }, true), [])
})

test('a list that is the other list with more elements at one place shows only those elements', () => {
  const only = (list: string): string => `the other elements are equal. This one is only in the ${list} list.`
  // At the start: each index has a different element.
  assert.deepEqual(diffDeep(['x', 'a', 'b', 'c'], ['a', 'b', 'c']).diffs, [
    { path: '.length', actual: '4', expected: '3' },
    { path: '[0]', actual: "'x'", expected: '(missing)', note: only('actual') },
  ])
  // Two elements: the note is on the first.
  assert.deepEqual(
    diffDeep(['a', 'x', 'y', 'b'], ['a', 'b']).diffs.map(d => [d.path, d.note]),
    [
      ['.length', undefined],
      ['[1]', 'the other elements are equal. The elements from this index to 2 are only in the actual list.'],
      ['[2]', undefined],
    ],
  )
  // In the middle. Elements at the end have no note.
  assert.deepEqual(diffDeep({ list: [{ a: 1 }, { c: 3 }] }, { list: [{ a: 1 }, { b: 2 }, { c: 3 }] }).diffs, [
    { path: '.list.length', actual: '2', expected: '3' },
    { path: '.list[1]', actual: '(missing)', expected: '{ b: 2 }', note: only('expected') },
  ])
  assert.deepEqual(
    diffDeep([1], [1, 2, 3]).diffs.map(d => [d.path, d.note]),
    [
      ['.length', undefined],
      ['[1]', undefined],
      ['[2]', undefined],
    ],
  )
  // A second difference: each index, as for lists of one length.
  assert.deepEqual(
    diffDeep([1, 9, 3], [1, 2, 3, 4]).diffs.map(d => [d.path, d.note]),
    [
      ['.length', undefined],
      ['[1]', undefined],
      ['[3]', undefined],
    ],
  )
  // A pattern has no such rule: an element can be a function.
  assert.deepEqual(
    diffDeep(['x', 'a'], ['a'], true).diffs.map(d => d.path),
    ['.length', '[0]', '[1]'],
  )
})

test('an object with no prototype equals a plain object', () => {
  const bare = (content: object): object => Object.assign(Object.create(null), content)
  assert(equalDeep(bare({ a: '1' }), { a: '1' }))
  assert(equalDeep({ list: [bare({ a: bare({}) })] }, { list: [{ a: {} }] }))
  const loop: { self?: unknown } = bare({})
  loop.self = loop
  const plain: { self?: unknown } = {}
  plain.self = plain
  assert(equalDeep(loop, plain))
  // Each other rule stays strict.
  assert(!equalDeep(bare({ a: 1 }), { a: '1' }))
  assert(!equalDeep(bare({ a: 1 }), { a: 1, b: undefined }))
  assert(!equalDeep(bare({}), []))
  assert(!equalDeep(bare({}), new (class A {})()))
  const holes: unknown[] = [bare({})]
  holes[2] = 1
  assert(!equalDeep(holes, [{}, undefined, 1]))
  assert(!equalDeep({ [Symbol.for('k')]: bare({}) }, { [Symbol.for('k')]: 1 }))
  // Not in a Map or a class instance.
  assert(!equalDeep(new Map([[1, bare({})]]), new Map([[1, {}]])))
  assert.deepEqual(bare({ a: [bare({})] }), { a: [{}] })
})

test('a function in a pattern is a predicate for the value at its place', () => {
  const diffs = (a: unknown, e: unknown, partial = true): string[] =>
    diffDeep(a, e, partial).diffs.map(d => `${d.path}: ${d.actual} / ${d.expected} (${d.note})`)
  const isNumber = (v: unknown) => typeof v === 'number'
  const falsy = 'the function in the pattern returned false'
  // The text of the function is the text that the runtime has, with
  // no coverage counter. Bun prints the code again: a bracket and a
  // space can stay.
  const text = String(isNumber).replace(/\s+/g, ' ')
  assert.match(text, /^\(v ?\) => (\( ?)?typeof v === ['"]number['"]\)?$/)
  assert.deepEqual(diffs({ id: 7, list: ['a', 2] }, { id: isNumber, list: ['a', isNumber] }), [])
  assert.deepEqual(diffs(7, isNumber), [])
  assert.deepEqual(diffs({ at: { id: 'x' }, list: [1, 'b'] }, { at: { id: isNumber }, list: [1, isNumber] }), [
    `.at.id: 'x' / ${text} (${falsy})`,
    `.list[1]: 'b' / ${text} (${falsy})`,
  ])
  // A key that the value does not have gives undefined.
  assert.deepEqual(diffs({}, { id: isNumber }), [`.id: undefined / ${text} (${falsy})`])
  assert.deepEqual(diffs({}, { id: (v: unknown) => v === undefined }), [])
  // The same function is equal, and no call of it occurs.
  const never = () => {
    throw new Error('called')
  }
  assert.deepEqual(diffs({ fn: never }, { fn: never }), [])
  // A function that throws, and a class, which is not a predicate.
  assert.deepEqual(diffs({ n: null }, { n: (v: { length: number }) => v.length > 1 }).length, 1)
  assert.match(
    diffs({ n: null }, { n: (v: { length: number }) => v.length > 1 })[0]!,
    /the function in the pattern threw: .*null/,
  )
  assert.match(diffs({ u: new URL('http://a') }, { u: URL })[0]!, /the function in the pattern threw: /)
  // A function that throws a value that is not an Error.
  const no = () => {
    throw 'no'
  }
  assert.match(diffs({ a: 1 }, { a: no })[0]!, /the function in the pattern threw: .*no/)
  // The text of a long function is cut, on one line.
  const long = (v: unknown) =>
    v === 'a text that is long enough to make the source of this function more than two hundred characters' ||
    v === 'a second text that is long enough to make the source of this function more than two hundred characters'
  assert.match(diffs(1, long)[0]!, /^: 1 \/ \(v ?\) => (\( ?)?v === ['"]a text[^\n]{165,185}\.\.\. \(/)
  // Only in a pattern: deepEqual compares two functions as values.
  assert.equal(diffs({ id: 7 }, { id: isNumber }, false).length, 1)
  // A value that is not true or false does not match.
  assert.match(
    diffs({ cb: () => 1 }, { cb: () => 1 })[0]!,
    /^\.cb: .* \(a function in a pattern must return true or false, and this one returned 1\. To compare a function as a value, use any\.deepEqual\(fn\)\.\)$/,
  )
  // The types: the parameter is unknown, also with no annotation.
  const value: { id: number; name: string; tags: string[]; at: Date } = {
    id: 1,
    name: 'a',
    tags: ['x'],
    at: new Date(0),
  }
  assert.match(value, { id: v => typeof v === 'number', name: (v: unknown) => v === 'a', tags: [v => v === 'x'] })
  assert.match(value, { at: new Date(0), tags: value.tags })
  assert.match(value as unknown, { id: (v: unknown) => v === 1, at: new Date(0), tags: [/x/] })
  assert.match(value, v => v !== null)
  assert.throws(
    () => {
      throw new TypeError('x')
    },
    { name: (v: unknown) => v === 'TypeError' },
  )
})

test('the report has 8 differences at most, and the count of the others', () => {
  const a = Array.from({ length: 12 }, (_, i) => i)
  const e = Array.from({ length: 12 }, (_, i) => i + 100)
  const { diffs, more } = diffDeep(a, e)
  assert.deepEqual([diffs.length, more], [8, 4])
  const text = showDiffs(diffs, more).split('\n')
  assert.deepEqual(
    [text.slice(0, 3), text.at(-1)],
    [['[0]', '  actual:   0', '  expected: 100'], '… and 4 more differences'],
  )
  // A value of more than one line keeps its indent, and a note has its own line.
  assert.equal(
    showDiffs([{ path: '', actual: 'a\nb', expected: 'c', note: 'n' }]),
    'actual:   a\n          b\nexpected: c\nnote: n',
  )
})

test('diffDeep goes into an object one time, also in a cycle', () => {
  const a: Record<string, unknown> = { n: 1 }
  a.self = a
  const e: Record<string, unknown> = { n: 2 }
  e.self = e
  assert.deepEqual(
    diffDeep(a, e).diffs.map(d => d.path),
    ['.n'],
  )
})

test('an argument of a command has quotes if a shell reads a character of it', async () => {
  const { shellArg } = await import('../src/sink-text.ts')
  assert.deepEqual(
    ['test/a.test.ts:12', 'app/($id)/a.test.ts:5', 'app/$id.test.ts:55', "a b > it's", 'a.test.ts > one'].map(shellArg),
    ['test/a.test.ts:12', "'app/($id)/a.test.ts:5'", "'app/$id.test.ts:55'", "'a b > it'\\''s'", "'a.test.ts > one'"],
  )
})
