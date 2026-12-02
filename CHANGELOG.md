# Change Log

## 1.1

- `any.objectWith(pattern)`: one object of an `assert.matchOnly`
  pattern that can have other keys. `ubq convert` writes it for
  `expect.objectContaining` in an exact comparison.
- `ubq convert --undefined-keys` adds each key with the value
  `undefined` that a failure names to the expected value in the
  source. A converted `toEqual` call can need such keys.
- The hint for keys with the value `undefined` names each key,
  also for a comparison call in `assert(value)`.
- A value in a failure has 40 lines at most.
- A spy has the `length` and the `name` of its function.
- `ubq doctor` and `ubq convert <folder>` leave out the files
  that git ignores.
- `ubq convert <folder>` follows no link to a folder. A loop of
  links did not end.
- `ubq review` knows a converted test with a new name, if the
  two names have the same letters and digits.
- A program with no file, such as `node -e`, that loads ubqtest
  and has no test writes no run.

## 1.0

- Initial production release

## 0.0

- Beta releases
