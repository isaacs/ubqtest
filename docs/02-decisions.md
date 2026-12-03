# Decisions

One entry for each decision. Each entry states the decision, who
made it, and the reason. Add new entries at the end. If a decision
changes, edit its entry and state the new date.

## D1. Coverage is always on (user, 2026-11-11)

Per-test coverage runs in each test run. There is no option to
turn it off.

**Reason.** Deep insight into test behavior is not possible without
it. Slowness is a cost, but it is not the only cost.

**Result.** The speed goal stays. We make coverage as fast as we
can, and we get speed from other parts of the system to pay for
it. Coverage cost needs a measurement early, so that the design of
the other parts can account for it.

## D2. Strict rules, no opt-out at the start (user, 2026-11-11)

The tool has one correct way to do each thing. Examples: a test
with zero assertions fails, there is no `.only`, and zero matched
tests is an error. We add flexibility later only if a real need
shows up.

**Reason.** Agents adapt to rules more easily than humans do, and
they do better work when the correct way is not in doubt.

## D3. The guardrails must work for weaker models (user, 2026-11-11)

The design must help older and lower-powered models do the right
thing, not only frontier models.

**Result.** These rules apply to each feature:

- The tool must not depend on the agent to remember a step. The
  safe behavior is the default behavior.
- Each failure and each error prints the next command to run.
- There is one way to do each thing, so that there is no wrong
  choice to make.
- The output states the result in plain words. The agent must not
  have to infer a failure from missing text.
- A mistake must fail loudly and early. A silent wrong result is
  the worst outcome.

## D4. Wire format: one event stream, many sinks (agent, 2026-11-11)

The user left this decision to the agent, with one constraint: in
CI, stdio is often the only thing that a person or an agent can
read.

**Decision.**

- The test library produces typed events: run start, test start,
  assertion, console output, coverage, test end, run end. The
  event types are the wire format. They have a version number.
- In the test process, the library publishes each event on a
  `diagnostics_channel` channel. Sinks subscribe to the channels.
- A sink is one consumer of the events. The planned sinks are:
    - **Database sink.** Writes the run to SQLite.
    - **Compact text sink.** The default on stdout. Prints nothing
      for a passing test, one block for each failure, and one
      summary line.
    - **CI text sink.** See below.
    - **Event dump sink.** Writes the raw events as one JSON
      object for each line. This is the debug tool for the wire
      format itself.
- When a runner starts test processes, each child sends its events
  to the runner, and only the runner writes to the database.
  SQLite permits one writer at a time, so many writer processes
  would wait on each other.
- When a test file runs as a plain program (`node test/foo.ts`),
  the process is its own runner. The same sinks run in that
  process.
- TAP is not the wire format. A TAP sink can be added later, since
  the events contain all the data that TAP needs.

**Reason.** TAP is text that a consumer must parse again, and it
has no standard place for coverage, console capture, or handle
data. Direct database writes from each test process are hard to
debug and make the processes wait on the database lock. An event
stream keeps the data typed from the test to the sink. It also
gives one extension point for reporters, as `node-tap` and
`node:test` do with their lower layers.

**CI behavior.** When the tool detects CI (assumption: the `CI`
environment variable, as most CI systems set it), stdout must be
enough to debug with no database. The CI text sink adds to the
compact output, for each failure:

- the captured console output of the test
- the full diff, not the short one
- the hang report, if the test timed out
- the seed, the runtime version, and the platform

It still prints nothing for a passing test. The run also writes
the database file, so that a CI job can keep it as a build
artifact and a developer can query it on a local machine.

**Not decided.** The transport from a child process to the runner
(Node IPC, a pipe with JSON lines, a binary format, or worker
thread messages). This needs a measurement.

## D5. Coverage method: V8 precise coverage with counts (agent, 2026-11-11)

The collector uses `Profiler.startPreciseCoverage` with
`callCount: true, detailed: true`, and takes a snapshot at each
test end.

**Reason.** It is the only V8 mode that gives correct data for each
test (`03-measurements.md`, section 2.1). It needs no source
transform.

**Result.** Tests in one process run one at a time, because a
snapshot cannot split the coverage of two tests that overlap.

## D6. Transport: JSON lines on fd 3 (agent, 2026-11-11)

A child writes its events as JSON lines to file descriptor 3, with
one sync write at each test end. Only the runner writes to the
database. This settles the open point in D4 for Node and Bun. Deno
needs a different method.

**Reason.** All methods have the same speed (`03`, section 6). A
sync write of plain text is the simplest one to debug, and it
cannot be lost after the write returns.

## D7. Async tracking is off in a normal run (agent, 2026-11-11)

Hang reports use the handle list and an inspector stack probe from
the runner. The `async_hooks` init hook runs only when the tool
runs a timed-out test again.

**Reason.** The init hook makes await-heavy code 5 times slower
(`03`, section 8).

## D8. No result cache in the first version (agent, 2026-11-11)

The tool does not skip a test because its inputs look unchanged.
`--changed` is the only mode that leaves tests out, and the user
asks for it by name.

**Reason.** A wrong cache hit reports a pass that did not happen.
That is the worst outcome under D3.

## D9. One process for each test file (user, 2026-11-11)

This is the only isolation mode in the first version. It is the
same choice that tap made. Worker threads and shared processes are
faster and isolate less. They can come later as options.

## D10. Bun support through source counters (user, 2026-11-11)

Bun is a required platform. It grows fast in agent workflows. Bun
has no usable API for per-test coverage, so the Bun collector adds
counters to the source (`04-architecture.md`, section 4). When that
works, a separate project can send patches to Bun for a real API.

## D11. The speed goal (user, 2026-11-11)

Go as fast as possible, so that CI timeouts stop and the edit-test
loop feels immediate. `bun test` is a very high bar, and it is
acceptable not to reach it.

## D12. Minimum runtime versions (user, 2026-11-11)

Set the minimum version that the wanted features need. Do not
give up a feature to support an old version. The current minimum
is Node 24.

## D13. Name and package shape (user, 2026-11-11)

The package is named `ubqtest`. The executable is named `ubq`
(each letter of `tap` plus 1). The user changed the package name
from `ubq` on 2026-11-11, because `ubq` is too close to the names
of existing packages. Test files import from `'ubqtest'`. The state
folder is `.ubq/`. The source can have as many logical parts as it
needs. The end state is one package, a small bundle, and no
dependencies.

## D14. Hang reruns are a switch, on by default (user and agent, 2026-11-11)

The user asked for a config switch and left the default to the
agent. The default is on: the runner runs a timed-out test again
with async tracking, up to 3 tests for each run.

**Reason for the default.** D3: the tool must not depend on the
agent to remember a step. The extra wait applies only to a run
that already has a timeout failure.

## D15. No `t` object, free assertion functions (user and agent, 2026-11-11)

Test files import `test`, `describe`, and `assert`. The test
function receives only `{ signal }`. See `05-api.md`.

**Reason.** Tap had `t` to carry test state before the language had
promises. `AsyncLocalStorage` does that job now. Imported assertion
functions can narrow types, and methods of a callback argument
cannot.

## D16. No subtests inside a test (user and agent, 2026-11-11)

`describe` is the only grouping. It adds a name prefix and options.

**Reason.** Subtests help humans, but they lead coding agents to
overcomplicate tests, most of all when the context window is full.

## D17. Zero assertions is a failure, with no opt-out (user, 2026-11-11)

**Reason.** It removes a full class of uncertainty and of wrong
passes.

## D18. `testdir` folders stay after a failure (user, 2026-11-11)

A `testdir` folder is removed when its test passes. It stays when
the test fails. Its path comes from the test ID, under
`.ubq/testdir/`, so that one `.gitignore` line covers it and an
agent can predict it.

## D19. One name pattern for test files (agent, 2026-11-11)

A test file has a name that ends in `.test.ts`, `.test.mts`,
`.test.cts`, `.test.tsx`, `.test.js`, `.test.mjs`, `.test.cjs`, or
`.test.jsx`. `ubq` with no arguments runs all such files in the
project, outside `node_modules` and outside folders whose names
start with a dot. A file of any name runs if it is an argument.

**Reason.** One rule (D2). `.test.` is the name that Vitest, Jest,
and Bun users already write. A folder rule (`test/`) would also
match helper files and fixtures.

## D20. The run number is in the summary line (agent, 2026-11-11)

Runs have numbers that count up in each project store: `(run 42)`.
A number is short to type in `ubq failures 42`.

## D21. Parser for source counters: acorn with a TypeScript plugin (agent, 2026-11-11)

The instrumenter uses `acorn` and `@sveltejs/acorn-typescript`.
Both are development dependencies. The build puts them into
`dist/bun-preload.js`, so the package has no dependencies at
install time (D13). Only a Bun test process loads that file.

**Reason.** The counters go into the original TypeScript text, and
Bun compiles the result. This needs positions in the original
source and no code generator. Parsers that are native modules
cannot go into one bundle.

## D22. The instrumenter is separate from Bun (agent, 2026-11-11)

`src/instrument.ts` takes source text and returns changed text and
regions. It knows nothing about Bun. Only `src/bun-preload.ts` uses
the Bun plugin API.

**Reason.** Source counters could replace V8 snapshots on Node
later (`04-architecture.md`, section 12). A snapshot of counters
costs microseconds, and a V8 snapshot costs 0.43 ms for each test.

## D23. A folder with its own `package.json` is a different project (user and agent, 2026-11-12)

The search for test files does not go into a folder that has its
own `package.json`. At the root of a monorepo, `ubq` runs only the
tests of the root.

**Reason.** ubq already takes the nearest `package.json` as the
project, and each project has its own store. With no rule, a
repository with experiments, fixtures, or packages runs tests that
are not its own. This repository had that fault.

## D24. Configuration is the `ubq` key of `package.json` (user, 2026-11-12)

As little configuration as possible. The keys are `include`,
`exclude`, and `timeout` (`08-config.md`). There is no config file.

**Reason.** `package.json` is already the mark of a project for
package managers, and ubq reads it in any case. Some users do not
like tool fields in `package.json`. That is acceptable if the
field is small and only projects with special layouts need it.

## D25. Source counters on Node, with V8 as the reference (user and agent, 2026-11-12)

Node gets source counters in three steps:

1. Build the cache and a Node preload. Done:
   `ubqtest/counters-preload`.
2. A test in this repository compares the answers of counters and
   V8 on a fixture project, and fails on a difference that is not
   in its list of accepted ones. Done: `test/counters.test.ts`.
3. Switch the runner to counters. Done (2026-11-12): the user
   chose to switch now, because the cost of V8 coverage is high
   and a switch back is possible. `UBQ_COVERAGE=v8` makes the
   runner use the V8 collector.

V8 stays the reference in `test/counters.test.ts`. A plain `node
file.ts` has no preload, so it stays on V8.

**Reason.** Counters are faster (`03-measurements.md`, section
12). The user's experience with `nyc` and `istanbul` was that
source counters were flaky. A new instrumenter must earn trust
against a method that is known to be correct.

## D26. `--baseline` hides failures in the text, not in the result (agent, 2026-11-12)

`ubq --baseline <commit>` runs the tests of the commit in a clean
checkout, and then the tests of the working tree. The text shows
a failure block only for a failure that the commit does not have.
The other failures are a list of test IDs. The summary line, the
exit code, and the store have all the failures.

The checkout is a git worktree in `.ubq/baseline/` of the project.
It is removed after the run. The baseline runs each time: its
results are not kept for the next command.

**Reason.** A test that fails is a failure, also when it failed
before (D2). An exit code of 0 for "no new failures" would let an
agent stop while the suite is red. The line `baseline ...: 0 new
failures` is the answer to "did I break this?". The checkout is in
the project so that its code finds the `node_modules` of the
project, with no install step and no links. No kept results, for
the reason that `04-architecture.md`, section 6, gives for the
result cache: a kept result that is wrong hides a difference.

The user accepted these points (2026-11-12).

## D27. A run record has the git commit, not the state of the tree (user, 2026-11-12)

Each run record has the hash of the commit that is checked out.
ubq reads it from the files of git, with no `git` process. The
record does not say if the tree had changes.

**Reason.** `git status` takes 5 ms or more, and the budget for a
run of one file is 58 ms. The digest of the loaded code
(`test.code`) already tells if two runs ran the same code.

## D28. Test files run in a random order. Tests in a file do not (user, 2026-11-12)

The runner starts the test files in a random order. The seed is in
the run record, and a run with a failure prints it. `ubq --seed
<n>` gives the order of that seed. The tests of one file run in
the order of the file.

**Reason.** A fixed order of files hides a test file that depends
on a different file. A random order of the tests in a file is a
common source of confusion for people who read the file.

**Result.** The runner no longer starts the slowest files first.

## D29. A test must put back the environment and the working directory (user, 2026-11-12)

A test that ends with a different `process.env` or a different
working directory fails (kind `leak`). ubq puts the old values
back, so that the next test is not affected. There is no check
for globals and no check for listeners.

**Reason.** The cost (0.1 to 0.25 ms for each test) is not
material. Libraries set globals and add listeners at their first
call, so a check for these would fail tests that did nothing
wrong.

## D30. The fake clock is an object that belongs to its test (user, 2026-11-12)

`fakeClock()` returns a clock object for the current test. The
object has a method that ends it (`restore`), and it ends with the
test. It takes over all the timers and clocks that it can.

**Reason.** A test contains all that it needs (`05-api.md`,
section 2), and nothing needs a reset in the next test. A clock
that takes over only some functions gives code that is half in
fake time, which is hard to understand.

## D31. Snapshots: `assert.snapshot`, one file for each test file, explicit update (user, 2026-11-12)

D76 changes this decision: `ubq --update` with no test writes all
snapshots.

`assert.snapshot(value)` compares with saved text. Each test file
has one snapshot file, as in tap. Only `ubq --update` with the
names of tests writes it.

**Reason.** The user's experience with tap: this design did not
have to change much. An update with no list of tests accepts
changes that nobody looked at (`01`, section 7).

The agent chose the place (`ubq-snapshots/<test file path>.snap`,
as `tap-snapshots/` in tap) and the form of the file.


## D32. The build makes the package in `dist/`, and the package is published from there (agent, 2026-11-12)

`npm run build` writes all files of the published package to
`dist/`: the bundled and minified JavaScript, the type declarations
(`types/`), and a `package.json` whose `exports` and `bin` name the
built files. `npm publish ./dist` publishes it.

**Reason.** In this repository, `ubqtest` must resolve to the
source (`src/index.ts`), so that the tests run with no build. Node
does not strip types from a file in `node_modules`, so the
published package must name JavaScript files. One `package.json`
cannot do the two jobs. `test/package.test.ts` builds the package
into a new project and uses it there.

## D33. Coverage on Deno is source counters only (agent, 2026-11-12)

On Deno, the V8 collector is off. The runner gives each Deno test
process the counters preload. A plain `deno run -A test/foo.ts`
records coverage `none`, as on Bun.

**Reason.** Deno compiles TypeScript to JavaScript with different
positions, and V8 coverage on Deno has the positions of that
JavaScript. `ubq uncovered` printed wrong lines for a plain Deno
run of the coverage fixture (`'A' (+2 lines)` at `src/calc.ts:5:12`
in place of `return 'fail'` at `8:3`). Counters have the positions
of the source on all runtimes.

## D34. No worker threads and no shared processes. Order of the later work (user, 2026-11-12)

ubq will not run test files in worker threads or in shared
processes. One process for each test file stays the only mode (D9).

**Reason.** These modes have too many edge cases, and the goal is
that the tool is correct with no setting. A mode that is faster
and can leak state between files is against that goal.

The order of the later work is: per-test coverage on Bun, then
mutation checks, then the background server.

## D35. The mutation check: changes in the test process, exit code 0 (agent, 2026-11-12)

`ubq mutate <file>` makes one small change to the file at a time,
runs the tests that ran the changed code, and lists each change
that no test failed for.

- **The file on disk does not change.** The load hook of each test
  process makes the change (`UBQ_MUTANT`). A check that stops in
  the middle leaves nothing to put back, and two agents in one
  project do not see changes of each other.
- **The check does not write runs to the store.** A failure there
  is not a failure of the project.
- **The exit code is 0, also with survivors.** Some changes cannot
  make a test fail, because the changed code does the same thing
  (a change of `<` to `<=` in a loop over an array with one more element at its end). An exit code of 1 would tell an
  agent to "correct" code that is correct. The summary line has
  the count.
- **A test file runs one change at a time.** Two processes of one
  test file can fail only because they run at the same time (a
  port, a `testdir` folder). Different test files run at the same
  time.
- **The time limit of a test is 10 times its last time, and 1000
  ms or more.** A change can make a loop that does not end.

The command needs the name of a file. A check of all files of a
project can take a long time, and the agent knows which file it
changed.

## D36. The background server gives out test processes. It does not run tests (agent, 2026-11-12)

`ubq server` keeps test processes that are started, and prepares
the counters of files that change. The runner stays the process
that the user started. `11-server.md` has the design.

**Reason.** The plan requires the same command, output, and exit
code with and without the server (`01`, section 13). If the
runner is the same code in the two cases, that is true by
construction. A server that runs the tests itself needs a runner
that can serve many requests in one process, with the working
directory, the environment, and the configuration of each
client. Each of those is a place for a difference.

The server does not watch files to run tests before the user
asks. A result from before the command is a cached result, and D8
does not permit one.

The server does not start by itself.

## D37. No MCP interface and no HTTP interface (agent, on a question from the user, 2026-11-12)

The interface for agents is the command and its text. The reasons
are in `11-server.md`. The user asked the agent to consider MCP
and HTTP, and can overrule this.

## D38. Each run of a TypeScript project checks the types (user, 2026-11-12)

A project is a TypeScript project if it has `tsconfig.json` in its
root and the `typescript` package. Each run of its tests also runs
`tsc --noEmit --incremental`, at the same time as the tests. There
is no option that turns the check on or off. A type error fails
the run with exit code 1, the same as a failed test.

The checker keeps its data for the next run in `.ubq/types/`.

**Reason.** A test tool that does not check types lets a wrong
type through until a different tool finds it. The cost is small:
TypeScript 7 checks this project in 40 ms with the data of the run
before. A run of all files takes no more time. A run of one small
file takes 82 ms, and 51 ms with no type check.

This is the answer to Q7.

## D39. Bun coverage: an issue to Bun, and inspector coverage as an option (user, 2026-11-12)

The answer to Q8 has two parts.

1. The proposal of `10-bun-coverage-api.md` is an issue on the Bun
   project. The agent does not work on a patch for Bun until the
   Bun project accepts the issue. The user tells the agent when to
   look.
2. `"bunInspectorCoverage": true` in the `ubq` key turns on
   inspector coverage for a test file that runs as a plain program
   on Bun. It is off by default, because it can record more
   coverage, but cannot be correct in all cases.

How part 2 works (`src/bun-coverage.ts`): the transpiler of Bun
with `target: 'bun'` makes almost the same JavaScript as the Bun
runtime. The collector matches the words of that JavaScript with
the words of the source, and changes each offset with the match.

What it gives, measured on Bun 1.4.3:

- Each file that a test ran is in the store, so `--changed` is
  correct.
- Functions with a branch get ranges, on the correct line in the
  samples.
- A function with no branch can be absent.
- The blocks of class methods got places in different functions
  of the same file.
- A `.tsx` or `.jsx` file gets only a mark that it ran.
- Code that never ran is not listed, so `ubq uncovered` is not
  complete. The mode of the test file is `partial`.
- With `NODE_COMPILE_CACHE` set, Bun gives no ranges for code
  that comes from the cache, so the second run records nothing.

Under the runner, all coverage comes from counters, with or
without the option.

## D40. JSX files get counters: in the source on Bun, in the compiled JavaScript on Deno (agent, on a request from the user, 2026-11-12)

The user asked for coverage of `.tsx` and `.jsx` files with no
setup, and permitted experiments.

**Bun.** The parser of ubq has a JSX mode. The counters go into
the JSX source, as for a `.ts` file, and Bun compiles the result.
A counter is an expression, and each expression of JSX is in
`{...}`, so no new rule was necessary.

**Deno.** Deno compiles a file before a load hook sees it, and the
hook must return JavaScript. Three options:

1. Counters in the source, then a JSX compiler in ubq. ubq has
   none, and one in the package is a large dependency.
2. Counters in the JavaScript of Deno, and the inline source map
   of Deno for the places. **Chosen.** It needs a reader for
   source maps (60 lines) and no dependency.
3. No coverage for JSX on Deno.

Option 2 is less exact than counters in the source. A source map
has the start of each token, not the end of a region. So a region
ends at the end of its last token that is in the map. The lines
were correct in the checks.

A mutation check needs a change in the source before the compile
step, so `ubq mutate` of a JSX file on Deno is an error.

**Node** does not run JSX. A project can add a load hook that
compiles it. Option 2 could work there too, if that hook gives an
inline source map. This is not built and not tried.

## D41. Commands that work on a change: `--changed` by range, and `--diff` (agent, on a request from the user, 2026-11-12)

**`ubq --changed` selects tests, not test files.** The store keeps
the content of each file that has coverage, under its hash
(`.ubq/sources/`). `--changed` finds the part of a file that is
different (the text between the equal start and the equal end of
the old and the new content), and selects the tests that ran a
range in that part.

- A test file runs all its tests if the changed code ran while
  the file loaded, if the test file changed, or if its coverage
  is not `full`.
- A test that did not run the changed part does not run. Its
  coverage in the store gets the places of the new content, so
  `ubq covers`, `ubq uncovered`, and `ubq mutate` stay correct.
- Two changes in one file give one part, from the first change to
  the last. That selects more tests, never fewer.

**Reason.** A test that ran none of the changed code takes the
same path through the same code, so its result is the same. The
type check of the run finds a change that is only in types.

**`--diff` is the difference from a git commit.** `ubq uncovered
--diff` and `ubq mutate --diff` use the lines of `git diff -U0`,
and all lines of a file that git does not have. `--diff` is
`HEAD`. `--diff=<commit>` names a different commit. These
commands start `git`. A run of tests does not.

`ubq uncovered --diff` also lists each changed file with code that
no test loads. Its exit code is 0, as for `ubq uncovered` and
`ubq mutate` (D35).

## D42. An import of `./a.js` finds `./a.ts` (agent, 2026-11-12)

Much TypeScript source imports `./a.js` for the file `./a.ts`,
because that is the name after a build. Bun finds the file. Node
and Deno do not. The preload of the runner has a resolve hook: if
a relative import that ends in `.js`, `.mjs`, `.cjs`, or `.jsx`
names no file, the hook tries `.ts` (then `.tsx`), `.mts`, `.cts`,
or `.tsx`.

**Reason.** A project that moves to ubq must not have to change
each import of its source first (D24: as little configuration as
possible, and the tool guesses correctly).

A test file that runs as a plain program on Node (`node
test/a.test.ts`) has no preload, so it needs the `.ts` names.

## D43. Conversion from a different test tool: a command, a guide, and a skill (agent, on a request from the user, 2026-11-12)

Three parts, each for a different kind of work:

1. **`ubq convert <files or folders>`** makes the changes that
   are certain: imports, `it` to `test`, assertions with one form
   in ubq, `t.end()`, `await` for `rejects`. It knows tap,
   `node:test` with `node:assert`, vitest, jest, and mocha with
   `node:assert`. For each statement that needs a decision, it
   writes a `// TODO(ubq): ...` comment with the instruction, and
   lists it in its report. Source: `src/convert.ts`.
2. **`ubq guide convert`** (`CONVERT.md`) has the steps of a
   conversion, the tables of forms, the cases that need a
   decision (hooks, subtests, module mocks, loose comparisons),
   and a table of the failures that come after a conversion, with
   the cause of each.
3. **The `use-ubq` skill** (`skills/use-ubq/SKILL.md`, and `ubq
   skill` to copy it into a project) tells an agent to read the
   two guides of the installed package, and gives the order of
   the work. `ubq skill` writes to each `.<name>/skills` folder
   that the project has, and to the folder of the agent that runs
   the command, which it knows from the variables that the agent
   sets (the list of pnpm). With none, it writes to
   `.claude/skills`. `ubq skill <agent or folder>` writes only
   there (user, 2026-11-13).

**Reason.** A program does the certain changes faster and with
fewer errors than an agent. An agent does the changes that need
the sense of the test. The guide is in the package, so it is
correct for the installed version, and an agent with no skill
system can read it with one command.

The command changes files in place and does not make a copy: the
project is in git. It reads the result with the parser before it
writes, so it does not write text that is not code.

Not built: chai, sinon, ava, tape, jasmine.


## D44. The web site is a static build from the documents (agent, 2026-11-12)

`npm run site` (`scripts/site.ts`) makes the site in `_site/`.
The folder is not in git.

- The home page is `site/home.html`. The style is in
  `site/static/`. It follows node-tap.org: a light gray ground,
  a white bar at the top, rings behind the title, round buttons,
  and the same heading font.
- Each document page comes from a markdown file of the
  repository. The list is `PAGES` in the script. A new document
  needs one row there.
- Each page has a markdown copy at `<page>.md`. `llms.txt` is the
  index for agents. `llms-full.txt` has the user documents in one
  file.
- Each link is relative, so the site works at any URL.
- In the HTML, a path in code text is a link. A document of the
  site goes to its page. A different file or folder that git
  tracks goes to the repository on GitHub.
- In the HTML, the number of a decision (D14) is a link to the
  heading of that decision. Not in a heading, and not in code
  text.
- The page has no script. `marked` makes the HTML. The colors of
  code come from a small function in the script.

**Reason.** The documents are already the source of `ubq guide`
and the README. A site that is made from the same files cannot
say something different. An agent reads markdown with fewer
tokens than HTML.

Not built: search. The upload to a host is D46.

The site is at `https://ubq.dev`. Each page has that address in
its link preview tags (`og:url`, `og:image`), because a preview
needs full URLs. The image is `site/static/logo-1200x630.png`
(the middle of `logo-1200x1200.png`, in the shape of a wide
card). All other links of the site stay relative.

## D45. Front-end tests: Playwright with Chromium, one function (user and agent, 2026-11-12)

`import { browser } from 'ubqtest/browser'`. `await browser()`
gives a `Page` of Playwright in a new context. The answers of the
user to Q9 set points 2, 3, and 5.

1. **Driver: Playwright (`playwright-core`), with the Chromium
   headless shell.** Agents know its API, so they guess less. It
   works on Node, Bun, and Deno (`03-measurements.md`, section
   13). It is an optional peer dependency: the browser is a
   100 MB download for each system, too large for the package.
2. **The user says what runs.** `ubq` has no opinion on the
   server. With no configuration, `page.goto('/path')` loads a
   file of the project from the disk, through a route of
   Playwright at `http://project.localhost/`. A page from a
   `file:` address cannot load a module script, and this address
   can. With `browser.url`, the path is from that URL. With
   `browser.command`, the runner starts the server if a test file
   of the run uses the browser and nothing answers at the URL.
3. **The download is a command: `ubq browser install`.** A test
   run does not download. The version of the browser is the
   version that the `playwright-core` of the project needs.
   `PLAYWRIGHT_BROWSERS_PATH` sets the folder (a variable of
   Playwright). `UBQ_BROWSER` is the path of a program to use in
   place of the download.
4. **A browser for each test file, a context for each test.** The
   browser is a separate server process (`launchServer` of
   Playwright). The cleanup functions of the file kill it. On
   Windows, on a machine with much work, Playwright took more
   than 5 seconds to stop the browser and remove its folder, and
   ubq then reported a cleanup that did not end. So ubq kills the
   process itself first, and that cleanup has a limit of 60
   seconds.
5. **The API is the `Page` of Playwright, plus one assertion.**
   `assert.eventually(fn, pattern)` is `assert.match` for a value
   that changes with time: it calls `fn` until the value matches,
   for 2000 ms at most. It is in the core API, because it is also
   correct for other async code. ubq adds no names for the page.
6. **An error that the page does not catch fails the test.** A
   `console.error` of the page does not: a test of an error path
   gets one from the browser for each failed request.
7. **An action has a limit of 2000 ms**, not the 30 seconds of
   Playwright, so the failure comes before the time limit of the
   test and names the element.

Coverage of code that runs in the browser is D47. Not built:
Firefox and WebKit. A
compile step for TypeScript that a static page loads.

A fault of Deno 2.9.6 that this work found: with a load hook, a
JSON file that `require` loads has no format, and Deno reads it as
JavaScript. The load hook of the counters sets the format.

## D46. The site is a Cloudflare Worker, deployed by a workflow that the maintainer starts (user, 2026-11-12)

The host is a Cloudflare Worker with only static files.
`wrangler.jsonc` names the Worker (`ubqtest-site`) and the folder
`_site/`. A missing address gets `404.html` with status 404.

`.github/workflows/site.yml` makes the site and runs `wrangler
deploy`. It starts only by hand (`gh workflow run site.yml`). Its
environment is `site`, with the secrets `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`.

**The site and npm.** The release workflow does not publish: a
maintainer approves the staged version later. A deploy in that
workflow would put the site ahead of npm. So the deploy is a
separate step of the release, after the approval. With no input,
the workflow reads the version that npm has and makes the site
from the tag of that version. The input `ref` names a different
tag or branch.

Checked with `wrangler deploy --dry-run` and `wrangler dev`: the
pages, the markdown copies (`text/markdown`), `llms.txt`, and the
404 page. A real deploy is not tested.

## D47. Coverage of code that runs in a page (user and agent, 2026-11-12)

The `Page` that `browser()` gives records coverage in Chromium
(`page.coverage` of Playwright). When the test ends, the ranges of
each script go into the `coverage` event of the test, with the
ranges of the test process. The store and the commands do not
know the difference.

- **The file of a script** is the file at the path of its URL,
  from the project root. The URL must start with `browser.url`,
  or be a file that ubq gave to the page.
- **The script is the file:** the positions are the same.
- **A server made the script from the file:** the script must end
  with a source map that has one source. `src/source-map.ts`
  changes the ranges to positions of the file. This is the case
  of a development server that compiles each module (Vite).
- **No coverage:** a bundle of many files, a script with a source
  map in a separate file, a script in the text of the HTML, a
  file in `node_modules`, and a page that the test did not get
  from `browser()` (a popup).
- If the test process and a page run the same file, the counts
  are added (`mergeRanges` in `src/coverage.ts`).

**Reason.** A browser test with no coverage cannot be selected by
`--changed`, and `uncovered` lists all front-end code. The data
is there in Chromium at almost no cost.

A defect that this work found: under `ubq` on Node, a function
that a test gave to `page.evaluate` had counters of the test file
in its text, and failed in the page (`__ubqc is not defined`).
Each page now has an object with that name that keeps nothing.

## D48. Tests of a Cloudflare Worker run in workerd (user and agent, 2026-11-13)

A test file that the `workers` key of the configuration selects
runs in workerd, the runtime of Workers, with the local bindings
of a wrangler config. The user decided the four points of Q10:
the config key, a small `ubqtest/workers` module with new names,
no `preload` key, and a first version with known limits.

- **The config key:** `"workers": [{ "config": "wrangler.jsonc",
  "include": ["test/**/*.test.ts"] }]`. ubq does not find Workers
  tests from the text of a file: a test file that imports only
  source can need workerd too.
- **The process:** the runner starts `node workers-host.js <test
  file>` in place of the test file (`src/workers-host.ts`). The
  host is the test process for the runner: the same variables,
  the same event pipe, the same process group. It always runs on
  Node, also if the runner is Bun or Deno, because wrangler
  needs Node. One host and one workerd for each test file, so
  each file has its own storage.
- **The bindings:** from `unstable_getMiniflareWorkerOptions` of
  the `wrangler` package of the project, given to `miniflare`,
  which wrangler depends on. `wrangler` is an optional peer
  dependency of ubqtest.
- **Modules:** workerd asks the host for each module that it does
  not have (the module fallback service). The host reads the
  file, adds the source counters, and removes the types. It finds
  files as a bundler does (`./a` and `./a.js` for `a.ts`), and
  packages with the conditions `workerd`, `worker`, `browser`.
  The `alias` key of the wrangler config applies. There is no
  bundle step.
- **A CommonJS file is two modules.** workerd gives a CommonJS
  module only a default export, and many ES module packages import
  names from a CommonJS package (`13-agent-feedback-0.0.4.md`,
  item 1). `import` of the file gets an ES module with the named
  exports, which `cjs-module-lexer` finds as Node does. That
  module imports the file itself, which has a second name
  (`<path>.ubq.cjs`). `require` gets the file itself. The default
  export is `module.exports`, as on Node.
- **Vars:** the `vars` of the wrangler config, then `vars` of the
  `workers` entry. Not `.dev.vars` and not `.env`: wrangler reads
  them for `wrangler dev`, and they can have real secrets.
- **A service binding to a Worker that is not in the run** gets a
  function that answers 503. With no such function, workerd does
  not start.
- **Containers** are off (`enableContainers: false`): a container
  needs an image, and a test run builds none.
- **The binding for events** (`__UBQ_HOST`) is removed from `env`
  before the test file loads, so the tests see only the bindings
  of the Worker.
- **The main module of the Worker** is an export of the module
  that workerd starts, so the classes that the config names
  (Durable Objects, Workflows) exist.
- **The test API** is the same code (`src/index.ts`). A global
  (`src/workerd.ts`) tells it that it is in workerd. It gets the
  project root and the configuration from the host, because
  workerd has no file system.
- **The body of the test file runs in a function.** workerd does
  not let a module do I/O while it loads, and a test file does
  that at its top level (`await migrate('DB')`). The host puts
  the code after the last `import` of the test file in a
  function, with no change to line numbers, and the entry module
  calls it in its request. A test file with an `export` is not
  changed.
- **Events** go from workerd to the host in a request that
  workerd waits for, before each test starts and when the file
  ends. So the runner knows that a test started before the test
  can block the thread. A response stream did not give that.
- **Coverage:** workerd sends the counts. The host has the
  regions, and makes the ranges.
- **`ubqtest/workers`:** `executionContext()` (with `settled()`),
  `scheduledController(options)`, and `migrate(binding)`. `env`
  is the export of `cloudflare:workers`, not of ubq.
- `ubq` adds the `nodejs_compat` flag, because the test API uses
  modules of Node.

**Limits of the first version** (the user accepted them as known
gaps): `testdir`, `mockImport`, and `assert.snapshot` throw in
workerd. A timeout has no list of open things and no hang rerun.
A stuck test has no stack. No JSX files. A CommonJS package gives
only its default export (corrected after the first report: see
"A CommonJS file is two modules"). No `SELF` fetcher, and no
storage for each test. A module that the test file imports
cannot do I/O when it loads: workerd does not permit it, also
after an `await` and also for a promise that the request
resolves. `fakeClock` does not replace the names of
`node:timers`.

**Reason.** The report in `12-agent-feedback-0.0.3.md`: a Workers
project could not convert. Workers are a common place to run
code, and the tests of a Worker are worth most in the real
runtime: they find the
differences from Node. A run on Node with stubs does not. The
trial (`03-measurements.md`, section 14) showed that workerd can
load the files and run the test API with little new code.

**Not chosen:** a `preload` key for a Node hook that maps
`cloudflare:workers` to a stub (the tests would run on Node);
the name `cloudflare:test` answered by ubq (it would promise the
whole API of the vitest plugin); code that runs through an eval
binding, as the vitest plugin does (more code, and positions that
need maps).

## D49. The type check covers each tsconfig of the run, and a selection fails only for its own files (user, 2026-11-13)

Two changes to D38, from three reports of one conversion
(`14-agent-feedback-0.0.5.md`, item 6). The user chose both from
Q11.

- **Each config.** The runner starts the checker for the
  `tsconfig.json` of the project root, and for each
  `tsconfig.json` in a folder from a test file of the run up to
  the root. The checkers run at the same time. An error that two
  of them report shows one time. Each config keeps its own data
  in `.ubq/types/`.
- **A selection.** A run is a selection if the command names
  files, lines, or IDs, or has `--changed` or `--failed`. Such a
  run reports the type errors of the files that it used: its test
  files, and the files in its coverage events. An error with no
  file is always reported. The others are one line with their
  count (`otherTypes` in the `run-end` event). They are not
  events, they are not in the store, and they do not change the
  exit code. A run of all tests does not change: each type error
  fails it.

**Reason.** With one config, ubq said that a project had 12 type
errors when it had 17: the second Worker has its own config. An
agent that trusts the last line then reports a clean result that
is not clean. And in a run of one file, the errors of files that
the agent has not reached yet hid the result of the file, and
made each run end with `fail`.

**Cost.** A file that only has types (no code that a test runs)
is not in the coverage of a run. Its errors show in a selection
only through the files that use those types, and in a run of all
tests.

## D50. `isDeepEqual` is an export (user, 2026-11-13)

`isDeepEqual(a, b)` gives true or false by the rules of
`assert.deepEqual`. It is not an assertion, and it does not count
as one in a test.

**Reason.** "The list has an element that equals this value" had
no form in ubq (`toContainEqual` of jest and vitest). Three
reports asked for it. One name covers that case, `not`, and
`arrayContaining` with objects:
`assert(list.some(item => isDeepEqual(item, expected)))`. `ubq
convert` writes that line.

**Not chosen:** a form of `assert.match` for an element of an
array. It covers one case, and it changes what a pattern means.

## D51. A test helper is not code of the program (user and agent, 2026-11-13)

A test helper is a file that is part of the tests and is not a
test file: a setup module, or the scenario of an end-to-end test
that starts the environment for the tests.

- **Which files.** With no configuration: each file in a folder
  with the name `test`, `tests`, or `__tests__`, at each depth.
  The `helpers` key of the configuration is a list of glob
  patterns that replaces this rule. An empty list means that no
  file is a helper.
- **`ubq uncovered`** leaves helpers out, also with `--diff`. The
  summary line has their count. A file that the command names is
  in the list in each case.
- **`ubq uncovered` exits with 1** if it lists code, or a changed
  file that no test loads. A project can use it as the check for
  full coverage.
- **`ubq mutate --diff`** does not change a helper. `ubq mutate
  <file>` with a helper as the argument does.
- **No change:** coverage of a helper is recorded. `ubq --changed`
  runs the tests that loaded a helper that changed, and `ubq
  covers` answers for its lines.

**Reason.** A project that wants full coverage reads the list of
`ubq uncovered` as work to do. With helpers in the list, an agent
writes tests for the tests, and then tests for those. The user
had to stop an agent in that loop. The scenario of an end-to-end
test is part of the test, and its coverage has no use.

**Why a default.** The agents that go into that loop do not know
that a key exists. The folder names cover the common layout. A
project with code of the program in a folder named `test` sets
the key.

**Not chosen:** to find helpers from the code (a file that
imports `ubqtest`, or a file that only test files import). A
setup file often imports nothing from ubq, and ubq has no import
graph.

## D52. The files of ubq are project files in the repository of ubq (user, 2026-11-13)

The collectors left out each file in the folder of the library.
That rule is gone. A file of ubq is not a project file for a
user: it is in `node_modules`, or outside the project root
through a link, and both were left out before this rule. In the
repository of ubq the files are in the root, so they have
coverage now. This is the rule of tap: its own files count only
in its own project.

Failure reports still leave out the stack frames of the library,
in each project (`src/stack.ts`).

The parser is a project file here, and the load hook gets it
while the hook loads the parser. For that time the hook gives no
counters (`loadingParser` in `src/counter-collector.ts`).

**Reason.** ubq must be able to check its own tests with `ubq
uncovered`. The rule did not protect a user from the sources of
ubq: the two older rules do that.

**Not complete.** Most of ubq runs in child processes of its
tests (`03-measurements.md`, section 15). That needs coverage of
child processes.

## D53. A test has the coverage of its child processes (user and agent, 2026-11-13)

The code of the project that runs in a process below a test
process is coverage of the test that runs then. The user decided
that this is on in each run, with no setting: with it off, `ubq
--changed` and `ubq uncovered` give wrong answers for a project
whose tests start a command or a server, and many do.

- **The method:** source counters, through a preload module
  (`src/child-preload.ts`) that each child loads from
  `NODE_OPTIONS` (`--import`) or `BUN_OPTIONS` (`--preload`).
  Not V8 dumps (`NODE_V8_COVERAGE`): they slow all code of the
  process, 2.5 to 14 times, and each process writes 100 to 370 kB
  (`03-measurements.md`, section 15). The counters cost 4 ms for
  each child process, and nothing after that for code that is not
  of the project.
- **The environment:** a test process with source counters
  (`announce` in `src/child-coverage.ts`) sets the two option
  variables and `UBQ_CHILD_COVERAGE`: a JSON list of pairs, the
  root of a project and a folder for the counts
  (`.ubq/children/<pid of the test process>`).
- **A child with a new environment:** on Node, the module changes
  `ChildProcess.prototype.spawn` and the three sync spawn
  functions, so that each environment gets the variables. Without
  this, such a child has no coverage, and nothing says so. tap
  does the same. On Bun and Deno the functions do not have that
  form, so only a child that gets the environment of its parent
  counts.
- **What a child does:** it adds counters to the files of each
  project of the list (a load hook on Node, a plugin on Bun), and
  writes its total counts to the folder: when it exits, when it
  gets SIGTERM, SIGINT, or SIGHUP, and each 200 ms. For a signal,
  it writes and then ends with the same signal. If the program
  has a handler of its own, the module does nothing.
- **What the test process does:** when a test ends, and when the
  file ends, it reads the folder (`src/child-read.ts`), takes the
  difference from the last read, and adds the ranges to the
  `coverage` event, as for a page of a browser (D47). The regions
  of a file come from the cache entry that the child made.
- **A list of projects,** because a test of one project can start
  the tests of a second one. That is each test of ubq that runs
  `ubq` in a fixture project. The nested processes count the
  files of the fixture for their own runner, and the files of ubq
  for the outer test. The two sets have different keys. A file
  that the collector of a test process has gets no second set of
  counters.

**Limits.**

- A child on Deno has no coverage: see "Deno children" below.
- SIGKILL, and each kill on Windows, give no notice. The counts
  since the last write (200 ms at most) are lost.
- Counts that arrive after a test ended go to the next test, or to
  the file.
- A Node that is too old for `module.registerHooks` runs with no
  counters.
- The columns of an error stack that a child prints are those of
  the code with counters.
- A statement after a call of `process.exit` in the same block
  counts as run if the block ran.
- The folders in `.ubq/children/` of a test process that was
  killed stay.

**Deno children: a path forward.** Deno has `--preload <file>` as
an argument, and no variable for it. The spawn functions that this
module changes can add the argument: if the program of the child
is `deno` (or its full path) and the first argument is `run`,
`test`, or `serve`, put `--preload <file>` after that argument.
This fails for a script that starts Deno through a shell or a
wrapper, and it must not run for other subcommands. The collector
in the child is the load hook of Node, which Deno has. A variable
of Deno for a preload module would be the complete answer.

**Coverage of ubq itself.** With D52 and this, `ubq uncovered` in
the repository of ubq sees 50 of the 53 source files. It cannot
see code that runs only on a different runtime (the Bun preload,
the module that workerd runs). The plan for that is coverage from
more than one run, merged: see D54.

## D54. Coverage from more than one environment, in one store (user and agent, 2026-11-13)

An environment is a runtime and a system: `node-linux`,
`bun-darwin`, `deno-win32`. One run in one environment cannot run
each line of a project that has code for more than one. The store
keeps the coverage of each, and the commands that list coverage
read all of it.

- **The table `coverage`** does not change: the last run of each
  test, which `ubq --changed` needs.
- **The table `other_coverage`** has the coverage of a test from a
  different environment, with the content hash of each file.
  - A run in a new environment replaces the rows of a test in
    `coverage`. The old rows go to `other_coverage` first, with
    their environment.
  - A run removes the rows of its own environment from
    `other_coverage` for the tests that it ran: they are older.
  - `ubq merge <store>...` copies the `coverage` rows and the
    `other_coverage` rows of other stores there.
- **`ubq uncovered` and `ubq covers`** read `coverage` and the rows
  of `other_coverage` whose hash is that of the file as it is
  now. A file with no row that counts gets a line that says so,
  and exit code 1.
- **`ubq mutate`** selects tests with the same rows. A test of a
  different environment can be in the selection.

**Reason.** The user wants ubq to check its own tests with no code
marked as not measured. ubq has code for Bun, for Deno, and for
Windows. A project with a branch for each system has the same
need.

**Why a second table, and not a column.** `ubq --changed` reads
`coverage` with one row for each test and file, and moves the
ranges when a file changes. Rows of other environments there
would change that logic. Old rows of other environments are
safe only if they are read with a hash check, which the second
table does.

**In CI of ubq:** each job keeps `.ubq/runs.db` as an artifact.
The job `coverage` merges them and prints the list. It does not
fail for the list yet.

**Limits.**

- Coverage of a file from a different environment is lost when
  the file changes, until the tests run there again.
- A store of a different ubq version is refused.
- The systems must give a file the same bytes. A Windows checkout
  with CRLF line ends has other hashes. This repository has
  `eol=lf` in `.gitattributes`.

## D55. Build output is not source, and a source map gives its coverage to the source (user, 2026-11-13)

Two rules for a project that has built files in its root.

**1. The `build` key.** A list of glob patterns for files that are
not source of the program: the output of a build, and the tools
that make it. With no key: `dist/**` and `scripts/**`, the common
names. `ubq uncovered` leaves these files out and has their count
in its summary. `ubq mutate --diff` does not change them. The
collectors still count them: `ubq --changed` needs that.

**2. A built file with a source map.** If a project file that a
process loads has a `sourceMappingURL` line (a map at its end, or
a file next to it), and the map names source files of the project,
the counters of the built file count for those source files
(`builtSources` in `src/source-map.ts`). The run then has no
coverage of the built file itself.

- **The regions are those of the source file,** from the parser,
  and not those of the built file. A bundler removes code that
  nothing uses. Such code is code that no test ran, and it must be
  in the list.
- **Which counter counts for which region:** a counter of the
  built file counts for the smallest region of the source that
  has the place of its first token. The module of a source ran if
  the built file has code of it.
- **The result is the same** for a test that loads the source, a
  test that loads a bundle, and a test that loads a bundle with
  `minify` (checked in `test/built.test.ts`).
- **A source that changed after the build:** the map has the hash
  of each source text. If a source file does not have that
  content now, the run has no coverage of that file, and the test
  file has coverage `partial`. Wrong places would be worse than no
  places. The user accepted this limit: build again before the
  tests run.
- The cache entry of a built file has the regions of its sources,
  so a child process and the test process that reads its counts
  agree. The text of the map is part of the cache key.

**Reason.** In CI of ubq, the Deno jobs run the built runner, and
`dist/instrument.js` was in the merged list of `ubq uncovered`.
Each project with a build folder in its root has the same
problem. Most coverage tools use the source map, and with it the
choice between tests of `src` and tests of `dist` does not change
the coverage.

**For the tests of ubq:** `scripts/build.ts` makes source maps if
`UBQ_SOURCEMAP` is set, and CI sets it. The published package has
no maps.

**How an agent finds the way to merge runs** (the user asked):
`ubq uncovered` prints a note if a range is on a line that names
a runtime or a system. The note names the section of the guide,
which has the commands for one machine and a workflow for CI. The
skill says not to fake the platform in a test.

**Later changes to D53 (2026-11-13).**

- **Deno children have coverage.** On Node, the spawn functions
  add `--preload=<module>` after the subcommand, if the program is
  `deno` and the subcommand is `run`, `test`, or `serve`. The
  module uses the load hook of Node, which Deno has
  (`src/load-hook.ts`). Not covered: a Deno that starts through a
  shell or a script, and a child of a test process that is Bun or
  Deno. From the source of ubq, Deno cannot load the parser, so a
  file gets counters there only if a Node process made its cache
  entry. The built package has no such limit.
- **A child writes its counts after the `exit` listeners of the
  program,** and before them. A listener can run code of the
  project.
- **The files of ubq that workerd runs have counters** in the
  repository of ubq, for the test process and for the test that
  started it.
- **The package tests build the package in the repository,** with
  source maps (`.ubq/package-test-<pid>`), and run its command
  from the real path. So the runner on Bun, on Deno, and from the
  built files is coverage of `src/`.

## D56. A comment marks code as not measured, with a reason (user and agent, 2026-11-13)

The user agreed to a comment that marks code as not measured, for
the ranges that stay after merged runs (D54) and tests.

- **Form.** `// ubq: not measured: <reason>`, or the same text in
  `/* */`. A comment with no reason does not count: the reader of
  the code must see why no test runs it.
- **Place.** A line with only the comment, above the range. Or the
  first line of the range, or its second line: the range of a
  block starts at `{`, and the comment goes on the first line in
  the block. A comment at the end of a line does not mark the
  range on the next line.
- **Effect.** `ubq uncovered` does not list the range, and does
  not count it for its exit code. It prints how many ranges it
  left out. The store and the other commands do not change.

**Reason.** Some code cannot run in a test: a fallback for a value
that is never absent, or, in the repository of ubq, the preload
modules, which load before the hooks that add counters. With no
mark, the list never gets to 0, and a real gap is hard to see in
it. A count in the output keeps the marks visible.


## D57. Fake intervals with no time, and the output of the runner (user, 2026-11-13)

- **Timer time.** As in Node, a fake `setTimeout` or `setInterval`
  with no time, a time below 1 ms, a time above 2^31 - 1 ms, or a
  time that is not a finite number (`NaN`, `Infinity`, a string),
  waits 1 ms. Node makes a string such as `'5'` a number; the fake
  clock does not. `tick(0)` stays: it runs the `setImmediate`
  callbacks and lets promises settle, with no move of the clock.
- **Raw output of a child process.** In a run of many files, the
  text does not show output of a test process that is not from a
  test. The runner prints results, and failures with the next
  command to run, and nothing else.

## D58. A change that only a file error or a timeout kills runs again (user, 2026-11-13)

Answer to Q13. In `ubq mutate`, a change is killed at once if a
test fails with an assertion or an error. If only a file error (a
crash, an early exit, a stop by the runner) or a timeout came, the
same tests run one more time with the same change. The change is
killed only if a failure of any kind comes again.

**Reason.** A crash or a slow moment of the machine must not hide a
change that no test catches. A real loop or crash comes again. The
cost is one more run only for such a change.

## D59. The npm script `test:update` writes snapshots (user, 2026-11-13)

D76 replaces this decision: ubq does not read the name of the npm
script.

When `npm_lifecycle_event` is `test:update`, the run has
`--update`. The guides suggest `"scripts": { "test": "ubq",
"test:update": "ubq" }`. `ubq convert` changes the tap scripts
`"test": "tap"` and `"snap": "tap"` (or `"snapshot": "tap"`) to
these two.

With this script, a run of all tests writes all snapshots. A
plain `ubq --update` with no test stays an error (D31): a person
who runs the script chose the update of all snapshots, and a
person or an agent who types `--update` names the tests.

**Reason.** tap writes snapshots for the npm scripts `snap` and
`snapshot`. A project that moves from tap keeps the same habit,
with a name that says what the script does.

## D60. Wants of `01` that wait for a real project (user, 2026-11-14)

Answers to Q15, Q16, Q18, and Q20.

- **No free port fixture.** A server listens on port 0 and reads
  its port. That is a usual form in JavaScript, so the guide does
  not show it.
- **No seeded random source now.** It can come later.
- **No capture of network requests, child processes, or files.**
  `spyOn(globalThis, 'fetch')`, `mockImport`, and `testdir` do
  this work.
- **`ubq weak` comes later.** It lists the tests that run no code
  that other tests do not run. It is a hint, not a failure.
- **D29 stays: no check of globals.** A copy of `globalThis`
  before each test, and a comparison after it, costs time in each
  test, and rarely finds a problem. A project can also want such a
  check for a full test file, not for each test. ubq adds it only
  when a real project needs it.

**Reason.** Each of these adds API or cost. ubq adds it when a
real project shows the need.

## D61. A run names the code that no test ran (user, 2026-11-14)

Answer to Q14. If the files that a run has coverage of have ranges
that `ubq uncovered` lists, the run prints a note before the
summary line, with the count and the command:

```
note: 3 ranges of code in the files of this run ran in no test. To list them: ubq uncovered
```

- The count uses the coverage of each stored test, as `ubq
  uncovered` does. Test helpers, build files, and ranges with a
  `ubq: not measured:` comment do not count (D51, D55, D56).
- The exit code does not change. A CI job that must fail for such
  code runs `ubq uncovered` as a second step.
- The `run-end` event has the count as `uncovered`.
- A run of part of the tests, or on one runtime, can get the note
  for code that a different run reaches. An agent that runs and
  merges more than one run knows that.

**Reason.** An agent sees the code that its change did not test
when it reads the result of the run. It does not have to remember
to run `ubq uncovered`.

## D62. Commands win over paths, and `ubq run` takes only paths (user and agent, 2026-11-14)

- `ubq <path>` stays the short form to run tests. A failure block
  prints `rerun: ubq <file>:<line>`, and an agent tries `ubq
  <file>` first, as for other test tools.
- A first word that is the name of a ubq command is the command.
  If a file or folder in the working directory has that name too,
  ubq prints a note to stderr with the form that runs it: `note:
  "diff" is a ubq command. To run the tests in ./diff: ubq run
  diff`.
- `ubq run <paths and options>` treats each argument as a path or
  an option, never as a command. `ubq run` with no path runs all
  tests. tap and vitest have the same `run` command, so an agent
  can guess it. `./diff` also works.
- A new command can hide a folder of a project. Choose names that
  are not common folder names.

**Reason.** A subcommand for each run, such as `ubq test <file>`,
makes the most common command longer, and `test` is the most
common name of a test folder. A note at the time of the conflict
shows the rule when it matters.

## D63. `ubq lsp`, a language server for the store (user and agent, 2026-11-14)

Phase 1 of the editor work. `ubq lsp` is a language server over
stdio, with no dependency: the base protocol is JSON with a
`Content-Length` header.

- **Diagnostics.** The ranges that `ubq uncovered` lists, with
  severity Information. The failure of the last run of each test,
  and the file error of the last run of each test file, with
  severity Error, at the place of the failure.
- **Hover.** The tests that ran the code at the place (`coversAt`),
  20 at most, then `ubq covers <file>:<line>`.
- **Run the tests of a line.** A code action at the line of the
  cursor, "Run the tests that ran this line (ubq)", with the
  command `ubq.run`. Its arguments are the test IDs, and the test
  files whose load ran the line. The server runs `ubq run` with
  them, with its own copy of ubq, and answers when the run ends. It
  sends the start and the summary line as `window/showMessage`
  (Error if the exit code is not 0). An action works in each
  editor. The Neovim plugin has `:UbqRunLine` for it.
- **Changed files.** The stored places are offsets in a file with
  a known hash. If the text in the editor differs from the file
  on disk, or the file changed after the last run of its tests,
  the server shows one Information diagnostic that says so, and no
  coverage, failures, hover, or action. A mapping of old places
  through a diff can come later.
- **Updates.** The server watches `.ubq`. When a run writes the
  store, each open file gets new diagnostics. If `.ubq` does not
  exist, the server watches the project folder until it does.
- **Project.** The folder of `rootUri`, else the working directory.
  The server does not create `.ubq`.

**Why Information for code that no test ran.** A warning in each
untested function is noise in an editor. Claude Code gives the
model the errors and warnings of a server after an edit, and its
docs do not name Information. So the model sees the failures, and
not the uncovered code. The D61 note of the run tells the agent
about that code.

**Neovim.** `ubq nvim` writes `lsp/ubq.lua` and `plugin/ubq.lua`
(from `nvim/` in the package) to the configuration folder that
`nvim` names. The config starts the server only in a project with
`node_modules/.bin/ubq`, in its folder or a folder above it, and
runs that file. It does not use `npx`, which can offer to download
a package in a project that does not use ubq. It needs Neovim
0.12: a `cmd` function gets the root folder there.

Later phases: a code lens with the count of tests and a command to
go to them, and a VS Code extension.


## D64. A VS Code extension for `ubq lsp` (user and agent, 2026-11-15)

The extension (`vscode/`) starts `ubq lsp` with
`vscode-languageclient`. It is a package of its own, with its own
lock file, so the install of ubq does not get the packages of the
extension. esbuild makes one file, `out/extension.js`, and the
`.vsix` has no `node_modules`.

- **Which ubq.** The first workspace folder that has
  `node_modules/.bin/ubq` (`ubq.cmd` on Windows), in its folder or
  a folder above it, as in the Neovim plugin. One server for each
  window. The client registers the command `ubq.run` of the
  server, and VS Code lets only one client register a command.
  The other folders of a workspace with many roots get no server.
- **Run the tests of a line.** The server's code action is in the
  light bulb menu. The command `ubq.runLine` applies it with no
  menu, as `:UbqRunLine` does in Neovim.
- **Tests.** `vscode/test/run.mts` makes a project with a stored
  run, and starts a real VS Code with `@vscode/test-electron`.
  `test/suite.cjs` checks the diagnostics and the hover in VS Code,
  and runs `ubq.runLine`. Then `run.mts` checks that the store has
  a second run. It is not in the suite of ubq: it downloads VS Code
  and opens a window. The CI job `vscode` runs it.
- **Publish.** With `.github/workflows/vscode.yml`, to the
  Visual Studio Marketplace (`vsce publish --oidc`) and Open VSX
  (`ovsx publish --trusted-publishing`). Trusted publishing needs
  no stored token. Open VSX needs a token for the first version
  only. `vscode/PUBLISH.md` has the steps for a person.
- **Version.** The version of the package. The `version` script of
  `package.json` sets it in `vscode/` in the commit of `npm
  version`. The push of the `v*` tag starts `vscode.yml` and
  `release.yml`, and `vscode.yml` checks that the tag names the
  version of the extension. A test fails if the two versions
  differ.

## D65. Go to the tests of a place (user and agent, 2026-11-15)

From a line of code, the editor goes to the tests that ran it, as
it goes to a definition: one place opens, and many places show as
a list.

- **Request.** `ubq/tests`, with the parameters of a hover (a file
  and a position). The answer is a list of LSP `Location`s: the
  line of each test that ran the code at the position (`coversAt`,
  as the hover), in the order of the test IDs, then the first line
  of each test file whose load ran it. The line of a test is the
  `line` of its last row in `test`. A file that is not open, a
  file with no run, a changed file, and no store give `[]`.
- **Why not `textDocument/definition` or `implementation`.** An
  editor sends those to each server of a file, and puts all the
  answers in one list. Then each `gd` in a TypeScript file would
  list the tests with the definition. A request of ubq's own needs
  a command in each editor plugin, so another editor needs a few
  lines of config to use it.
- **Neovim.** `:UbqTests`: `show_document` for one place, else
  the quickfix list and `copen`, as `vim.lsp.buf.definition` does.
- **VS Code.** `ubq.tests`: `editor.action.goToLocations`, with
  `goto` for one place and `peek` for more.

## D66. `ubq status`: the runs in progress (user, 2026-11-15)

Q19. An agent usually waits for a run to end, but a run that takes
too long needs a way to find the test that hangs.

- **Status file.** A stored run writes `.ubq/now/<run>.json`: the
  process ID, the start time, the command, the count of test files,
  the counts of results so far, and each file that runs with its
  start time and the test that runs in it with its start time. It
  writes the file at the start of the run, then at most every
  250 ms after a change (a write to a new file, then a rename). It
  removes the file at the end of the run. The store does not get
  this state: a new table needs a new schema version, which removes
  the stores of users, and a run that was stopped would leave rows
  that say it still runs.
- **Load.** A test file sends `file-start` after its top-level
  code. The runner tells the status file when it starts the
  process of a file, so a file that hangs while it loads shows. A
  run of one file (the plain path) writes its status file only
  after the top-level code.
- **Command.** `ubq status` prints each run in progress, in the
  order of its number. If the process of a run is gone, it says so
  and removes the file. With no file, it prints `no run in
  progress`. The exit code is 0.

## D67. `ubq check`: the last results are the results of the code, and a stop hook (user, 2026-11-15)

D3 says that the tool must not depend on the agent to remember a
step. An agent that ran `ubq`, then changed code, can still report
the first `pass:` line. `ubq check` tells if that line is still
true, and a stop hook makes the agent ask.

- **Checks.** `ubq check` runs no test. It fails (exit code 1) for
  a run in progress, no stored run, a test whose last result is a
  failure or a file whose last run had an error (as `--failed`
  selects), a test file that `--changed` selects, type errors in
  the last run, and code in the lines that differ from a git
  commit that ran in no test or that no test loads (as `uncovered
  --diff`). Each problem names the command to run.
- **Order.** The lines are checked only when the other checks
  pass. With a test to run again, the stored places can be wrong,
  and the first step is to run the tests.
- **A test file with no coverage.** `--changed` always runs it,
  because it cannot know what it ran. `check` asks for it again
  only if the file changed. Else the check could never pass on such
  a runtime.
- **The state of the tree.** No `git status` (D27). The content
  hashes of the store tell if the code that a test ran changed.
  `git diff` runs only for the lines, as in `uncovered --diff`.
- **`--hook`.** The output is the JSON of a Claude Code stop hook:
  `{"decision":"block","reason":...}`, or nothing, with exit code
  0. The hook blocks one time for each report. It keeps the last
  report in `.ubq/check-hook`, and lets the agent stop if the
  report is the same. The agent saw it, and can tell the user what
  it could not do, such as code that only another runtime runs.
  Any change to the code or the results makes a new report, which
  blocks again. Claude Code also stops a loop of blocks by itself,
  after 8 blocks with no tool call.
- **Install.** `ubq skill` adds the hook to `.claude/settings.json`
  when it writes `.claude/skills`, with `npx --no ubq check --hook`.
  It keeps the other settings, does nothing if a hook with `ubq
  check` is there, and does not change a file that is not JSON. It
  prints the entry to add by hand.
- **Not done.** Hooks of other agents (Codex, Cursor, Gemini): their
  forms were not checked. The JSON of Claude Code may work for
  Codex.

**Reason.** The stop hook is the one place where the tool sees the
end of the work of an agent. A block there costs one turn of the
agent, and saves a wrong report to the user.

## D68. `ubq review`: the changes to the tests that a person must look at (user, 2026-11-15)

Section 7 of `01`: an agent that must make tests pass can make a
test weaker, and the tool must make that easy for a reviewer to
see. `ubq check` (D67) tells if the tests pass. `ubq review` tells
if they still test what they tested.

- **Source.** The test files of the diff, at the base commit (`git
  show`) and now, parsed with the parser of the counters. A test is
  a call of the local name of `test` from `'ubqtest'`, in calls of
  `describe`, with a name of plain text. The ID is the ID of a run.
  An assertion is a call of the local name of `assert`, or of one
  of its methods, in the test function. Its text, with its space
  made one space, is what review compares.
- **Static, not from runs.** The store does not know the state of a
  test at the base commit: a run records the commit, not the
  changes in the tree (D27), so two runs of one commit can be of
  different code. The source at the commit is certain. A loop of
  assertions counts as one call.
- **Items.** In this order: a changed `ubq` key; a removed test; a
  new `skip`; fewer assertion calls; changed assertion calls; a
  removed or changed snapshot entry; a new `ubq: not measured:`
  reason. New tests, new assertions, and new snapshots are not
  items.
- **A new name.** A test that is gone is the same test as a new test
  of the file with the same body, or with each of its assertions.
  It is not removed, and review compares the two: `<new ID> (was
  <old name>)`. A moved file keeps its tests (`git diff -M`).
- **`not measured`.** Only comments, from the parser, of program
  code: not a string, not a test file, not a helper or build file,
  and not a file that is not code.
- **Changed code.** For an item about assertions, the store tells if
  the test ran a changed line of code that is not test code: the
  first such line is in the item. An expected value that changed
  with the code is the form of a test that follows a defect. When
  the coverage of a changed file is older than the file, a note
  says to run `ubq --changed`.
- **Base.** `--diff=<commit>` (default `HEAD`), as `uncovered` and
  `check`. The base is the merge base of that commit and `HEAD`, so
  the newer commits of `main` are not changes of a branch.
- **Exit code.** 1 if there is an item, as `uncovered`. An item is
  not an error: a CI job can show the list, and a person decides.
- **CI.** The `coverage` job of ubq runs `ubq review` on a pull
  request, with the merged stores of all jobs, and keeps one comment
  up to date (found by the marker `<!-- ubq review -->`). It writes
  a comment only once the list has an item. A pull request from a
  fork gets the list in the job summary. The guide has a short form
  for other projects. The test files of merged coverage
  (`other_coverage`) are test files for `review`, `uncovered
  --diff`, and `check`: a store from `ubq merge` alone has no
  `test_file` rows.

**Reason.** The weakest test changes are short in a diff: one
`skip`, one changed number. A list that names each one, with the
code that changed next to it, is fast for a person to read.

## D69. A failure names what changed after the last pass of the test (user, 2026-11-15)

Idea 3 of the review of the project. The first question about a
failure is "what broke it?". The store already has the answer: the
coverage of the last run of the test, and the content of each file
that it ran (`.ubq/sources/`, kept for `--changed`).

- **When.** The runner adds `since` to the failure of a `test-end`
  before it gives the event to its sinks. The coverage rows of the
  test are then still those of its last run: the store writes the
  new rows after the `test-end`. Both runners do it: the run of many
  files, and the run of one file in its own process.
- **What.** If the last stored result of the test is a pass: for
  each file of its coverage whose content differs now, a line diff
  of the stored content and the content now, and the groups of
  changed lines that the test ran then. New lines with none removed
  count if the test ran a line next to them. A place is `file:12`,
  `file:12-14` (the lines now), `file:12 (lines removed)`, or
  `file (removed)`. The text block names 5 places at most.
- **No change.** If no code that the test ran changed, the line says
  so: the cause is in data that is not code (a snapshot, a JSON
  file), in the environment, or the test is flaky, with `ubq
  --repeat 10 '<id>'`.
- **A second failure** keeps the `since` of the failure before it:
  the coverage rows are then of a failed run, and the last pass is
  the same.
- **No line** for a test with no pass before its failure, or with no
  coverage rows from that pass.
- **Line diff.** The common lines at the start and at the end, then
  the longest common sequence of the lines between. A change of
  more than 4 million cells of that table is one group.
- **Cost.** Only a failure pays: a query of the store, and the read
  and diff of the changed files that the test ran.
- **Limit.** A change that `--changed` moved the ranges of (a test
  that did not run the change) is not a change of that test, which
  is correct. A file that no test loads as code (JSON, config) is
  not in the coverage, so it is not named.

## D70. A survivor of `ubq mutate` names the closest tests (user, 2026-11-15)

A `SURVIVED` block said how many tests ran the changed code, and
named `ubq covers`. An agent then had to choose a test. Now the
block names up to 3 of the tests that ran the code, with their
lines, the closest first.

- **Order.** First the tests of a test file whose name, up to its
  first dot, is that of the source file (`price.test.ts` for
  `src/price.ts`). Then the tests that ran the least code outside
  their test file and the test helpers, from their stored coverage:
  a small test of the function is the place for a new assertion.
  Then by ID.
- **Code that runs while a file loads** has no one test: the block
  names each such test file on its own line, and says to call the
  code in a test.
- **More tests** than the block names: `ubq covers <file>:<line>`
  lists all.
- One line after the blocks says what to do: add an assertion that
  the change breaks to the first test, or a new test next to it.
  With no test named in any block, the line is not there.

## D71. Annotations in GitHub Actions (user, 2026-11-15)

Idea 5 of the review of the project: show results where the person
already looks. A reviewer of a pull request reads the view of the
changes, not the log of a job.

- **When.** `GITHUB_ACTIONS` is `true`. No option: the form is that
  of GitHub, and other systems do not read it.
- **What.** Each `FAIL`, `ERROR`, and `TYPE` block of a run has one
  `::error` line before it: the place of the failure, the head of the
  block as the title, and the message, the difference, and the
  `rerun:` command as the text. `ubq uncovered` has one `::warning`
  line for each range (`ran in no test`, with the end line), and for
  each changed file that no test loads. `ubq failures` prints none:
  the failures are of a run that printed them.
- **Paths** are from `GITHUB_WORKSPACE` when the project is in it.
  A project in a folder of a monorepo then gets annotations on the
  correct files.
- **Limits.** GitHub shows 10 annotations of each kind for a step,
  and 50 for a job. The text block is the same as before, after the
  annotation, so a person who reads the log reads the same thing.
- **The tests of ubq** remove `GITHUB_ACTIONS`, `GITHUB_WORKSPACE`,
  and `GITHUB_STEP_SUMMARY` from their environment, as they remove
  `CI`, so that the CI of ubq does not change their output.

## D72. `ubq report`: what the tests show, as markdown (user, 2026-11-15)

D74 replaces this decision: `ubq check` prints the evidence.

Idea 5 of the review of the project. A person asks an agent "how do
you know that it works?", and the answer is often a sentence with no
evidence. `ubq report` is the evidence, in a form to paste.

- **Content.** A pass is one line: `**pass**: 17 tests pass on the
  code as it is now, and each changed line ran in a test.` The count
  has the last result of each test, not the counts of the last run:
  a run of some tests does not show how many tests pass. A fail has
  a `### Tests` heading, the result of `ubq check` in bold with its
  text, and its problems in a text block. In a git repository, the
  count of the items of `ubq review`, and the items and notes in a
  text block, if there are some.
- **Only what the reader needs.** No line says that there is nothing
  to report. No run number on a pass: a reader of a pull request
  cannot look up a run in the store of the author.
- **No new data.** It reuses `checkResult` and `reviewItems`, the
  code of the two commands. It runs no test.
- **Exit code 0.** It is a report: `ubq check` is the command that
  fails.
- **Not in it.** The mutation check: it runs tests, and is slow. A
  person who wants it runs `ubq mutate --diff`.
- **Where.** The lines for `AGENTS.md` or `CLAUDE.md` (README, home
  page, the evals) and the skill tell the agent to end its last
  message with the output.

## D73. A run writes the summary of a step of GitHub Actions (user, 2026-11-15)

Idea 5 of the review of the project. The page of a run of GitHub
Actions shows the summary of each step above the logs. A person sees
the result there with no scroll through a log.

- **When.** `GITHUB_STEP_SUMMARY` names a file: GitHub sets it in
  each step. Not for `ubq failures`, which prints a stored run again.
- **What.** A section for each run: `### ubq: <the result line>`, a
  table of the failures, the file errors, and the type errors (the
  kind, the test or the file, the first line of the message, the
  place, and the command that runs it again), 20 rows at most, then
  `And N more` with `ubq failures <run>`. Then the notes of the run:
  type errors in files that it did not use, and code that no test
  ran.
- **All failures**, also those past the limit of 20 blocks of the
  text.
- **The write** appends to the file, and a write that fails does not
  change the result of the run.

## D74. `ubq check` prints the evidence; no `ubq report` (user, 2026-11-16)

D72 made `ubq report`, which printed the result of `ubq check` and
the items of `ubq review`. An agent ran `check`, then `report`. On a
fail, `report` was the output of `check` under a heading. On a pass,
the two said the same thing in different words. Fewer ways to do one
thing is a goal of the project: agents and people make fewer
mistakes, and take fewer shortcuts.

- **One command.** `ubq check` does the work of both. There is no
  `ubq report`.
- **A pass.** The changes to the tests to look at, if there are
  some, then the last line: `pass: 17 tests pass on the code as it
  is now, and each change ran in a test.` The count has the last
  result of each test. The exit code is 0. The agent ends its last
  message with this output.
- **A fail.** The problems, each with its command, then `fail: ...`.
  The exit code is 1. There is nothing to paste: the work is not
  done.
- **Only what the reader needs.** No run number (a reader of a pull
  request cannot look it up), no counts of the last run, and no line
  that says there is nothing to report.
- **`--hook`.** As before. On a pass it prints nothing.

## D75. Red and cyan at a terminal (user, 2026-11-16)

A person who reads the output of a run at a terminal finds the
result faster in color.

- **When.** stdout is a terminal (`isTTY`), `CI` is not set,
  `NO_COLOR` is not set, and `FORCE_COLOR` is not `0`. An agent, a
  pipe, a file, and a CI log get no color.
- **What.** Red (`\x1b[40;31m`): `FAIL`, `ERROR`, and `TYPE` at the
  head of a block, `SURVIVED` of `ubq mutate`, and `fail`. Cyan
  (`\x1b[40;36m`): `pass`. These are the words that the site colors.
  They are in the result lines of a run, of `ubq failures`, and of
  `ubq check`, the status of `ubq show`, `ubq history`, and `ubq
  diff`, and the new file errors of `ubq diff`.
- **Not green.** Many people see red and green as near the same
  color. Red and cyan are different for more people.
- **Not in data for a program.** GitHub annotations, the summary of
  a step, and the JSON of `ubq check --hook` have no color.

## D76. `ubq --update` with no test writes all snapshots; no npm script switch (user, 2026-11-16)

- **No switch.** ubq does not read `npm_lifecycle_event`. Two
  scripts with the same command (`"test": "ubq"` and
  `"test:update": "ubq"`) that do different work surprised an
  agent. A project that wants a script for the update writes
  `ubq --update` in it, with the name that it likes.
- **`ubq --update` with no test** runs all tests and writes all
  snapshots, as the `test:update` script did. With other options
  (`--failed`, `--repeat`) it is still an error.
- **`ubq convert`** changes the tap scripts `"snap": "tap"` and
  `"snapshot": "tap"` to `"ubq --update"`, and keeps their names.

## D77. `assert.contains` and `assert.notContains` (user, 2026-11-16)

`assert(text.includes(x))` fails with "expected a truthy value, got
false". The reader cannot see the text, and adds a `console.log`
to see it. Agents asked for a better form two times.

- **What.** `assert.contains(actual, expected)` passes if the text
  `actual` has the text `expected` in it, or if an element of the
  iterable `actual` is `expected` (the rule of
  `Array.prototype.includes`). `assert.notContains` is the
  opposite.
- **The failure** shows the text or the elements. In text longer
  than 400 characters, it shows the 400 characters near the
  longest start of `expected` that the text has, and says where
  they are.
- **Types.** `null` and `undefined` are accepted, and fail. A
  value from an index or an optional chain needs no `?.` or `!`.
- **`ubq convert`** changes `toContain`, `not.toContain`, and
  `toMatch` with text to these.

## D78. An import with no extension finds the file, and an import of a folder finds its index file (user, 2026-11-17)

An addition to D42. Source for a bundler imports `./a` for the
file `./a.ts`, and `./dir` for the file `./dir/index.ts`. Bun
finds these files. Node and Deno do not. In a conversion of a
large vitest project (`19-sonnet-feedback-0.0.16.md`), no test
file loaded on Node: six agents each wrote a loader of their own
and set it with `NODE_OPTIONS`, and two ran the tests on Bun for
this reason only.

- **The rule.** If a relative import or `require` names no file,
  or names a folder, the resolve hook of the preload tries these
  names, in this order: the source name of a JavaScript name
  (D42), the name with `.ts`, `.tsx`, `.mts`, `.js`, `.mjs`,
  `.jsx`, `.cjs`, or `.json`, then `index` with each of these
  extensions in the folder of that name. This is the search of
  the Workers host (`src/workers-host.ts`).
- **Cost.** The hook does this work only for a name that has no
  file. A project that writes the extensions pays nothing.
- **`mockImport` on Bun.** Bun calls no resolve hook for a
  relative path with no extension. The library reads the path
  from the text of the loader, and finds the file from the folder
  of the file that called `mockImport`.
- A test file that runs as a plain program on Node has no
  preload, as in D42.

**Reason.** D42: a project that moves to ubq must not have to
change each import of its source first. An agent that has to make
a loader makes a different one each time, and some of them are
wrong.

## D79. `ubq doctor` names the files with syntax that Node cannot run (agent, 2026-11-17)

From the same report. `ubq doctor` asked for `erasableSyntaxOnly`
on each runtime. The project had two source files with parameter
properties, so it ran its tests on Bun. The option then made the
type checker report those two files in each run, and each run
ended with `fail`.

- `ubq doctor` on Node reads each TypeScript file of the project
  that is not a declaration file or a build file (D55) with the
  function of Node that removes types. A file that the function
  refuses is in a `FIX` line, which gives the choice: change the
  syntax, or run the tests on Bun.
- `ubq doctor` does not ask for `erasableSyntaxOnly` if it found
  such a file, or if it runs on Bun.
- The type error TS1294 has a `hint:` line with the same choice.
- The command for Bun in each message and guide is `bun
  node_modules/ubqtest/cli.js`. With pnpm, `node_modules/.bin/ubq`
  is a shell script, and Bun cannot run it.

D80 decides the way to run such syntax on Node.

## D80. For syntax that Node cannot run, the agent asks the person (user, 2026-11-17)

Q22. Node 24 has `--experimental-transform-types`. Node 26
removed it ("bad option"), so ubq cannot use it. A switch to Bun
is a surprise to a maintainer, and so is a build step: a test run
with no build is a large part of the value of ubq on Node.

- `ubq doctor`, the load error of a test file, and the TS1294 hint
  say: do not choose for the person who owns the project. Ask
  them: change this syntax, run the tests on Bun, or test a build
  of the source.
- `CONVERT.md` and `GUIDE.md` say the same.

## D81. `clock.set(time)` sets the time of `Date` (user, 2026-11-17)

Q25. `vi.setSystemTime(t)` changes `Date.now()` in a test, also
back in time.

- `clock.set(time)` takes a number or a `Date`. It changes `Date`
  and `clock.now`, and runs no timer.
- `performance.now()`, `process.hrtime()`, and the timers do not
  change. They are monotonic, as the real ones are: a time back in
  time does not make a timer wait longer, and a time forward does
  not run a timer. Only `tick` and `runAll` run timers.
- The converter hint for `setSystemTime` names `clock.set`.

## D82. `stub(object, key, value)` (user, 2026-11-17)

Q24. `vi.stubGlobal(name, value)` sets a global until the test
ends. Agents wrote their own helper with `Object.defineProperty`
and `cleanup`. A put-back is easy to get wrong: a property that
did not exist, a getter, or a property of the prototype.

- `stub(object, key, value)` sets an own property that is
  writable and configurable. When the test ends, the old own
  property comes back as it was, or the property is deleted if the
  object had no own property. Outside a test, the change lasts
  until the file ends, as with the other fixtures.
- A property that is not configurable throws.
- The value has the type of the property if the object type has
  the key, and `unknown` if not. A fake with too few properties is
  then a type error, and the test casts it.
- `env()` stays for `process.env`.
- `ubq convert` changes `vi.stubGlobal(name, value)` to
  `stub(globalThis, name, value)`, and `vi.stubEnv(name, value)`
  to `env({ name: value })`.

## D83. The `define` key: global values for the source (user, 2026-11-17)

Q21. The vite config of a project had `define: { __DEBUG_BUILD__:
true }`. With ubq, the source threw `ReferenceError` when it
loaded. Each of 8 agents set the value in its own way: a loader in
`NODE_OPTIONS`, a Bun preload, or `BUN_OPTIONS="--define ..."`.

- `"ubq": { "define": { "NAME": value } }`. Each key is a global
  name (no dot). Each value is a JSON value.
- The preload of each test process (Node, Bun, Deno) sets the
  values on `globalThis` before the test file loads. The library
  sets them again when it loads, for a test file that runs as a
  plain program. That file must import `ubqtest` before the source.
- ubq does not change the source as vite does. A transform of the
  source costs a parse of each file, and is a second way to build.
  The difference: `typeof NAME` and dead code.
- No `preload` key. It would put the setup of a test outside the
  test file (`05-api.md`, section 2).
- `ubq convert` reads `define` of `vitest.config.*` and
  `vite.config.*` at the project root, and writes the key. A
  string value is code for vite: the command reads it as JSON
  (`'true'`, `'"text"'`). `JSON.stringify(value)` and a number or
  a boolean also work. A name with a dot, or a value that is not
  plain, gets a note. A config that spreads a config from a
  different file, and has no `define`, gets a note.
- Browser tests and Workers do not use the key: vite and wrangler
  have their own `define`.

## D84. `ubq convert` makes loops of `each`, and keeps the TODO for hooks (user, 2026-11-17)

Q26. The agents wrote about 200 loops for `it.each` by hand, and
about 500 `setup()` calls.

- `it.each(table)(name, fn)` and `describe.each` become `for
  (const row of table) test(name, fn)` when the change is certain:
  - The table is an array literal of arrays, of objects, or of
    single values (not mixed).
  - The function has parameters that are names, or one object
    pattern with shorthand keys for the object table.
  - Each value that the name uses is a literal, so that the
    command knows each name. `%s`, `%d`, `%i`, `%f`, `%j`, `%%`,
    `%#`, `$#`, and `$key` work. `%o`, `%O`, `%c`, and `$a.b` keep
    the TODO.
  - If two rows give one name, the command adds the index.
  - The table reads no name of the loop, and the index `i` hides
    no name of the test.
  - The types of the parameters become a cast of the table. A
    function with types on only some parameters keeps the TODO.
- The names of the converted tests do not match the names of
  vitest. They are different for each row, and they show the
  values.
- A tagged template table (``it.each`a | b` ``) gets the TODO.
- Hooks keep the TODO. The change is certain only for few forms,
  and a group of tests that share state is a design that the agent
  must look at.

## D85. A function in a pattern is a predicate (user, 2026-11-17)

Q23. vitest has `expect.any(Number)` and `expect.anything()` at
any depth of an expected value. The sentry corpus has 270 and 46
of them, and each of the eight agents wrote a helper for them.

- In a pattern of `assert.match`, `assert.eventually`, and the
  object form of `assert.throws` and `assert.rejects`, a function
  gets the value at its place. The value matches if the function
  returns `true`.
- The type of such a function must be `(value: unknown) =>
  boolean`. Any other function in a pattern is a compile error
  that names `assert.equal`. A test that wants to compare two
  functions as values must not get a call of one with the other.
  The check does not use the type of the value, so it works for
  `unknown` too. It reads the pattern that the call has as an
  object literal. It does not go into a pattern from a variable
  with a wider type, or into a class instance.
- At run time, a result that is not `true` or `false` is a
  failure that says the same.
- If the function and the value are the same function, they
  match, and the function does not run.
- A key that the value does not have gives `undefined` to the
  function.
- A failure shows the path, the value, and the text of the
  function, with no coverage counters. If the function throws,
  the failure shows the message of the error.
- At the top level of `expected` in `throws` and `rejects`, a
  function is a class, as before.
- `assert.deepEqual` does not change.
- `ubq convert` changes `expect.any(X)` and `expect.anything()` in
  a pattern. In an exact comparison they keep the TODO: a change
  to `assert.match` permits more keys, and the agent must decide
  it.
- No `any(Number)` export and no `assert.typeof`. `assert.equal(
  typeof x, 'string')` reads as well as `assert.typeof(x,
  'string')`. An export for each common case is a second way to
  do one thing. It can come later, on top of the function, if
  agents find the function hard to use.

## D86. No command that runs each runtime (user, 2026-11-17)

Q17. A person runs `ubq` on each runtime, CI makes the matrix,
and `ubq merge` joins the coverage. A `--runtimes` option waits
until a user asks for it.

## D87. A spy does not change after it is made (user, 2026-11-17)

Q27. vitest has `mockClear`, `mockReset`, `mockReturnValue` on a
spy that exists, and `mockImplementationOnce`. Six of eight
agents asked for them.

- No new API. A spy that changes in a test is the design that
  ubq left out.
- The hints, `CONVERT.md`, and `GUIDE.md` have the forms: an
  implementation that reads a variable, `results.shift()` for a
  different result in each call, and `s.calls.length = 0`.
- A spy from a shared helper or at the top level of a file lives
  until the file ends. The guide says to make it in a function
  that each test calls.

## D88. `mockImport` has no partial form (user, 2026-11-17)

Q28. `mockImport` needs each export that the code under test
imports. Seven of eight agents asked for a form that keeps the
other exports.

- No change. The mock spreads the real module: `{ ...(await
  import('./dep.ts')), fn: spy(impl) }`. The line shows which
  code is real.
- The need was the text of the hint, and the hint of `vi.mock`
  has this form.

## D89. The expected error is not an Error instance (user, 2026-11-17)

Q29. `toThrow(error)` with an Error instance is common, and four
of eight agents hit the type error.

- `expected` of `throws` and `rejects` stays a RegExp, a class,
  or an object pattern. An instance would be a fourth meaning for
  one parameter.
- `ubq convert` writes the pattern: `toThrow(new Error('x'))`
  becomes `{ message: 'x' }`, and `toThrow(error)` becomes `{
  message: error.message }` if the file makes `error` with `new`.
  Any other name with a small first letter keeps the TODO. jest
  and vitest compare only the message of an instance.
- `assert.rejects` takes a `PromiseLike`. It is a wider type, and
  no new rule.
- A rejection with a value that is not an Error has no form of
  its own. A RegExp tests `String(value)`, and the assertion
  returns the value: `const value: unknown = await
  assert.rejects(p, /full/)`, then `assert.equal(value, FULL)`. This is an assumption of the agent: the user
  agreed to the other parts, and did not answer this part.

## D90. `ubq convert` makes a setup function from the certain hooks (user, 2026-11-17)

Q30. D84 kept the TODO for each hook. The agents then wrote about
500 `setup()` calls by hand. This decision changes that part of
D84.

- A scope is the file, or the function of a `describe`. For a
  scope, the command makes `const setup = () => {...}` from the
  `beforeEach`, and `const teardown = () => {...}` from the
  `afterEach`, with `cleanup(teardown)` at the start of the
  setup. It puts `setup()` at the start of each test of the scope.
  A setup in a `describe` calls the setup of the scope around it
  first. An `async` hook makes `await setup()`, and each test
  `async`.
- Only where the change is certain:
  - The scope has one hook of each kind at most, and they are
    before its tests.
  - The hook is a function with a block and no parameters. It
    assigns no variable from outside, and has no `return` and no
    `this`.
  - Each statement of the scope that is a call is a test, a
    `describe`, a hook, or a call of `vi`. A different call can
    make tests that the command does not see.
- Each other hook keeps the TODO. A hook that assigns an outer
  variable is a group of tests that share state, and the agent
  must look at that design.
- Not for tap: a hook of tap runs for each subtest too.
- In the sentry corpus, 81 hook TODOs stay. The baseline before
  D84 had 211.

## D91. A failed `assert` shows its `isDeepEqual` calls (user, 2026-11-17)

Q31. `toHaveBeenCalledWith` passes if any call matches. The
converter writes `assert(spy.calls.some(call =>
isDeepEqual(call.args, [...])))`. A failure of that line showed
only `false`.

- No `assert.calledWith`. It would be a second way to state what
  `assert` with `isDeepEqual` states.
- `isDeepEqual` records its two values and its result in the
  state of the test. Each assertion clears the record. If
  `assert(value)` fails, the report shows each record, 8 at most,
  as `isDeepEqual call 1 gave false` with `actual` and
  `expected`.
- This works for each use of `isDeepEqual` in an `assert`, such
  as `toContainEqual`, and for the opposite form with `!`.

## D92. No transform of the source (user, 2026-11-17)

Q32. Sentry has a vite plugin that removes blocks of the source.
One of eight agents needed it, and wrote a loader.

- ubq has no transform key and no plugins. It tests the code that
  is in the repository. A project that needs a transform tests
  its build.
- `ubq convert` prints a note for a vite config with plugins, and
  `CONVERT.md` tells the agent to tell the user.
- A transform would need a source map for coverage and for stack
  places, in each runtime.

## D93. A DOM is a function in the test file, with `stub` (user, 2026-11-17)

Q33. Files with `@vitest-environment jsdom` failed with `document
is not defined`. Two of eight agents made a jsdom window by hand.

- No test environment and no `ubqtest/dom`. The convert guide has
  the form: a `dom()` function that makes a `JSDOM` window, puts
  the globals that the code reads on `globalThis` with `stub`,
  and closes the window with `cleanup`. A test calls it.
- The TODO for the environment comment names that section.
- The form ran with jsdom on Node: the globals are there in the
  test, and they are gone in the next test.
- A test of real browser behavior belongs in the browser tests.
  The guide says so.

## D94. The tests are in a `tsconfig.json`, with no new key (user, 2026-11-17)

Q34. Sentry has the options of its tests in `tsconfig.test.json`,
and `tsconfig.json` includes only `src`. `ubq doctor` asked for
options in the config of the source.

- No `"tsconfig"` key, and no second file name. The type check
  reads the `tsconfig.json` of each folder from a test file up to
  the root.
- `ubq doctor` finds, for each TypeScript test file, the nearest
  `tsconfig.json` that includes it. It checks the options of
  those files, and names each one.
- If no `tsconfig.json` includes a test file, the FIX line gives
  the file to add in the test folder. It extends
  `tsconfig.test.json` if that file has the tests, and
  `tsconfig.json` with the options and `"include": ["."]` if
  not.
- The check reads `include`, `files`, and `exclude` of the file
  itself. For a config with `references`, or one that gets its
  list from a base config, it does not know, and it reports no
  problem.

## D95. `ubq convert` runs the formatter of the project (user, 2026-11-17)

Q35. `ubq convert` printed the command of the formatter in a
note. Six of eight agents ran it by hand, and one did not see the
note.

- After the command writes the files, it runs the formatter on
  the files that it changed: prettier, oxfmt, biome, or dprint,
  from `dependencies` or `devDependencies` of the `package.json`
  of the project, or of the nearest folder around it that has
  one (a workspace).
- It runs the program in `node_modules/.bin` of that folder, not
  `npx`: no download.
- No option to stop it: one way. `--dry` writes no file, and
  formats nothing.
- If the program is not there or fails, a note gives the command
  to run by hand, with the first line of the error.
- A project with no formatter gets no note.

## D96. A type check with no result fails the run, and the count of other type errors is in the summary (assistant, 2026-11-18)

Two items of `19-sonnet-feedback-0.0.16.md`. The user asked for
the work. The form of each change is an assumption of the
assistant.

- **A checker that stops.** ubq did not read the exit status of
  the type checker. A checker that the system stopped, or that
  failed with no error list, looked like a project with no type
  errors. Now, if the checker ends with a signal, or with an exit
  code and no errors, the run has one more type error with the
  code `ubq`: the checker stopped, and its result is not
  complete. The text has the end of what the checker wrote to
  stderr.
  Windows has no signals: a checker that is stopped there ends
  with exit code 1. ubq sees that only if the checker wrote no
  error before it stopped.
- **The count of the others.** In a run of a selection, the line
  `note: N type errors are in files that this run did not use
  ...` is gone. The summary line has the count: `pass: 0 failed,
  5 passed, 2 type errors in other files`. `otherTypes` of the
  `run-end` event does not change.

**Reason.** Five of eight agents saw different type errors from
runs of the same code. Tests with 40 checkers at the same time on
one data file, and with a cut, empty, or wrong data file, gave
the same errors each time: the shared data in `.ubq/types/` is
not a cause. Each agent changed files in the same tree, and
`tsconfig.test.json`, which changes the errors of each file. That
is the probable cause, and ubq cannot change it. The exit status
was the one place where ubq could lose errors with no sign. For
the count: an agent reads the last line, so the count must stay
(D49), but a line of 150 characters in each run is noise.

## D97. `ubq convert` knows tape and ava (user, 2026-11-18)

The user asked for it: the two tools are like tap, with a test
object as the parameter of each test function.

- **tape** uses the rules of tap, with the other names that tape
  has for each assertion. `t.doesNotMatch` is for a string only.
- **ava** has its own table: `t.true(a)` is `a === true` in ava,
  and `a` is truthy in tap. `test.serial` is `test`. `t.throws`
  with `{ instanceOf: X }` gets the class, and with other keys
  gets the object as a pattern.
- A hook (`test.beforeEach`), `t.context`, a macro, `t.timeout`,
  and `test.failing` get a TODO.
- `t.notThrows(() => f())` and `t.doesNotThrow` become `f()`.
  This and the not-equal names (`t.notSame`) also apply to tap.
- **The end of a test.** For a `t.end()` in a function that is
  not the test function, the test function becomes `() => new
  Promise(end => { ... })`, and each `t.end()` of the test becomes
  `end()` (the user chose this form). The call stays, with a
  TODO, if the test function is async or uses `this`, or if the
  call has an argument. A `t.plan(n)` of tap or tape stays, with a TODO, if
  the test function is not async and a function in it uses the
  test object. A function that is an argument of `forEach`,
  `map`, or `t.throws` does not count. Before this, the command
  removed each such call, also for tap, and the test ended before
  its callback.

**Assumptions of the assistant.** The rule for `t.plan` cannot
see if a callback runs later, so it writes a TODO for some tests
that need no change. In 400 tape files of packages on this
machine, it wrote 305 such TODO comments. A test that ends too
soon passes with fewer assertions, or fails after its end, so a
TODO is the safe side. The command does not change the `test`
script of `package.json` for tape or ava.

## D98. `assert.equal` does not narrow the type (user, 2026-11-19)

`assert.equal(actual, expected)` narrowed the type of `actual` to
the type of `expected`. The user removed this
(`20-seldo-feedback-0.0.18.md`, item 6).

- The signature is `equal<T>(actual: T, expected: NoInfer<T>):
  void`, as `deepEqual` has.
- `assert(value)` still narrows. To narrow a union:
  `assert(shape.kind === 'circle')`.
- To compare two different types on purpose:
  `assert.equal<unknown>(a, b)`, the same form as `deepEqual`.

**Reason.** TypeScript keeps a narrowed type of a property across
a function call. A test reads a field, runs the code under test,
and reads the field again: the second `assert.equal` was a type
error in a correct test. The harm is more than the use.

## D99. `assert.greaterThan`, `assert.lessThan`, and `assert.close` (user, 2026-11-19)

The user added three assertions (`20-seldo-feedback-0.0.18.md`,
items 1 and 5). They add to a small API, against the "one way"
goal, for this reason: `assert(a > b)` shows only `false` in a failure,
and arithmetic by hand for a near value is easy to get wrong.

- `assert.greaterThan(value, target)` and
  `assert.lessThan(value, target)` take a `number` or a `bigint`.
  A failure shows `actual: 0.93` and `expected: > 5`.
- `assert.close(value, target, precision?)` passes if the
  difference is less than `10 ** -precision / 2`, with 2 as the
  default. Equal values pass. This rule and the meaning of
  `precision` are an assumption of the assistant: they are the
  rule of `toBeCloseTo`, so `ubq convert` keeps the number.
- `ubq convert` writes them for `toBeGreaterThan`,
  `toBeLessThan`, and `toBeCloseTo`. Before, `toBeCloseTo(b, 6)`
  lost its precision, and the new check was weaker.
- `>=` and `<=` have no assertion: `assert(a >= b)`.

## D100. ubq needs Node 22.18, and doctor tests the functions (user, 2026-11-19)

The docs, `engines`, and `ubq doctor` said "Node 24 or later". A
report (`20-seldo-feedback-0.0.18.md`, item 2) showed that this
was wrong in two directions. The user asked for the real
requirement. The assistant measured it with a small project and
with the tests of this repository, on Node 20.19 to 26.5.

- **The requirement is Node 22.18.** It is the first version with
  `module.registerHooks` and with TypeScript files with no flag.
  `engines` says `>=22.18`. `ubq doctor` tests the two functions,
  not the version number.
- **Two faults of Node that ubq now works around.**
  - Node 24.0 to 24.3 (and 22 before 22.18, and 23) refuse the
    result of a load hook for a module of the runtime, if the
    process also has a resolve hook. Each test file failed with
    "Expected a string ... for the "source" from the "load" hook
    but got null". Each load hook of ubq now gives the result for
    such a module itself.
  - Node 22.18, 22.19, and 24.4 to 24.6 cannot bind a value to a
    numbered parameter (`?1`) in `node:sqlite`. ubq failed after
    the tests, with "column index out of range". The queries now
    use `?` only.
- **Limits that stay**, in the guide:
  - Node 23, and Node 24.0 to 24.2, print an `ExperimentalWarning`
    for type stripping.
  - `require('./file')` with no extension in a CommonJS test file
    works on Node 24.18 or later of Node 24, and on Node 26.5.
- **What CI tests.** CI runs Node 24 (the newest 24) and the
  newest Node. The tests of this repository do not all pass on
  Node 22: on 22.22, 6 of 337 fail. Causes: `using` syntax in a
  test file, the `require` limit above, a difference in what V8
  reports for coverage, and the text of two error messages. On
  Node 24.3 to 24.16, the failures are the `require` limit, and
  an `rmSync` fault of Node on a link to a folder, which only the
  tests use. A CI job for Node 22 needs those tests changed
  first. It is not done.

## D101. Changes from the 0.0.18 conversion report (assistant, 2026-11-19)

The user asked the assistant to see what can be done about the
other items of `20-seldo-feedback-0.0.18.md`. Each choice here is
an assumption of the assistant.

- **The `since` line (item 3).** If no line that the test ran
  changed, the line names the changed lines that ran while the
  test file loaded: `no line that it runs changed. These lines
  that ran while its file loaded changed: src/tuning.ts:663`. A
  constant of a module is such a line. The `since` value of the
  event has them in `loaded`. Only if none changed, the line
  says that the cause is the data, the environment, or a flaky
  test.
- **The time limit of a test that does not await (item 4).** A
  timer cannot stop such a test, and the watchdog stops it only
  2000 ms after the limit. A test of 6.7 s passed with a limit
  of 5 s. Now a test that ends after its limit fails, with its
  time in the message. This can fail a slow test that passed
  before: give it `{ timeout: ms }`, or set `"timeout"`.
- **`testTimeout` of vitest (item 4).** `ubq convert` prints a
  note with the `"timeout"` key to add. It does not write the key.
- **Doctor and syntax that Node cannot run (item 7).** The FIX
  line says which of the files the tests import. It reads the
  relative imports as text, from each test file. It does not read
  path aliases of a tsconfig.
- **Smaller items (item 8).**
  - The new import of `ubq convert` has the semicolon and the
    quotes of the import that it replaces.
  - A store command with a word that starts with `--` and is not
    its option fails with `unknown option of ubq <command>`.
  - `ubq slow` with no number shows the last run of all tests.
  - The convert guide names the package manager of the project,
    and says what to do if a commit is not permitted.
- **Config files are build tools (item 10).** With no `build`
  key, `*.config.ts` and `*.config.js` files are build tools, as
  `dist/` and `scripts/` are.

**Not done.**

- A conversion mode of `ubq review` (item 9). The cause in the
  report, the precision of `toBeCloseTo`, is corrected (D99).
- `ubq check` and a changed file that no test can load, such as
  the entry of a browser worker (item 10). To exempt a change of
  only types, the command must compare the JavaScript of two
  versions of the file. A decision for the user.
- The values of `assert(a >= b)` in a failure (item 5).
  `greaterThan` and `lessThan` show them (D99).

## D102. `assert.greaterThanOrEqual` and `assert.lessThanOrEqual` (user, 2026-11-19)

Q37. With `greaterThan` and `lessThan` only (D99), `>=` and `<=`
were a gap: `assert(a >= b)` shows only `false` in a failure. The
user added the two assertions. `ubq convert` writes them for
`toBeGreaterThanOrEqual` and `toBeLessThanOrEqual`. A failure
shows `actual: 0.93` and `expected: >= 1`.

## D103. A `not measured` comment before the first code of a file (user, 2026-11-19)

Q36. `ubq check` fails for a changed code file that no test
loads. A project can have a file that no test can load, such as
the entry of a browser worker.

- A `// ubq: not measured: <reason>` comment before the first
  code of the file says so. Only comments, a `#!` line, and empty
  lines can be before it. `ubq check` and `ubq uncovered --diff`
  then do not list the file as a changed file that no test loads.
- It is the comment of D56, not a new one: one way. After the
  first code, the comment is for a range, as before.
- `ubq review` lists a new comment, as it does for a range.
- The report of `ubq check` names the comment.

## D104. CI runs Node 22.18.0 (user, 2026-11-19)

Q38. ubq runs on Node 22.18 or later (D100), and CI did not test
it. The user added a job: Node 22.18.0 on Linux.

Changes to the tests of this repository, so that they pass there:

- `test/clock.test.ts` calls `[Symbol.dispose]()`. Node 22 does
  not have the `using` syntax.
- The check of `require('./file')` with no extension runs only on
  a Node that has it (D100).
- The comparison of counters with V8 coverage is skipped on V8
  12, which gives other ranges for a class. ubq uses counters by
  default.
- Two expected texts depend on the version: a symbol key in a
  printed object, and the syntax error of a file with its types
  removed.

**Assumption of the assistant.** One job, on Linux. The faults of
Node that D100 works around are not specific to a system. No job
for the versions between 22.18 and the newest 24.

## D105. `ubq convert` knows Playwright Test (user, 2026-11-19)

The user asked for a conversion of Playwright tests. ubq already
has the page of Playwright: `browser()` of `'ubqtest/browser'`
(D45). Each choice of form here is an assumption of the assistant.

- **The page.** `test(name, async ({ page }) => {})` gets `const
  page = await browser()` as its first statement, and `context`
  is `page.context()`. A test with a different fixture has a TODO.
- **Checks that wait.** `await expect(locator).toHaveText(x)`
  becomes `await assert.eventually(() => locator.textContent(),
  x)`, and the same for 12 other checks. A check with `not` on a
  value, with a time limit of its own, or with no such form (a
  class, a screenshot) has a TODO.
- **`toHaveText` is more strict.** Playwright changes the spaces
  of the text before it compares, and the new check does not. A
  check that depends on that fails, with the two values. This is
  the safe side: the command does not make a check weaker.
- **Hooks** of `test` have a TODO, with the form of a function
  that opens the page. The command does not make that function.
- **The config.** The command prints a note with the `"browser"`
  key from `baseURL` and `webServer` of `playwright.config`, and a
  note if the config names Firefox or WebKit. It writes no key.
- **The Playwright library with a different test tool.** The file
  converts as a file of that tool. `chromium.launch()` has a TODO.
  A file with no test tool is not a test file for the command.

Checked with a real browser: a converted file of 2 tests ran, and
the one that depends on the spaces of `toHaveText` failed with
the two values.

## D106. The runner makes the counters cache of a project that has none, and the cache has the source with no types (user, 2026-11-19)

The user asked for less time in each test process. The benchmark
of `bench/` showed where the time was: not in the load of the
library (2 ms), but in work that each test process did again.

- **A project with no `.ubq/counters/` folder**, such as a job in
  CI: before the runner starts a test process, it makes the cache
  entries of the test files of the run, and of the project files
  that they import (`prepareAll`). It finds the imports as text:
  relative paths, with the ends that the load hook tries. Before,
  each test process loaded the parser and made the entries of the
  same files. A run of one file in the process of the runner does
  not do this, and a project with the folder does not: a file
  that changed costs one test process the parser, as before.
- **The entry of a TypeScript file has the source with no
  types**, from `stripTypeScriptTypes` of Node, with each position
  as it was. A test process then loads JavaScript, and Node does
  not start its code that removes types. Before, only the
  background server made such entries. ubq hides the warning that
  Node prints for that function.

**Measured** (`bench/README.md`, 20 test files, 2 CPUs): a run
with no state went from 1.79 s and 3.31 s of CPU to 1.00 s and
1.66 s. A run with a cache went from 0.86 s and 1.45 s of CPU to
0.78 s and 1.27 s.

**Not in the code.** A change that loaded the modules of Node
with `process.getBuiltinModule`, to save the time of the ESM form
of `node:fs`, gave no gain in 60 runs of each form.

## D107. One more test process at the same time than the machine has CPUs (user, 2026-11-19)

Q39. The runner started as many test processes at the same time
as the machine has CPUs. A test that waits for a timer, a child
process, or a request uses no CPU while it waits. The user chose
the count of CPUs + 1.

Measured with the 20 files of the benchmark, with the same CPU
time in each row:

| Processes at the same time | 2 CPUs: wall ms | 4 CPUs: wall ms |
| --- | ---: | ---: |
| the count of CPUs | 792 | 484 |
| CPUs + 1 | 716 | 517 |
| 2 x CPUs | 699 | 478 |

The numbers for 4 CPUs differ less than two runs of one row do.
Two times the count gives 2% more with 2 CPUs, and each test
then gets less CPU, so a test near its time limit can go over
it. The mutation check keeps the count of CPUs: its test
processes do not wait.

## D108. Changes from the nest and jest report (assistant, 2026-11-19)

`private/21-nest-jest-feedback-0.0.18.md` (not public): a monorepo of 76 projects
with 1305 jest test files (NestJS, React, pnpm, Nx). The user
asked the assistant to close what it could, and to record each
decision. Each choice here is an assumption of the assistant.

- **Faults.** A stack frame with `(` in its path. A rerun command
  with `$` or `(` in its path, with no quotes. A file that the
  configuration leaves out, as a failure of `ubq check` and of
  `ubq --failed`. "A test file must import 'ubqtest'" for a file
  that has the import, and whose process ended while it loaded.
- **pnpm.** The workspaces of a monorepo also come from
  `pnpm-workspace.yaml`. `ubq doctor` at the root says that it is
  a monorepo, and how many projects it has.
- **A tsconfig with only references** (Nx). `tsc -p` of it reads
  no file. `ubq doctor` has a FIX line, with a config for the
  test folder that extends `tsconfig.spec.json` and turns
  `composite` off. ubq does not run `tsc -b`: Q42.
- **A TODO text that a file has more than one time** is in full
  only at its first place. The report of the command has the full
  text of each.
- **`ubq convert`, new certain changes:**
  - jest-dom checks with an exact form in the DOM:
    `toBeInTheDocument`, `toHaveAttribute`, `toHaveTextContent`,
    `toHaveClass` with one name, `toBeDisabled`, `toBeEnabled`,
    `toBeChecked`, `toHaveFocus`. `toBeDisabled` is
    `el.matches(':disabled')`, which also knows a disabled
    `fieldset` around the element.
  - `fail(text)` of jest is `assert.fail(text)`.
  - `%p` in the name of an `each` table.
  - A table of `each` with rows of plain values gets `as const`
    in a TypeScript file, so each name of the loop has the type
    of its place.
  - A hook that only calls `useRealTimers` goes away.
  - `rejects.toThrow(NOT_FOUND)`, with `const NOT_FOUND = 'text'`
    in the file, gets a RegExp of the text.
  - The comment `@jest-environment node` goes away.
- **`ubq convert`, new TODO comments:** a file that imports
  Testing Library or jsdom; a type of jest (`jest.Mocked<T>`); a
  `process.env.X = value` line before an import;
  `toContainEqual` with a matcher of `expect`; a name with
  ` > ` in it.
- **`assert.throws` and `assert.rejects` take each class**, not
  only an Error class: a route can throw a `Response`. D89 has
  the value that is not an Error.
- **Testing Library.** The convert guide has a helper file that
  makes one DOM for a test file, loads the library after it, and
  removes each tree with `cleanup()`. It was run with jsdom,
  react, and `@testing-library/react`, on Node and on Bun.

**Not done**, and why:

- Q40 to Q43 are decisions for the user.
- Coverage on Bun for source that a test imports with no
  `mockImport`, `mockImport` on Bun and a dependency that cannot
  load, and output with no test in the store on Bun: the report
  has no small case, and Bun 1.4.4 is not on this machine.
- Some `.spec.ts` files that do not parse, with a position that
  is not the position in the source: the report has no sample.

Done after the first commit of D108: `<T extends object>() =>`
in a `.tsx` file parses. `ubq doctor` names decorators. On Bun,
the console is output of its test. `ubq check` does not list a
test file. Q42 has the results of a test with the configs of Nx.

## D109. `spy.results`, and `toHaveBeenCalledWith` is a check of any call (user, 2026-11-19)

The answers to Q40 and Q43.

- **`spy.results(a, b, c)`** is a spy that gives `a` to call 1,
  `b` to call 2, and `c` to call 3. It is the one addition to the
  spy API. D87 stays: a spy does not change after it is made.
  - A result that is an Error instance is thrown.
  - A call after the last result throws, with the count of the
    results. A jest mock gives `undefined` there. A call that the
    test did not expect is a failure. (Choice of the assistant.)
  - For an async function, the results are promises. The spy
    marks each promise of the list as handled, so
    `Promise.reject(error)` in the list is not an unhandled
    rejection before the code under test gets it.
  - `ubq convert` does not write `spy.results`: a chain of
    `mockReturnValueOnce` gives `undefined` after its last value,
    so the change is not correct for each test. The TODO text and
    the convert guide name the function. (Choice of the
    assistant.)
- **`toHaveBeenCalledWith`** becomes
  `assert(s.calls.some(call => isDeepEqual(call.args, [...])))`
  in each case, as jest passes if any call has the arguments.
  Before, one such check of a spy in a function became a check of
  the last call, and a correct test could fail.
  `toHaveBeenLastCalledWith` is the check of the last call.

## D110. ubq makes `tsconfig.ubq.json` for a project with references (user, 2026-11-19)

The answer to Q42. An Nx monorepo is a frequent form, so this
does not wait for a second report.

- A `tsconfig.json` with `"files": []`, no `include`, and
  `references` gives `tsc -p` no file. For a folder with such a
  file, the type check writes `tsconfig.ubq.json` in that folder,
  one time, and reads it.
- The file extends the first referenced config of the same
  folder whose lists have a test file of the run. It sets
  `composite: false`, `noEmit: true`, and `rootDir` to the folder
  of the highest config of the `extends` chain, which is the root
  of the monorepo for a project of Nx.
- `extends` does not copy `references`. So the checker reads the
  source of the other projects by `paths`, and they need no
  build: no TS6305, and with the `rootDir`, no TS6059.
- The file is at the place of `tsconfig.json`, not in `.ubq/`:
  the project commits it, and can change it. ubq does not write
  it a second time. A comment at its start says what made it,
  and why.
- The run prints one note on stderr when it writes the file.
- The rule for each folder: the check reads `tsconfig.ubq.json`
  if the folder has it, and `tsconfig.json` if not. (Choice of
  the assistant: one rule, also for a file that the user makes.)
- If no referenced config of the folder has the test files, ubq
  writes nothing, and `ubq doctor` has the FIX line as before.
- `tsc -b` is not an option: it does not take `--noEmit` with
  references (TS6310), and without it writes build output.
- Not done: a `.ubq/CONVERT.md` with each decision of a
  conversion. The comment in the file and the note are the
  record for this one (D112).

## D111. The `transform` key: a compiler of the project for source that Node cannot run (user, 2026-11-19)

The answer to Q41. It replaces D92 for one case: TypeScript
syntax that Node cannot erase. ubq still has no plugins, and no
transform that changes what the code does.

The user: "As long as the cost is only paid by projects (such as
a Nest app) that use such syntax, that is acceptable. Any test
framework would pay that cost." "It seems like we need a way to
add such a hook, and accept the complexity of managing
sourcemaps."

- **The key.** `"transform": "typescript"` or `"transform":
  "swc"` in the `ubq` key. With no key, no process loads the code
  of the transform.
- **The choice is of the person who owns the project.** `ubq
  doctor` names the files with such syntax, and has the three
  choices in its FIX line: the TypeScript of the project, swc, or
  Bun. `ubq convert --transform=<name>` sets the key. For swc it
  runs the package manager of the project to add `@swc/core`, if
  the project does not have it.
- **TypeScript 7 has no function that compiles one file** (the
  package has only `version` and unstable entry points).
  `"typescript"` needs version 5 or 6 (`transpileModule`). The
  error says so, and names swc.
- **Where.** The cache entry of a file (`.ubq/counters/`) has the
  JavaScript of the compiler in place of the source with its
  types removed. The compiler gets the source with counters, so
  coverage has the places of the source with no map. The key of
  the entry also has the compiler, its version, and the options.
  A file is compiled one time for each change.
- **Each TypeScript file of the project is compiled**, also a
  file with no such syntax. The compiler removes an import that
  is only a type, and Node does not. Two rules in one project
  would not load.
- **Options** come from the `tsconfig.ubq.json` or `tsconfig.json`
  of the folder of the file, or the nearest folder above it: the
  rule of the type check (D110). ubq reads them with its own
  code, and does not load the compiler for that. The target of
  the JavaScript is ES2022 in each case.
- **CommonJS or ES module** is what `tsc` makes for the project:
  CommonJS if `module` is `commonjs`, or `node16`/`nodenext` in a
  package with no `"type": "module"`. This is necessary, and not
  only for compatibility: with `emitDecoratorMetadata`, the type
  of a constructor parameter is a value in the JavaScript. A
  compiler of one file cannot know that the name is an
  interface. In an ES module the import of that name then fails
  when the file loads, which is the fault that the report had on
  Bun (313 files). In CommonJS it is `undefined`, and the
  metadata has `Object`.
- **Stack traces.** The JavaScript has an inline source map, and
  the process turns on the source maps of Node. For the stack of
  a stuck process, which the inspector gives with the places of
  the JavaScript, the runner reads the map from the cache.
- **`mockImport` for CommonJS.** Node has one CommonJS module for
  each file. The load hook gives each CommonJS module of an
  instance a `require` of its own (`src/mock.ts`). This also
  makes `mockImport` work for a project of plain CommonJS files.
- **`ubq convert`** with the key writes no TODO for an `enum` or
  a parameter property, and keeps `require` and `__dirname` in a
  file whose JavaScript is CommonJS.
- **Node only.** Bun and Deno compile TypeScript themselves.
- **`require` in the CommonJS of the compiler.** Before Node
  24.18 and 26.5, a `require('./file')` does not find
  `./file.ts`. The JavaScript gets a `require` from the preload
  that looks for the file itself. On Node 22, a `require` of the
  library from the first CommonJS file fails ("request for
  './capture.ts' is not in cache"), so a test process loads the
  library before the test file.

Limits, with the reason:

- No `.tsx` on Node: Node has no loader for that file name. Not
  asked. (D145 replaces this limit.)
- `tsconfig` options that are not in the list above do not
  change the JavaScript (`paths`, `baseUrl`, `jsx`; D145 adds the
  options for JSX). A project
  that imports by `paths` at run time needs its own resolver, as
  before.
- A circular import of two classes with metadata in an ES
  module can read a class before it has a value. It is a limit
  of ES modules, and `tsc` output has it too.

Measured on this machine (Node 26.5, macOS), on the 73
source files of ubq (695 KB), in one process:

| Compiler | Load, and the first file | Each file |
| --- | --- | --- |
| typescript 5.9.3 | 114 ms | 4.4 ms |
| @swc/core 1.16.22 | 20 ms | 0.4 ms |

The assistant said "about 1 ms for each file" in Q41. That was
too low for TypeScript. The key of the cache for a file costs
less than 0.001 ms after the first file of a folder.

## D112. No file with the record of a conversion (user, 2026-11-19)

Q44. `ubq convert` does not write its report to a file such as
`.ubq/CONVERT.md`. The TODO comments are at the code that they
are about, and a config that ubq writes (`tsconfig.ubq.json`) has
a comment that says what made it, and why. A second place for
the same facts gets old.

## D113. Changes from the vitest monorepo report (assistant, 2026-11-19)

`private/22-vitest-monorepo-feedback-0.0.19.md` (not public): a
conversion of a monorepo from vitest, on ubq 0.0.19. The user gave the report with no list
of changes to make. Each choice here is an assumption of the
assistant.

Done before this report, in 0.0.20 and after it:

- Source with a parameter property needs no change of the
  source: the `transform` key (D111).
- `ubq convert --dry` prints the place of each TODO, and the list
  of files with no test tool has 10 names at most.
- Each `expect` and `vi` that the command cannot change has a
  TODO. `grep -rn 'TODO(ubq)'` finds them.
- Testing Library has a helper file in the convert guide (D108).

Done now:

- **With no `include` key, ubq does not look for test files in
  the `dist` folder of the root.** `tsc -b` of a project with
  references wrote the test files to `dist`, and each test ran
  two times. A file of `dist` runs as an argument, and with an
  `include` key that has it. Only `dist`, and only at the root:
  the default of the `build` key also has `scripts`, and a test
  file there is a test.
- **TS6305 has a hint**: the referenced projects are not built.
  A config that extends the tsconfig (D110) does not help here:
  the import of the other package goes through `node_modules` to
  its build output, and not through `paths` to its source.
- **`ubq convert`**: `expect.fail(text)` becomes
  `assert.fail(text)`. `expect.stringMatching(/re/)` in a pattern
  or as the expected error becomes the RegExp. A note for
  `test.env`, and one for an alias of imports, of a vitest
  config.

Not done, with the reason:

- Q45 to Q48 are decisions for the user.
- Hooks, and a DOM environment: D84 and D93 decided them.
- Two files that the command refused ("made text that is not
  code"), and `not.toThrow()` that left a test with no
  assertion: the report has no sample. The current command
  writes a TODO for `not.toThrow()`.
- `ubq convert <folder>` also changes a helper file that uses
  the old tool. That is correct: the helper cannot load with the
  old tool gone.

## D114. The `skipTypecheck` key, the `env` key, and a hint for an alias (user, 2026-11-19)

The answers to Q45, Q46, and Q47.

- **`"skipTypecheck": true`**: no run checks the types. It
  changes D38 for a project that asks for it. The assistant
  proposed an option of the command for one run, so that the
  check was hard to leave off. The user: "'cli flag vs config' is
  not the place to be opinionated. People will just put the cli
  flag in their package.json test script anyway, and then they
  have to remember which thing goes where. Flags that set policy
  are configuration; they belong in the config."
- **A rule from that answer**: a setting that is a rule of the
  project is a key of the configuration. An option of the command
  is for what one run selects.
- **`"env": { "MODE": "dev" }`**: each test process gets the
  values before the test file loads, in the same place as the
  `define` values. Each value is text. A value of the key is
  before a value of the shell (choice of the assistant: vitest
  does the same, and a test must have the same result on each
  machine). `ubq convert` writes the key from `test.env` of a
  vitest config.
- **No `alias` key** (D92 stays). The user: "can we detect this
  and guide the user to a solution?" A test file that does not
  load because of a name that is no package gets a hint, if the
  `paths` of the tsconfig have the name, or if a vite or vitest
  config at the root has an alias. The hint names the config, and
  the forms that the runtime finds: the `imports` key of
  `package.json`, a package of the workspace, a relative path.
  `ubq convert` has a note for an alias of the old config.

## D115. `exports.default.fetch()` of `cloudflare:workers` calls the Worker under test (user, 2026-11-19)

The answer to Q48: add what `SELF` of the vitest plugin does.

- **No new function in ubq.** The documentation of Cloudflare
  now names `SELF` "the previous binding". The form of today is
  `exports` of `cloudflare:workers`: `await
  exports.default.fetch('http://example.com/path')`. It is a
  function of the runtime (workerd 1.20261110 has it), and the
  documentation says that the Worker "runs in the same
  isolate/context as tests".
- **What was wrong.** The default export of the main module of a
  test run was the module of ubq that runs a test file. So
  `exports.default.fetch()` sent the request to ubq, which read
  it as the job of a test file.
- **The change.** The default export of the main module is the
  default export of the `main` of the wrangler config. The
  module of ubq is a named export, `UbqTestRunner`, and the host
  sends the job to it through a direct socket of miniflare
  (`unsafeDirectSockets`, `unsafeGetDirectURL`).
- A second Worker that gave the job to the named export through
  a service binding did not work: a dynamic `import()` in a
  handler that a service binding called failed with "internal
  error".
- **Measured in the fixture** (`test/fixtures/workers`), with the
  host on Node, Bun, and Deno: the handler runs, the state of a
  module is the same as in the test, and the handler does not
  get the binding of ubq in `env`.
- The test does not wait for `ctx.waitUntil` work of such a
  request. `executionContext()` with a direct call of the
  handler does.
- `ubq convert` changes `SELF.fetch(...)` to
  `exports.default.fetch(...)`, and the import. Not if the file
  uses `SELF` as a value, or has the name `exports`: then the
  TODO stays.
- Limit: a project with an old workerd that has no `exports` in
  `cloudflare:workers` has no such function. Not measured: which
  version has it first.

## D116. Changes from the whosonfirst.ai report (assistant, 2026-11-19)

`21-whosonfirst.ai-feedback-0.0.19.md`: 36 `node:test` files of a
static site, converted on ubq 0.0.20 by an agent in two passes.
The user gave the report with no list of changes to make. Each
choice here is an assumption of the assistant.

- **`ubq convert` keeps the message of an assertion**, as its
  last argument. Each assertion of ubq took a message from the
  first version, the API reference said so, and a failure shows
  it. The convert guide said "ubq assertions have no message",
  and the command made a text message a comment and wrote a TODO
  for each other one: 150 of the 254 TODO comments of the report.
  No decision said that messages go away, so the guide and the
  command were wrong, and not the API. The guide still says that
  one test for each case is often better than a message in a
  loop. A message that was not a statement of its own was lost
  before, with no comment: it stays now too.
- **`prepareContext(context)` of `ubqtest/browser`**, for a
  browser that the test starts itself. A function that a test
  gives to `page.evaluate` has the coverage counters in its text.
  `browser()` gave the page an object for them, and a page of the
  project's own Playwright had none: 197 of 281 browser tests of
  the report failed with `__ubqc is not defined`. A failure with
  that text now has a hint that names the function.
- **A file that calls `process.exit`** shows what it wrote
  outside a test, in its ERROR block. Its own message said why
  it ended. Not for an error that the file threw: the output is
  then the same error, as the runtime prints it.
- **`ubq failures` prints the type errors of other files** of a
  run of a selection, and its last line has their count. The run
  stored only the count before. The run itself still prints only
  the count (D96).
- **An option that ubq does not have is an error**:
  `describe('g', { concurrency: 4 }, fn)` ran with no word in a
  file that is not TypeScript.
- **`ubq review`** has a note for files that had no ubq tests at
  the base and have them now. It said "nothing to do" for 36
  converted files.
- **`ubq uncovered`** does not start with "uncovered: none" if
  the coverage of the store is not complete.

Not done, with the reason:

- A hook of `node:test` at the top level becomes code at the top
  of the file (D84). The report asks for the lazy form, or a
  TODO. The change of D84 is correct for each test, and starts a
  server when the file loads, which a run of one test also
  needs. No change.
- "1 type errors": no change here. D117 changed it.
- Q49 and Q50 are decisions for the user.
- Tests of one file run one at a time (D9, D34).

## D117. `skip()` in a test, `assert` outside a test, and counts with the correct noun (user, 2026-11-19)

The answers to Q49 and Q50, and a request with them.

- **`skip(reason)`** is a member of the argument of a test
  function: `test('x', ({ skip }) => ...)`. It ends the test as
  skipped, with the reason. The `skip` option stays for a
  condition that is known when the file loads. A test that has a
  failure when it calls `skip()` is a failure. A test that is
  skipped in this way does not need an assertion. The reason is
  necessary, as text.
- **`assert` works outside a test.** The user: "what's the harm
  in having assert() allowed outside a test? Could it just be a
  normal assertion function that throws if the condition isn't
  met?" It is that now. The rule was there because a failure
  needed a test to belong to. A failure at the top level of a
  file, or in a `cleanup()` of the file, is an ERROR block of the
  file, with the values and the diff of the assertion. A failure
  of an assertion in a cleanup function of a test keeps its
  values too. `assert.snapshot` needs a test: a snapshot has the
  name of its test.
- **`ubq convert`** still writes a TODO for an assertion that is
  in no test: it runs when the file loads, and a file with only
  such assertions has no tests.
- **Counts.** The user: "This is now the 3rd or 4th time an agent
  has raised the `1 errors found` problem." Each text with a
  count now has the noun, and the verb, for the count: `1 error`,
  `2 errors`, `1 file has`, `2 files have`. One template tag does
  it, `counted` in `src/counted.ts`: a pair of words with `|`
  between them is the word for one, then the word for each other
  count, and the count is the last number before the pair. 72
  texts in 16 files use it. A program that reads the last line of
  a run must read `1 error` and `2 errors`.
- Not done: `ubq convert` for `t.skip()` of `node:test` in a test
  body. It has a TODO as before.

## D118. CI runs Node 26 on each system, and pinned versions on Linux (user, 2026-11-19)

The user asked if CI on Node 26 or 27 has value, and said that
Node 24 as the main version was "a weird choice". The assistant
proposed the list below, and the user agreed.

- **Node 26** on Linux, macOS, and Windows, with the suite on
  Node, Bun, and Deno. Before, it was Node 24, and no job ran
  Node 26.
- **On Linux, three more Node jobs:** `latest` (27 now) for a
  change of Node before it gets to an LTS line, **24.15.0**, and
  **22.18.0** (the oldest that ubq runs on, D104).
- **Why 24.15.0 and not "24".** The newest Node 24 has what Node
  26 has. A Node 24 from before 24.18 does not find `./file.ts`
  for `require('./file')`, and the CommonJS of the `transform`
  key has its own `require` for that (D111). Only a run of the
  assistant on its machine had tested that path.
- **Why the version matters.** In the work on D111, Node 22.18,
  Node 24.15, and Node 26 each loaded the same CommonJS file in a
  different way.
- **Windows has three jobs, not four.** The user: the jobs on
  Windows take the most time, and each shell must run somewhere.
  The Node job has PowerShell, and the Bun and Deno jobs have
  bash. The Node job with bash is gone.
- The `latest` job on macOS is gone: a change of Node shows on
  Linux.
- 12 test jobs, where there were 13.

Assumption of the assistant: Node 26 is the LTS line now. It did
not look that up.

## D119. Changes from the glob report (assistant, 2026-11-19)

`22-glob-fable-feedback-0.0.19.md`: the 42 tap test files of
`glob`, converted on ubq 0.0.19 by an agent with the prompt of
the site. The user gave the report and said that most of it was
done, with "a few novel tap-specific things". Each choice here is
an assumption of the assistant.

Done before this report: the message of an assertion stays
(D116), a file that the configuration leaves out is not a failure
of `ubq check`, `--failed`, `--changed`, or `ubq uncovered` (D108),
a parent test with subtests and other code becomes `describe`
with a TODO, and a TODO text that repeats has a short form.

`ubq convert`, for tap:

- `t.plan(0, 'reason')` stays, with a TODO: it skips the file,
  and the `process.exit(0)` after it is an error in ubq. Before,
  the line went away, and so did the reason.
- An assertion with the option `skip` or `todo` has a TODO. The
  option went away with no word, and an expected failure became
  a failure.
- An option of a test that ubq does not have (`bail`), and a
  setting of the test object (`t.jobs = 64`), have a TODO.
- `import type { Test } from 'tap'` stays, with a TODO, if the
  file uses the name.
- `t.rejects(p, error)` with an Error instance becomes a pattern
  for its message, as `toThrow(error)` of jest does.
- The text for `t.fixture` names `symlinkSync`.
- One TODO for the first assertion that is in no test, not one
  for each.
- A parent test that becomes `describe`, and that has a statement
  that does work with no use of the test object
  (`process.chdir('/')`), has a TODO: the code runs when the
  file loads now. A loop of subtests is not such code.
- `for await (...) t.test(...)` in a parent test made text that
  was not code, and the command refused the file. The function
  of the `describe` now stays async there, with the TODO.

Other changes:

- **A mock that no import got is a failure**, when the test ends:
  "the mock of node:fs replaced no import". In the report, a mock
  of `fs` for a subject whose package does the file system work
  did nothing, and the test read the real disk for 5 seconds. If
  the test has a different failure, such as that time limit, the
  failure gets the text as a hint. The check is at the end of the
  test, and not after the import: an import can be in a function.
  The guide has the form for a dependency of a package.
- **A type error in a folder with its own `package.json`** is not
  an error of this project (D23). A tsconfig with no `include`
  reads each file below it.
- **The lines of the inspector of Node** ("Debugger attached.")
  are not output of a test. Before, only the first two lines were
  left out.
- **`ubq doctor`** has a FIX line for files that import a
  different test tool and that ubq does not run. A tap file has
  no `.test.` in its name, so the doctor did not see it.
- **`ubq skill`** wrote to `.agents/skills` and `.claude/skills`
  for Claude Code, which sets `AI_AGENT` too. That variable names
  a folder only if no other variable does.
- The convert guide: compare the count of assertions with the
  store, what a module for all files needs, and a report of a
  change from the build to the source. The skill: read the rules
  of the project for agents before an install.

Not done, with the reason:

- Q51 and Q52 are decisions for the user.
- The 12 runs of `node test/<file>.ts` that the reporter did not
  start: no cause found, and the reporter had no small case.
- A `testdir` in a `describe` body has the folder name `_file`:
  correct, and no change.
- The formatter of a project changes `SKILL.md`, and `ubq skill`
  changes it back: no change. The file is of ubq.

## D120. The stop hook does nothing in a project that does not have ubqtest (user, 2026-11-19)

The user removed ubq from a project, and the stop hook of `ubq
skill` (D67) failed each time the agent stopped. Its command was
`npx --no ubq check --hook`. With no local command, `npx` reads
`ubq` as the name of a package, which is not the name of this
one, and the registry answers 404. The user: the command "should
perhaps check to ensure that ubqtest is installed at all before
doing anything".

- The command of the hook is a line of Node. It looks for the
  package `ubqtest` from the project. With no package, it ends
  with code 0 and no text. With the package, it runs `check
  --hook` of that package, with the input and the exit code of
  the hook.
- Not `npx --package ubqtest ubq`: with no package, that is an
  error too.
- The text has no `$`, and only `"` and `'` as quotes: a shell
  reads `$1` in double quotes as its own value.
- `ubq skill` puts the new command in the place of the old one.
  A hook of the user with a different command that runs the
  check stays as it is.
- The line that `ubq skill` prints says that the hook is of
  Claude Code, that it does nothing with no package, and how to
  remove it. An agent said that the old line did not make the
  hook clear.

## D121. No place for a warning of a passing test, and a snapshot has one entry on each line (user, 2026-11-19)

The answers to Q51 and Q52, which came from
`22-glob-fable-feedback-0.0.19.md`.

- **Q51: no change.** ubq has no `note()` function, and the last
  line has no count of tests that wrote to stderr. A check that
  can fail is an assertion. A test that cannot give a result
  calls `skip('reason')` (D117), and the run shows the reason.
- **Q52: each entry of an array, an object, a Map, or a Set is on
  its own line in the text of a snapshot.** The text was the
  default layout of `util.inspect`, which puts short entries on
  one line, and the entries of a long array in columns. A change
  of one entry then changed a line with other entries. The text
  now uses `compact: false`. A change of one entry is a change of
  one line.
- The change is not only for arrays, as Q52 said. `util.inspect`
  has no option that stops only the columns. One rule for each
  container is also less to learn, and it does not use the
  width rules of `util.inspect`.
- A stored snapshot of a value that is not a string fails until
  `ubq --update` writes it again. The failure shows the two
  texts.
- The user: `util.inspect` "has changed in the past, though it's
  fairly stable now". If its text changes again between versions
  or runtimes, ubq can keep its own copy of the formatter. That
  is not done now.

## D122. The release workflow makes a GitHub release (user, 2026-11-19)

The user asked that `release.yml` make a GitHub release when it
stages the npm version, with a summary of the commits after the
last `v*` tag.

- `release.yml` has a second job, `release`. It runs after the
  job `stage`, and only if that job passed.
- The notes are one line for each commit after the `v*` tag
  before this one, oldest first: the subject line and the short
  hash. The commit that only sets the version is not in the list.
  The repository has no pull requests, so the notes that GitHub
  makes from pull requests would be empty.
- The release is made when the version is staged, not when a
  maintainer approves it on npm: the workflow gets no event for
  the approval. Between the two, the release names a version that
  npm does not have yet. The user accepts this: the git tag "is
  still a legitimate artifact in its own right", and the summary
  of the changes is useful with it.
- The two jobs have different permissions. `stage` has the npm
  OIDC token and cannot write to the repository. `release` can
  write to the repository and has no npm token.

## D123. Changes from the sentry core report on 0.0.22 (user and assistant, 2026-11-19)

`23-sentry-core-feedback-0.0.22.md`: the 171 vitest files of
sentry-javascript `packages/core`, converted on ubq 0.0.22 by one
agent with eight sub-agents. The user asked for three changes,
and asked the assistant to close each gap that is obvious and to
write a question for each point that needs a decision. Each other
choice here is an assumption of the assistant.

From the user:

- **`args` of a call of a spy is `unknown[]`.** Before, it was
  `Parameters<F>`. A spy with an implementation of no parameters
  (`spy(() => x)`) had `args: []`, and each converted
  `toHaveBeenCalledWith` was a type error. This was the most
  frequent type error of the report, and of the report on 0.0.16.
  The code under test can pass more arguments than the type has,
  so the exact type was not the truth. A test that reads a
  property of an argument tests its type first.
- **`isMatch(actual, pattern)`** is an export. It gives true or
  false by the rules of `assert.match`, as `isDeepEqual` does for
  `assert.deepEqual` (D50). Six of eight agents asked for it: "a
  call of the spy has arguments of this shape" had no form. A
  failed `assert(value)` shows its `isMatch` calls as it shows
  the `isDeepEqual` calls (D91).
- **`expect.any`** has a form from D85: a function in a pattern.
  It is in the API document, the guide, and the convert guide.
  The request of the report is a different one: an exact
  comparison with one value that changes. D85 left it out. It is
  Q53. The convert guide now has the form with two assertions.

The report of a failed `assert(value)`:

- A call of `isDeepEqual` or `isMatch` that gave false has a
  `note` line with the place of its first difference, and the two
  values there if they are short. Before, the report had only the
  two whole values.

Assertions and types:

- `assert.match<unknown>(value, pattern)` compiles, as
  `equal<unknown>` does. The second type parameter has a default.
- `assert.deepEqual` of two values with equal content and
  different prototypes of the same name (a value from `node:vm`,
  or from a second instance of a module) has a note that says
  so. Before, the two values printed the same, with no note.
- `assert.throws(fn, Error)` and `assert.rejects(p, Error)` with a
  thrown value that is not an Error have a note with the form
  for such a value (D89).
- The list of mocks of `mockImport` can be readonly, so two calls
  can share one list that has `as const`.

The loader:

- An import with no extension and a query (`./time?update=1`)
  finds its file on Node and Deno (D78). The query stays, so it
  is a new instance.

`ubq sql`:

- A query with a table or a column that the store does not have
  prints the tables and their columns. An error of SQLite prints
  with no stack.

`ubq convert`, defects (wrong code with no TODO):

- A new `setup()` call, and the end of a new setup function, get
  a `;` in a file that uses `;`, and before code that starts with
  `(`, `[`, or a template literal. Before, `setup()` and a next
  line `(a as B).c = 1` became one call.
- `expect(a?.b).toHaveLength(n)` becomes `a?.b?.length`, and the
  same for each other rule that reads a property of the value.
  Not with `not`: there, a value of `undefined` would pass.
- `not.toBeInstanceOf(C)` becomes `assert.equal(a instanceof C,
  false)`. `assert(!(a instanceof C))` narrows a value of the
  type `C` to `never`.
- A table of `each` with no types and rows of other values than
  literals gets `satisfies [unknown, unknown][]`, so each name of
  the loop has the type of its place. `undefined` in a row is a
  plain value for `as const` (D108).
- `it` and `describe` as values (`return it`, in a helper file)
  become `test` and `describe`, with the import. `it.skip` as a
  value gets a TODO. Only for a name that the file imports.
- The comment `@vitest-environment node` goes away in each form:
  a block of more than one line, and a line comment. A file with
  it that imports jsdom makes its own DOM, and gets no DOM TODO.

`ubq convert`, new certain changes:

- A spy check or `toEqual` with a matcher of `expect` becomes a
  pattern, if a pattern does the same check: each value is a
  plain value or a matcher, and an object is in
  `objectContaining`, with plain values and matchers in it.
  `toHaveBeenCalledWith` becomes `isMatch` on the arguments of
  each call. The checks of one call, and `toEqual`, become
  `assert.match`. An object literal that is not in
  `objectContaining` keeps the TODO: a pattern permits more keys
  there (D85).
- `expect.objectContaining(o)` in a pattern becomes `o`.

`ubq convert`, new TODO comments:

- `mock.instances` and `mock.contexts`: a spy does not record
  `this` (Q55).
- `require` as a value (`{ require }`), not only as a call.
- A type that the file imports from vitest or jest (`Mock`).
- A hook that stays, in a group whose tests call a setup function
  of the group around it: the TODO says to call the new function
  after that one. A hook that stays, with a setup function in a
  group below it: the TODO says to call the new function at the
  start of that one. Before, the order of the two could change
  with no word.

`ubq convert`, texts:

- `toHaveProperty('a.b')`: jest passes for one key `a.b`, and for
  a path. The text gives the two forms, and says to look at the
  value. Before, it said "a path of keys" first, which was wrong
  for the attribute keys of the report.
- `advanceTimersByTime`: a timer of 0 ms runs after 1 ms (D57),
  so the form for a time of 0 is `clock.tick(1)`.
- The text for a matcher names `isMatch`.

The guides:

- `mockImport` at the top level of a file gives one instance for
  all tests of the file. The report said that ubq has no mock
  for a whole file. It has: the guides did not say so.
- A key with the value `undefined` in a pattern must be in the
  value.
- The convert guide: work with many agents in one store,
  `toThrow()` with no argument, a spy with no parameters that the
  test calls, the order of the hooks of two groups, and the more
  strict `toHaveBeenCalledWith`.

Not done, with the reason:

- Q53 to Q58 are decisions for the user.
- "First call only" forms of a spy: D87 and D109 decided them.
- Keys with the value `undefined` in an exact expected value:
  D2. `deepEqual` is strict.
- `mockImport` in place of a spy on a module namespace is longer:
  an export of a module cannot change, and D88 keeps the mock
  whole. The form for a whole file is shorter.
- `setup()` at the start of each test, and the names `setup2`
  and `setup3`: D90. The setup of a group calls the setup of the
  group around it, so the two need different names.
- A test with no assertion after the conversion gets no TODO:
  the run fails it, with that reason.
- A DOM TODO in a jsdom file whose tests use no DOM: the command
  cannot know what the tests use.
- `vi.fn().mockReturnValue(v)` stays `spy(() => v)`. Parameters
  for each such spy are noise for the frequent case, a spy that
  the test does not call itself. The convert guide has the form.
- A later `mockImplementation` on a spy of `vi.fn(impl)` with no
  TODO: the current command writes the TODO for the lines of the
  report.
- `ubq review` for a conversion: D68. It compares ubq tests with
  ubq tests. The convert guide has the count checks.
- The size of the store: it keeps 50 runs.
- The type frictions of `spyOn` (an overloaded function, a spy
  with the type of an interface method, a key with
  `@ts-expect-error`): the report has no small case.

## D124. `assert.matchOnly`, `this` of a spy call, and the command in a failed summary (user, 2026-11-19)

The answers to Q53 to Q58.

- **Q53: `assert.matchOnly(actual, pattern)`.** The user: the form
  with two assertions (`assert.deepEqual(e, { id: 1, time: e.time
  })`) is weaker than `toEqual({ id: 1, time: expect.any(Number)
  })` unless a second assertion checks the type, "which is more
  work for no gain. We need a predicate-taking matcher that also
  is strict about object shape". Not a change to `deepEqual`.
  The name and the rule are those of tap.
  - It is `match`, and an object in the value must have no key
    that the pattern does not have, at each depth. A RegExp and a
    function in the pattern do what they do in `match`.
  - As in `match`, an object of a class matches a plain object in
    the pattern. A key with the value `undefined` is a key.
  - `isMatchOnly(actual, pattern)` gives true or false by the same
    rule. This is an assumption of the assistant: `toHaveBeenCalledWith({ id: 1 },
    expect.any(Number))` passes if any call has the arguments, and
    with no such function that check keeps its TODO.
  - `ubq convert` writes `assert.matchOnly` or `isMatchOnly` for
    an exact comparison with a matcher (`toEqual`, and the checks
    of the arguments of a spy), if each matcher has a form in a
    pattern and is a value of an object literal or an element of
    an array literal. `objectContaining` in an exact object keeps
    the TODO: one pattern cannot permit other keys in one part
    only. `objectContaining` with no object around it stays
    `assert.match` (D123).
  - This replaces the text of D85 "In an exact comparison they
    keep the TODO".
- **Q54: the summary line of a failed run has the command.**
  `fail: 2 failed, 9 passed (run 812: ubq failures 812)`. The
  answer was "the last line of each run with a failure names the
  command". It is in the summary line, and not on a line of its
  own: the summary stays the last line, and a run has no new
  line (assumption of the assistant). `ubq failures` itself prints
  `(run 812)`. The line for more than 20 failures no longer names
  the command. The guides say to use the number.
- **Q55: a call of a spy has `this`.** `s.calls[0]?.this`. The
  property is not enumerable, and optional in the type: `assert.deepEqual(s.calls,
  [{ args: [1], result: 2 }])` of a test that exists must not
  fail, or need a new key (assumption of the assistant). `ubq
  convert` changes `mock.contexts` and `mock.instances` to
  `calls.map(call => call.this)`.
- **Q56: no tick that is not async.** The user asked to make this
  less of a surprise for the agent that converts. `ubq convert`
  adds a text to the TODO of a clock function of vitest in a
  callback that is not async, and that is not the function of a
  test or a hook: an `await` there makes the callback async for
  the code that calls it. The text says to move the call and the
  code after it into the test, and to make the callback async
  only if the code under test awaits it. The convert guide has
  the same.
- **Q57: a note for the plugins of a shared config.** `ubq
  convert` follows the relative imports of a vite or vitest
  config, at each depth, and prints its note for a config with
  plugins. The note has the advice of option 1: the source needs
  a form with no plugin. No key for a transform of the project.
  The user: the `transform` key of D111 exists for syntax that
  cannot be erased, and this stays a different thing.
- **Q58: a `note` line of `ubq doctor` for class fields.** For a
  tsconfig of the tests with a target below ES2022 and no
  `useDefineForClassFields: true`, or with that option false. Not
  with the `transform` key, and not on Bun: they compile with the
  options of the tsconfig. With no target in the tsconfig, no
  note: the default depends on the version of TypeScript. The
  point about `stub` with `undefined` had no answer: it is Q59.

## D125. `stub` takes `undefined` for each key (user, 2026-11-19)

The answer to Q59. The value of `stub(object, key, value)` has
the type of the property, or is `undefined`. This changes one
point of D82. `stub(globalThis, 'performance', undefined)` needs
no cast: it is the form for code that tests if a global is
there. The property stays, with the value `undefined`, and the
old property comes back when the test ends.

## D126. Changes from two reports of a bun:test project (assistant, 2026-11-19)

`private/ubq-feedback-0.0.19.md` and `private/ubq-feedback-0.0.22.md`
(not public): one project with 83 `bun:test` files, converted two
times by an agent with sub-agents, on ubq 0.0.19 and on 0.0.22.
The second report compares the two. The user gave the reports
with no list of changes. Each choice here is an assumption of the
assistant.

Done before these reports, or after 0.0.22 and before this
record: the short form of a TODO text that repeats, a TODO for
`" > "` in a name, `isMatch` (D123), a `;` after a new `setup()`
(D123), and `toContainEqual` with a matcher left whole.

Faults:

- **A type error of a test file was "in other files", and the run
  passed**, in a project that the shell reached through a
  symbolic link (on macOS, `/tmp`). The type checker took its
  working directory from `PWD`, with the link in it, and printed
  each path from there. ubq now gives it the real folder. The
  project root is also a real path.
- **`ubq mutate` said SURVIVED for code that the tests run in a
  child process.** The change was only in the test process. A
  process that a test starts now loads the changed file too
  (`UBQ_CHILD_MUTANT`), on Node and on Bun.
- **`Pattern<T>` refused a correct pattern for a union with an
  array and an object**, such as a recursive JSON type. An array
  in the union now has its own pattern type, and an array of any
  length has it as an interface, so that a type with itself in it
  does not stop the checker. A value of an interface type in a
  pattern for a type with an index signature is still a type
  error: that is a rule of TypeScript. The error has a hint with
  `assert.match<unknown>`.

The runtime:

- **A Bun with no `node:sqlite`** (1.3.14 in the reports) gives an
  error that names the module and the version to use, in place of
  "No such built-in module". The guides say "Bun 1.4 or later".
  The number is from the reports (1.3.14 does not have the
  module) and the release notes of Bun 1.4.0 (it has it). ubq
  runs its tests on 1.4.3 and 1.4.4.
- **`ubq doctor` on Node names the files with code for Bun** (the
  `Bun` global, or a `bun:` module), and says to run ubq on Bun.
  It then does not ask about syntax that Node cannot run: Bun
  runs it. A file that tests `typeof Bun` is code for each
  runtime, and is not in the list.

`ubq convert`:

- `spyOn` and `mock` of `bun:test`, as functions with no object,
  become `spyOn` and `spy` of ubq. Before, the import went away
  and the call stayed.
- A function that the file imports from the old tool, and that
  the command has no rule for, gets a TODO. `setDefaultTimeout`
  of `bun:test` has its own text. Before, the import went away
  with no word, and the file did not load.
- `mock.calls` as a list becomes `calls.map(call => call.args)`,
  and `mock.lastCall` becomes `calls.at(-1)?.args`.
- `toThrow` with a template literal becomes a pattern with a
  function for the message: the text can have values, so it is
  not a RegExp. Before, the text stayed, with no TODO.
- The callback of `toContainEqual` has a parameter of the type
  `unknown` in a TypeScript file. A list of the type `any` (from
  `JSON.parse`) gave an implicit `any`.
- A function for `expect.any` has the quotes of the file.

The guides: search the scripts, the source, and the documents for
the old test command, because a caller that stays can pass with 0
tests. `ubq mutate` is in the list of commands that work for code
of a child process.

Not done, with the reason:

- Q60 to Q63 are decisions for the user.
- `expect.arrayContaining` with a pattern for each element: no
  form in a pattern, because an array pattern has the length of
  the value.
- The `since` line named a change that was not the cause of a
  flaky failure. The line states what changed, and does not say
  that it is the cause. `ubq history` named the test as flaky.
- `setup2`, and `cleanup()` in a helper of the project in place
  of a `setup()` call: D90. The command cannot know which helper
  each test calls.

## D127. Numeric assertions and a missing value, `--changed` and failed tests, and the FIX for `.ts` imports (user, 2026-11-19)

The answers to Q60 to Q63.

- **Q60.** The value of `assert.greaterThan`, `lessThan`,
  `greaterThanOrEqual`, `lessThanOrEqual`, and `close` can be
  `null` or `undefined` in the type, so `assert.close(row?.rate,
  1.5)` compiles. Such a value fails at run time, with `actual:
  undefined`. The check is explicit: in a comparison of
  JavaScript, `null` is 0, and `null <= 5` is true. The target
  stays a number.
- **Q61.** `ubq --changed` also runs each test whose last result
  is a failure, and each file with an error in its last run. A
  test that failed stopped at its failure, so its coverage cannot
  show that a change is not for it. With no change and no failed
  test, the text is "no changes, no new tests, no failed tests".
- **Q62.** `ubq doctor` asks for `allowImportingTsExtensions`, and
  for `rewriteRelativeImportExtensions` in a tsconfig that makes
  JavaScript, only if a file of the project imports a relative
  path with a `.ts` extension. The FIX names the first such file.
  The tsconfig that doctor proposes for a test folder has the
  option by the same rule. A later import with `.ts` gets TS5097
  of TypeScript, which names the option, so no hint of ubq is
  necessary. (That last point is an assumption of the assistant:
  Q62 said that the error gets a hint.)
- **Q63.** No time limit for one file. The TODO of `ubq convert`
  for `setDefaultTimeout` names the options (D126).

## D128. The object `any`: built-in functions for a pattern (user, 2026-11-19)

The answer to Q64. The user: "It feels like we're doing a lot of
work to avoid adding an arrayContaining-style matcher. It seems
like something we could implement for patterns with a built-in
predicate, like `any.number`". Of the sketch in Q64: "It's terse,
understandable, and will help agents not have to reinvent the
wheel". This changes one point of D85, which had no such export.

- `any` is an export. Each member is a predicate, or a function
  that makes one, so a pattern has no new rule (D85).
  - `any.number`, `any.string`, `any.boolean`, `any.bigint`,
    `any.symbol`, `any.function`: the `typeof` of the value.
  - `any.object`: an object or an array. Not `null`, and not a
    function. (Choice of the assistant: `expect.any(Object)` of
    jest takes `null`, which hides a missing value.)
  - `any.array`, `any.defined` (not `null` and not `undefined`),
    and `any.instanceOf(Class)`.
  - `any.arrayWith(...patterns)`: an array that has, for each
    pattern, an element that matches it by the rules of `match`.
    An object in a pattern is partial, in `matchOnly` too: the
    function does not know its assertion. The array can have
    other elements, in each order.
- A failure shows the name of the function with its arguments
  (`expected: any.arrayWith({ id: 7 })`), not its code.
- A function that a test writes itself stays the form for each
  other check.
- `any` with no import is the type of TypeScript, and the error
  (TS2693) does not say so. That error has a hint with the
  import.
- `ubq convert` writes `any.number` and the others for
  `expect.any` and `expect.anything`, and `any.arrayWith(a, b)`
  for `expect.arrayContaining([a, b])` whose elements are plain
  values and matchers. `toContainEqual` with a matcher becomes
  `list.some(item => isMatch(item, pattern))`, or `isMatchOnly`
  for an object that is not in `objectContaining`. In a file
  with its own value `any`, the matchers keep their TODO.
- `toEqual(expect.arrayContaining([literals]))` on a name stays
  one `assert.contains` for each literal: that failure names the
  element that is not there.

## D129. Changes from the minimatch report on 0.0.24 (user and assistant, 2026-11-20)

From `24-minimatch-feedback-0.0.24.md`: a conversion of minimatch
from tap. Q65 to Q69 have the points that need the user.

- The key of a snapshot has the message of the assertion, if it
  has one: `basic tests > a*b 1`. The number counts the calls with
  that message in the test. Each space, tab, or line end of the
  message is one space in the key. The user: "Putting the
  (sanitized) assertion name in the snapshot is a good idea ... It
  makes the snapshot files much easier to interpret and tie back
  to the tests that generate them." A stored snapshot with a
  message needs `ubq --update` one time.
- Each duplicate test name is an error of the file, and the other
  tests run, so one run shows all duplicates. A duplicate stays an
  error, not a warning (choice of the assistant: the name is the
  ID of the test).
- `ubq <command> --help` prints the lines of that command.
- `ubq uncovered` names the helpers and build files that it leaves
  out.
- `ubq doctor` has a note for a test file that sets `process.env`
  above an import. A note, not a `FIX`: the line is correct if no
  module reads the value while it loads.
- `ubq convert`, for tap:
  - `t.throws(fn, value)` gets no TODO of vitest and jest.
  - A test with subtests that becomes `describe` loses its `async`
    and its `t.plan`. An `await` that is not of a subtest gets a
    TODO.
  - A helper that gets `t` and calls `t.test` gets a TODO.
  - A class in a pattern of `t.match` becomes
    `any.instanceOf(Class)`, and `String` and the other
    constructors of a primitive become `any.string` and the
    others. A name that the file declares with `const`, `let`, or
    `var` stays, because it can be an object.
  - `process.env.NAME = 'text'` in a test becomes `env()`.
  - A file with assertions at the top level and no tests gets one
    test with the name of the file.
  - The values for a failure in the last argument of an assertion
    get a TODO: ubq has no place for them.
- The guides say how a `not measured` comment marks a branch in
  an expression, that a test file is never a helper, how to
  compare the assertion count of tap, and how to fail a run with
  less than full coverage (`"posttest": "ubq uncovered"`).

## D130. Full coverage as a config key, and the answers to Q66 to Q69 (user, 2026-11-20)

The answers to Q65 to Q69, from the minimatch report (D129).

- Q65, "yes": the key `"coverage": "full"`. A run of all tests
  fails if code ran in no test: the ranges that `ubq uncovered`
  lists. The summary has the count, and a line names `ubq
  uncovered`. A run of some tests (files, test IDs, `--failed`,
  `--changed`) does not check, because it does not run all code.
  The `run-end` event has `full: true` when the key made the run
  fail.
- Q66, "yes": `ubq doctor` gives a note, not a `FIX`, for a
  tsconfig with no `erasableSyntaxOnly`. The doctor finds each
  file with syntax that Node cannot run itself. The option only
  makes the type check report new such syntax.
- Q67: no compare of new snapshots with `tap-snapshots/`. The
  user: "it's really not necessary. If the test passed on tap's
  snapshot, it'll pass on ubq's."
- Q68: a TODO of `ubq convert` stays at each place.
- Q69: "a simple API" in place of "one small API" on the home page
  and in the README. The user: "the api has grown a bit ... Maybe
  'a simple API', not implying that it's literally one function?"

## D131. The minimatch retest on 0.0.26 and the glob report (user, 2026-11-20)

From `docs/24-minimatch-feedback-0.0.24.md`, the sections "Retest
on 0.0.26" and "Second project on 0.0.26: glob". The user chose
the first three items.

- A run where tests ran and each one skipped exits 0, with
  `pass:`. Exit code 2 is for a run with no test file or no
  selected test, as section 9 of `docs/04-architecture.md` says.
- `UBQ_COVERAGE_CHECK=0` turns off `"coverage": "full"` for one
  run, such as a CI job on Windows where many tests skip. The user
  chose an environment variable. A config key per system would
  need more shape, and a CLI flag is not the place for a policy.
  `UBQ_COVERAGE` already selects the collector (`v8`), so the
  name is a different one. The value is `0` or `1` (`1` or empty keeps
  the config), and any other value is an error. Not `off`: YAML reads
  an unquoted `off` as `false`.
- No hint for a range that an earlier run covered (glob item 9).
  The cause in glob was the order of its walks.
- The run record has the version of ubq, in `env` (key `ubq`). If
  a test fails and no code that it runs changed, the `since` line
  names a change of the ubq version, not "flaky". `ubq failures`
  and `ubq show` name it in the `environment` line.
- With `"coverage": "full"`, a run lists the uncovered ranges if
  there are fewer than 5. The `run-end` event has them in
  `ranges`.
- `ubq doctor` asks for `allowImportingTsExtensions` only for a
  tsconfig with no emit and no `rewriteRelativeImportExtensions`.
  tsc 5.9 permits an import with `.ts` with that option, and
  refuses `allowImportingTsExtensions` with emit (TS5096).
- A `testdir` in the function of a `describe` has the folder
  `_group-<group names>`, not `_file`.
- `ubq convert`:
  - adds `.ubq` to `.prettierignore`, `.eslintignore`, and the
    `ignorePatterns` of `.oxfmtrc.json` and `.oxlintrc.json`. A
    config that is code, or JSON with comments, gets a note.
  - does not convert the `before` script of tap. It writes a TODO
    at its top.
  - changes a skip with a reason and a `process.exit` at the top
    level to `return skip(reason)`.
  - keeps a comment above the first statement of the top-level
    code with that statement, in the new test.
  - names the first `await` in the TODO for an async `describe`,
    and gives both fixes.
  - names the guide section for a mock of a dependency that only
    a package imports.
- The guide: a cast for the mock of a function with overloads,
  and a test that only prints a report is a script.
- Not changed: the trim of a snapshot message (`' hasMagic'`), and
  the TODO for assertions next to tests at the top level
  (`merge-rows.ts`).

## D132. The hermetic report on 0.0.23: function text, NODE_OPTIONS, the pass line, and convert (user, 2026-11-21)

From `docs/25-hermetic-feedback-0.0.23.md`, and the notes of the
user on it.

- The text of a function has no coverage counters. The library
  replaces `Function.prototype.toString` in each process that
  counts (Node, Bun, Deno, workerd). The new function removes the
  text that the instrumenter adds: each counter, and each bracket,
  which has the mark `/*__ubqc*/`. Code that reads the text of a
  function, or runs it in a sandbox, a worker, `new Function`, or
  a page, gets the source. On Node and Deno the text is the text
  of the source. Bun prints the code again with no comments, so a
  pair of brackets stays. The user chose this over an opt-out of
  coverage: coverage stays on, and the code under test sees no
  change. `prepareContext` of `ubqtest/browser` is not necessary
  now, and stays for tests that call it. The `toString` of a
  different realm (`node:vm`, an iframe) still gives the counters,
  and the error `__ubqc is not defined` has a hint for it.
- `NODE_OPTIONS` in the `env` key goes after the `NODE_OPTIONS` of
  the shell, for each test process: ubq adds its own option to
  that value, and a project can have its own, such as
  `--conditions=source`. A run of one file then runs in a test
  process, not in the process of the runner, which started with
  no such option.
- A passing run prints `pass: 12 tests`, not `pass: 0 failed, 12
  passed`. A run of only skips prints `pass: 2 skipped`. A failed
  run keeps all counts.
- `ubq convert`:
  - gives a new name to a name of the file that hides a name of
    the ubqtest import (`test` becomes `testCase`, `spy` becomes
    `spyFn`). If the file also has that name from the old tool, a
    TODO says to change it by hand.
  - keeps the import of the old tool for the names that code
    under a TODO still uses (`expectTypeOf`, `it.each`), so the
    file loads.
  - prints a note for `test.setupFiles` of a vitest config.
- The convert guide shows how to give the `RuleTester` of ESLint
  the functions of ubq.
- Open: a type assertion in place of `expectTypeOf` (Q70), and
  `toEqual`, which ignores a key with the value `undefined` (Q71).

## D133. `assert.type`, and a hint for keys with the value `undefined` (user, 2026-11-21)

The answers to Q70 and Q71.

- `assert.type<Actual, Expected>()`: the type check of the run
  fails if `Actual` is not exactly `Expected`. The error names the
  two types. `any` is not the same as another type. At run time it
  counts as one assertion and does nothing. The user chose two
  explicit types over `assert.type<Expected>(value)`: TypeScript
  cannot infer the type of `value` when the call gives `Expected`,
  so that form can check only that the value fits the type. For
  the type of a value: `assert.type<typeof value, Expected>()`.
- `ubq convert` writes `assert.type<typeof x, T>()` for
  `expectTypeOf(x).toEqualTypeOf<T>()`, when `x` is a name or a
  chain of names. It also takes `expectTypeOf<X>()`, and a name as
  the argument of `toEqualTypeOf`. The other forms and matchers
  keep the TODO, which now names `assert.type`. The type of a
  `const` with a literal value is the literal: vitest infers
  `number` for `expectTypeOf(n)`, and `typeof n` is `1`. The type
  check shows such a case.
- `assert.deepEqual` and `assert.matchOnly` stay strict (D2). If
  each difference of a failure is a key that has the value
  `undefined` in the actual value and is not in the expected
  value, the failure has a hint: `toEqual` passes for such a key,
  and the fix is to remove the key or add it with `undefined`. An
  element of an array is not a key, and gets no hint.

## D134. The `console` of a test file shows also when the test passes (user, 2026-11-21)

From the hermetic report: an agent added a `console.log` to a test,
the test passed, and the agent saw nothing. A `console.log` in a
test file is a choice of the person who wrote it. Most other
output comes from the code under test, and stays hidden.

- The runner adds `import console from 'ubqtest/console'` at the
  end of each test file that uses `console` (an import loads before
  the code of the file, so no line or column changes). It does not
  add it to a file that is not a module, or that has its own name
  `console`, or to a test file of workerd: the host of workerd puts
  the file in a function.
- That `console` writes `output` events with `print: true`. The
  events go through the same capture as other output, so the order
  stays. The text report shows the marked text of a test that
  passes in a `LOG` block, and the marked text of the file while it
  loads, before its first test. A failure block has all output.
- The `console` of the test file is a proxy of the global console.
  If a method of the global console is not the one it had at the
  start (a spy, `console.log = fn`), the proxy gives the global
  method: the test sees the calls of the code under test. `spyOn`
  on the test file's console puts the spy on the global console,
  and its original is the global method. A spy that does not catch
  the calls of the code under test would let `assert.equal(
  error.calls.length, 0)` pass with no check.
- A passing run with other output of tests that passed has one
  line: `ubq does not show the console output of 3 tests that
  passed. The first: ubq show '<test id>'`. The first is in sort
  order, so the line is the same in each run.
- No stack trace for each call, and no config key.

## D135. `ubq skill` adds the stop hook only with `--hook` (user, 2026-11-21)

From the hermetic report: `ubq skill` put a stop hook in
`.claude/settings.json`, and the agent of the report did not run
it for that reason. A change to how the agent stops is a choice of
the user, and the site tells users to let their agent run the
command.

- `ubq skill` writes the skill, and changes no setting. If
  `.claude/settings.json` has no hook that runs `ubq check`, it
  prints: `note: ubq can add a stop hook to .claude/settings.json.
  While ubq check finds a problem, the agent cannot end its turn.
  Ask the user if they want it. If they do: npx ubq skill --hook`.
- `ubq skill --hook` also adds the hook (D67), and makes the
  folder `.claude` if it is not there.
- A hook of an older ubq (`npx --no ubq check --hook`) gets the new
  command with no `--hook`: the user has the hook already.
- `--hook` is a flag of the command, not a config key: it is an
  action, not a policy.

## D136. `ubq review` compares a converted file with the tests of the old tool (user, 2026-11-22)

From the hermetic report: after a conversion, `ubq review` said that
it could not compare, and to count by hand. That is the time when
a person most needs the review.

- A file that had no ubq tests at the base commit and has them now
  is read again at the base, with the names of other tools: `test`,
  `it`, `describe`, `suite`, imported or global, and `it.skip`,
  `test.only`, and other modifiers. `it.skip` is a skip. Each call
  of `expect`, `expectTypeOf`, `assertType`, and `assert` is one
  assertion.
- Review compares those tests with the ubq tests by ID. It lists a
  test that went away (`removed`), a new skip (`skipped`), and
  fewer assertion calls than before (`fewer assertions`, with the
  two counts). It does not compare the text of assertions: the
  forms differ.
- `it.each` rows and tests in a loop have no name that is plain
  text, before and after: review leaves them out. Review cannot
  read tap, tape, and ava (`t.test`, `t.is`). If it finds no test
  in such a file, the note of before says so, and to count by hand.
- The five type checks that the agent of the report removed are
  `fewer assertions` items now.

## D137. The export conditions of `NODE_OPTIONS` on Bun and Deno (user, 2026-11-22)

`"env": { "NODE_OPTIONS": "--conditions=source" }` worked only on
Node: Bun and Deno do not read `NODE_OPTIONS`, and their tests
loaded the default export of the package.

- The runner takes each condition of `NODE_OPTIONS` of the `env`
  key (`--conditions=x`, `--conditions x`, `-C x`). A Bun test
  process gets `--conditions=x` in `BUN_OPTIONS`, and a Deno test
  process gets `DENO_CONDITIONS=x,y`, after the value of the
  shell. A process that a Bun test starts gets them too.
- Only the conditions of the key. The other options of
  `NODE_OPTIONS` are options of Node. A condition in the
  `NODE_OPTIONS` of the shell stays an option of Node, as for a
  plain `bun` command.
- On Bun and Deno, a run of one file with such a condition runs in
  a test process, not in the process of the runner, which started
  without it.

## D138. The guide is a core and topics (user, 2026-11-22)

The user: the guide "has gotten really long", and "it's a lot for
an agent to read all at once, especially lower-context-size
models". The hermetic report also asked for an index.

- `GUIDE.md` has a core first: a test file, a run and its output,
  the rules, the API, the names that do not exist, the steps after
  a change, and the checks before the work is done. The core ends
  with a table of topics: the command, the section, and what to
  read it for.
- `ubq guide` prints the core (about 500 of 1,230 lines). `ubq
  guide <topic>` prints one section, and `ubq guide all` prints
  the whole guide. The table is the only list of topics: the
  command reads it.
- New sections take the details that were in the core: "Type
  checks" (the tsconfig files, `references`, the selection),
  "CI" (annotations, the cache, the summary of a step, the review
  comment of a pull request), and "Agents" (the skill and the
  stop hook). Console output moved from the stored runs to the
  output of a run.
- The text of the sections did not change, other than the places
  where a section names another: they name the topic command now.
- The site shows the whole guide.

## D139. A call of node:assert counts as an assertion (user, 2026-11-22)

The report of 0.0.29: the RuleTester recipe added `assert(true)`
after each case, because ubq did not count the checks of
`node:assert`. That teaches the form that the zero-assertion rule
exists to stop.

- While a test runs, each call of a function of `node:assert` or
  `node:assert/strict` counts as one assertion of the test. ubq
  replaces each function of the two module objects, and calls
  `syncBuiltinESMExports` for the named imports.
- The user chose to count each call, also a call in the code under
  test. The other choices were to count only calls that do not
  come from project source, or only calls from `node_modules`.
- A call of the module itself, `assert(value)`, does not count:
  the module is that function, and it cannot change.
- On Bun, Deno, and workerd, a named import of a function does not
  count: `syncBuiltinESMExports` does not change it there (workerd
  does not have it). A call through the module object counts.
- `ubq review` lists a new `assert` of a constant as `cannot fail`.

## D140. The workspaces of a monorepo run at the same time (user, 2026-11-22)

The report of 0.0.29: at the root of hermetic (two packages), ubq
took 9.0 s, and vitest 7.7 s. ubq ran the workspaces one after the
other. The user's goal is a project of the size of
sentry-javascript: an Nx monorepo with many packages.

- The root `ubq` starts the run of each workspace at the same time.
- The runs share the slots of one run: the count of the CPUs, plus
  one (D107). The root holds them on a local TCP socket, and gives
  each run the port in `UBQ_SLOTS`. A run takes a slot before each
  test file, and gives it back when the file ends. A run that ends
  gives back its slots when its socket closes. A run of one file
  in its own process holds one slot.
- A fixed share for each run is worse: when a short run ends, its
  slots would wait while a long run goes on with fewer.
- The type checker of a workspace holds a slot from when it gets
  one. It starts before that, so for a short time it can be over
  the count.
- The slots go in the order of the requests. The first workspace
  can take all of them. That does not change the time of the
  whole run, and its output shows first.
- The output of each workspace is in the order of the list, so it
  is the same in each run. The first workspace that has not ended
  prints as it runs. The output of the others waits in memory, and
  prints when its turn comes.
- The output of a run of a workspace goes through a pipe. If the
  root is at a terminal, it sets `UBQ_COLOR` for the run, which
  keeps the colors. A run removes `UBQ_COLOR` and `UBQ_SLOTS` from
  its environment, so a test process does not get them.
- No key turns it off. Each workspace runs its test files at the
  same time already, so its tests cannot share state. Two
  workspaces that use the same port or database can now clash: if a
  project has that problem, a key can come then.
- Measured on a fixture of two workspaces (60 and 12 files): 1.96 s
  before, 1.84 s now.

## D141. `ubq convert` writes a TODO at each name of the old tool that is left (user, 2026-11-25)

Each report from 0.0.4 to 0.0.29 has a list of code that the
command left broken with no TODO: a hook given as a value, a
global of jest with no rule, a call of the test object of tap.
Each case got a rule, and the next project found a new one. A
missed form with no TODO costs a full run to find.

- After the command made the new text of a file, it reads that
  text again. It finds each use of a name of the old tool: a name
  that the old import gave and that nothing declares now, a name
  of an import of the old tool that stays, and a global of jest,
  mocha, vitest, or bun:test.
- If the statement of that use, and each statement around it, has
  no TODO, the statement gets one: `This statement uses <names> of
  <tool>, and the command has no rule for this form.`
- A TODO at the import of the old tool is about each name of that
  import. Its uses get no second TODO.
- A name that the file declares is not a name of the old tool.

## D142. Hooks: `beforeEach`, `afterEach`, `beforeAll`, `afterAll` (user, 2026-11-25)

Each of the 19 conversion reports lists "no hooks" as a cost. The
agents made their own forms in place of hooks: `setup`, `setup2`
to `setup11` in one file, a `ready ??=` function for the work of
a group, `process.on('exit')` for the end of a file. The user:
"one way to do each thing" is a means to make agents get more
right at the first try with less work. If they must make
`beforeEach` again, that goal is not met. Agents know how hooks
work.

This replaces rule 5 of `05-api.md` ("no hooks"), D84 (the TODO
for hooks), and D90 (the setup function of `ubq convert`).

- `ubqtest` exports `beforeEach`, `afterEach`, `beforeAll`, and
  `afterAll`, with the names and the order of jest and vitest.
  `05-api.md`, section 4, has the rules.
- Two `afterEach` hooks of one group run last first, as in vitest
  and as the `cleanup` functions do. jest runs them first to last.
- A hook for each test is part of the test: its time limit, its
  fixtures, its failure. So a fixture needs no new rule.
- A fixture in a `beforeAll` hook lasts until its group ends. So
  `afterAll` is not necessary for most groups, but it exists: an
  agent writes it at the first try.
- An assertion in a hook does not count for the zero-assertion
  rule (D17). One check in an `afterEach` would turn the rule off
  for each test of the file.
- A hook takes only the function. The second argument of jest and
  vitest is a time limit: a `beforeAll` hook has the `timeout` of
  its group. A second argument is a type error and a `TypeError`.
- The function that a hook of vitest returns is its teardown.
  ubq does not run it: `cleanup(fn)` does that work, and one form
  is enough.
- The hooks are not globals. A hook with no import is a
  `ReferenceError` with the import in its text.
- The code of a `beforeAll` or an `afterAll` hook is in the
  coverage of the file, not of one test: a change to it selects
  each test of the file.
- `ubq convert` changes each hook to the hook of ubq. `before`
  and `after` of `node:test`, mocha, tap, and ava become
  `beforeAll` and `afterAll`. It makes no setup function and no
  block from a hook. A TODO stays for a second argument, a
  function with a parameter, a function of vitest that returns a
  function, and a hook of tap in a test with no subtests.
- Not done: a time limit of a file, and a key for setup files.
  A setup file is an import in each test file, and its hooks are
  then hooks of that file.

## D143. `mockImport`: a mock is partial, a module is new only if it imports a mock, and a mock object can change in a test (user, 2026-11-25)

The reports on large projects name `mockImport` as the largest
hand work of a conversion (sentry core: 62 calls, and about 424
files to come). A one-line `vi.spyOn(module, name)` became 20 to
30 lines. Three causes:

1. A mock needed each export that the code imports (D88), so
   each mock spread the real module. That module was the copy of
   the test file, not of the instance.
2. Each call made a new copy of each project module. A class, a
   React context, or a store was then not the same in the test
   and in the code under test, and a "was not called" check could
   pass for the wrong reason. The fix was to give each such
   module back as a mock, with all its exports.
3. A mock for a whole file had no way to change in one test, so
   each test made its own instance, or each file wrote a helper
   around a spy.

The user: bring the overhead down. The goal is tests that are
tight, not custom helper code.

This replaces D88 ("`mockImport` has no partial form").

- **A mock is partial.** It gives the exports to replace. Each
  other export is the real one, from a new instance of the
  dependency.
- **The real dependency loads only if it is needed.** For each
  file that imports a mocked dependency, the library reads the
  names of that import from the text of the file. If the mock has
  each name, the mock module for that file does not import the
  real one. So a mock with each export that the code uses still
  keeps a module that cannot load out of the instance. A file
  that imports the whole module loads the real one.
- **A module is new only if it must be.** When the call starts,
  the library reads the imports of the module under test and of
  the project modules that it imports, by their text. A module is
  new if it is the module under test, a mocked module, or a
  module from which the imports go to a mock. Each other module
  is the one of the test file.
  - A call with no mocks gives a new module under test, and no
    other new module. Before, each project module that it imports
    was new. An empty mock (`{}`) makes a module new.
  - An import of only types is not an import. Text in a comment
    that looks like an import is one: the module is then new with
    no need, which is safe.
  - An `import()` with a name from a variable is not found. The
    check for a mock that replaced no import (D119) reports the
    common result of that.
- **A mock object can change in a test.** Each export of a mock
  module is a `let`. `spyOn` and `stub` tell the mock modules of
  their object, and the export gets the new value, and the old
  one when the test ends. So a `mockImport` call at the top level
  of a file is the mock of `vi.mock` for the file, and
  `spyOn(mock, key, impl)` is the `mockReturnValue` of one test.
  A plain assignment to the object is not seen. D87 stays: a spy
  does not change after it is made.
- Not chosen: a spy on an export of a real module, as
  `vi.spyOn(namespace, name)` does. It needs a change of the
  source of each module (D92).
- The error for a mock that lacks an export is gone. If the mock
  and the real module do not have a name, the call fails with an
  error that names the export and the module.
- On Bun, Deno, and Node the rules are the same. A CommonJS
  module of an instance gets a mock that reads a missing export
  from the real module at the first read.

## D144. The `dom` key: the DOM of jsdom or of happy-dom, before the test file loads (user, 2026-11-25)

Three reports on large projects name the DOM as a blocker: 383,
110, and 68 test files that need jsdom or happy-dom. With D93, each
project wrote its own helper, with its own list of globals. It was
fragile: Testing Library reads `document` when it loads, and a
module can read `window.localStorage` when it loads. The user: most
vitest users need this. Give a clear and complete solution.

This replaces D93 ("a DOM is a function in the test file").

- **A key, not an import.** `"dom": { "package": "jsdom",
  "include": [...], "url": "..." }`. The test process makes the
  DOM in its preload, before the test file loads. So the order of
  the imports of the test file does not matter. An import of a
  module of ubq as the first line would break when a formatter
  sorts the imports.
- **Which files.** `include` has glob patterns. With none, each
  test file gets the DOM. A DOM takes time to load, so a project
  with tests of both kinds names its files.
- **The package is the project's.** ubq loads `jsdom` or
  `happy-dom` from the project. The runner fails with exit code 4,
  and `ubq doctor` has a `FIX`, if the project does not have it.
- **The globals.** Each name of the window, and of its prototypes,
  goes on `globalThis` as a getter that reads the window. A
  function of the window is bound to it. A name that the runtime
  has stays, so the timers (and `fakeClock`), `URL`, `crypto`, and
  `console` are those of the runtime. The names that an element
  needs from its own window are from the DOM: `Event`,
  `EventTarget`, `AbortController`, `AbortSignal`, `Blob`, `File`,
  `FormData`, `DOMException`, the storage, `navigator`,
  `WebSocket`. `window` is `globalThis`, and
  `document.defaultView` too.
- **fetch.** With jsdom, `fetch`, `Request`, `Response`, and
  `Headers` are those of the runtime. `fetch` and `Request` take a
  signal of the `AbortController` of the page: the runtime refuses
  such a signal. With happy-dom, the four are those of happy-dom.
- **The hooks are globals in such a file.** Testing Library, for
  each framework, looks for a global `afterEach` when it loads,
  and gives it the function that removes what a test rendered. With
  the global, a component test needs no setup file and no call of
  `cleanup`. The hooks stay imports in each other file (D142).
- **One DOM for a file.** It is not new for each test, as in jest
  and vitest.
- **`jsdom` is a global** with jsdom, as in jest and vitest.
- **`ubq convert`** writes the key from `test.environment` of a
  vitest config or `testEnvironment` of a jest config. With no DOM
  in the config, it lists the files with an environment comment,
  and the files that import Testing Library, in `include`. It
  removes the comment, and writes no TODO for a DOM.
- **Limits.**
  - Not on Deno. Deno 2.9.6 stops when a process with module hooks
    loads one of the two packages with `require`. The test process
    fails with a message that says so.
  - Node does not run JSX, and the `transform` key does not compile
    `.tsx` (D111). A `.tsx` test file runs on Bun. This is the
    largest gap for a React project on Node. (D145 replaces this
    limit.)
  - A test file that runs as a plain program gets the DOM when
    `ubqtest` loads, which can be too late for a library that the
    file imports first.
- A fault that this work found: on Bun and Deno, ubq replaced the
  console with one that has no `timeStamp`. React 19 calls it. The
  new console keeps each method of the console of the runtime.

## D145. The `transform` key compiles `.tsx` and `.jsx` files on Node (user, 2026-11-25)

It replaces one limit of D111 ("No `.tsx` on Node") and one limit
of D144. The user: "let's transpile tsx/jsx on node".

- **With the `transform` key**, the compiler of the project makes
  the JavaScript of each `.tsx` and `.jsx` file, as it does for
  each TypeScript file. The load hook of D111 gives Node the
  JavaScript: Node has no loader for these file names. No new
  key, and no cost for a project with no key.
- **Counters go into the source**, before the compiler. The
  parser of ubq reads JSX (D40). Coverage, a failure block, and a
  stack trace have the places of the source.
- **Options** from the tsconfig of the folder (D110): `jsx`,
  `jsxImportSource`, `jsxFactory`, `jsxFragmentFactory`. `"jsx":
  "react"` makes calls of the factory. `react-jsxdev` makes the
  form with the places of the source. Each other value, and no
  value, is `react-jsx`: `preserve` and `react-native` keep the
  JSX, which Node cannot run, and `react-jsx` is the default of
  Bun.
- **The module system** of a `.tsx` or `.jsx` file is that of a
  `.ts` file of the same folder.
- **With no key**, the load error of Node gets a hint that names
  `ubq doctor`. Doctor lists the JSX files that the tests load
  with the files that have an `enum` or a decorator, and gives the
  same three choices. A JSX file that no test loads is not in the
  list: a project can have such files for a web site.
- **Not done.** A `.js` file with JSX is not compiled: the
  compiler would have to read each JavaScript file of the
  project.

## D146. An old result that a run of all tests cannot correct does not count (user, 2026-11-25)

The user: "what can we do to harden against that ever being an
issue that might cause an agent to spin unproductively?" and "We
don't want ubq nagging them later about something expected."

The rule: after `ubq` with no arguments passes, and no file
changes, `ubq check` names no failed test. Two cases broke it.

- **Only the test files of the project count.** `ubq check`, `ubq
  --failed`, and `ubq --changed` read results only of the files
  that `ubq` with no arguments runs. A file that a person ran by
  its path was a trial. Before, a failed result of such a file
  stayed: a run of all tests passed, and the check failed. If the
  file fails by design (a fixture), no command corrected it.
- **A test that is gone from its file.** A run of a part of a
  file now records the ID of each test of the file (the
  `selection` table, version 10 of the store). A result of a test
  that is not in that list does not count, and its coverage is
  removed. Before, `ubq --failed` selected the ID that was gone,
  and the file then had the error "no test of this file has an ID
  in the selection".
- The report of `ubq check` has "1 failed test", not "1 failed
  tests".

## D147. The project shows the tool of a file with globals (user, 2026-11-26)

A test file that imports no test tool uses globals. Before, the
command took such a file for jest if it called `expect`, and for
mocha if not. vitest was not a possible answer. A vitest project
with `globals: true` got the page address of jest in its `dom`
key, and no TODO for a hook that returns a function.

The user: "Can we establish conclusively, rather than trying to
infer based on globals?" and "if it IS just a guess, output this,
and suggest `ubq convert --from <tool>` as a deterministic
option."

- **The project decides.** The search goes from the folder of the
  file up to the project root, and then to the root of the
  workspaces. In each folder a config file of a tool gives the
  answer, or else a dependency of the `package.json`
  (`react-scripts` is jest). The nearest folder with an answer
  wins.
- **A guess is reported.** If no folder shows a tool, or a folder
  shows two (a project that moves from jest to vitest), the old
  rule applies. A `note` line names the files, the tools that the
  project has, and `ubq convert --from <tool>`.
- **`--from jest|vitest|mocha`** gives the tool of each file with
  globals. A file that imports its tool keeps that tool.
- **Not done.** The `test` script is not a source. It often names
  a wrapper (`nx test`, `turbo run test`), and the config files
  and the dependencies cover the same projects.

## D148. A file with globals and `require` stays CommonJS (user, 2026-11-26)

`ubq convert` gave a jest file with `require` and no import the
line `import { ... } from 'ubqtest'`, and kept each `require` and
`__dirname` with no TODO. The import made the file an ES module,
and it failed: "require is not defined in ES module scope".

- **The file stays CommonJS.** A file of a tool with globals,
  with a `require` call and no import or export, gets `const {
  ... } = require('ubqtest')`. A file that loads tap or
  `node:test` with `require` had this rule before.
- **Where Node loads the file as an ES module** (a `.mjs` or
  `.mts` file, or a package with `"type": "module"`), the file
  gets the import, a TODO for each `require`, and
  `import.meta.dirname` for `__dirname`.
- **Not done.** The command does not change `require` to
  `import`. That changes when the module loads, and a mock of
  jest can depend on it.

In the same change: a type annotation (`const a: any = 1`) is not
a value `any` of the file, so the `any` matchers of such a file
are converted. `CONVERT.md` has four sections in place of
"Imports of the source": that one, "Source that Node cannot run",
"The old configuration", and "The type check".

## D149. The answers to the sentry report on 1.0.0 (user, 2026-12-02)

From `27-sentry-feedback-1.0.0.md`. No new trial in
sentry-javascript until these changes are done.

- **Keys with the value `undefined`.** Each report has this
  complaint, so it is valid. ubq needs one of two things: a
  command that adds the keys to the source, or an assertion that
  reads such a key as a key that is not there. The user chose the
  command: the assertion makes a conversion cheaper, and costs
  more in time, because it is a second, weaker way to compare.
- **`any.objectWith(pattern)`.** It permits more keys at its own
  level. The values below it follow the rule of the assertion
  around it, so in `assert.matchOnly` it does the work of
  `expect.objectContaining`. It is a part of the pattern that the
  comparison reads, not a function, so a failure has the path of
  the difference.
- **Files that git ignores.** `ubq doctor` and `ubq convert` leave
  them out.

Done:

- The hint for keys with the value `undefined` names each key,
  with no limit. Before, a failure with more than 8 such keys had
  no hint, and showed only 8.
- `any.objectWith`, and `ubq convert` writes it for
  `expect.objectContaining` of an object literal in an exact
  comparison. In `any.arrayWith`, the object stays a plain
  object: an element there is partial.
- `ubq convert --undefined-keys [run]`: the command that adds
  the keys. It is a part of `ubq convert`, because the need comes
  from a conversion. It reads the failures of a run from the
  store, and changes only an expected value that is an object
  literal in the call of the assertion. It names each key that it
  did not add. A failure names the keys of the first failed
  assertion of its test, so the command runs `ubq --failed` and
  reads the new run, until a run gives it no key to add. For
  `assert(value)`, a failure names the keys of the first
  `isDeepEqual` or `isMatchOnly` call that gave false only for
  such keys: `toHaveBeenCalledWith` passed if one call had the
  arguments.
- The small points of the report: the limit of lines of a value
  in a failure, a converted test with a new name in `ubq review`,
  no run for a program with no file and no test, and the list of
  files with no known test tool. `07-status.md` has each one.
- `ubq doctor` and `ubq convert <folder>` leave out the files
  that git ignores. A file that the command line names is
  converted, ignored or not.

## D150. `clock.tickSync` and `clock.runAllSync` (user, 2026-12-02)

The fake clock has `tickSync(ms)` and `runAllSync()`. They run
the timers that are due and return no promise. No promise
callback runs before they return, so a timer that a promise
callback starts does not run in that call. This replaces Q56 of
D124 ("no tick that is not async").

**Reason.** The sentry report on 1.0.0 counts 854 TODOs for fake
timers. `vi.advanceTimersByTime` is not async and `clock.tick`
is, so a person had to read each call. The user gave two
choices: add `tickSync`, or make `tick` sync always.

- `tick` stays async (choice of the assistant). It lets promise
  callbacks run after each timer, as the real event loop does,
  so a chain of `await sleep(10)` calls ends in one `tick`. A
  sync `tick` cannot do that, and tests that exist use it.
- `runAllSync` is not in the request. `vi.runAllTimers` has the
  same problem as `vi.advanceTimersByTime` (assumption of the
  assistant).
- `ubq convert` names the sync form in the TODO of a sync
  function of vitest, and the async form in the TODO of an async
  one. It still writes a TODO: the command does not make the
  `clock` variable, which a hook or the test must make.

Other changes of the same day, from the same report:

- `ubq doctor` prints the FIX for syntax that Node cannot run
  also when the project has code for Bun. The line for Bun said
  "run ubq on Bun too", so the tests still run on Node.
- The line for Bun code is a FIX only if a test imports such a
  file, and it names those files. If no test imports one, it is
  a `note`.
- `ubq convert` deletes `vi.useRealTimers()`,
  `vi.unstubAllGlobals()`, and `vi.unstubAllEnvs()` in a hook,
  and as the last statement of a function. At other places the
  TODO stays: the code after the call can need the real value.
- `ubq convert` makes `expect(() => f(x)).not.toThrow()` the call
  `f(x)`, and `expect(f).not.toThrow()` the call `f()`, if the
  test has a different `expect` call. The TODO of D113 stays for
  the other tests: a test with no assertion fails.
