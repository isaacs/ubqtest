# Change Log

- `ubq convert` does more of the work for vitest and jest tests:
  module mocks (`vi.mock`, `vi.hoisted`, a spy on a namespace, a
  dynamic import) become `mockImport`, and fake timers, `it.each`
  tables, and spy calls become their ubq forms. See `CONVERT.md`.
- Spies: `s.impl` sets what a spy does, `s.next` holds functions
  for one call each, and `spy.clear()` forgets the calls of each
  spy of the file.
- `mockImport` takes a list of modules under test, and gives one
  instance with all of them.
- The fake clock has `runPending()` and `runPendingSync()`.
- Fixes for workerd, for Bun, for the store, and for a test that
  does not return.

## 1.1

- `ubq convert --undefined-keys` adds the keys with the value
  `undefined` that a converted `toEqual` call needs.
- `any.objectWith(pattern)` permits other keys in one object of
  an `assert.matchOnly` pattern.
- The fake clock has `tickSync(ms)` and `runAllSync()`.
- `ubq doctor` and `ubq convert <folder>` leave out the files
  that git ignores.
- Shorter and more exact failure text.

## 1.0

- Initial production release

## 0.0

- Beta releases
