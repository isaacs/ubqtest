# Design

This page states the design of ubq as it is now: the principles
that each part follows, how the parts work, and what ubq leaves
out on purpose. Read it to decide if ubq fits a project, or before
you change ubq. The wire format of the events is in
[events.md](events.md). The reasons for the test file API are in
[api-design.md](api-design.md). The first prompt of the project is
in [origin.md](origin.md). Each configuration key is in
[config.md](config.md), and each table of the store is in
[store.md](store.md).

## Principles

### Made for agents first

A coding agent reads the output of a test run, decides, and runs a
command again, many times in one task. Each choice in ubq serves
that loop. The interface is the `ubq` command and its text,
because each agent has a shell. The guide is in the package (`ubq
guide`), so it is correct for the installed version. A person
gets the same commands.

### The safe behavior is the default

The design must work for a small model with a full context, not
only for the best model. So ubq does not depend on the agent to
remember a step. Each failure prints the command to run next. A
result is stated in plain words, and a mistake fails early and
with a message. A wrong result with no message is the worst
outcome, and each other rule gives way to this one.

### One way to do each thing

There is one name pattern for test files, one place for
configuration, one form for each kind of assertion, and one
command for each job. With one way, there is no wrong choice, and
an agent gets more correct at the first try. This rule is a
means, not the goal. If agents write the same helper again in
each project, ubq adds the form that they expect.

### Minimal output

A test that passes prints nothing. A run ends with one summary
line. A failure is one block with the place, the source line, the
difference, and the command that runs that test again. Other
text uses context and hides the result.

### A test file is a plain program

`node test/a.test.ts` runs the tests of that file, and so do `bun`
and `deno run -A`. There are no globals to set up and no special
flags. The test file imports each name that it uses. All setup of
a test is in the test file or in a module that it imports.

### Strict rules that stop a false pass

A test with no assertion fails. Work that goes on after a test
ended fails that test. A selection that matches no test is an
error. There is no opt-out for these rules. Each one removes a
way for a test to pass when the code is wrong.

### Coverage for each test is always on

ubq records which code each test ran, in each run, and no option
turns it off. Selection by change, the lines that changed after
the last pass, the mutation check, and `ubq check` all need this
data. Because it is always there, each of these works with no
setup. The cost in time is real, and the other parts of the
design pay for it.

### Results stay in a store that answers questions

Each run writes its results to a local SQLite file. An agent asks
a question with a command (`ubq failures`, `ubq history`, `ubq
covers`) and does not run the tests again to read their output.

### A result is never reused

ubq does not skip a test because its inputs look the same. A
wrong cache hit reports a pass that did not happen. `--changed`
leaves tests out, but only when the user asks for it by name, and
the output states what did not run.

### Isolation before speed

Each test file has its own process. A faster mode that can leak
state between files gives failures that depend on the order of a
run, which are the hardest failures to debug. The tool must be
correct with no setting.

### The same result in each place

A test gives the same result on Node, Bun, and Deno, on each
machine, and with or without the background server. Where a
runtime cannot give complete coverage, the store records that.

### The project owns its tools and its choices

The package has no dependencies. The type checker, the browser
driver, the DOM, and the compiler are packages of the project, so
ubq tests with the versions that the project uses. A choice that
changes how a project works, such as a compiler in the test run
or a stop hook for an agent, belongs to the person who owns the
project. ubq names the choices and does not choose.

### Policy is a config key, not a CLI flag

A rule of the project (full coverage, no type check, the time
limit) is a key of the `ubq` object in `package.json`. An option
of the command is for what one run selects. A person does not
have to remember which rule is in which place, and each run of
the project follows the same rules.

### A feature waits for a real project that needs it

Each feature adds API or cost. ubq adds one when a real project
shows the need. Configuration follows the same rule: most
projects need none.

## How it works

### The parts

| Part | Job |
| --- | --- |
| Library | `test`, the assertions, and the fixtures. It runs the tests of one file and publishes events. |
| Events | The typed records of a run. Each other part reads or writes only these. |
| Collectors | Record the code that each test ran: source counters, or V8 coverage. |
| Sinks | Read events: the text report, the store, and the pipe to the runner. |
| Runner | Finds test files, selects tests, starts a process for each file, reads the events, and enforces time limits. |
| Store | The SQLite file, its writer, and the queries of the commands. |
| CLI | The `ubq` command. |
| Language server | `ubq lsp` reads the store for an editor. |

### The process model

Each test file runs in its own process. The tests of a file run
one at a time, in the order of the file. Files run at the same
time, in a random order. A run with a failure prints the seed of
that order, and `--seed <n>` gives the same order again. A fixed
order would hide a file that depends on a different file. The
`parallel` key with `false` runs the files one at a time, for
test files that share one server or one database. With a number or
a percentage of the CPUs, it sets the count, for tests that start
heavy processes. The count does not change with the load of the
machine: a run must be possible to repeat.

The runner starts one more test process at the same time than the
machine has CPUs, because a test that waits for a timer or a
request uses no CPU. At the root of a monorepo, the runs of the
workspaces run at the same time and share that one count of
slots.

With the `runs` key, the runner runs each entry one after the
other, each in its own process of the runner, with `UBQ_RUN` in
its environment. Each process reads the keys of its own entry, so
an entry is a usual run. The store keeps the results of each entry
apart, and the coverage check reads the coverage of all entries
after the last one.

A run of one file usually does not start a child process. The
runner loads the test file into its own process. This is the
common case in an edit loop. A Workers file, `--repeat`,
`--shard`, `--baseline`, the `retries` key, a `service` or
`posttest`, the `conditions` key, and `NODE_OPTIONS` from the
`env` key still use a child.

Each test process leads its own process group. When a file ends,
the runner kills the group, so a process that a test started and
did not stop ends too. A small guard process kills the groups
that stay if the runner itself is killed (not on Windows, which
has no process groups).

### Events and the transport

In a test process, the library publishes each event on a
`diagnostics_channel` channel, and the sinks subscribe to it. A
test process below the runner has one sink: it writes each event
as a line of JSON to file descriptor 3, with a sync write. A sync
write cannot be lost if the process ends after the write returns,
and stdout stays free for the output of the code under test. A
Deno process cannot write to a descriptor from its parent, so it
appends to a file that the runner reads. A Workers test file has a
host process that writes the events of workerd.

Only the runner writes the text report and the store. SQLite
permits one writer at a time, so many writers would wait for each
other.

A test file that runs as a plain program is its own runner. The
same text sink and store sink run in that process.

### Coverage

Each collector publishes the same `coverage` event: for each
test, a list of ranges of project files with counts. The store
and the commands do not know which collector made it.

**Source counters.** Below the runner, each runtime uses source
counters. A preload module adds a counter to each function and
each branch of each project file when the file loads. The
counters go into the original source on the same lines, so
positions and stack traces stay those of the source. The changed
text of each file is in a cache (`.ubq/counters/`) by content
hash, with the types removed for Node, so most processes load no
parser. At the end of a test, the collector reads the counts and
sets them to zero, which costs microseconds. `Function` text has
no counters: the library removes them from the result of
`toString`.

The statements after a statement that can leave its block early
(`return`, `throw`, `break`, `continue`) have their own counter.
This is at the level of statements, on purpose. In one statement,
the code after a call that throws has no counter of its own: the
report shows it as code that ran. V8 coverage has the same limit.

**V8 coverage.** On Node, a test file that runs as a plain program
has no preload, so it uses V8 precise coverage with counts, and
the store marks the file as `partial`: code that ran before the
library loaded is not complete. A snapshot of V8 at each test end
cost 0.43 ms in a real test process, which is why counters are
the default below the runner. `node --import ubqtest/preload`
starts V8 coverage before a plain program loads, and the tests of
ubq compare the two collectors with it.

**Bun and Deno.** Bun gives coverage positions in its compiled
JavaScript, not in the source, and Deno does the same. So both
use counters only, and a plain `bun test/a.test.ts` or `deno run`
records no coverage. The `bunInspectorCoverage` key turns on a
collector for a plain program on Bun that estimates the places.
It is off by default because the places can be wrong.

**Child processes.** Code of the project that runs in a process
below a test is coverage of that test. Many tests start a command
or a server, and with no such data `--changed` gives wrong
answers. Each child loads a small preload from `NODE_OPTIONS` or
`BUN_OPTIONS`, adds counters to project files, and writes its
counts to a folder of the test process each 200 ms and at its
end. The environment of a child has a tag for the test that
started it, and the name of its file has the tag. The test process
adds the counts to the `coverage` event of that test. For counts
that arrive after the test ended, it sends a second event for the
test, with `late: true`, and the store adds it to the first.

**Browser.** A page from `browser()` of `'ubqtest/browser'`
records coverage in Chromium. The ranges of a script with no
source map go to the project file at its URL path. The ranges of
a script with a source map go to the sources of the map: a range
of a source starts at the first token that the range of the
script has of that source, and ends at the last one. No parser
reads the script. A source that has a map of its own gives the
sources of that map, so a bundle of built files is coverage of
the files that a person wrote. A source in a different package of
the same git repository counts, for `ubq --changed` and `ubq
covers`. A source that changed after the build has no places in
the script: all of that file counts, and all of each built file
between it and the script, so that the change and the new build
select the test. Playwright has no coverage for Firefox and
WebKit, so a test there gives none for its page.

**Built files.** If a loaded file has a source map that names
source files of the project, its counts go to those source files.
A test of `dist/` and a test of `src/` then give the same
coverage.

**More than one environment.** One run cannot run code that is
for a different runtime or system. `ubq merge` adds the coverage
of other stores, such as those of CI jobs. A comment `// ubq: not
measured: <reason>` marks code that no test can run. The reason
is required.

`ubq uncovered` leaves out test helpers and build files, so that
an agent does not write tests for the tests.

### The store

The store is `.ubq/runs.db` in the project root. The `.ubq`
folder has its own `.gitignore`, and it is in the project, so two
git worktrees do not share state. The writer commits each 50 ms
while a run goes on, so a query during a run sees the results up
to that time.

The store keeps the results of the last 50 runs, and the last
coverage of each test from any run. It also keeps the content of
each file that has coverage, by hash, so that a later command can
find what changed. A run record has the git commit, which ubq
reads from the files of git with no `git` process. It does not
record the state of the tree: the content hashes already tell if
the code changed.

### Test IDs and selection

The ID of a test is its file path, then the names of its groups,
then its name: `test/parse.test.ts > parse > circle`. Two tests
with one name in one group are an error of the file, so each ID
is unique and stays the same from run to run. The command also
takes `file:line`.

Selection happens in the test process. The file loads, and the
tests that do not match do not run. The summary counts them.

`--failed` selects each test whose last result is a failure, and
each file whose last run had an error.

`--changed` selects tests, not files. For each file that differs
from its stored content, ubq finds the changed parts, and selects
the tests that ran a range in one of them. A test file runs all its
tests if it is new or changed, if the changed code ran while the
file loaded, or if its coverage is not complete. A test that ran
none of the changed code takes the same path through the same
code, so its result is the same. `--changed` also runs each test
that failed in its last run, because a test that stopped at a
failure has no complete coverage. A file whose syntax tree is the
same as before, with a change only in comments and white space,
selects no test: its stored coverage gets the places of the new
content.

Some files change each test, and no test loads them as code: the
configuration in `package.json`, `tsconfig.json`, the installed
packages that the lock file names (with no lock file, the
dependencies in `package.json`), and the module of the `compile` key. The store has a hash of them for each test file. If
one differs, `--changed` runs the test file whole. A JSON module that
a test process loads gets a coverage row for all of the file, on Node
and Deno: a change to it is a change to code that ran. The store has
no record of a file that a test reads with a function. ubq does not
wrap the file functions of the runtime: a test is a normal program.
The test names such a file with `markSource`, which adds the same
kind of row: all of the file, for the test that runs. With nothing to
run, `--failed` and `--changed` exit with 0: the state is good. A
change that no test runs exits with 2.

Only the test files that a plain `ubq` runs count for `--failed`,
`--changed`, and `ubq check`. After `ubq` passes with no file
changed, no command names an old failure.

### Failure checks and strict rules

| Case | Result |
| --- | --- |
| A test with zero assertions | the test fails |
| An assertion, a timer, or a rejection after the test ended | that test fails |
| The promise of a test never settles, and nothing is pending | the test fails |
| `process.env` or the working directory differs at the end | the test fails, and ubq puts the old values back. A variable of the `restoreEnv` key gets its old value with no failure |
| A module mock that replaced no import | the test fails |
| A duplicate test name | an error of the file; the other tests run |
| No test matches the selection | an error |
| The process ended before its tests did | an error of the file |

The library knows the current test through `AsyncLocalStorage`,
so a free assertion function and a late callback both find their
test. Output of the code under test becomes events of that test.

### Time limits and hang reports

A test has a time limit (5000 ms, or the `timeout` key). A timer
in the test process fails a test that waits, and the message
lists the kinds of things that the test left open. A test that
does not await cannot be stopped by a timer. It fails when it
ends, if it ended after its limit.

A loop that does not return blocks all timers of its process. So
the runner has a timer for each child. If no test end comes 2000
ms after the limit, the runner starts the inspector of the child,
reads the stack, reports the line, and stops the process. This
costs a child nothing in a normal run. A process with no runner
above it has a worker thread for the same job.

Async tracking gives the line that opened a timer or a socket,
but it makes code with many promises about 5 times slower. So it
is off in a normal run. After a run, ubq runs a test that timed
out with something open one more time, alone, with tracking on,
and prints a `HANG` block with the lines. A file whose process
did not exit after its tests runs one more time in the same way,
with all of its tests, and each line has the name of its test. A
timer with `unref()` is not in the block. ubq does this for 3
tests or files of a run at most. The `hangRerun` key turns it
off. Bun has no async tracking, so it has no such rerun.

### Output

The text sink prints nothing for a pass, one block for each
failure (20 at most, then a count), and one summary line with the
run number. The summary of a failed run has the command that
prints all failures of that run. A failure block of a test that
passed in an earlier run names the lines that the test ran then
and that are different now.

With `CI` set, stdout is all that a reader has, so the sink
prints each failure and all captured output. In GitHub Actions,
each failure is also an annotation. Color is only for a terminal.
A person at a terminal gets one line of progress on stderr, with
the counts of `ubq status`. The run removes it at its end. An
agent does not get it: a pipe is not a terminal, and an agent
that gives its commands a terminal sets a variable that ubq
knows.

| Exit code | Meaning |
| --- | --- |
| 0 | no selected test failed (a skip is not a failure) |
| 1 | a failure, a file error, a type error (with `"typecheck": "warn"`, only one in a file of type tests), or uncovered code with `"coverage": "full"` |
| 2 | no test file or no test matched (in a run of more than one file, a file with no test that matches is an error: 1) |
| 4 | an error in the command or the configuration |

### Module mocks

`mockImport` gives a module with some of its dependencies
replaced. It uses the module hooks of the runtime
(`module.registerHooks` on Node and Deno, `Bun.plugin` on Bun),
with no change to the source and no hoisting. A mock is partial:
each export that it does not name is the real one. The mock of a
name that the runtime cannot resolve or load is the full module.
Only the
mocked modules and the modules on a path of imports to a mock are
new instances. With `{ fresh: true }`, each module of the project
that the modules under test import is new. A module under test that imports no mock is the
one that the test file has. ubq finds those paths from the text
of the imports, which is fast. An import statement that starts a
line counts as it is. Each other text that looks like an import,
such as `import('x')` in a type or a comment, counts only if the
parser finds the import. For the few files of an instance, the
parser gives the imports, so a string there stays as it is.

Two limits are on purpose. A mock does not go into a package of
`node_modules`: a test that needs that makes an instance of the
package with the mock, and gives it as the mock of the package. A
linked package of a workspace has its real path outside
`node_modules`, so it is project code, and a mock goes into it.
The hooks stay for the life of the test process: the process runs
one test file, and an instance can import a module at any time.

### The type check

If the project has `tsconfig.json` and the `typescript` package,
each run starts `tsc --noEmit --incremental` at the same time as
the tests, for each `tsconfig.json` from a test file up to the
root. A type error fails the run. The cost in wall time is small
because the checker runs next to the tests and keeps its data in
`.ubq/types/`. ubq gives the checker a config that extends the
`tsconfig.json`, with the test files of the run, the declaration
files, and the files of type tests as its files: the checker
reads those and what they import, not each file of a large
repository. A run of a selection fails only for the type
errors of the files that it used, and counts the others in its
summary. The `typecheck` key makes type errors warnings
(`"warn"`), but not those of a file of type tests, or turns the
check off (`false`). There is no list of
known type errors: in `.ubq/` it would be different on each
machine.

### Runtimes

| | Node | Bun | Deno | workerd |
| --- | --- | --- | --- | --- |
| A test file runs in | a process | a process | a process | one workerd, below a Node host process |
| Coverage below the runner | counters | counters | counters | counters |
| Coverage of a plain program | V8, partial | none, or an estimate | none | does not apply |
| Events | fd 3 | fd 3 | a file | through the host |
| Hang rerun | yes | no | yes | no |

On Node, TypeScript runs with its types removed and no other
change. The preload also finds `./a.ts` for an import of `./a.js`
or `./a`, as a bundler does, so a project does not have to change
its imports first. For syntax that Node cannot erase, and for
JSX, the `transform` key names a compiler of the project. Only a
project with the key pays for it.

A test file that the `workers` key selects runs in workerd with
the bindings of a wrangler config, because a test of a Worker is
worth most in the real runtime. Front-end tests use the `Page` of
Playwright with Chromium, Firefox, or WebKit, started from the test
process. A run has one browser, and the `runs` key gives a run for
each browser: the results need no second form. Component
tests get the DOM of jsdom or happy-dom from the `dom` key, before
the test file loads.

### The background server

`ubq server` is optional. It keeps 8 test processes that are
started and wait for a test file, and it makes the cache entry of
a source file when the file changes. A runner that finds the
server asks it for a process for each test file.

The server gives out test processes. It does not run tests, keep
results, or load a file of the project. The runner is the same
process and the same code with and without the server, and only
the start of a test process differs. So the output, the exit
code, and the store are equal by construction.

The server gives out a process only if the environment of the
runner equals the environment that the process started with. It
stops if the runtime or the version of ubq differs, and after 30
minutes with no use. Its socket is in `.ubq/`, with access for
its user only, so two worktrees have two servers. Windows has no
socket file. The server has a named pipe with a random name
there, and a file in `.ubq/` has the name. A user who cannot read
the project folder cannot find the pipe, and cannot make a pipe
that a runner connects to.

The gain is for small runs, `--repeat`, and `ubq mutate`. A run
of many files is not faster: the server must start a new process
for each one that it gives out.

### The mutation check

`ubq mutate <file>` makes one small change to the file at a time,
runs the tests that ran the changed code, and lists each change
that no test failed for.

- The file on disk does not change. The load hook of each test
  process makes the change, also in a process that a test starts.
  A check that stops in the middle leaves nothing to put back.
- The check writes no run to the store. A failure there is not a
  failure of the project.
- The exit code is 0, also with survivors. Some changes cannot
  make a test fail, and an exit code of 1 would tell an agent to
  change code that is correct.
- The time limit of a test is 10 times its last time, and 1000 ms
  at the least, because a change can make a loop that does not
  end. A change that only a crash or a time limit kills runs one
  more time.

### `check` and `review`

`ubq check` runs no test. It reads the store and the files, and
tells if the last result of each test is a pass on the code as it
is now: no run in progress, no failed test, no test that
`--changed` selects, no type error, and no changed line that ran
in no test. Each problem names its command. An agent can report a
`pass:` line from before its last edit, and this command finds
that. `ubq check --hook` gives the same answer in
the form of a stop hook of a coding agent, and blocks one time
for each different report.

`ubq review` lists the changes to the tests that a person must look
at: a removed test, a new skip, fewer or changed assertions, a changed
snapshot, an assertion that cannot fail, a new `not measured` comment.
It reads the source at the base commit and now. For a file that had
the tests of a different tool at the base, it compares the assertions
with those that `ubq convert` makes from the old file. The command
always gives the same text, so each difference is a change by hand. An
agent that must make tests pass can make a test weaker, and such a
change is short in a diff.

### Speed

The goal is that a CI run is never near a time limit and the
edit loop has no wait. `npm run bench` times ubq on a suite of
200 files next to other tools. `npm run bench:tools` runs 20 test
files with ubq, vitest, ava, tape, and mocha in a container with
a fixed budget, and `bench/README.md` has its results.

- The start of the runtime for each test file is the largest
  cost: about 30 ms for Node, of the 47 ms of a small test
  process. This is the price of isolation, and the design accepts
  it.
- Of the tools in that benchmark that isolate each file, ubq used
  the least CPU time, with coverage on.
- `ubq <file>` took 0.06 s there, because one file runs in the
  process of the runner.
- `--changed` and the store do the most for the edit loop.

A tool that starts a process for each file cannot be as fast as
`bun test`, which runs all files in one process.

## What ubq does not do on purpose

- **No option to turn coverage off.** The commands that select
  and check need the data in each run.
- **No result cache.** A wrong hit is a pass that did not happen.
- **No worker threads, no shared process, and no tests of one
  file at the same time.** Each of these is faster and isolates
  less. Coverage for each test also needs the tests of a process
  to run one at a time.
- **No tests before a command asks.** The server does not run
  tests by itself. A result from before the command is a cached
  result. `ubq --watch` is a command of a person: it runs `ubq
  --changed` now, and again after each change to a file.
- **No server that starts by itself.** A test run that leaves a
  process behind is a surprise, and in CI it is an error.
- **No MCP interface and no HTTP interface.** A command needs no
  setup in the agent, and it uses context only when it runs. HTTP
  needs a port, which is open to each user of the machine.
- **No reporter option and no TAP output.** A program reads the
  store. A CI tool that reads JUnit XML gets it from `ubq show
  --junit` or the `junit` key.
- **No config file, and no CLI flag for a policy.** JSON in
  `package.json` has no logic, and each tool can read it.
- **No plugins, and no bundler.** ubq tests the code that is in
  the repository. The `transform` key is only for syntax that
  Node cannot run. The `compile` key is for a file that no
  runtime can load, such as a `.svelte` file. The `alias` key is
  for an import name that only the bundler of the project knows.
- **No download in a test run.** `ubq browser install` is a
  separate command.
- **No check of globals or listeners after a test.** Libraries
  set globals and add listeners at their first call, so the check
  would fail tests that did nothing wrong.
- **No command that runs each runtime.** A CI matrix runs `ubq`
  on each one, and `ubq merge` joins the coverage.
- **No repeats of `--repeat` at the same time.** Two processes of
  one test file at the same time can fail for that reason only: a
  port, a file. A flaky result from the tool is worse than a slow
  one.
- **No list of the tests that only one run of `ubq diff` has.**
  The store cannot tell a test that is gone from a test that the
  run did not select. `ubq diff` gives the counts. `ubq review`
  lists the removed tests, from git.
