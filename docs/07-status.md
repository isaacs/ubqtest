# Status

The checks, the lessons, and the open points of the work on this
repository. The history of what is built is in the git log and in
`CHANGELOG.md`.

## Checks before each commit

```
npm run lint            # fixes lint and format problems; must exit 0
npx tsc                 # must print nothing
node src/cli.ts         # the tool runs its own tests: all pass
npm run bench -- --only ubq --check   # speed guards (builds first)
```

The suite needs `bun` and `deno` on the path for all tests. A test
skips itself, with a reason, if its runtime is not installed.

The tests of this repository pass on Node 22.18 and later (D104). If `node -v` shows an older version, look
for a newer one on the machine (a cloud session has
`/opt/node24/bin`), and put it first on the path.

The budgets of the benchmark are for the machine of the first
measurements. On a different machine, or late in a long session,
rows can be over budget. Then run the benchmark on the commit
before the change and on the change, and compare the two.

If a test fails, `node src/cli.ts failures` prints the failures of
the last run again, and `node src/cli.ts failures <run>` prints an
older run.

## Lessons for work on this repository

- A command that can hang must run under `timeout`.
- A test must not fail because a machine is slow. Three rules:
  - No time limit below the default of the project (120 s) for a
    test that starts a process. A limit is only for a test that
    never ends.
  - A test that waits for a message waits for the content that it
    needs, not for the next message of a kind. A second message
    with old content can come first.
  - A test that waits for a child process fails at once if the
    child ended, with the output of the child in the error.
- The formatter can split a line, and move a `// ubq: not
  measured:` comment away from the code that it marks. After
  `npm run lint`, compare `ubq uncovered` with its count before.
  Put the comment above the line that has the range, or at the end
  of that line.
- Two test files must not share one fixture store, and a test must
  not ask a shared store for the last run. Test files run in
  parallel and in a random order (D28). Use `project()` in
  `test/setup.ts`.
- A sink must not throw on a closed pipe. An error handler that
  writes to the same pipe makes a loop.
- An import in a file that each test process loads has a cost in
  each process. Load such a module where it is needed
  (`process.getBuiltinModule`). On Node 24, a static `import` of
  `node:fs` or `node:util` loads about 40 more modules. The build
  changes these two to `process.getBuiltinModule`, with the names
  that `src/` imports (`scripts/build.ts`).
- Deno compiles TypeScript itself. A load hook there gets
  JavaScript. Test a Deno feature with the built package
  (`test/package.test.ts`).
- A bundle must not contain the text of a source map marker at
  the start of a line. Deno reads one in a string as the map of
  the bundle.
- A named import from a `node:` module that one runtime does not
  have stops each process on that runtime at load. Import the
  module as a whole, and test for the function.
- A push to `main` cancels the CI run of the push before it. To
  see a result, wait for the run to end before the next push.
- CI starts with no `.ubq/` folder. `rm -rf .ubq` before a local
  run finds defects that need an empty cache or a new store.
- CI can have a newer Bun and Deno than the developer machine. A
  test must not depend on data that changes with the version of a
  runtime.
- The tests remove `CI` from their environment (`test/setup.ts`).
  A test that needs it gives it to the run that it starts.
- Windows: a path has `\`, a temporary folder can have a short
  name (`RUNNER~1`), a command file of `node_modules/.bin` does
  not start with `spawn`, a link to a folder must be a junction,
  and there is no `SIGUSR1`, no process group, no socket file,
  and no `/dev/fd`.
- A unit test of a module that the library loads before coverage
  starts (`coverage.ts`, `counters.ts`, `stack.ts`,
  `child-read.ts`) imports a copy with a query
  (`'../src/stack.ts?copy'`). Otherwise V8 has no block counts.

## Machines and releases

- The user has a Windows 11 VM (ARM64). `ssh winlocal` runs a
  command in it. The copy of the repository is in
  `C:\Users\isaacs\ubq-vm\ubqtest`. It has no access to GitHub:
  copy files to it with `tar` through `ssh`.
- A release: set the version in `package.json`, push the tag
  `v<version>`, approve the staged version on npmjs.com, then
  `gh workflow run site.yml`. The user does it.

## Open, waiting for a decision

- Bun 1.4.4 (CI) gives inspector coverage of a plain program with
  only the module range. ubq then stores only the first character
  of each file. Bun 1.4.3 gives places. A unit test gives
  `sourceRanges` the data of each form, so the CI list does not
  depend on the Bun version.
- A Workers test file that throws after its first `test()` call
  gives "the test process ended before the file did ... in test:
  t", with a stack frame of `src/workers-entry.ts`. On Node the
  same file gives a plain load error.

## Ideas for later

Each idea waits for a real project that needs it (D60).

- `ubq weak`: the tests that run no code that other tests do not
  run.
- A seeded random source, with the seed in the failure report.
- A check of globals, for each test or for each test file.

## Not done, and known limits

Each item is still open. Remove it when it is done.

Core and runner:

- Bun gives different columns for some frames, and no place for an
  assertion in a timer callback.
- Bun gives no place for a failure in a test whose body is one
  expression: `test('x', () => assert.equal(1, 2))`. The failure
  then has the place of the `test()` call, as a failure with no
  stack does.
- Bun on macOS cannot open a WAL database read-only if it has no
  `-shm` file ("unable to open database file"). `ubq lsp` and the
  tests do not open the store read-only. `src/baseline.ts` and
  `src/merge.ts` still do.
- The watchdog uses inspector port 9229. If a different process
  has it, the failure has no stack.
- When the watchdog stops a process with no runner, the store gets
  no run, and the exit code is 137. Node prints "Debugger
  listening" when the watchdog starts the inspector.
- A hang report on Bun has no stack (no `SIGUSR1` inspector). On
  Deno, a plain program in a loop gets no stack.
- A new schema version removes the old store. Two `ubq` processes
  that start at that time can fail one time.
- `test/mutate.test.ts:100` failed one time in CI (Bun job, macOS,
  Bun 1.4.4): 0 of 4 changes survived, not 1. Cause not found.
  Blocked: the permission check does not allow a download of Bun
  1.4.4 here, and Bun 1.4.3 does not show it. Ruled out on this
  machine:
  - a pause of the test process: under heavy load, `test-start` to
    `test-end` was 1 ms at most (the runner stops a test after
    3000 ms in a mutation check);
  - the counters cache: changed source is never in it;
  - lost events: fd 3 blocks with each runtime as parent and child;
  - the write of child coverage: it is in a `try`.
  Six full Bun runs under load, and many runs of the test, passed.
  It failed a second time in CI, in a Node job on macOS, at the
  same Bun step. Two more full CI runs passed. Since D58, a change
  that only a file error or a timeout killed runs again, so such a
  failure no longer fails the test. The test logs each first-run
  kill of that change (`UBQ_MUTATE_LOG`, temporary) as its output:
  `ubq show` on the store of a macOS CI job shows it. The test
  also depends on the stored coverage of a test that its file no
  longer has ('not below zero').
- `test/dom.test.ts:154` failed one time in CI (Node 24.15.0,
  Linux, run 46981566218, 2026-12-02), and passed in a second try
  of its job: a React test in a test process of the server did
  not end in 60 s. Cause not found.
- Many test files run `ubq` in `test/fixtures` and share its
  store. A test that reads a row from that store can see the rows
  of a different file. `test/bun.test.ts` has its own project now.

Selection and history:

- `--changed` does not see a change in a file that no test loaded
  as code (JSON, config, lock file). No "run all tests" for such a
  change. The flaky note of `history` has the same gap, and
  compares runs on one runtime only.
- The changed part of a file is one span. Two changes far apart
  select each test that ran code between them.
- With nothing to run, `--failed` and `--changed` exit with 2.
- `--repeat` runs the repeats one after the other.
- `--baseline` checks out only the files of the commit (no build
  output, `.env`, or submodule). It does not go with `--repeat`,
  `--failed`, or `--changed`.
- `diff` lists a test that ran in only one run only if it failed
  in the second run.
- The store keeps the rows of a test file that is gone. `ubq
  covers` can name a test of such a file.
- In workerd and in a CommonJS test file, the `console` of the
  test file is the global console. Its output shows only for a
  failure.
- A test that replaces `globalThis.console` with a new object: the
  `console` of the test file keeps the old object.

Coverage:

- A file that the parser cannot read gets no counters. On Bun it
  gets no second try with its types removed.
- Counters after `return` or `throw` exist only at statement level.
- On Deno, the removal of types runs again in each process.
- Deno from the source (`deno run -A src/cli.ts`) cannot load the
  parser in a module hook, so CI runs Deno with the built runner.
- The runner on Bun does not get coverage of a child with a new
  environment.
- A JSX project that runs on Node through its own load hook is
  not tried.
- Source maps: no index maps (`sections`), no `webpack://`
  sources, and no languages that the parser does not read (Vue,
  Svelte). Browser coverage: no bundle of many files, and no
  source map in a separate file.
- With `UBQ_COVERAGE=v8`, one check in `test/fixtures.test.ts`
  fails: V8 gives coverage to a module that loaded and did not
  run. Counters give none, which is correct.
- The "no test ..." D56 comments mark ranges that a later test
  can cover.

Mocks, fixtures, clock:

- On Bun, a string in a mocked instance that looks like an import
  of a mocked path gets the mock number too.
- A file with top-level fixtures that calls `test` after an
  `await` that follows the first `test` call gets an error.
- On Bun and Deno, a name imported from `node:timers` keeps the
  real timer under a fake clock.
- Timers that wait when a fake clock ends are dropped with no
  message.
- `mockImport` does not replace a `require` dependency, and a mock
  of a package does not reach other packages. Its hooks stay for
  the life of the process.

Type check and doctor:

- `doctor` does not read the `tsconfig` field of a package that a
  config extends. It reads `<package>/tsconfig.json` and
  `<package>.json`.
- A run of one file that ends with `process.exit` before the type
  check ends reports no type errors.
- On Windows, a type checker that is stopped after it wrote some
  errors looks like a checker that ended (D96).
- `doctor` reads only relative imports to find the files that the
  tests import. It does not read path aliases (D101).

Node versions (D100):

- CI runs Node 22.18.0 on Linux only, and no version between it
  and the newest Node 24 (D104).
- `require('./file')` with no extension in a CommonJS test file
  needs Node 24.18 or later of Node 24, or Node 26.5.

Check and review:

- `ubq review` does not compare a converted test with the test
  of the old tool (D101).

Server, mutate, hang reruns:

- The server does not make a run of many files faster, and does
  not start by itself. `experiments/server/warm.mjs` needs the
  built package.
- Not checked: that only the user of the server can connect to
  its named pipe on Windows.
- `mutate`: no changes for a file that the parser cannot read or
  for JSX on Deno, one process at a time when all tests are in
  one file, no option for kinds of changes, no way to accept a
  survivor, and no support for `UBQ_COVERAGE=v8`.
- Hang reruns run one after the other and each waits for its time
  limit. None on Bun or with `--repeat`. On Deno, no place for a
  server that a test opened. A rerun runs the top-level code of
  the file again.

Convert:

- A name of the old tool that a local variable hides gets the
  rule of the old tool.
- A helper file that gets `t` as an argument is not converted.
- A comment between the arguments of a changed call goes away.
- `beforeAll` in a `describe` stays hand work.
- Playwright Test: hooks, fixtures other than `page` and
  `context`, a check with `not` on a value or with its own time
  limit, and `playwright.config` stay hand work (D105).
- A `t.plan(n)` of tap or tape with no `t.end()` in a test that
  has a callback stays, with a TODO. ava hooks, `t.context`, and
  macros stay hand work.
- No sentence in the output for a project helper that returns a
  restore function.

Browser:

- The runner on Bun and on Deno was checked by hand, not by a
  test.

Workers:

- `testdir`, `mockImport`, and `assert.snapshot` in workerd.
- Hang reports: what a test left open, and the stack of a test
  that blocks the thread.
- A `SELF` fetcher, storage for each test, JSX files, test values
  for bindings that are not in the wrangler config, other helpers
  of `cloudflare:test` (queues, Durable Object internals,
  Workflows), and `fakeClock` for `node:timers` names.
- The background server does not keep workerd processes ready.
- A method call (RPC) on the stand-in of a service throws
  "internal error", with no name of the service.
- `test/workers.test.ts:151` failed one time in CI (Deno job,
  macOS, run 46972890834, 2026-12-02): a Workers test file that
  throws when it loads gave `ERROR test/throws.test.ts` with no
  error text. The run after it passed. Cause not found.
