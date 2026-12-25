# ubq guide: convert

How to move the tests of a project from tap, tape, ava, `node:test`, vitest,
jest, `bun:test`, `Deno.test`, mocha, or Playwright Test to `ubqtest`. This text comes from the installed
package. `ubq guide convert` prints it. Read `ubq guide` first: it
has the API and the rules of ubq.

## The steps

1. **Record the old result.** Run the old test command. Write
   down the count of tests that pass, and each test that fails or
   is skipped. You compare with this at the end.
2. **Install.** `npm install --save-dev ubqtest`, or the same
   command of the package manager that the project uses (`pnpm
   add -D ubqtest`): do not make a second lockfile. Then `npx ubq
   doctor`, and do each `FIX` line. A `note` line needs no action.
   If the user permits it, commit these changes, so that `git
   diff` in step 3 shows only the changes of the command. If you
   must not commit, go on: the diff then has the changes of this
   step too.
3. **Convert.** `npx ubq convert test` (give the folders and files
   that have tests). `--dry` shows the report and changes no file.
   `--from jest` (or `vitest`, or `mocha`) gives the tool of the files
   that import no test tool: use it if a `note` says that the tool is
   a guess. The command changes the files in place. If `git status` is
   clean before it, `git diff` shows only its changes. It is safe to
   run the command again on one file. The command keeps the code
   correct, and then runs the formatter of the project (prettier,
   oxfmt, biome, or dprint) on the files that it changed. It finds the
   formatter in the `package.json` of the project, or of a folder
   around it. If the formatter is not installed or fails, a note gives
   the command to run by hand. The command adds `.ubq` to
   `.prettierignore`, `.eslintignore`, and the `ignorePatterns` of
   `.oxfmtrc.json` (or `.jsonc`) and `.oxlintrc.json` in the project
   root, if they exist. For `eslint.config.*`, `biome.json`, or a JSON
   config with comments, a note says to add it by hand.
4. **Do each TODO.** The command writes `// TODO(ubq): ...` above
   each statement that it cannot change. If a file has the same
   text more than one time, only the first TODO has the full
   text, and the others have its first sentence. A statement
   that still uses a name of the old tool, and that no rule of
   the command changed, gets a TODO too: `This statement uses xit
   of jest, and the command has no rule for this form`. Other than
   `toEqual` (see "`toEqual` is loose" below), it makes only the
   changes that are correct in each case, so a TODO can be easy to do by
   hand: you can see what the code around it does, and the command
   cannot. `grep -rn 'TODO(ubq)'
   test` lists them. The sections below tell how to do each kind.
   Remove the comment when its statement is done. Move code, and
   do not type it again: a string can have characters that you
   cannot see.
5. **Run.** `npx ubq`. Do one failure at a time: `npx ubq
   <file>:<line>` runs one test. The summary line of a failed run has
   the command that prints its failures again, with the run number
   (`ubq failures 812`): use that number. Read "Failures after the
   conversion" below before you change a test.
6. **Compare.** The count of tests that pass must be the count of
   step 1, or you must know the reason for each difference. A
   test that passed before and is skipped or removed now is a
   defect of the conversion. The count of tests changes if
   subtests become groups. The count of assertions does not: if
   the old tool printed it for each file, compare it with the
   store: `ubq sql "select file, sum(asserts) from test where run =
   (select max(id) from run) group by file"`. The count of tap and
   tape has one more assertion for each subtest: subtract the
   count of subtests.
7. **Clean up.** Set `"test": "ubq"` in the `scripts` of
   `package.json`. A watch script, such as `"test:watch": "vitest
   --watch"`, becomes `"test:watch": "ubq --watch"`. Remove the old test tool, its plugins, and its
   configuration (`.taprc`, `vitest.config.*`, `jest.config.*`,
   `.mocharc.*`, `c8` and `nyc` settings), and the entries for the old
   tool in `types` of `tsconfig.json`. The report of step 3 names the
   files that still import the old tool, such as an `env.d.ts`: change
   them first. The old tool can bring packages that the project uses,
   such as `@types/node` or `typescript`: after you remove it, make
   sure that the build and the type check still work. Change the test
   command of CI, and of each other caller: search the scripts, the
   source, and the documents of the project for the old command (`grep
   -rn 'bun test'`). A caller that stays can pass with no test: `bun
   test` of converted files runs 0 tests and exits with 0. ubq needs
   Node 22.18 or later, or Bun 1.4 or later, or Deno: if the CI matrix
   or a machine that runs the tests has an older version, tell the
   user, and do not remove it with no answer. The folder `.ubq/` has
   the run store, and git ignores it with no setup. The store is the
   same on each branch, each process in the folder uses it, and `rm
   -rf .ubq` is safe: `ubq guide stored` says what to expect from it.
   Commit `ubq-snapshots/`.

Do not change the source of the project to make a test pass,
unless the test found a defect. Do not make an assertion weaker.

**Many agents in one project.** For a large project, correct the
shared helper files first: a type error in a helper is an error
at each place that calls it. Then several agents can each do a
set of files. They share one store, so use the command in the
summary line of your own failed run: `fail: 2 failed, 9 passed
(run 812: ubq failures 812)`. With no number, `ubq failures` shows
the newest run of the store, which can be the run of a different
agent. A run of your files prints the
count of type errors in other files: those are not yours.

## What `ubq convert` changes

- The import of the old tool becomes `import { ... } from
  'ubqtest'`, with the names that the file uses (`require` in a
  CommonJS file). If code under a
  TODO still uses a name of the old tool, such as `expectTypeOf`,
  the import of the old tool stays with only those names. Do the
  TODO, then remove that import. A call of the old tool in a test
  of ubq has no effect, or fails with a message of that tool:
  `ubq doctor` has a FIX that names each test file that imports
  `ubqtest` and a different test tool. An import of only types
  does not count.
- A name of the file that hides a name of the new import gets a
  new name: `for (const test of tests)` becomes `for (const
  testCase of tests)`, and `const spy = vi.fn()` becomes `const
  spyFn = spy()`. If the file has that name from the old tool
  too, a TODO says to change the name by hand.
- A variable, a function, or a class in a function or a block
  can have a name of the old tool: `const expect = chai.expect`
  in a test. Code that uses that name there does not change.
- A comment between the arguments of a call stays, next to its
  argument. A `//` comment becomes a `/* */` comment if the new
  call is on one line. In `toHaveBeenCalledWith` and the other
  checks of the arguments of a spy call, a comment and the lines
  of the arguments stay as they are. A comment before the number
  of `toHaveBeenNthCalledWith`, or between the number and its
  comma, goes away.
- `it` becomes `test`. `describe` stays.
- An assertion with a certain form in ubq gets that form. The
  tables below list them.
- A message of an assertion of tap, tape, ava, or `node:assert`
  stays, as the last argument: each assertion of ubq takes one.
  So does the message of `expect(value, 'message')` of vitest,
  and of `expect(value, { message: 'text' })` of Playwright Test:
  `expect(a, 'sum').toBe(b)` becomes `assert.equal(a, b, 'sum')`.
  The command does not change code in the message of `expect`.
  New code that is not an assertion, and `assert.snapshot`, get
  the message of `expect` as a comment at the end of the line. A
  message that is not plain text gets a TODO there.
- `t.end()` and `t.plan(n)` go away. A test of ubq ends when its
  function ends.
- A promise that an assertion needs gets `await`, and its
  function becomes `async`.
- A tap test with subtests becomes `describe`.
- `process.env.NAME = 'text'` in a test, or in a `beforeEach`
  hook, becomes `env({ NAME: 'text' })`: the old value comes back
  when the test ends. The same is true for `process.env['NAME']`
  and for `delete`. A `// @ts-expect-error` comment above the
  statement goes: the call has no type error.

It does not change the name of a file or the source of the
project. It changes `package.json` in these cases:

- From a vitest or jest config, it writes the `define`, `env`,
  `dom`, `retries`, `parallel`, and `runs` keys of the ubq
  configuration (see "The old configuration" below).
- If the type checker finds more than 5 errors after the
  conversion, it writes `"typecheck": "warn"` (see "The type
  check" below).
- For a project of the vitest plugin for Workers, it writes the
  `workers` key of the ubq configuration, if the key is not there.
- If the scripts are `"test": "tap"` and `"snap": "tap"` (or
  `"snapshot": "tap"`), they become `"test": "ubq"` and
  `"snap": "ubq --update"`. `npm run snap` writes snapshots, as it
  did with tap.

The report has one line for each TODO, with the number of a hint.
The full text of each hint is below the files, one time.

## Names of test files

ubq runs files whose names end in `.test.ts` (or `.test.js`,
`.test.mts`, `.test.tsx`, and so on). For tests with different
names, do one of these:

- Rename them: `test/parse.ts` to `test/parse.test.ts`.
- Add the pattern to `package.json`: `"ubq": { "include":
  ["test/**/*.ts"], "exclude": ["test/fixtures/**", "test/helpers/**"]
  }`. Each file that `include` finds must be a test file. A helper
  file with no tests is an error ("the file registered no tests"): put
  it in `exclude`.

A file of type tests of vitest (`*.test-d.ts`) needs neither, if
its tests have no call of `assert`: only types, such as `const a:
A = value` and `// @ts-expect-error`. Do not rename it, and do not
add it to `include`: a test with no assertion fails. The type
check of each run reads it, if the `tsconfig.json` of its folder
has it. `ubq doctor` names these files in a note. A `*.test-d.ts`
file with a call of `assert.type` is a test file: add it to
`include`.

## Imports of the source

- A test can import `'../src/parse.js'` or `'../src/parse'` when
  the file is `parse.ts`, and `'../src'` when the file is
  `src/index.ts`. ubq finds the file. The source of the project can
  import files in the same way. Do not change these imports, and
  do not write a loader for them.
- A test that imports the build output (`'../dist/index.js'`)
  works only after a build. Import the source (`'../src/index.ts'`):
  then a run needs no build, and coverage has the source lines.
- An alias for imports (`resolve.alias`, `test.alias`, the
  `paths` of a tsconfig): the command prints a note. Add each one
  to the `alias` key: `"alias": { "$lib/*": "./src/lib/*" }`. A
  name that the runtime finds needs no key: the `imports` key of
  `package.json` (`"#lib": "./lib/index.ts"`, and `import '#lib'`),
  a package of the workspace, or a relative path. A test file
  that imports a name of an alias that the key does not have does
  not load, and the failure has a hint with the entry to add.

## Source that Node cannot run

- Node runs TypeScript with the types removed, and no other change.
  Source with `enum`, `namespace`, a decorator, or a parameter
  property (`constructor(private x: number)`) does not load. `ubq
  doctor` names the files that have such syntax. Node 26 has no option
  to run it. Stop, and ask the user to choose one of the three in the
  `FIX` line: `ubq convert --transform=typescript`, `ubq convert
  --transform=swc`, or Bun. "Source that Node cannot run" in `ubq
  guide requirements` has what each one costs. Do not choose for the
  user: a compiler in the test run or a change of runtime is a
  surprise to a maintainer. Do this before step 3: with the
  `transform` key, `ubq convert` does not write a TODO for an `enum`
  or a parameter property, and in a project whose JavaScript is
  CommonJS it keeps `require` and `__dirname`. With each of the three,
  the tsconfig does not set `erasableSyntaxOnly`: with that option,
  the type checker reports the syntax in each run. `ubq doctor` also
  says which of the files the tests import. If the user changes only
  those, do not set `erasableSyntaxOnly`: the other files still have
  the syntax.
- If the user chooses to change a `const enum` or an `enum` to
  an object, the change is in more than one file:

  ```ts
  export const Level = { Dirt: 0, Paved: 1 } as const
  export type Level = (typeof Level)[keyof typeof Level]
  ```

  The type has the name of the object, so `level: Level` still
  works. A member that is used as a type changes: `Level.Dirt`
  becomes `typeof Level.Dirt`. A plain `number` is not a `Level`:
  where the code made one from a number, add a check or a cast.
  Run the type checker, and correct each place that it names.
- A test file with an import is an ES module. `ubq convert`
  changes `__dirname` and `__filename` to `import.meta.dirname`
  and `import.meta.filename`. It writes a TODO for each use of
  `require`, for an `enum`, and for a parameter property in a test file.
  Change these in the test file: this is not the source of the
  project. Not with the `transform` key: see the first item of
  this section.
- A test file with `require` and no import, of a tool that gives
  its functions as globals (jest, mocha), stays CommonJS. It gets
  `const { ... } = require('ubqtest')`, and keeps `require` and
  `__dirname`. In a package with `"type": "module"`, and for a
  `.mjs` or `.mts` file, Node loads the file as an ES module: then
  the file gets the import, and a TODO for each `require`.
- In a package with no `"type": "module"`, Node prints the
  warning `MODULE_TYPELESS_PACKAGE_JSON` for each test file. The
  tests run. Do not add `"type": "module"` to stop the warning:
  it changes how the package loads for its users. Tell the user
  about it.

- Source that needs a compiler of its own, such as a `.svelte`
  file, the JSX of Solid, or a block that a plugin of the old
  config removes: the `compile` key names a module of the project
  whose function makes the code of a file from its source. See
  "Source that Node cannot run" in `ubq guide requirements`. Ask
  the user first, as for the `transform` key.

## The old configuration

`ubq convert` reads the config of the old tool, and writes what
it can to the `ubq` key of `package.json`. For vitest, that is
`vitest.config.*` and `vite.config.*`, and the one config that
the scripts of `package.json` give to vitest (`vitest run
--config vitest.config.unit.ts`).

- If the old config has a time limit for each test (`testTimeout`
  of vitest), `ubq convert` prints a note with the `"timeout"` key
  to add. A test that takes more than its limit fails, also a
  test that does not await.
- `test.env` of a vitest config is the `env` key of the ubq
  configuration: `"ubq": { "env": { "MODE": "dev" } }`. The
  command writes the key from the values that are plain text,
  and prints a note for the others.
- jest and vitest set `NODE_ENV` to `test` for the tests. ubq
  does not set it. If a file of the project that is not a
  converted test file reads `NODE_ENV`, the command prints a
  note. If the code under test needs the value, add it: `"ubq":
  { "env": { "NODE_ENV": "test" } }`. The command does not write
  it: ask the user.
- `test.retry` of a vitest config is the `retries` key. The
  command writes it if it is a plain number, and prints a note if
  not, and for the `retries` of a Playwright config. A test and a
  group have no such option.
- `maxWorkers` of a vitest config is the `parallel` key, and
  `fileParallelism: false` is `"parallel": false`. The command
  writes the key if the value is plain. If not, such as
  `process.env.CI ? 4 : undefined`, it prints a note:
  `UBQ_PARALLEL=4` in the environment sets the count for one run.
- `test.projects` of a vitest config is the `runs` key: each
  project with a name becomes an entry, with its `include`,
  `exclude`, `env`, `testTimeout` (as `timeout`), and `retry` (as
  `retries`). The paths are from the project root. A project that is not a plain
  object, such as a path or a computed list, gets a note: add it
  by hand. A list of files that the config computes, such as one
  that depends on the runtime version, has no form in the key:
  a test file skips itself with a condition. A Workers project
  goes to the `workers` key.
- A setup file of a vitest config (`test.setupFiles`) gets a
  note: ubq has no setup files. See "A setup file" in "Hooks"
  below.
- `globalSetup`, `reporters`, `fakeTimers`, and `typecheck` of a
  vitest config each get a note with the form of ubq: the
  `pretest`, `service`, and `posttest` keys, the `junit` key,
  `fakeClock()`, and the `typecheck` key.
- A JUnit reporter of the old tool (`reporters: ['junit']` of
  vitest, `jest-junit`) is the `junit` key: `"ubq": { "junit":
  "results.xml" }`. The command does not write the key.
- Vite puts each value of its `define` in the source, such as
  `__DEBUG_BUILD__`. With ubq, the source throws `ReferenceError:
  __DEBUG_BUILD__ is not defined`. Give the values in the
  `define` key of the ubq configuration: `"ubq": { "define": {
  "__DEBUG_BUILD__": true } }`. ubq sets each one on `globalThis`
  before the test file loads. `ubq convert` writes the key from a
  vite or vitest config at the project root. With no config
  there, it reads the config of the root of the workspaces above
  the project. If that config gets
  `define` from a different file, the command prints a note: then
  add the key by hand. Do not write a loader or a preload for it.
- ubq has no plugins: it runs each source file as it is. If a
  vite config has a plugin that changes the code that the tests
  run (it removes a block, or adds an import), `ubq convert`
  prints a note, also for a plugin of a config that the config of
  the project imports. Tell the user about it: the source needs a
  form that works with no plugin, such as a condition that the
  code tests while it runs.

## The type check

- Most old tools did not check the types of the tests, and ubq
  does in each run. (vitest does with `typecheck.enabled`, for
  its files of type tests.) A large conversion can have hundreds
  of type errors. They are real, but you can do the tests first. If the
  type checker finds more than 5 errors after the conversion,
  `ubq convert` writes `"typecheck": "warn"` in the `ubq` key: a
  run prints the type errors on stderr, and does not fail for
  them. A type error in a file of type tests (`*.test-d.ts`,
  `*.spec-d.ts`) still fails the run. It does not change a `typecheck` key that is there. Make
  the tests pass, then correct the types and remove the key. Tell
  the user if the key stays. If errors are left, the command
  prints their count, and the count that the type checker found
  in the same files before the conversion. Errors that were there
  before are not from the conversion.
- The old tool gave the type `any` in places where ubq gives a
  type. The arguments of a call of a spy with no type are
  `unknown[]`, a spy has the type of its function, and `stub` takes a value of the full
  type of the global. After it writes the files, `ubq convert`
  runs the type checker of the project. Where a form that it
  wrote has a type error, it adds a cast: `(s.calls[0]!.args as
  any[])`, `spy(...) as any`, `stub(globalThis, 'fetch', value as
  any)`, `assert.wasCalledWith(s, [...args] as any)`. For
  `const [[a]] = s.calls.map(call => call.args)`, the
  cast is `as any`. Above the statement, it writes `// TODO(ubq): ubq convert
  added a type cast. The old tool gave the type any here.` The
  count of TODO comments in the report of the command does not
  have these comments: the note about the casts has their count.
  A type error in
  other code gets no cast. To remove
  the casts, find them with `grep -rn 'ubq convert added a type
  cast'`. Give the spy a type, `spy<typeof fetch>()`, or test the
  type of an argument before you use it, then remove the cast and
  the TODO.
- The type check of ubq reads the `tsconfig.json` of each folder
  from a test file up to the project root (`tsconfig.ubq.json`,
  if the folder has one), and no other file name. If the project has the options of its tests in a file
  such as `tsconfig.test.json`, `ubq doctor` gives the
  `test/tsconfig.json` to add. Do not add the test files to the
  `tsconfig.json` of the source.
- The check reads the test files of the run that the config
  lists, what they import, and the declaration files (`*.d.ts`)
  of the config. If a global or a module of the old setup is "not
  found" only in the check of ubq, its declaration is in a `.ts`
  file that no test file imports: move it to a `.d.ts` file.
- In a project of an Nx monorepo, `tsconfig.json` has only
  `references`. The first run writes `tsconfig.ubq.json` in that
  folder for the type check, and prints a note. It extends
  `tsconfig.spec.json`. Commit it. If that config has `"types":
  ["jest"]`, set `"types"` in the new file to the types that the
  tests need now.

## tap

| tap | ubq |
| --- | --- |
| `t.test(name, async t => { ... })` | `test(name, async () => { ... })` |
| `t.equal(a, b)`, `t.is`, `t.strictEqual` | `assert.equal(a, b)` |
| `t.not(a, b)`, `t.notEqual` | `assert.notEqual(a, b)` |
| `t.same(a, b)`, `t.strictSame`, `t.deepEqual` | `assert.deepEqual(a, b)` |
| `t.notSame(a, b)`, `t.notStrictSame` | `assert(!isDeepEqual(a, b))` |
| `t.doesNotThrow(() => f())` | `f()` |
| `t.ok(a)`, `t.notOk(a)` | `assert(a)`, `assert(!a)` |
| `t.match(a, pattern)`, `t.has` | `assert.match(a, pattern)` |
| `t.match(a, { b: String, c: URL })` | `assert.match(a, { b: any.string, c: any.instanceOf(URL) })` |
| `process.env.NAME = 'text'` in a test, `delete process.env.NAME` | `env({ NAME: 'text' })`, `env({ NAME: undefined })` |
| `t.throws(fn, expected)` | `assert.throws(fn, expected)` (`Error` if there was none) |
| `await t.rejects(p, expected)` | `await assert.rejects(p, expected)` |
| `t.resolveMatch(p, pattern)` | `assert.match(await p, pattern)` |
| `t.type(a, 'string')`, `t.type(a, Class)` | `assert.equal(typeof a, 'string')`, `assert(a instanceof Class)` |
| `t.error(err)` | `assert(!err)` |
| `t.pass()`, `t.fail(msg)` | `assert(true)`, `assert.fail(msg)` |
| `t.matchSnapshot(a)` | `assert.snapshot(a)` |
| `t.teardown(fn)`, `t.after(fn)` | `cleanup(fn)` |
| `t.testdir({ ... })` | `testdir({ ... })` |
| `t.mockImport('../a.js', { '../b.js': { f } })` | `mockImport(() => import('../a.js'), [[() => import('../b.js'), { f }]])` |
| `t.mockImport('../a.js')` | `mockImport(() => import('../a.js'), [], { fresh: true })`: a new instance of the module and of the project modules that it imports, as tap does |
| `t.comment(...)` | `console.log(...)` |
| `t.end()`, `t.plan(n)` | removed |
| `t.end()` in a callback | `end()`, and the test returns `new Promise(end => { ... })` |

Things to check by hand:

- **`t.same` and `t.match` are loose in tap.** `t.same` compares
  with `==` for values and ignores the prototype. `assert.deepEqual`
  is strict. If a converted `deepEqual` fails on a difference such
  as `1` and `'1'`, or a class instance and a plain object, the
  old test was loose. Change the expected value to the exact
  value. Use `assert.match(a, { ... })` when the test must check
  only some keys.
- **A test with subtests.** ubq has no test in a test. The outer
  test becomes `describe`. Code in the outer test that is not in
  a subtest ran one time, before the subtests. In a `describe`,
  that code runs when the file loads. Setup that makes values is
  fine there. Move each assertion into a `test`. Move setup that
  must be new for each test into a `beforeEach` hook of the
  `describe`. The function of a `describe` must not be async. If
  the outer test has an `await` that is not in a subtest, the
  command writes a TODO that names the first `await`. Put that
  code in a `beforeAll` hook of the `describe`. The plan of the
  outer test goes away.
- **Assertions at the top level of the file.** In a file with no
  tests, the command puts the code after the imports in one test,
  with the name of the file, and writes a TODO: give it a better
  name. In a file with tests, put them in a
  `test('name', () => { ... })`.
- **The last argument of an assertion, after the message**
  (`t.equal(a, b, 'msg', { pattern })`). tap showed its values
  when the assertion failed. The command removes it, with a TODO.
  If a failure needs the values, put them in the message.
- **When a test runs.** A tap subtest ran at its place in the
  file. A ubq test runs after the whole file loaded. A test that
  reads a variable that the file changes later sees the last
  value. Copy the value when you call `test()`: `const f =
  [...files]`.
- **A message that names the case.** The message stays: an
  assertion of ubq takes one as its last argument. For a loop
  over cases, one test for each case is often better: call
  `test()` in the loop, with the case in the name. Then a run
  shows each case that fails, and not only the first.
- **`t.fail` in a loop, then `t.pass`.** Collect the wrong values
  in a list in the loop, and `assert.deepEqual(wrong, [])` after
  it. `assert(true)` cannot fail.
- **`t.plan(n)`.** A plan made sure that callbacks ran. With
  `async` and `await`, the test function waits for them. If the
  test has a callback API, wrap it in a promise and `await` it.
  A test with zero assertions fails in ubq, so a callback that
  never runs is found.
- **`t.plan(0, 'reason')` and `process.exit(0)`.** tap skips the
  file. The command writes a TODO: give each test or group of
  the file `{ skip: condition && 'the reason' }`, and remove the
  two lines. A test file must not end the process.
- **An option of one assertion: `{ skip }`, `{ todo }`.** ubq has
  none, so the assertion can fail now. The command writes a TODO.
  For `todo`, an expected failure is a failure in ubq: correct
  the code, or skip the test with the reason. A file whose
  tests only print a report and never fail, such as a list of
  places where two programs differ, is a script, not a test:
  make it a plain program (an npm script) that prints the report
  and exits 1 if it found a difference. In a file whose
  top-level code the command puts in one test, an assertion with
  `{ skip: 'reason' }` and then `process.exit()` becomes
  `return skip('reason')`.
- **Options of a test that ubq does not have** (`bail`, `jobs`,
  `buffered`), and **`t.jobs = n`.** The command writes a TODO:
  remove them. The tests of a file run one at a time. For tests
  that must run at the same time, make them one test that awaits
  `Promise.all`.
- **`t.fixture('symlink', target)`.** `testdir()` makes files and
  folders. For a symbolic link, call `symlinkSync` of `node:fs`
  after `testdir()`.
- **A script that runs before all files (`before` in `.taprc`).**
  Make it the `pretest` key: `"pretest": "node test/setup.ts"`.
  It runs one time, before the tests. Or make it a module that
  each test file imports. Each test file
  is its own process, and the files run at the same time: the
  module must be safe to run more than one time, also at the same
  time. With an `await` in it, or a call that fails if its work
  is done (a symbolic link that exists), it can fail only on a
  new copy of the project, which is what CI has. The command
  reads `before` from `.taprc` or from `"tap"` in `package.json`.
  It does not convert that file: it writes a TODO at its top.
- **Code in a parent test.** In tap, the body of a parent test
  runs after the tests before it. In `describe()`, it runs when
  the file loads. The command writes a TODO if such a body has a
  statement that does work. See "When a test runs".
- **`t.beforeEach`, `t.afterEach`, `t.before`.** At the top
  level, or in a test with subtests, the command makes them
  `beforeEach`, `afterEach`, and `beforeAll`. In a test with no
  subtests, the hook gets a TODO. See "Hooks".
- **`t.capture`, `t.intercept`, `t.captureFn`.** Use
  `spyOn(object, key, impl?)`, then read `spy.calls`.
- **`t.mockImport` with keys or values that are not literals,
  `t.mockRequire`, `t.mock`.** Write `mockImport` by hand. The
  mock must have the types of the real exports. `mockRequire` of a
  CommonJS module: import the module with `mockImport` in the
  same way.
- **`t.context`.** Keep the values in a variable of the file, and
  assign it in a `beforeEach` hook.
- **Snapshots.** tap keeps them in `tap-snapshots/`. ubq keeps
  them in `ubq-snapshots/`, in a different form. When the tests
  pass with the old tool, run `npx ubq --update`, read the new
  files, and remove `tap-snapshots/`. Until then, `ubq doctor`
  names its files: their names end in `.test.cjs`.
- **`t.skip`, `{ skip: true }`, `{ todo: true }`.** Give the
  reason as text: `test(name, { skip: 'needs a GPU' }, fn)`.
- **Coverage settings.** tap fails a run with less than full
  coverage. ubq does the same with `"coverage": "full"` in the
  `ubq` key of `package.json`. `npx ubq uncovered` lists the
  code that no test ran. For a CI job where tap had a lower
  limit, such as on Windows, set `UBQ_COVERAGE=null` in the
  environment of that job. ubq does not read `c8 ignore` or
  `istanbul ignore` comments, and the report of `ubq convert`
  names them. At each range that no test can run, write `// ubq:
  not measured: <reason>`. A `c8 ignore start` and `stop` region
  needs one comment for each range in it that no test runs.
- **A fixture or helper that uses `t`.** A helper function that
  gets `t` as an argument must import `assert` from `ubqtest` and
  must not get `t`. The command does this if each use of `t` in
  the function has a form in ubq: it changes the assertions,
  removes the parameter, and removes the argument from each call.
  It finds the function in the test file, and in a helper file of
  the same run that the test file imports from a relative path.
  If one use has no form, such as a `t.end()` in a callback, the
  parameter and the arguments stay, with a TODO at that use and at
  each call: do the TODO, then remove them by hand. A function
  that a file of the run also uses as a value, such as
  `list.forEach(check)`, keeps its parameter too, with a TODO at
  each call. Code outside the run that calls a changed helper
  must not pass `t`.
  A helper that calls `t.test` makes tests, and
  a test cannot make tests: the command writes a TODO. Call the
  helper at the top level of the file or in a `describe`.

## tape

`ubq convert` changes a tape file with the rules of tap: the
table above, and the other names that tape has for each
assertion. Read "Things to check by hand" of tap too. More for
tape:

| tape | ubq |
| --- | --- |
| `test(name, t => { ... })` | `test(name, () => { ... })` |
| `t.notDeepEqual(a, b)` | `assert(!isDeepEqual(a, b))` |
| `t.doesNotMatch(text, /re/)` | `assert.equal(text.match(/re/), null)` |
| `t.timeoutAfter(ms)` | TODO: `test(name, { timeout: ms }, fn)` |

- **A test that ends in a callback.** A tape test ends at
  `t.end()`, or after the count of assertions of `t.plan(n)`. A
  ubq test ends when its function ends, or when the promise that
  it returns resolves. For a `t.end()` in a callback, `ubq
  convert` makes the test return a promise, and the callback
  resolves it:

  ```ts
  test('reads the file', () => new Promise<void>(end => {
    readFile(path, (error, data) => {
      assert(!error)
      assert.equal(String(data), 'text')
      end()
    })
  }))
  ```

  It writes a TODO, and does not make this change, if the test
  function is async or uses `this`, or if the call has an
  argument (`t.end(error)`).
- **`t.plan(n)` with no `t.end()`.** The command writes a TODO at
  a `t.plan(n)` of a test that uses the test object in a
  function. If that function runs later, make the test return a
  promise in the same form, and call `end()` after the last
  assertion. If it runs before the test function returns (a loop
  helper), delete the `t.plan(n)` line.
- **`t.looseEqual` and `t.deepLooseEqual`** compare with `==`.
  They become `assert.deepEqual`, which is strict.
- **`test.onFinish(fn)`.** At the top level of the file,
  `cleanup(fn)` runs `fn` when the file ends.

## ava

| ava | ubq |
| --- | --- |
| `test(name, async t => { ... })`, `test.serial` | `test(name, async () => { ... })` |
| `t.is(a, b)`, `t.not(a, b)` | `assert.equal(a, b)`, `assert.notEqual(a, b)` |
| `t.deepEqual(a, b)`, `t.notDeepEqual(a, b)` | `assert.deepEqual(a, b)`, `assert(!isDeepEqual(a, b))` |
| `t.like(a, { ... })` | `assert.match(a, { ... })` |
| `t.truthy(a)`, `t.assert(a)`, `t.falsy(a)` | `assert(a)`, `assert(!a)` |
| `t.true(a)`, `t.false(a)` | `assert.equal(a, true)`, `assert.equal(a, false)` |
| `t.regex(text, /re/)`, `t.notRegex(text, /re/)` | `assert.match(text, /re/)`, `assert.equal(text.match(/re/), null)` |
| `t.throws(fn)` | `assert.throws(fn, Error)` |
| `t.throws(fn, { instanceOf: TypeError })` | `assert.throws(fn, TypeError)` |
| `t.throws(fn, { message: 'text', code: 'E' })` | `assert.throws(fn, { message: 'text', code: 'E' })` |
| `await t.throwsAsync(p, expected)` | `await assert.rejects(p, expected)` |
| `t.notThrows(() => f())`, `await t.notThrowsAsync(p)` | `f()`, `await p` |
| `t.snapshot(a)` | `assert.snapshot(a)` |
| `t.teardown(fn)` | `cleanup(fn)` |
| `t.pass()`, `t.fail(msg)` | `assert(true)`, `assert.fail(msg)` |
| `t.log(...)` | `console.log(...)` |
| `t.plan(n)` | removed |
| `test.todo(name)` | `test(name, { skip: 'todo' }, () => {})` |

Things to check by hand:

- **Tests run one after the other.** ava runs the tests of a
  file at the same time. ubq runs them in the order of the file,
  as `test.serial` does.
- **`t.context` and hooks.** `test.before`, `test.after`,
  `test.beforeEach`, and `test.afterEach` become `beforeAll`,
  `afterAll`, `beforeEach`, and `afterEach`, with or with no
  `.always`: the hooks of ubq run also after a failure. ubq has no
  context. Keep the values in a variable of the file, and assign
  it in a `beforeEach` hook: see "Hooks" below.
- **`t.throws` with a class and other keys.** `assert.throws`
  takes a class or a partial object, not the two. It returns the
  error: `const error = assert.throws(fn, { message: 'text' })`,
  then `assert(error instanceof TypeError)`. The key `is` of ava
  is `assert.equal(error, expected)`.
- **Macros.** `test(name, macro, a, b)` has a TODO. Make the
  macro a plain function with `assert` of `ubqtest` in it, and
  call it: `test(name, () => macro(a, b))`.
- **`test.failing`** becomes `test(name, { fails: 'TODO(ubq): the
  reason' }, fn)`, with a TODO. Give the reason.
- **`t.timeout(ms)`** is the option `{ timeout: ms }` of `test`.
- **Snapshots.** ubq does not read the `.snap` files of ava. Read
  the `.md` report of each old snapshot, run `ubq --update`, and
  compare the new files with the reports. Then delete the old
  files.
- **`t.try`.** `passes(fn)` runs assertions and gives `true` or
  `false`, with no record of a failure: `if (await passes(async
  () => check(value)))`. It has no `commit` or `discard`. Assert
  on the result to keep a check.

## node:test and node:assert

| node | ubq |
| --- | --- |
| `it`, `test` from `node:test` | `test` |
| `assert.strictEqual`, `assert.equal` | `assert.equal` |
| `assert.deepStrictEqual`, `assert.deepEqual` | `assert.deepEqual` |
| `assert.notStrictEqual` | `assert.notEqual` |
| `assert.notDeepStrictEqual(a, b)`, `assert.notDeepEqual(a, b)` | `assert(!isDeepEqual(a, b))` |
| `assert.ok(a)` | `assert(a)` |
| `assert.throws(fn)`, `assert.rejects(p)` | the same with `Error` as the expected error |
| `assert.ifError(err)` | `assert(!err)` |
| `mock.fn(impl)`, `mock.method(object, key)` | `spy(impl)`, `spyOn(object, key)` |

Things to check by hand:

- **`assert.equal` and `assert.deepEqual` from `node:assert`
  (not strict) are loose.** In ubq they are strict.
- **`assert.doesNotThrow(fn)`.** Call the function, and assert on
  its result.
- **`assert.doesNotMatch`.** Write the condition:
  `assert(!pattern.test(text))`.
- **The test object `t`.** `t.mock.fn()` is `spy()`. `t.after(fn)`
  is `cleanup(fn)`. `t.test(...)` is a subtest: use `describe`.
  `t.diagnostic(text)` is `console.log(text)`. `t.skip()` in a
  test: use `{ skip: condition && 'the reason' }`.
- **`before`, `after`, `beforeEach`, `afterEach`.** `before` is
  `beforeAll`, and `after` is `afterAll`. See "Hooks".
- **`mock.timers`.** Use `fakeClock`.

## vitest, jest, and bun:test

**A file that imports its test tool from a local module.** A file
can import `test`, `it`, `describe`, `suite`, `expect`, or a hook
from a module of the project, such as a `fixtures.ts` that exports
`test = base.extend(...)` of `@playwright/test`. The command then
reads that module, and each module that it imports with a relative
path, until it finds an import of a test tool (`@playwright/test`,
`vitest`, `@jest/globals`, `node:test`, `bun:test`, `tap`, `tape`,
or `ava`). It converts the file as a test of that tool, and the
names of the module are the names of the tool. If the import has
an other name, or the modules import no test tool, the file is a
file that imports no test tool. A module that makes its own value
with one of the names (`export function test(url, callback)`, a
class, or a variable that is not `base.extend(...)` or an other
name) is not the tool: the import of that module stays.

**A file of `@effect/vitest`.** The command does not change a
file that imports its test functions from `@effect/vitest`:
`it.effect` has no form in ubq. The report names the file as a
file with no known test tool. Write it by hand.

**A file that imports no test tool.** jest, vitest with `globals:
true`, and mocha give `describe`, `it`, and `expect` as globals.
For such a file, the command reads the tool from the project. It
goes from the folder of the file up to the project root, and then
to the root of the workspaces. In each folder, a config file gives
the tool (`vitest.config.*`, a `vite.config.*` with a `test` key,
`jest.config.*`, `.mocharc.*`, or a `jest` or `mocha` key of
`package.json`), or else a dependency of the `package.json`. If no
folder shows a tool, or a folder shows two, the tool is a guess
from the text of the file, and a `note` line names the files. Then
give the tool: `ubq convert --from vitest test`. The values are
`jest`, `vitest`, and `mocha`. The tool changes the page address
of the `dom` key, the rule for a hook that returns a function, and
the rule for a bare `fail()`.

`bun:test` has the `expect` of jest. This table is for it too.
`ubq convert` changes its `spyOn(object, key)` to the `spyOn` of
ubq, and its `mock(fn)` to `spy(fn)`. `setDefaultTimeout(ms)` gets
a TODO: ubq has no time limit for one file. Give the limit to a
group or a test (`describe(name, { timeout: ms }, fn)`), or to
each test of the project (`"timeout"` in the `ubq` key). Each
other function of the old tool that the command has no rule for
gets a TODO too.

| vitest, jest, bun:test | ubq |
| --- | --- |
| `it`, `test` | `test` |
| `expect(a).toBe(b)` | `assert.equal(a, b)` |
| `expect(a).toEqual(b)`, `toStrictEqual` | `assert.deepEqual(a, b)` |
| `expect(a).not.toBe(b)` | `assert.notEqual(a, b)` |
| `toBeTruthy()`, `toBeFalsy()` | `assert(a)`, `assert(!a)` |
| `toBeNull()`, `toBeUndefined()`, `toBeDefined()` | `assert.equal(a, null)`, `assert.equal(a, undefined)`, `assert(a !== undefined)` |
| `not.toBeUndefined()` | `assert(a !== undefined)` |
| `toContain(b)`, `not.toContain(b)`, `toHaveLength(n)` | `assert.contains(a, b)`, `assert.notContains(a, b)`, `assert.equal(a.length, n)` (`a.b?.length` for a property, which can be optional, and for a name whose value comes from `x?.y`) |
| `not.toHaveLength(2)` | `assert.notEqual(a.length ?? 2, 2)`: as the old check, it fails for a value with no length |
| `toMatch(/re/)`, `toMatch('text')` | `assert.match(a, /re/)`, `assert.contains(a, 'text')` |
| `toMatchObject(o)` | `assert.match(a, o)` |
| `toBeInstanceOf(C)` | `assert(a instanceof C)` |
| `not.toBeInstanceOf(C)` | `assert.equal(a instanceof C, false)` (`assert(!(a instanceof C))` narrows a value of the type `C` to `never`) |
| `toBeInTheDocument()`, `not.toBeInTheDocument()` | `assert(el?.isConnected)` (`assert(screen.getByRole('x').isConnected)` for a `getBy` call), `assert(!el?.isConnected)` |
| `toHaveAttribute(name)`, `toHaveAttribute(name, v)` | `assert(el.hasAttribute(name))`, `assert.equal(el.getAttribute(name), v)` |
| `toHaveTextContent('text')`, `toHaveTextContent(/re/)` | `assert.contains(el.textContent, 'text')`, `assert.match(el.textContent, /re/)` |
| `toHaveClass('name')` | `assert(el.classList.contains('name'))` |
| `toBeDisabled()`, `toBeEnabled()`, `toBeChecked()` | `assert(el.matches(':disabled'))`, `assert(!el.matches(':disabled'))`, `assert(el.matches(':checked'))` |
| `toHaveFocus()` | `assert.equal(document.activeElement, el)` |
| `fail('text')` (a global of jest) | `assert.fail('text')` |
| `toBeGreaterThan(b)`, `toBeLessThan(b)` | `assert.greaterThan(a, b)`, `assert.lessThan(a, b)` |
| `toBeGreaterThanOrEqual(b)`, `toBeLessThanOrEqual(b)` | `assert.greaterThanOrEqual(a, b)`, `assert.lessThanOrEqual(a, b)` |
| `toBeCloseTo(b)`, `toBeCloseTo(b, digits)` | `assert.close(a, b)`, `assert.close(a, b, digits)` |
| `expect(fn).toThrow(x)` | `assert.throws(fn, x)` (a text becomes a RegExp, and an Error instance becomes `{ message: error.message }`) |
| ``expect(fn).toThrow(`no ${name}`)`` | ``assert.throws(fn, { message: (v: unknown) => String(v).includes(`no ${name}`) })`` |
| `await expect(p).rejects.toThrow(x)` | `await assert.rejects(p, x)` |
| `await expect(p).rejects.toBeInstanceOf(C)`, `rejects.toMatchObject(o)` | `await assert.rejects(p, C)`, `await assert.rejects(p, o)` |
| `await expect(p).rejects.toBe(x)`, `rejects.toEqual(x)` | `assert.equal(await assert.rejects(p), x)`, `assert.deepEqual(await assert.rejects(p), x)` |
| `await expect(p).resolves.toEqual(b)` | `assert.deepEqual(await p, b)` |
| `toHaveBeenCalled()`, `toHaveBeenCalledTimes(n)`, `toHaveBeenCalledOnce()` | `assert(s.calls.length > 0)`, `assert.wasCalledTimes(s, n)`, `assert.wasCalledTimes(s, 1)` |
| `not.toHaveBeenCalled()` | `assert.wasCalledTimes(s, 0)` |
| `toHaveBeenCalledWith('a', { n: 1 })` | `assert.wasCalledWith(s, ['a', { n: 1 }])` |
| `toHaveBeenCalledWith('a', handler)` | `assert.wasCalledWith(s, ['a', any.deepEqual(handler)])` |
| `toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), expect.any(String))` | `assert.wasCalledWith(s, [any.objectWith({ id: 1 }), any.string])` |
| `toEqual(expect.objectContaining({ id: 1 }))` | `assert.match(a, { id: 1 })` |
| `toEqual({ id: 1, time: expect.any(Number) })` | `assert.matchOnly(a, { id: 1, time: any.number })` |
| `toEqual({ tags: expect.arrayContaining(['a']) })` | `assert.matchOnly(a, { tags: any.arrayWith('a') })` |
| `toEqual({ id: 1, user: expect.objectContaining({ name: 'a' }) })` | `assert.matchOnly(a, { id: 1, user: any.objectWith({ name: 'a' }) })` |
| `toContainEqual(expect.objectContaining({ id: 7 }))` | `assert.containsMatch(list, { id: 7 })` |
| `not.toContainEqual(expect.objectContaining({ id: 7 }))` | `assert(!list.some((item: unknown) => isMatch(item, { id: 7 })))` |
| `toHaveBeenCalledWith({ id: 1 }, expect.anything())` | `assert.wasCalledWith(s, [{ id: 1 }, any.defined])` |
| `toHaveBeenLastCalledWith(...args)` | `assert.deepEqual(s.calls.at(-1)?.args, [...args])` |
| `not.toHaveBeenCalledWith(...args)` | `assert(!s.calls.some(call => isDeepEqual(call.args, [...args])))` |
| `toHaveBeenNthCalledWith(2, ...args)` | `assert.deepEqual(s.calls[1]?.args, [...args])` |
| `toHaveBeenNthCalledWith(n, ...args)` | `assert.deepEqual(s.calls[n - 1]?.args, [...args])` |
| `toHaveBeenCalledExactlyOnceWith(handler)` | `assert.wasCalledTimes(s, 1)`, then `assert.wasCalledWith(s, [any.deepEqual(handler)])` |
| `toBeCalled`, `toBeCalledTimes`, `toBeCalledWith`, `lastCalledWith`, `nthCalledWith` | as `toHaveBeenCalled` and the others |
| `toBeTypeOf('string')` | `assert.equal(typeof a, 'string')` |
| `toMatchSnapshot()` | `assert.snapshot(a)` |
| `toMatchInlineSnapshot(text)` | `assert.snapshot(a)`, with the text in the snapshot file |
| `expectTypeOf(a).toEqualTypeOf<T>()`, `expectTypeOf(a).toBeAny()` | `assert.type<typeof a, T>()`, `assert.type<typeof a, any>()` (other matchers of `expectTypeOf` get a TODO, and so does an expression that is not a name: put it in a `const` first) |
| `vi.fn(impl)`, `jest.fn(impl)` | `spy(impl)` |
| `vi.spyOn(object, key)` | `spyOn(object, key)` |
| `vi.spyOn(object, key, 'get').mockReturnValue(v)` as a statement | `stub(object, key, v)` (each other spy on a getter or a setter gets a TODO) |
| `it.skip(name, fn)` | `test(name, { skip: 'TODO(ubq): the reason' }, fn)`, with a TODO |
| `it.todo(name)` | `test(name, { skip: 'todo' }, () => {})` |
| `it.fails(name, fn)`, `test.failing(name, fn)` | `test(name, { fails: 'TODO(ubq): the reason' }, fn)`, with a TODO |
| `it(name, fn, 10000)` | `test(name, { timeout: 10000 }, fn)` |

Things to check by hand:

- **`toEqual` is loose.** It ignores keys with the value
  `undefined` and ignores the class. `assert.deepEqual` is
  strict. Use the exact value, or `assert.match` for some keys.
  If each difference is a key with the value `undefined`, the
  failure has a hint that says so, and names each key. The report
  of the command gives the count of `toEqual` calls that it
  changed.
  `ubq convert --undefined-keys [run]` reads the failures of a
  run (default: the last run), and adds `key: undefined` to each expected value that is
  an object literal in the call of `assert.deepEqual`,
  `assert.matchOnly`, or `assert.wasCalledWith`, or of the one
  `isDeepEqual` or
  `isMatchOnly` call in an `assert(value)`. A failure names the
  keys of the first failed assertion of its test, so the command
  runs `ubq --failed` and reads the new failures, until no
  failure has a key to add. The command lists
  each key that it cannot add: there, the expected value is a
  name or the result of a call. Use it only when the key is
  correct in the value. If the key is a defect of the code,
  correct the code.
- **`toHaveBeenCalledWith`.** jest passes if any call had the
  arguments, and the converted line does the same:
  `assert.wasCalledWith(s, [...args])`. If it fails, the report
  shows the differences from the call that is nearest. If you
  know which call it is, the exact form is better:
  `assert.deepEqual(s.calls[0]?.args, [...args])`.
  `wasCalledWith` has the rules of `assert.matchOnly`: a function
  in the arguments tests the value at its place, and a RegExp
  tests a string. jest compares the two as values. So the command
  puts each part of the arguments that can be a function or a
  RegExp in `any.deepEqual(...)`, which compares it as a value: a
  name, a property, a call, a function, a RegExp, or a literal
  with a spread or a computed key. `toHaveBeenCalledWith(user)`
  becomes `assert.wasCalledWith(s, [any.deepEqual(user)])`. If
  such a part has a matcher of `expect` in it, the command writes
  `assert(s.calls.some(call => isMatchOnly(call.args, [...args])))`.
  For `toHaveBeenCalledExactlyOnceWith`, the second line is then
  `assert.matchOnly(s.calls[0]?.args, [...args])`. The forms are
  more strict than jest: they do not ignore a key with the value
  `undefined`. A check that passed in jest can fail for that
  reason.
  A part that is a call with a matcher of `expect` in its
  arguments, such as
  `toHaveBeenCalledWith(make(expect.any(String)))`, stays as it
  is, with a TODO, and the file keeps its import of `expect`. In
  jest, the matcher stays a matcher in the value that the call
  returns. In ubq, what it becomes depends on what the function
  does with it. Write the pattern of the value by hand:
  `assert.wasCalledWith(s, [any.objectWith({ name: any.string })])`.
- **`toThrow()` and `rejects.toThrow()` with no argument** become
  `assert.throws(fn, Error)` and `assert.rejects(p, Error)`. jest
  passes for each thrown value. If the code throws a value that
  is not an Error, the failure says so. Then use a partial
  object for an object (`{}` fits each object), or a RegExp,
  which tests `String(value)`, and assert on the value that the
  assertion returns.
- **`rejects` with a value** (`rejects.toBe(x)`,
  `rejects.toEqual(x)`, `rejects.toStrictEqual(x)`).
  `assert.rejects(p)` with no second argument passes for each
  rejection, and gives the value that the promise rejects with.
  The command writes `assert.equal(await assert.rejects(p), x)`,
  or `assert.deepEqual`. With a matcher of `expect` in `x`, it
  writes `assert.match` or `assert.matchOnly` with the pattern.
- **`rejects` with a matcher that is not in the table**
  (`rejects.not.toBe(x)`, `rejects.toContain(...)`). The command
  writes a TODO. Get the value, `const error = await
  assert.rejects(p)`, then assert on it.
- **`vi.spyOn(module, 'name')`, where `module` is `import * as
  module`.** The exports of a module cannot change, so `spyOn`
  cannot replace one. The command makes the mock: the namespace
  becomes an object with a spy on the real function for each key
  that the file spies on, `const module = { name:
  spy(moduleReal.name) }`. The other imports of project modules
  (the modules under test, and the helpers of the tests) become
  one `mockImport` with that object: `const [{ run }, { reset }] =
  await mockImport([() => import('../src/a'), () =>
  import('./helpers')], [[() => import('../src/dep'), module]])`.
  The list has only the modules that import a mocked module,
  directly or through other project modules. Each other import
  stays as it is, so the test and the code under test share
  that module. If the command cannot follow an import (a path
  alias, a link to a workspace package), the module stays in the
  list. The `spyOn` calls then change the object. If the file uses the
  namespace in an other way (`dep.other()`, or `dep` as a value),
  the object has each real export too: `const dep = { ...depReal,
  load: spy(depReal.load) }`. A name of a project
  module that the file uses only as a type stays in an import:
  `import type { Kind } from '../src/a'`. In a type, the namespace
  becomes the real module: `typeof moduleReal.name`. The command
  does not do this in a file with a `vi.mock` call that stays,
  with a `require` call,
  or with a second import of the module of the namespace, if the
  module is a project module, or if that import has a spied
  export. There, the command leaves the call with a TODO.
  Use `mockImport` (see `vi.mock` below), with only that export
  in the mock: `{ name: spy(impl) }`. The other exports are the
  real ones. A converted assertion
  on a name of such a module (`assert(name.calls.length > 0)`)
  gets a TODO too: the name is the real export, not a spy. Assert
  on the spy that the mock has.

  A name of a module under test that is a type and a value, such
  as a class, gets the two: the `const` of `mockImport` is the
  value, and a type with the same name comes from an import of
  the type with an other name.

  ```ts
  import type { Client as ClientType } from '../src/client'
  const { Client } = await mockImport(() => import('../src/client'), [...])
  type Client = ClientType
  ```

  For a type with type parameters, add them by hand: `type
  Box<T> = BoxType<T>`. The type check shows each such place.
- **`expect.any`, `expect.objectContaining`, `expect.anything`,
  `expect.arrayContaining`.** `assert.match` with a partial object
  does the work of `objectContaining`. The object `any` of ubqtest has
  the functions for the others. In a pattern (`toMatchObject`, an
  object for `toThrow`), the command writes them: `expect.any(Number)`
  becomes `any.number`, `expect.any(URL)` becomes
  `any.instanceOf(URL)`, `expect.anything()` becomes `any.defined`,
  and `expect.arrayContaining(['a', 'b'])` becomes `any.arrayWith('a', 'b')`.
  As with `expect.any(String)`, `any.string` also takes a boxed value
  (`new String('a')`). For `typeof` only, use `any.typeof('string')`.
  `any.object` is not `null`, and `expect.any(Object)` took `null`. An
  element of `any.arrayWith` matches as a pattern, so an object in it
  is partial: the command writes it only for elements that are plain
  values and matchers. An element `expect.objectContaining(x)` becomes
  `any.objectWith(x)`, and an element that is a whole object becomes a
  function that compares each key: `(item: unknown) =>
  isMatchOnly(item, { id: 7 })`. So does an element that is a name or
  a call. For a list that is not an array literal,
  `expect.arrayContaining(list)` becomes
  `any.arrayWith(...list.map(item => (value: unknown) =>
  isMatchOnly(value, item)))`. In a file with its own value `any`, the
  matchers stay, with a TODO. In an exact comparison (`toEqual`,
  `toHaveBeenCalledWith`, `toHaveBeenLastCalledWith`,
  `toHaveBeenNthCalledWith`) with a matcher, the command writes
  `assert.matchOnly`, or `assert.wasCalledWith` (or `isMatchOnly`,
  see `toHaveBeenCalledWith` above) for "a call of the spy has these
  arguments". A pattern of `matchOnly` permits no key that it does
  not have, at each depth, so the check stays exact: `toEqual({
  id: 1, time: expect.any(Number) })` becomes `assert.matchOnly(a, {
  id: 1, time: any.number })`. As `assert.deepEqual`, it is more
  strict than `toEqual` for a key with the value `undefined`. A
  part of the expected value that can be a function or a RegExp
  goes in `any.deepEqual(...)`, as in `toHaveBeenCalledWith`:
  `toEqual({ id: expect.any(String), run })` becomes
  `assert.matchOnly(a, { id: any.string, run: any.deepEqual(run) })`.
  The command does not do this for `toMatchObject`, where an
  object at a key is partial: if a value in its pattern is a
  function, or a name that the file gives to a function or to a
  spy, the call gets a TODO. Write `any.deepEqual(fn)` at that key
  by hand. With
  `objectContaining` and no object around it, the command writes
  `assert.match` or `isMatch`, which permit other keys. For
  `objectContaining` in an exact comparison, and in the arguments
  of `assert.wasCalledWith`, the command writes
  `any.objectWith({ ... })`, or `any.objectWith(value)`: the object at
  that place can have other keys, and each object below it and around
  it can not. A matcher as the value of `toHaveProperty('k', value)`
  makes the value a pattern: `assert.match(Object(a)['k'],
  any.string)`. A constant with a matcher in its value (`const ATTR =
  { time: expect.any(Number) }`) becomes a pattern, and an exact
  comparison that uses the name becomes `assert.matchOnly`. The same
  for a function that returns such a value (`const span = id =>
  expect.objectContaining({ id })`, or a `function`): its result is a
  pattern. The name must have one declaration in its block, and a use
  in the expected value of `toEqual`, `toStrictEqual`,
  `toMatchObject`, `toContainEqual`, `toHaveBeenCalledWith`, or
  `toHaveBeenLastCalledWith`. Each other use must be outside an
  `expect()` call. Each matcher of a function must be in a value that
  it returns, or the function must have no `expect()` call: it then
  builds its result from constants with matchers. The value can have a
  spread of one of two objects: `...(c ? { id: expect.any(String) } :
  {})`. The same for `...(c && { id: expect.any(String) })`. Each
  argument of `toMatchObject` is such a use:
  `toMatchObject(LIST.map(row => ({ ...row })))`. An import of such a
  constant or function is a pattern too, if the file that exports it
  is in the same run of `ubq convert`: `expect(a).toEqual({ ip:
  ADDRESS })` becomes `assert.matchOnly(a, { ip: ADDRESS })`. An
  export that reads a value of its file with a matcher is a pattern
  too: `export const event = () => ({ ...BASE })`. This is for a named
  import from a relative path. Convert the helper files and the test
  files in one run. A call of such a function, of the test file or
  imported, can have a matcher in an object or an array of its
  arguments: `expect(a).toEqual(make({ id: expect.any(String) }))`
  becomes `assert.matchOnly(a, make({ id: any.string }))`. A matcher
  outside an `expect()` call is a value for code that the command does not see: the argument of a helper
  (`runner.expect({ id: expect.any(String) })`), or a constant that
  the file gives to a helper or exports. It gets the form that is
  correct in `assert.match` and in `assert.matchOnly`:
  `expect.objectContaining(x)` becomes `any.objectWith(x)`, and
  `expect.arrayContaining([a, b])` becomes `any.arrayWith(a, b)`. The
  command gives a note with the count and the files. The code that
  gets the value must compare with `assert.match` or
  `assert.matchOnly`: `assert.deepEqual` fails for a pattern, with a
  hint. For a typed parameter that gets the value, use `Pattern<T>` of
  `ubqtest`: `(expected: Pattern<Event>)`. This is not for a matcher
  in the value of a constant that an `expect()` call of the file uses,
  and not for a table of `each`: the file then shows the comparison,
  and the rules above apply. In `toMatchObject`, `objectContaining` of
  a value that a partial object does not compare in the same way (a
  name, or an object with an object in it) becomes `any.objectWith`. A
  function in a pattern does the work of `expect.not`:
  `expect.not.stringContaining(a)` becomes `(value: unknown) =>
  !(typeof value === 'string' && value.includes(a))`, and
  `expect.not.objectContaining(x)` becomes `(value: unknown) =>
  !isMatch(value, any.objectWith(x))`. `expect.stringContaining('')`
  becomes `any.string`. `expect.stringContaining(value)`, with a value
  that is not a literal, becomes `(value: unknown) => typeof value ===
  'string' && value.includes(...)`. A matcher stays, with a TODO,
  where no pattern does the same check: each other `expect.not`.
  Assert on that part by itself. `expect.stringMatching(/re/)` becomes
  the RegExp, `expect.stringMatching(value)` becomes `new
  RegExp(value)`, and `expect.fail('text')` becomes
  `assert.fail('text')`. `expect.stringContaining('text')` becomes a
  RegExp, in a pattern (`toMatchObject`, `toThrow`) and in a
  comparison (`toEqual`, `toHaveBeenCalledWith`): those become
  `matchOnly`, and `wasCalledWith` or `isMatch`, where a RegExp
  tests a string.
- **`toContainEqual(b)`.** The command writes
  `assert(list.some((item: unknown) => isDeepEqual(item, b)))`, with `?.some`
  for a property, which can be undefined.
  `isDeepEqual` gives true or false by the rules of
  `assert.deepEqual`. With a matcher in `b`, the command writes
  `isMatch`, or `isMatchOnly` for an object that is not in
  `objectContaining`, and for a constant or a function that gives
  a pattern.
- **`expect.arrayContaining` of literals.** The command writes
  `assert.contains(list, x)` for each literal, when `list` is a
  name or a path of names (`res.names`).
- **`it.each(table)`.** A `for` loop around `test()`.
  `describe.each(table)` is a `for` loop around `describe()`. `ubq
  convert` makes the loop for these forms:
  - **The table.** An array in the call, with or with no cast, or a
    name that the file declares as such an array. If each row is an
    array, the values of a row are the arguments: `for (const [a, b]
    of table)`. If not, the row is the argument: `for (const row of
    table)`. A table of the form ``it.each`a | b` `` with a row of
    `${value}` for each test becomes an array of objects.
  - **A table that the file does not show** (an import,
    `ROWS.filter(f)`). A function with two parameters, or with a rest
    parameter, gets rows that are arrays. A function that takes `({
    a, b })` gets rows that are objects. With one plain parameter,
    the command reads the kind of a row from the table:
    `Object.keys(x)`, `Object.entries(x)`, and `map` or `flatMap`
    with a function that gives an array, an object, or text. If it
    cannot, the TODO gives the two loops to select from.
  - **The parameters.** A rest parameter (`(...args)`, `(a,
    ...rest)`), a default (`(a, b = 1)`), and a pattern (`({ a })`)
    go into the loop as they are.
  - **`it.for` and `describe.for` of vitest.** The row is the
    argument, also if it is an array: `for (const [a, b] of table)`
    for `([a, b]) =>`. The second parameter `{ signal }` or `{ skip
    }` stays as the parameter of the test function. Other keys of
    the test context of vitest have a TODO.
  - **The time limit.** `(name, fn, ms)` and `(name, { timeout: ms },
    fn)` become `test(name, { timeout: ms }, fn)`.
  - **The name.** A value that the name uses (`%s`, `%d`, `%i`,
    `$key`) is in the name if it is a literal in each row. `%j`, `%o`,
    and `%p` become `JSON.stringify(value)` if each row has literals,
    arrays, and objects there. If not, the index of the row is in the
    name in its place: `'%s is %s'` becomes `` `${i} is ${expected}`
    ``. `%#` and `$#` become the index. The index is also in the
    place of a value that the test gives no name to: a second `%s`
    with one parameter. A `$key` that the parameter `({ a })` does
    not have goes into it: `({ a, key })`, or `({ a, key: key_ })` if
    the test reads an other `key`. If two rows give one name, the
    command adds the index: `row x (0)`. A name that is a template
    with plain names in it (`` `$a of ${MAX}` ``) keeps them. For a
    table that the file does not show, each value is in the name:
    two rows with one name then fail in the run, so put a different
    value in the name.
  - **The types.** The types of the parameters go on the table: `as
    [number, string][]`. A parameter with no type that the test does
    not read is `unknown` there. If the test reads one, each
    parameter with a type becomes a `const` of the test: `const n =
    n_ as number`. The type argument of `it.each<[Row, number]>`
    goes on the table in the same way, if the parameters have no
    types. With no types, in a TypeScript file, a table whose rows
    are arrays of plain values gets `as const`,
    and a table of rows with other values gets `satisfies [unknown,
    unknown][]`: each name of the loop then has the type of its
    place in the row.
  - **A table that reads a name of the loop**
    (`it.each([[mock]])('%s', mock => ...)`) goes above the loop:
    `const cases = [[mock]]`, then `for (const [mock] of cases)`.
  - **A matcher in a row** (`expect.any(URL)`): the name of its place
    is a pattern, if the test uses the name in the expected value of
    `toEqual`, `toStrictEqual`, `toMatchObject`, `toContainEqual`, or
    a check of the arguments of a spy, and in no other place of an
    `expect()` call.

  For each other form, the command writes a TODO. For some causes,
  the TODO says the cause after the word "Here:". Then each test name must be
  different: put the value in the name. `%s` of an object is `[object
  Object]`, and `%j` of `NaN` and of `null` are both `null`: use
  `JSON.stringify(value)`, or the index.
- **A test function that a helper gives.** In a file that imports
  no test function, a parameter with the name `test` is the test
  function: `helper((run, test) => { test.each(rows)(...) })`.
  The command changes `test.each`, `test.skipIf`, and the other
  forms on it, and adds no import for it. The helper must give a
  function that takes the arguments of the `test` of ubq.
- **`it.skipIf(condition)`, `it.runIf(condition)`.** An option:
  `test(name, { skip: condition ? 'condition' : false }, fn)`, and
  for `runIf`: `condition ? false : 'not condition'`. The reason
  is the text of the condition. The same for `describe`. The
  option `{ timeout: ms }` of the call stays, with `skip` in the
  same object. A call with other options gets a TODO.
- **A helper that gives `test.fails` for a condition**, such as
  `const failsOnEsm = esm ? test.fails : test`, has a TODO. Use
  the option: `test(name, { fails: esm && 'the reason' }, fn)`.
- **`expect.assertions(n)`, `expect.hasAssertions()`.** Delete
  them. A test with no assertion fails. If an assertion is in a
  callback, make the test wait for the callback: wrap it in a
  promise, await it, then assert on the values. ubq does not
  count the assertions of a test. For a count of more than one,
  the TODO also names a spy for the callback, with
  `assert.wasCalledTimes(s, n)`.
- **`toMatch(name)`.** `toMatch` takes text or a RegExp, and the
  two have different forms in ubq. For a name, the command reads
  the value of a `const` of the file with that name: a RegExp
  becomes `assert.match(a, name)`, and text becomes
  `assert.contains(a, name)`. For an imported name or a `let`, a
  TODO stays.
- **`not.toThrow()`, `not.toThrowError()`.** In a test with a different assertion,
  `ubq convert` makes `expect(() => f(x)).not.toThrow()` the call
  `f(x)`, and `expect(f).not.toThrow()` the call `f()`: the test
  fails if the call throws. In other tests, and for a function
  with a block, a TODO stays: a test with no assertion fails in
  ubq. Call the function, then assert on its
  result. For a function with no result, assert on what it
  changed, or on the calls of a spy.
- **`toHaveProperty('a.b')`** passes for one key with the name
  `a.b`, and for the key `b` of the object at the key `a`. The
  command writes a check of the two: `assert(Reflect.has(Object(x),
  'a.b') || Reflect.has(Object(Object(x).a), 'b'))`. If you know
  which one the value has, keep that half. With a value, for
  vitest, `toHaveProperty('a.b', value)` becomes
  `assert.deepEqual(Reflect.has(Object(x), 'a.b') ?
  Object(x)['a.b'] : Object(x)?.a?.b, value)`. A list with one
  key is that key, with its dots: `toHaveProperty(['a.b'])`
  becomes `assert(Reflect.has(Object(x), 'a.b'))`, and
  `toHaveProperty([KEY], value)` becomes
  `assert.deepEqual(Object(x)[KEY], value)`. A TODO stays for a
  subject that is not a path of names (it would run two times),
  for a key that is not text, for a list of two or more keys, and
  for a key with `[0]`. A key with no dot becomes
  `assert(Reflect.has(Object(x), 'k'))`. With a value,
  `toHaveProperty('k', value)` becomes
  `assert.deepEqual(Object(x)['k'], value)`, and with `not`,
  `assert(!isDeepEqual(Object(x)['k'], value))`.
- **`toMatchInlineSnapshot(text)`** becomes
  `assert.snapshot(value)`. `ubq convert` writes the old text to
  `ubq-snapshots/<test file>.snap`, so the first run compares the
  value with it. Commit that folder. If you change the name of the
  test file, change the name of its snapshot file too. The report
  counts the snapshots with no saved text. These are the text of
  an object or an array (ubq writes it in a different form), a
  string with `\"` or `\\` that some versions of the old tools
  escape and others do not, a call in a loop or a callback, and a
  test whose name is not plain text. For them, first run `ubq`: it
  checks the snapshots that have text. Then run `ubq --update
  <file>`, and compare each new entry with the old text in `git
  diff`. A call with property matchers gets a TODO.
- **`toMatchSnapshot()`.** It becomes `assert.snapshot(value)`.
  The snapshot files of the old tool (`__snapshots__/<file>.snap`,
  and `<file>-snapshots/` of Playwright Test) stay, and ubq does
  not read them. The report names them. Run `ubq --update`,
  compare the new entries in `ubq-snapshots/` with the old text,
  and then remove the old files.
- **`.only`.** The command removes it, with a TODO. ubq runs one
  test from the command line.
- **`vi.mock(path)`, `jest.mock(path)`.** `ubq convert` changes a
  call with a factory to a mock object, at the top level of a
  file that imports a module of the project:

  ```ts
  // before
  import { charge } from '../src/payment'
  import { checkout } from '../src/cart'
  vi.mock('../src/payment', async importOriginal => ({
    ...(await importOriginal()),
    charge: vi.fn(),
  }))

  // after
  const paymentMock = { charge: spy() }
  const { charge } = paymentMock
  const { checkout } = await mockImport(() => import('../src/cart'), [[() => import('../src/payment'), paymentMock]])
  ```

  The list of `mockImport` has only the imports that reach a
  mocked module, as for `vi.spyOn(module, 'name')` above. The
  spread of the real module goes away: the mock gives only the
  exports to replace. An `import * as payment` of the replaced
  module becomes the name of the mock object. If the file uses
  the namespace for an export that the factory does not have, or
  in a type, the import stays as `paymentReal`, and the object
  has each real export: `const payment = { ...paymentReal,
  charge: spy() }`. This needs a factory with a spread of the
  real module. A value of the factory that reads the real module,
  such as `vi.fn(actual.charge)`, reads it from an import: `import
  * as paymentReal from '../src/payment'`, then
  `spy(paymentReal.charge)`. On a spy of the
  mock object, `vi.mocked(charge)` and `(charge as Mock)` become
  `charge`, and `charge.mockReturnValue(v)` becomes `charge.impl
  = () => v`.
  `vi.mock(import('../src/payment'), factory)` is the same as
  the call with the text of the path.

  A factory that gives only the real module (`async () => ({
  ...(await vi.importActual('dep')) })`) replaces nothing: the
  command removes the call.

  `const { charge } = await import('../src/payment')` in a test
  reads the mock object: `const { charge } = paymentMock`, if the
  factory has each name.

  In a file with these mock objects, a dynamic import of a project
  module becomes a call of `mockImport` with the mocks: `await
  import('../src/cart')` becomes `await mockImport(() =>
  import('../src/cart'), [[() => import('../src/payment'),
  paymentMock]])`. Each such call gives a new instance of the module
  if it imports a mock. vitest gives the same instance to each import
  until `vi.resetModules()`: if a test needs one instance in two
  imports, load it one time and keep the result. An import of a
  package stays. In a factory, `await import('../src/payment')` of the
  replaced module is the real module, as `importOriginal()` is.

  The command leaves the TODO for a call with no factory, a call in a
  function, a factory with other statements or with a key that is not
  a plain name, a `vi.hoisted` call that stays (see below),
  `vi.doMock`, a `require` call, a dynamic import of a replaced module
  in a different form than the one above, or with a path that is not a
  literal, a dynamic import at the top level before the last `vi.mock`
  call, a file that uses an export of the replaced project module that
  the factory does not have, and code before the last `vi.mock` call
  that uses a name of the new instance. The text below is for those
  files. These calls change the module for the whole file.
  `mockImport` gives a new instance of the module under test with its
  dependency replaced. A list of loaders gives one instance with each
  module of the list. At the top level of the file, that instance is
  for each test, as with `vi.mock`:

  ```ts
  const payment = { charge: spy(async () => ({ id: 'r1' })) }
  const { checkout } = await mockImport(() => import('../src/cart.ts'), [
    [() => import('../src/payment.ts'), payment],
  ])
  ```

  The tests then use `checkout` from that instance, not from an
  import at the top of the file. Remove that import.

  - The mock gives only the exports to replace. Each other export
    is the real one, so a factory that spreads the real module
    (`...(await vi.importActual(path))`) needs no spread.
    `vi.mock(path)` with no factory makes each export a spy that
    returns `undefined`. ubq has no automock: write `{ fn: spy() }`
    for each export that the test reads. With `vi.mock(path, { spy:
    true })`, each spy calls the real function: write `{ fn:
    spy(real.fn) }`, with `const real = await import(path)`. The
    TODO of each of the two calls names its form.
  - To change a mock for one test (`mockReturnValue` on a mocked
    export, `vi.mocked(fn).mockImplementation(impl)`), use
    `spyOn(payment, 'charge', impl)`. The change is in the
    instance, and the old value comes back when the test ends.
  - The mock replaces the dependency in each project module that
    the new instance imports, at each depth. It does not replace
    it in a package of `node_modules`: see "A dependency of a
    dependency" in `ubq guide mock`.
  - Only the project modules that import a mock, directly or
    through other project modules, are new in the instance. Each
    other module, also a module under test, is the one that the
    test file imports: a class, a React context, or a store is the
    same in the test and in the code under test.
  - `vi.mocked(x)` only changes the type of `x`. Use the spy that
    you gave to the mock. Where the file makes `x` as a spy
    (`const x = vi.fn()`), the command writes `x` for
    `vi.mocked(x)`, and for `(x as Mock)` and `(x as any)` before
    a call that gives an implementation.
  - The spies of a mock at the top level keep their calls from
    test to test. A test that counts calls makes its own spy with
    `spyOn(payment, 'charge')`, or a `beforeEach` hook sets
    `payment.charge.calls.length = 0`.
- **`onTestFinished(fn)`.** `ubq convert` changes it to
  `cleanup(fn)`: the function runs when the test ends, after the
  `afterEach` hooks, and the last one runs first. For a function
  with a parameter, or a call with a time limit, it writes a TODO:
  a cleanup function gets no argument.
- **`onTestFailed(fn)`.** ubq has a function with this name:
  `ubq convert` changes the import. The function runs when the
  test ends, if the test has a failure. For a function with a
  parameter, or a call with a time limit, it writes a TODO.
- **`vi.hoisted(fn)`.** ubq has no hoisting. `ubq convert` changes
  `const names = vi.hoisted(fn)` at the top level of a file to a
  call of `fn` in its place: `const names = (fn)()`. It does this
  only if no code before the statement has one of the names. For
  the other forms, it writes a TODO: make the values at the top
  level of the file, before the code that uses them.
- **`mockReturnValue`, `mockResolvedValue`, `mockImplementation`.**
  A spy gets its implementation when it is made: `spy(() => 1)`,
  `spy(async () => value)`. The command converts a call that is
  on the line that makes the spy. A statement on a later line
  becomes an assignment to `impl`: `s.mockReturnValue(v)` becomes
  `s.impl = () => v`. The change stays until the code sets `impl`
  again, as in vitest. The old spy keeps the value of the
  argument. So for an argument with a call, `new`, `await`, or an
  assignment in it, the command writes a form that runs that code
  one time: `s.mockReturnValue(make())` becomes `const value =
  make()` above the statement, and `s.impl = () => value`. Where
  a `const` above the statement would run the code at a different
  time (in a function, or after an other call of the statement),
  it becomes `(value => () => value)(make())`. A new error and
  `Promise.resolve(v)` stay in the function. A `Once` call as a statement adds a
  function to `next` of the spy: `s.mockReturnValueOnce(v)`
  becomes `s.next.push(() => v)`. Each call of the spy takes the
  first function of `next`, if there is one, and not `impl`. For
  a `Once` call on the line that makes a `vi.fn()` spy with a
  name, the command writes the spy, then a statement for each
  call. In other places (an argument, a key of an object), it
  writes a TODO: use `spy.results`, or `next`. In one
  test, a second `spyOn` on the same key replaces the first.
  A call of a `spy.results` spy after its last result throws.
  A jest mock gives `undefined` there. The forms:

  | vitest | ubq |
  | --- | --- |
  | `s.mockReturnValue(v)` on a later line | `s.impl = () => v` |
  | `s.mockReturnValueOnce(a).mockReturnValueOnce(b)` | `s.next.push(() => a, () => b)` |
  | `s.mockResolvedValueOnce(a).mockRejectedValueOnce(e)` | `s.next.push(async () => a, async () => { throw e })` |
  | `s.mockImplementationOnce(f)` | `s.next.push(f)` |
  | `const s = vi.fn().mockReturnValueOnce(a).mockReturnValue(b)` | `const s = spy()`, `s.next.push(() => a)`, `s.impl = () => b` |
  | `s.mockClear()`, `s.mockReset()` | `s.calls.length = 0` (for `mockReset`, also `s.impl = first`, the first implementation of the spy), or a new spy in each test |
  | `s.getMockImplementation()` | `s.impl` |
  | `vi.clearAllMocks()` | `spy.clear()` |

  A spy from a shared helper, or at the top level of a file, lives
  until the file ends. Make it in a function that each test
  calls, so that each test gets a new one.
- **`fn.mock.calls[0]`** is `fn.calls[0]!.args` in a TypeScript
  file, and `fn.calls[0].args` in a JavaScript file.
  `fn.mock.calls` as a list is `fn.calls.map(call => call.args)`,
  and `fn.mock.lastCall` is `fn.calls.at(-1)?.args`. The command
  writes these.
  `fn.mock.results[0].value` is `fn.calls[0]?.result`.
  For a spy with a typed function, `args` has the types of its
  parameters. For a spy with no type, and for a function with
  overloads, `args` has the type `unknown[]`: it compares with a value of each type. To read a
  property of an argument, give the spy a type, test the type of
  the argument first, or cast it. Where the old code read an argument as
  `any`, the command adds the cast (see "The type check").
- **`fn.mock.contexts`, `fn.mock.instances`.** Each call of a spy
  has its `this` value: `fn.calls[0]?.this`. The command writes
  `fn.calls.map(call => call.this)` for the list.
- **`vi.fn().mockReturnValue(v)`** becomes `spy((..._args: any[])
  => v)` in a TypeScript file: as the mock of vitest, it takes
  each argument. The same is true for `mockResolvedValue`,
  `mockRejectedValue`, and `mockImplementation(() => v)`. A spy
  with a type keeps it: `vi.fn<F>().mockReturnValue(v)` becomes
  `spy<F>(() => v)`, and `vi.fn() as Mock<F>` becomes `spy<F>()`.
  `vi.fn() as unknown as typeof fetch` becomes `spy<typeof
  fetch>()`.
  For a better check, give the function its parameters:
  `spy((id: number) => v)`.
- **The types `Mock`, `MockInstance`, and `MockedFunction`** of
  an import of vitest, `@jest/globals`, or `bun:test` become the
  type `Spy` of ubqtest, and the command adds `type Spy` to the
  import: `Mock` and `Mock<any>` become `Spy`, and `Mock<F>`
  becomes `Spy<F>`. `ReturnType<typeof vi.fn>` and
  `ReturnType<typeof vi.spyOn>` become `Spy`. A type with two
  arguments, a type with a list of arguments (`Mock<[number]>`),
  `Mocked<T>`, and `jest.Mock` get a TODO.
- **A spy in an object with a cast.** `const span = { end: vi.fn() }
  as unknown as Span` hides the type of the spy, and
  `assert.wasCalledTimes(span.end, 1)` is then a type error. The
  command gives the spy its own `const` before the object, and uses
  that name where the old code used `span.end` as a spy (in
  `expect()`, with `.mock`, and in `vi.mocked()`):

  ```ts
  const end = spy()
  const span = { end } as unknown as Span
  run(span)
  assert.wasCalledTimes(end, 1)
  ```

  The name is the key, or the name of the object and the key
  (`spanEnd`) if the block has a variable with the name of the key.
  The command does this for a `const` with a cast or a type, whose
  value is an object literal in the file. It changes nothing if the
  code assigns to the key, reads the object with `[...]`, or declares
  the name of the object again. Do those by hand, in the same form.
- **`vi.restoreAllMocks()`, `mockRestore()`.** A `spyOn` spy goes back
  when its test ends. The spy that `spyOn` returns has `restore()`,
  which puts the method back before that. A `spy()` spy has no
  `restore`. The command removes a hook that only restores, and each
  call in a hook or at the end of a function. If the spy has no other
  use, `const s = vi.spyOn(...)` becomes `spyOn(...)`. A
  `s.mockRestore()` call at a different place becomes `s.restore()`,
  if a `const` in a block around the call makes `s` with `vi.spyOn`:

  ```ts
  const s = spyOn(channel, 'publish', () => {})
  send()
  s.restore()
  channel.publish('real')
  ```

  Each other call that is not at the end of a test goes, and gets a
  TODO, such as `vi.restoreAllMocks()`: if the code after it needs the
  real method, call `s.restore()` there for each `spyOn` spy.

  A helper of the project can give a restore function (`restore: ()
  => spy.mockRestore()`), and a test file can assign it to a
  variable that a hook calls (`restore = m.restore`, with
  `afterEach(() => restore())`). If the helper and the test files are
  in the same run, the command removes the variable, the hook, and
  each assignment. It removes the function from the helper if no other
  code of the run reads it. Else a TODO stays at the hook or at the
  function.
- **Fake timers.** Make the clock in the test that uses it, or
  in a `beforeEach` hook. The clock goes back when the test ends.
  A test that ends with a timer that waits on its clock fails.
  `clock.restore()` drops each timer that waits, as
  `vi.useRealTimers()` does.
  A `vi.useRealTimers()` call at a place where no clock runs
  keeps a TODO: delete the call, if no hook and no setup file
  makes a clock for that test. The command deletes such a call
  that is the first statement of a test, if each
  `vi.useFakeTimers()` of the file becomes the clock of a test or
  of a hook, and no config of the old tool and no other file of
  the project makes a fake clock. The command reads the list of
  files from git: in a folder that is not a git repository, the
  TODO stays.

  | vitest | ubq |
  | --- | --- |
  | `vi.useFakeTimers()` | `const clock = fakeClock()` |
  | `vi.setSystemTime(t)` | `clock.set(t)` |
  | `vi.getTimerCount()` | `clock.timers` |
  | `vi.advanceTimersByTime(ms)` | `clock.tickSync(ms)` |
  | `vi.advanceTimersByTimeAsync(ms)` | `await clock.tick(ms)` |
  | `vi.advanceTimersToNextTimer()` | `clock.nextSync()` |
  | `vi.advanceTimersToNextTimerAsync()` | `await clock.next()` |
  | `vi.runAllTimers()` | `clock.runAllSync()` |
  | `vi.runAllTimersAsync()` | `await clock.runAll()` |
  | `vi.runOnlyPendingTimers()` | `clock.runPendingSync()` |
  | `vi.runOnlyPendingTimersAsync()` | `await clock.runPending()` |
  | `vi.useRealTimers()` | `clock.restore()` |

  The command makes these changes for `vi.useFakeTimers()` with
  no argument, as a statement of a test or of a `beforeEach` or
  `beforeAll` hook. For a hook, it puts `let clock: FakeClock`
  before the hook, and the hook assigns the clock. A clock of a
  `beforeAll` hook lasts for the tests of its group. A TODO stays
  for each other place, for a file that has the name `clock`, and
  for a call that does not do the same work: text as the time of
  `vi.setSystemTime`, `advanceTimersToNextTimer` with a count of
  steps (call `clock.next()` one time for each step), and
  `advanceTimersToNextTimer` of Bun, which runs one timer. `clock.next()` runs each timer that is due at the time of
  the next one, as vitest and jest do, and returns their count. A
  `setImmediate` that one of these timers starts runs in the next
  step, as in vitest.

  `vi.useRealTimers()` becomes `clock.restore()` at each place
  where the name `clock` is a clock. With no clock there, the
  command deletes the call in a hook and as the last statement of
  a function, and a TODO stays at other places. An `afterEach`
  hook does not have the clock that a test makes: if such a test
  then ends with a timer that waits, it fails. Put
  `clock.restore()` at the end of that test.

  A timer of 0 ms runs after 1 ms, as in Node. So
  `clock.tick(0)` does not run a `setTimeout(fn, 0)`, and
  `vi.advanceTimersByTime(0)` did. For the behavior of vitest and
  jest, make the clock with `fakeClock({ runZeroSync: true })`: a
  `setTimeout(fn, 0)` is then due at the current time, and code
  that reads `Date.now()` in it gets the time that the old test
  expects. The command writes this option if a test moves the clock
  by 0, or starts a `setTimeout` of 0 ms on it. It does not see the
  timers of the code under test: if a time in a converted test is 1
  ms late, add the option. A `setInterval` of 0 is 1 ms with each
  clock.

  `clock.tickSync` and `clock.runAllSync` run no promise callback,
  as the sync functions of vitest. If a timer of the test starts
  in a promise callback (code after an `await`), the sync form
  does not run it: use `await clock.tick(ms)`.

  `clock.tick` and `clock.runAll` return a promise. In a callback
  that the code under test calls, an `await` makes the callback
  async, and that code then gets a promise in place of the result.
  The command says so in the TODO of an async function of vitest
  in such a callback. Move the tick and the code after it out of
  the callback, into the test. Make the callback async only if the
  code under test awaits it.

  `fakeClock()` starts at the real time. `fakeClock({ now: 0 })`
  starts at 0, and code that subtracts from `Date.now()` then gets
  a value below 0.
- **`vi.clearAllMocks()`, `vi.resetAllMocks()`, `mockReset()`.**
  `ubq convert` changes `vi.clearAllMocks()` to `spy.clear()`,
  which forgets the calls of each spy of the file. It changes the
  statement `s.mockClear()` to
  `s.calls.length = 0`.

  `mockReset()` of vitest 3 also gives the spy its first
  implementation: `impl` of `vi.fn(impl)`, or none for `vi.fn()`.
  `mockReset()` of jest always gives none. `ubq convert` changes
  `s.mockReset()` to `s.calls.length = 0` and `s.impl = impl` (or
  `s.impl = undefined`), and also `s.next.length = 0` if the file
  has a `...Once` call. It does this for a spy that a `const` in a
  block around the call makes, and for a spy with no implementation
  that is the only declaration of its name:

  ```ts
  const load = vi.fn(() => 1)
  beforeEach(() => {
    load.mockReset()
  })
  ```

  ```ts
  const load = spy(() => 1)
  beforeEach(() => {
    load.calls.length = 0
    load.impl = () => 1
  })
  ```

  For each other spy, it writes a TODO: a `let`, a key of an
  object, a `spyOn` spy, and an implementation that uses a name of
  the old tool or a name that the code between declares again.

  `ubq convert` changes `vi.resetAllMocks()` to `spy.clear()`, and
  an `s.impl` statement for each such spy that the call can see.
  `spy.clear()` does not change `impl` or `next`. If the file makes
  a spy in a different way, or has a `vi.mock` call, a TODO stays:
  set `impl` and `next` for each other spy that a test changed. The
  command cannot see a spy that a different file makes.
  A spy that a test makes is new in each test: delete the call. A
  spy at the top level of the file keeps its calls from test to
  test: make it in the test or in a `beforeEach` hook. To forget the
  calls of a spy in a test: `s.calls.length = 0`.
- **`vi.stubGlobal(name, value)`.** `ubq convert` makes it
  `stub(globalThis, name, value)`, and `vi.stubEnv(name, value)`
  `env({ [name]: value })`. Both put the old value back when the test
  ends. The command deletes `vi.unstubAllGlobals()` and
  `vi.unstubAllEnvs()` in a hook, and as the last statement of a
  function. At other places a TODO stays: delete the call. If the type
  checker reports a fake value with too few properties, cast it: `{
  userAgent: 'x' } as Navigator`.
- **`vi.waitFor(fn)`, `vi.waitUntil(fn)`.** `await
  assert.eventually(() => value, pattern)`. It resolves to the
  value that matched, as `vi.waitFor` does. `ubq convert` changes
  the statement `await vi.waitUntil(fn)` to `await
  assert.eventually(fn, value => !!value)`, in a file with no fake
  timers, if the time limit is a number or is not there. A limit
  above the 2000 ms of `assert.eventually` becomes its option:
  `{ timeout: 5000 }`. With the same limits, it changes
  `await vi.waitFor(fn)` if the function has one check of a value:
  `toHaveLength(n)`, `toHaveBeenCalledTimes(n)`,
  `toHaveBeenCalled()`, `toBe(literal)`, `toBeGreaterThan(n)`, or
  `toContain('text')`.
  `await vi.waitFor(() => expect(list).toHaveLength(1))` becomes
  `await assert.eventually(() => list.length, 1)`. For the other
  forms, it writes a TODO.
- **`waitFor(fn)` of Testing Library.** `waitFor` calls the
  function again after it throws. In ubq, a failed assertion
  fails the test also if other code catches its error, so an
  assertion in the function fails the test at the first call
  where it fails. The command writes a TODO at a `waitFor` or
  `vi.waitFor` call with an assertion in its function. Use
  `await assert.eventually(() => value, pattern)`, or a function
  with no assertion: `if (!isMatch(value, pattern)) throw new
  Error('not yet')`.
- **`vi.resetModules()` with a dynamic import.** `await
  mockImport(() => import('../src/a.ts'), [], { fresh: true })`
  gives a new instance of the module, and of each module of the
  project that it imports. A package is not new. For a new
  instance of only one module, give it an empty mock: `[() =>
  import('../src/config.ts'), {}]`.
- **`beforeEach` and the other hooks.** See "Hooks".
- **Globals.** jest gives `describe`, `it`, and `expect` with no
  import. ubq has no globals. The command adds the import.
- **A DOM (jsdom, happy-dom), and Testing Library.** The `dom`
  key of the ubq configuration gives a test file its DOM before
  the file loads, as `environment` of vitest and `testEnvironment`
  of jest do. Read `ubq guide dom`. The command writes the key:
  - from `test.environment` of the vitest config, or
    `testEnvironment` of the jest config: each test file gets the
    DOM. For jest, the key has `"url": "http://localhost/"`, the
    address of the page of jest;
  - with no DOM in the config, for the files that have an
    `@vitest-environment` or `@jest-environment` comment for jsdom
    or happy-dom, and for the files that import Testing Library.
    The key lists them in `include`: change the list to a pattern
    if one fits, such as `"src/**/*.test.tsx"`.

  The command removes the environment comment. A file with an
  `@vitest-environment node` comment in a project with a DOM for
  each file gets the DOM too, and the command prints a note with
  the names of those files: use `include` if that file must
  have none. Testing Library removes what a test rendered when
  the test ends, as in jest and vitest: a call of its `cleanup` in
  an `afterEach` hook can go. On Node, a `.tsx` or `.jsx` file
  needs the `transform` key: `ubq doctor` has the choices for the
  person who owns the project. If jsdom is in
  the project only because jest brought it, add it: `npm install
  --save-dev jsdom`. The `dom` key is for Node and Bun: jsdom
  and happy-dom do not load in a test process of Deno.
- **jest-dom (`toBeInTheDocument` and the others).** The command
  changes the checks of the table above. The others have a TODO:
  read the property of the element, and assert on it. An element
  that a `queryBy` function did not find is `null`. For a test of real
  browser behavior (layout, focus, navigation), tell the user
  about browser tests: `ubq guide browser`.
- **A custom environment, a transform of jest or a plugin of
  vite.** ubq has none: the `transform` key of ubq is only the
  compiler for TypeScript and JSX. Tell the user about each test
  file that needs one.
- **A Cloudflare Worker (`cloudflare:test`,
  `@cloudflare/vitest-pool-workers`).** These tests run in the Workers
  runtime with ubq too. Read `ubq guide workers`. The command reads
  `vitest.config.*` of the project and writes the `workers` key to
  `package.json`: one entry for each project of the config, with its
  wrangler config, its test files, and the plain values of
  `miniflare.bindings` as `vars`. Read the notes that it prints: a
  value that is not plain must go into `vars` by hand. Each other key
  of `miniflare` (such as `serviceBindings`) gets a note: ubq uses the
  wrangler config for them. A binding for the D1 migrations
  (`TEST_MIGRATIONS: await readD1Migrations(...)`) gets no note and is
  not in `vars`: `migrate` does that work. If the project has a copy
  of its wrangler config for the tests, which leaves out `containers`
  or a service binding, the copy is not necessary: ubq loads a config
  with them. A service binding to a Worker that is not this one
  answers `fetch` with 503. A test that checks that status can need a
  change. If a setup file of the config only applied D1 migrations,
  the command adds `await migrate('DB')` to each test file of that
  project, and says that the setup file can go. The command also
  changes these names of `cloudflare:test`:

  | vitest plugin | ubq |
  | --- | --- |
  | `env` from `cloudflare:test` | `env` from `cloudflare:workers` |
  | `createExecutionContext()` | `executionContext()` |
  | `await waitOnExecutionContext(ctx)` | `await ctx.settled()` |
  | `createScheduledController(options)` | `scheduledController(options)` |
  | `applyD1Migrations(env.DB, env.TEST_MIGRATIONS)` | `await migrate('DB')` |
  | `SELF.fetch(request)` | `exports.default.fetch(request)`, with `exports` from `cloudflare:workers` |

  ubq has no `fetchMock`, `runInDurableObject`, or the
  other names: write the test without them. Values that the
  vitest config gave to the tests (`miniflare.bindings`) go in
  `vars` of the `workers` entry in the ubq configuration.
  The plugin gave each test its own storage. ubq gives each
  test file its own storage. A setup file of the vitest config
  (`setupFiles`) becomes a module that exports a function, and
  each test file awaits that function at its top level. The
  module cannot do the work when it loads: workerd permits I/O
  at the top level only in the test file itself. For D1
  migrations, the line is `await migrate('DB')` in each test
  file.

## Deno.test

`ubq convert` changes a file that calls `Deno.test`, and a file
that imports the assertions of the standard library of Deno
(`@std/assert`, `jsr:@std/assert`, `https://deno.land/std/assert/`).

| Deno | ubq |
| --- | --- |
| `Deno.test(name, fn)`, `Deno.test(name, options, fn)` | `test(name, fn)` |
| `Deno.test({ name, fn })`, `Deno.test(options, fn)` | `test(name, fn)` |
| `Deno.test(function name() {})` | `test('name', function name() {})` |
| `ignore: condition` | `{ skip: condition ? 'condition' : false }` |
| `ignore: true`, `Deno.test.ignore(name, fn)` | `{ skip: 'ignore' }` |
| `sanitizeOps`, `sanitizeResources`, `sanitizeExit` | removed |
| `assertEquals(a, b)` | `assert.deepEqual(a, b)` |
| `assertNotEquals(a, b)` | `assert(!isDeepEqual(a, b))` |
| `assertStrictEquals`, `assertNotStrictEquals` | `assert.equal`, `assert.notEqual` |
| `assertExists(a)` | `assert(a != null)` |
| `assertFalse(a)` | `assert(!a)` |
| `assertMatch(text, re)`, `assertNotMatch(text, re)` | `assert.match(text, re)`, `assert.equal(text.match(re), null)` |
| `assertStringIncludes(text, part)` | `assert.contains(text, part)` |
| `assertArrayIncludes(list, ['a', 1])` | `assert.contains(list, 'a')` and `assert.contains(list, 1)`. If `list` is not a name: `assert.match(list, any.arrayWith('a', 1))` |
| `assertObjectMatch(a, part)` | `assert.match(a, part)` |
| `assertInstanceOf(a, Class)` | `assert(a instanceof Class)` |
| `assertGreater`, `assertGreaterOrEqual`, `assertLess`, `assertLessOrEqual` | `assert.greaterThan`, `assert.greaterThanOrEqual`, `assert.lessThan`, `assert.lessThanOrEqual` |
| `assertThrows(fn)`, `assertThrows(fn, Class)` | `assert.throws(fn, Error)`, `assert.throws(fn, Class)` |
| `assertThrows(fn, Class, 'part')` | `assert.contains(assert.throws(fn, Class).message, 'part')` |
| `await assertRejects(fn, Class)` | `await assert.rejects(fn, Class)` |
| `await assertSnapshot(t, value)` | `assert.snapshot(value)` |
| `unreachable()`, `fail(text)` | `assert.fail('unreachable')`, `assert.fail(text)` |
| `describe`, `it`, and the hooks of `@std/testing/bdd` | `describe`, `test`, and the hooks of ubq |

The message of an assertion, its last argument, stays.

Things to check by hand:

- **How to run.** `deno run -A node_modules/ubqtest/cli.js` runs
  the tests on Deno. `npx ubq` runs them on Node, where the `Deno`
  global does not exist. The command prints a note with the files.
- **The time limit.** `Deno.test` had none. A test of ubq has
  5000 ms: for more, set the `timeout` key, or `test(name, {
  timeout: ms }, fn)`.
- **The sanitizers.** ubq has no `sanitize` options. Its own rules
  for a timer, a promise, or a process that a test leaves are in
  "Rules that fail a test" of GUIDE.md.
- **`permissions`** and each other option have a TODO. The flags
  of the `deno run` command give the permissions for all tests.
- **`t.step(name, fn)`** has a TODO: ubq has no test in a test.
  Make the test a `describe()`, and each step a `test()`. A test
  function that only passes `t` to `assertSnapshot` loses the
  parameter.
- **`assertArrayIncludes` with a value that is not a literal**
  has a TODO. `assert.contains` compares with `===`. For an
  object: `assert(list.some(item => isDeepEqual(item, value)))`.
- **`assertAlmostEquals`, `assertIsError`, `equal`, and
  `AssertionError`** have a TODO. `equal(a, b)` is `isDeepEqual(a,
  b)`. `assert.close(value, target, digits)` takes a count of
  digits, not a tolerance.
- **Snapshots.** ubq does not read the `__snapshots__` files of
  Deno. Run `ubq --update`, compare the new entries with the old
  text, and delete the old files.

## mocha

The command converts `describe`, `it`, the hooks, and the calls
of `node:assert` in a file of mocha. The file can use the globals
of mocha, or get the functions from `'mocha'` with `import { describe,
it } from 'mocha'` or `const { describe, it } = require('mocha')`:
that import goes away. `import 'mocha'` also goes away. An
`import type` from `'mocha'` stays, and each statement that uses
one of its types gets a TODO. The command does not change a file
that gets the class `Mocha` (`import Mocha from 'mocha'`): it runs
tests, and is not a test file.

The command does not change the assertions of `chai` and the calls
of `sinon`. In a file of mocha, the `chai` or `sinon` import stays,
with one TODO at the import, and each call of them stays with no
TODO. Write them by hand:

| chai, sinon | ubq |
|---|---|
| `expect(a).to.equal(b)`, `assert.strictEqual(a, b)` of chai | `assert.equal(a, b)` |
| `expect(a).to.deep.equal(b)` | `assert.deepEqual(a, b)` |
| `expect(a).to.be.true` | `assert.equal(a, true)` |
| `expect(a).to.include(b)` | `assert.contains(a, b)` |
| `expect(fn).to.throw(X)` | `assert.throws(fn, X)` |
| `sinon.spy()` | `spy()` |
| `sinon.spy(object, 'key')` | `spyOn(object, 'key')` |
| `sinon.stub(object, 'key').returns(1)` | `spyOn(object, 'key', () => 1)` |
| `expect(s.calledOnce).to.be.true` | `assert.wasCalledTimes(s, 1)` |
| `sinon.useFakeTimers()`, `clock.tick(ms)` | `fakeClock()`, `clock.tickSync(ms)` |

A file that imports `chai` or `sinon`, and uses the globals with no
import of `'mocha'`, is a file of mocha only if the project shows
mocha (see "A file that imports no test tool") or the command has
`--from mocha`. If not, the command does not change it, and the
report counts it as a file "with no known test tool". In a file of
a different tool, such as vitest with `sinon`, the import stays
with no TODO.

The command does not change
`this.timeout(ms)`, and writes no TODO for it. Change it by hand
to `test(name, { timeout: ms }, fn)`.

## Playwright Test

For tests that import from `@playwright/test`, also through a
local module (see "A file that imports its test tool from a local
module"). ubq has the page
of Playwright, with Chromium, Firefox, or WebKit: `browser()` from
`'ubqtest/browser'`. Read `ubq guide browser`
first. The project needs `playwright-core`, and `npx ubq browser
install`. After the conversion, remove `@playwright/test`.

| Playwright Test | ubq |
| --- | --- |
| `test(name, async ({ page }) => { ... })` | `test(name, async () => { const page = await browser() ... })` |
| `async ({ page, context }) =>` | `const page = await browser()`, `const context = page.context()` |
| `async ({ request }) =>` | `const request = await apiRequest()`, from `'ubqtest/browser'`: no browser starts (`page.request` in a test with `page`) |
| `async ({ baseURL }) =>` | `import { baseURL } from 'ubqtest/browser'`: the `browser.url` key |
| `async ({ browserName }) =>` | `import { browserName } from 'ubqtest/browser'`: the `browser.type` key |
| `test.describe(name, fn)`, `test.describe.serial`, `test.describe.parallel` | `describe(name, fn)` |
| `await expect(locator).toHaveText('a')`, `toHaveText(/a/)` | `await assert.eventually(() => locator.textContent(), 'a')` |
| `await expect(locator).toHaveText(['a', 'b'])` | `await assert.eventually(() => locator.allTextContents(), ['a', 'b'])` |
| `await expect(locator).toContainText('a')` | `await assert.eventually(() => locator.textContent(), /a/)` |
| `toBeVisible()`, `toBeHidden()`, `toBeEnabled()`, `toBeDisabled()`, `toBeChecked()`, `toBeEditable()` | `await assert.eventually(() => locator.isVisible(), true)`, and the same with `isHidden`, `isEnabled`, `isDisabled`, `isChecked`, `isEditable` |
| `not.toBeVisible()` and the others of that row | `await assert.eventually(() => locator.isVisible(), false)` |
| `toHaveCount(n)`, `toHaveValue(v)`, `toHaveAttribute(name, v)` | `assert.eventually` with `locator.count()`, `locator.inputValue()`, `locator.getAttribute(name)` |
| `await expect(page).toHaveTitle(t)`, `toHaveURL(u)` | `await assert.eventually(() => page.title(), t)`, `() => page.url(), u` (for a full URL: a path gets a TODO) |
| `await expect.poll(fn).toBe('done')`, `.toEqual(3)` (a literal) | `await assert.eventually(fn, 'done')`. For a value that is not a literal (`toBe(expected)`): `assert.eventually(fn, value => Object.is(value, expected))`. The command cannot see if the value is an object, and an object in a pattern is partial, so a function does the check |
| `expect.poll(fn).toMatchObject({ ... })` | `assert.eventually(fn, { ... })` |
| `expect.poll(fn).toBeDefined()`, `expect.poll(fn).not.toBe(value)` | `assert.eventually(fn, value => value !== undefined)`, `assert.eventually(fn, v => v !== value)` |
| `expect.poll(fn, { timeout: 180_000, intervals: [5000] })` | `assert.eventually(fn, pattern, { timeout: 180_000, interval: 5000 })`, also if the options are a constant of the file |
| `expect.poll(fn).toEqual(expect.arrayContaining(['a']))`, `.toHaveLength(1)`, `.not.toBe(x)` | `assert.eventually(fn, any.arrayWith('a'))`, `assert.eventually(fn, value => value.length === 1)`, `value => !Object.is(value, x)` |
| `expect.poll(fn).toEqual({ a: 1 })`, `expect.poll(fn).toContain(x)` | `assert.eventually(fn, value => isDeepEqual(value, { a: 1 }))`, `assert.eventually(fn, value => value.includes(x))`. An object in the pattern of `assert.eventually` is partial, so a function does the exact check |
| `toHaveCSS(name, value)`, `toHaveJSProperty(name, value)` | no rule: `await assert.eventually(() => locator.evaluate(element => getComputedStyle(element).getPropertyValue('color')), value)`, `await assert.eventually(() => locator.evaluate(element => element.checked), value)` |
| `toBeFocused()` | `await assert.eventually(() => locator.evaluate(element => element === document.activeElement), true)` |
| `expect(value).toBe(x)`, `expect.soft(value)`, and the other checks of a value | the forms of "vitest, jest, and bun:test" above |
| `import { type Page, devices } from '@playwright/test'` | the same names from `'playwright-core'`. A file with no test and with a name that the library does not have, such as `defineConfig` of a config, stays as it is |
| `import type { Page } from '@playwright/test'` | `import type { Page } from 'playwright-core'`, for each name that is a type of the library. A type of the test tool, such as `TestInfo`, stays in the import from `'@playwright/test'`, with a TODO: ubq has no test object. The same for `type TestInfo` in an import of values |

Things to check by hand:

- **`toHaveText` with text.** Playwright removes the spaces at
  the ends of the text of the element, and makes each group of
  spaces between words one space. `locator.textContent()` gives
  the text as it is. If the new check fails with spaces or line
  ends in the actual value, use a RegExp, or read
  `locator.innerText()`. Do not remove the check.
- **The time limit of a check.** `assert.eventually` waits 2000
  ms. A check of Playwright waits 5000 ms, or the time of its
  `{ timeout }` option. `ubq convert` gives each check its limit:
  `await assert.eventually(fn, pattern, { timeout: 5000 })`. If
  the `expect.timeout` key of the old config has a different
  time, change the number. Where 2000 ms is enough, remove the
  option. A test of ubq has 5000 ms, and a test of Playwright
  Test had 30 seconds: a test that waits for more than one slow
  check needs the `timeout` key, or `test(name, { timeout: ms },
  fn)`. A check with an other option has a TODO, and so does
  `expect.poll` with more than one interval. The options of
  `expect.poll` can be a constant of the file, or of a file that
  the file imports with a relative path, if both are in one run
  of `ubq convert`. For a name that the command cannot read,
  such as an import from a package, it writes `{ timeout:
  OPTIONS.timeout, interval: OPTIONS.intervals[0] }`. If that
  list has more than one interval, the check waits the first
  one between each two calls. If the object has no `timeout` or
  no `intervals`, the call throws: write the options by hand.
- **`testInfo`.** A test with a second parameter has a TODO: ubq
  has no test object. For a unique ID in place of
  `testInfo.testId`: `crypto.randomUUID()`.
- **The time limit of a wait.** `page.waitForRequest`,
  `page.waitForResponse`, and `page.waitForEvent` wait 2000 ms on
  a page of `browser()`. Playwright Test gives them the time of
  the test. If a wait ends too early, call
  `page.setDefaultTimeout(30_000)` after `browser()`.
- **Errors in the page.** An error that the page does not catch
  fails the test of ubq. Playwright Test ignores it. If the page
  makes the error on purpose: `browser({ pageErrors: 'allow' })`.
  For each page of the project: `"browser": { "pageErrors":
  "allow" }` in the `ubq` key.
- **Hooks.** A hook with no fixture becomes the hook of ubq:
  `test.beforeAll(async () => { ... })` is `beforeAll(async () =>
  { ... })`. `test.beforeEach(async ({ page }) => { ... })` has a
  TODO. Make a function that opens the page, and call it in each
  test:

  ```ts
  const open = async () => {
    const page = await browser()
    await page.goto('/count.html')
    return page
  }
  ```

  The command puts `const page = await browser()` in each test
  that had `page`. Change that line to `const page = await
  open()`.
- **`request`.** The request object of a page shares the cookies
  of the page. The `request` fixture of Playwright Test did not.
  A test with only `request` gets `apiRequest()`, which starts no
  browser and shares no cookies.
- **Other fixtures.** A test that gets `browser` or a fixture that the project made with `test.extend` has a
  TODO. The other tests of its file convert. For a fixture of the project, call a function in the
  test, with `cleanup()` for its end. For a project with many
  test files that use one `test.extend`, see "Many files with one
  `test.extend`" below.
- **`playwright.config`.** ubq does not read it. The command
  prints a note with the `"browser"` key for `baseURL` and
  `webServer`: `"ubq": { "browser": { "url": "http://localhost:4173",
  "command": "npm run preview" } }`. Options of a context, such as
  `viewport` and `locale` of `use` or of `test.use`, are the
  argument of `browser()`. `launchOptions` and `channel` of `use`
  are the `"launch"` part of the `"browser"` key, or of one call:
  `browser({ launch: { channel: 'chromium' } })`. If the config
  has a project for Firefox or WebKit, the command prints the
  `"runs"` key with one entry for each browser: see `ubq guide
  browser`.
  For more than one `webServer`, `"command"` is a list of
  commands. `timeout` of `webServer` is `"timeout"` of the
  `"browser"` key, and the note has it. The command prints a note
  for `globalSetup`, `globalTeardown`, and `reporter`. With `workers`, the command prints a second note, with
  the `"parallel"` key to add. With `workers: 1`: if the test
  files share one server and cannot run at the same time, add
  `"parallel": false`.
- **Something still open at the end of a file.** Playwright Test
  ends its workers with a connection or a timer still open. ubq
  reports a file error: "the tests ended, but the process did not
  exit", with the kind of thing that is open, and a `HANG` block
  that names the line that opened it and the test. Close it in
  the test or the helper that opened it, with `cleanup()`.
- **Tests run one at a time in a file**, and each test has a new
  context. Test files run at the same time, as the workers of
  Playwright do, but for `"parallel": false`.
- **`test.step`.** A step that is a statement becomes its code
  in a block, with the name of the step in a comment. A step
  whose value the test uses, or with a `return`, becomes a call
  of its function: `await (async () => 1)()`. A step whose
  function has a parameter has a TODO.
- **`test.skip(condition, reason)`.** In a test it becomes `if
  (condition) skip(reason)`, with the `skip` of the test:
  `test(name, async ({ skip }) => { ... })`. At the top of a file
  or of a group it becomes a hook: `beforeEach(({ skip }) => { if
  (condition) skip(reason) })`. With no reason, or in a hook, it
  has a TODO.
- **`test.fail(name, fn)`** becomes `test(name, { fails: 'TODO(ubq):
  the reason' }, fn)`. `test.fail(true, 'reason')` as a statement
  of a test becomes the option of that test: `test(name, { fails:
  'reason' }, fn)`. `test.fail()` and `test.fail(condition,
  reason)` in a test have a TODO: ubq has no such call. Use the
  option: `{ fails: condition && 'the reason' }`.
- **`test.describe.configure({ mode: 'serial' })`.** The command
  removes it: the tests of a file run one at a time, in their
  order. A test after a failed test still runs. Other options
  have a TODO.
- **`test.setTimeout(60_000)`** as a statement of a test becomes
  the option of the test: `test(name, { timeout: 60_000 }, fn)`.
  `test.slow()`, and `test.setTimeout` with a value that is not
  a number, have a TODO. `test.slow()` made the limit three
  times as long.
- **Many files with one `test.extend`.** Before `ubq convert`,
  write the result of `test.extend` again by hand, as a function
  with the same name that calls `test` of ubq. Then the test files
  do not change. The command prints a note with the count of
  the calls of such a result, for each of its methods. If the local module of `test.extend` stays, the
  command converts each test file that imports `test` from it,
  and each fixture of the project has a TODO.
  Each fixture becomes a value that the function makes for the
  test:

  ```ts
  import { test, type TestContext } from 'ubqtest'
  import { browser, browserName } from 'ubqtest/browser'
  import type { Page } from 'playwright-core'

  interface Fixtures {
    page: Page
    browserName: typeof browserName
    testUrl: (path: string) => string
    skip: TestContext['skip']
  }

  export const myTest = (name: string, fn: (fixtures: Fixtures) => Promise<void>) =>
    test(name, { timeout: 30_000 }, async ({ skip }) => {
      const page = await browser()
      await fn({ page, browserName, testUrl: path => `/pages${path}`, skip })
    })
  ```

  `ubq review` compares the tests of such a function. The name
  and the test function must be arguments with plain names, not
  `...rest`. A fixture with work after `use()` puts that work in
  `cleanup()`. A `myTest.skip(condition)` in a test becomes `if
  (condition) skip('reason')`, with `skip` from the fixtures.
- **Traces, screenshots, and video.** For `trace` of `use`, add
  `"trace": true` to the `"browser"` key: a failed test keeps a
  trace, with screenshots, in `.ubq/traces`. ubq keeps no video.
  `toHaveScreenshot` has no form in ubq: tell the user, and do
  not remove the test with no answer.
- **The names of the files.** Playwright Test runs `*.spec.ts`.
  ubq runs `*.test.ts`: rename the files, or set `"include"`.

A test that uses the Playwright library with a different test tool
(`chromium.launch()` in a vitest file) converts as a test of that
tool. The launch has a TODO: `browser()` starts the browser, and
closes the page when the test ends.

## Helper files

A helper file has no test in it, and `ubq convert` does not change
its code. A file that a converted file imports, also through an
other file, runs in the test process as the tests do. If it is an
ES module (it has an `import`), Node gives it no `__dirname` and
no `__filename`. The command prints a note that names each such
file. In a helper of the tests, write `import.meta.dirname` and
`import.meta.filename`. Do not change source of the project that
also builds as CommonJS: set the `transform` key.

A named import from a CommonJS package can fail in Node, where a
compiler of the old tool made it work: `import Plugin, { make }
from 'a-commonjs-package'`. Node reports that the module does not
provide the export. Import the default, and read the name from
it: `const { make } = Plugin`.

A JSON file is the same: `import { bin } from '../package.json'`
fails in Node. Import the default with the attribute, and read
the name from it: `import pkg from '../package.json' with { type:
'json' }`, then `const { bin } = pkg`.

`process.argv[1]` in a test is the path of the test file, where
the old tool had the path of its own program. Do not read the
elements after it: they are not the same in each kind of run.

## Hooks

ubq has `beforeEach`, `afterEach`, `beforeAll`, and `afterAll`,
with the rules of jest and vitest: `ubq guide` has them.
`ubq convert` changes each hook to the hook of ubq, and adds the
import. `before` and `after` of `node:test` and mocha become
`beforeAll` and `afterAll`.

A hook gets a TODO for a form that ubq does not have:

- **A second argument** (`beforeEach(fn, 30000)`). A `beforeEach`
  or an `afterEach` hook of ubq takes only the function, and has
  the time limit of its test: delete the argument. For
  `beforeAll(fn, 30000)` and `afterAll(fn, 30000)`, `ubq convert`
  writes `beforeAll({ timeout: 30000 }, fn)`, if the limit is a
  number or names with `+`, `-`, and `*`. For an other form of
  the limit, the TODO stays.
- **A function with a parameter.** The function of a `beforeEach`
  or an `afterEach` hook of ubq gets the argument of the test
  function: `{ signal, skip }`. A `beforeAll` or an `afterAll`
  hook gets none. ubq has no `done` callback, no context of
  vitest, and no test object of tap or ava. Return a promise in
  place of `done`. Keep a shared value in a variable of the file
  or of the group:

  ```ts
  let db: Db
  beforeEach(async () => {
    db = await open(':memory:')
    cleanup(() => db.close())
  })
  test('adds', () => {
    db.add(1)
    assert.equal(db.count(), 1)
  })
  ```

- **A function that returns a function** (vitest). vitest runs the
  returned function after the test or the group. ubq does not.
  Call `cleanup(fn)` in the hook: in a `beforeEach` hook it runs
  `fn` when the test ends, and in a `beforeAll` hook when the
  group ends.

Things to check by hand:

- **The order of two `afterEach` hooks in one group.** ubq runs
  the last one first, as vitest does. jest, mocha, and `node:test`
  run them first to last. If the second one needs the state that
  the first one removes, change their order.
- **An assertion in a hook.** It does not count for the rule that
  a test must run an assertion. A test with assertions only in its
  hooks fails with "the test ran no assertions".
- **A setup file** (`setupFiles` of vitest, `setupFilesAfterEnv`
  of jest). ubq has no key for it. Import the file in each test
  file that needs it: `import './setup.ts'`. A hook at the top
  level of that file is then a hook of the test file.
- **Setup one time for all files** (`globalSetup` of vitest, jest,
  or Playwright Test). Each test file is its own process. Work
  that ends before the tests, such as a build or `docker compose
  up`, is the `pretest` key: a command. A server or a database
  that runs while the tests run is the `service` key: a command
  that writes one line to stdout when it is ready, such as its
  URL. Each test process gets that line in `UBQ_SERVICE_OUTPUT`.
  The values that `provide` of vitest gave to the tests go in
  that line. A teardown (`globalTeardown`, or the function that
  `globalSetup` returns) is the `posttest` key, or the stop of the
  service. See `ubq guide service`. Setup for each test file goes
  in a module that each test file imports.
- **A library that needs `describe`, `it`, and `afterAll`.** The
  `RuleTester` of ESLint makes its tests with these functions.
  Give it the functions of ubq. It checks each case with
  `node:assert`, and ubq counts each call of a function of
  `node:assert` as an assertion:

  ```ts
  import { RuleTester } from 'eslint'
  import { afterAll, describe, test } from 'ubqtest'

  RuleTester.describe = describe
  RuleTester.it = test
  RuleTester.itOnly = test
  RuleTester.afterAll = afterAll
  ```

  The `RuleTester` of typescript-eslint has the same properties.

## Failures after the conversion

Find the kind of the failure before you change a line.

| The report says | The cause | Do this |
| --- | --- | --- |
| the test ran no assertions | The old tool passed a test with no check. | Add the assertion that the test name promises. If the test only checks that a call does not throw, assert on its result. |
| expected values to be deeply equal (with a difference of type or prototype) | The old assertion was loose. | Make the expected value exact, or use `assert.match`. |
| assert.rejects (or assert.eventually) was not awaited | The old tool waited for it. | Add `await`. |
| after the test ended: ... | The test starts work and does not wait for it. | `await` the work. This was a defect in the old test. |
| the test changed the environment variable ... | The test sets `process.env` and does not put it back. | `env({ NAME: 'value' })`. If the code under test sets the variable: `"restoreEnv": ["NAME"]` in the configuration. |
| the test did not end in 5000 ms, with `still open: ...` | The test leaves a server, a timer, or a process open. | Close it with `cleanup`. The `HANG` block names the line that opened it. |
| the tests ended, but the process did not exit | A test or the code under test leaves a timer, a server, or a socket open. The old tool stopped its workers. | The `HANG` block names the line that opened it, and the test. Close it with `cleanup`, or use `fakeClock()` for a timer of the code under test. For a timer that a package starts when it loads: `timersMayStay(reason)` at the top of the test file. |
| an assertion fails in a helper that catches it, such as a search for the item that fits | ubq records a failed assertion before the throw, so a `try`, a `.catch`, or `assert.throws` around it does not hide the failure. In the old tool, a caught assertion was only an error. The command writes a TODO at a `try` around an assertion of the old tool. | Try the assertions with `passes(fn)`: `items.find(item => passes(() => check(item)))`. For one value, `isMatch` or `isDeepEqual` is enough. Then assert on the result. |
| `duplicate test name` | Two tests of one group have one name. The old tool ran the two. The command writes a TODO at the second one, if the names are plain text. | Make the names different, or delete a copy. |
| test name must be a string that is not empty | tap permits an empty name. | Give each test a name. A name from data can be empty, or two can be the same: use `JSON.stringify(value)`, and add ` #2` to a repeat. |
| the test process ended before the file loaded ubqtest | The file still imports the old tool, or it is not a test file, such as a snapshot file of tap. | Convert it, or put it in `"exclude"`. |
| the test file did not load | A syntax error, an import that names no file, or syntax that Node cannot run. | Read the line in the report. See "Imports of the source" and "Source that Node cannot run". |
| the file registered no tests | The file is a helper, not a test file. | Put it in `"exclude"`. |
| a `TYPE` block | The type checker runs with each run. | Correct the type. A mock must have the types of the real export. For many old type errors, see "The type check". |
| a `TYPE` block at a converted assertion, such as "Argument of type 'string \| undefined' is not assignable to parameter of type 'string'" | `expect()` took a value of each type. `assert` is strict: the actual value cannot be `undefined` where a method is called on it, and the expected value must have the type of the actual value (the parameter is `NoInfer<T>`). | Add `!` or `?.` to the actual value, or narrow it first with `assert(value)`. If the two types differ on purpose, write `assert.deepEqual<unknown>(a, b)`. |

A test that fails in ubq for one of the first six causes was not
correct before: it passed for the wrong reason. Correct the test.
Do not skip it.

## When you are done

Run `ubq check`. It fails if a test failed in its last run, or if
code changed after its tests ran. Commit the old tests first, then
`ubq review` compares the converted tests with them: each test that
went away or is skipped now, and each test with assertions that
are not as `ubq convert` makes them from the old file. Those are
the changes that you made by hand: read each one, and make sure
that the test checks what the old test checked. A test
with a new name is the same test if the two names have the same
letters and digits, such as `a > b` and `a, b`, or if it has the
body that `ubq convert` makes. A note names the test files with a
hook or a mock that is not as the command made it: read the diff
of those. It cannot
compare a test with a name that is not plain text (`it.each`, a
loop), or a test of a wrapper function that it cannot follow (see
"Before you say that the work is done" in `ubq guide`): count those
by hand.

Then run the linter of the project with its fix option (`eslint
--fix`, `oxlint --fix`). The command can leave an import or a
variable that nothing uses, and an empty block. A linter removes
them: ubq does not.

Report to the user:

- the count of tests before and after, and the reason for each
  difference
- each test that you changed in more than its form, and why
- each thing that ubq does not have and the project used
  (a custom environment), with what you did
- a change in what the tests load: if the tests ran the build
  (`dist/`) before, and run the source now, say so. A maintainer
  can have a reason for the old way.
- each `TODO(ubq)` that is still in the code
