# Configuration

The goal is as little configuration as possible. Most
projects need none.

## What ubq runs with no configuration

`ubq` with no arguments runs each file in the project whose name
ends in `.test.ts`, `.test.mts`, `.test.cts`, `.test.tsx`,
`.test.js`, `.test.mjs`, `.test.cjs`, or `.test.jsx`.

The project is the folder of the nearest `package.json` at or
above the working directory. The search leaves out:

- `node_modules`
- folders whose names start with a dot
- folders that have their own `package.json`. Such a folder
  is a different project, with its own run store. Examples: a
  package of a monorepo, a folder of experiments, a fixture
  project.
- with no `include` key, the `dist` folder of the root. A
  build of the test files there is a second copy of each test.

A file that is an argument always runs: `ubq any/file.ts`. A
folder that is an argument runs the test files of the project
that are in it. A folder that is a different project is an error.

## The `ubq` key of `package.json`

```json
{
  "ubq": {
    "include": ["test/**/*.ts"],
    "exclude": ["test/helpers/**"],
    "timeout": 10000
  }
}
```

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `include` | list of glob patterns | the `.test.` name pattern | Replaces the name pattern. Paths are from the project root. A pattern that starts with `../` names the test files of a different package, such as `"../node-integration-tests/suites/**/test.ts"`: this package runs them, and the path in the output and in the store is from its root. The store also has the coverage of the files of that package (the nearest folder with a `package.json` from the start of the pattern), so `ubq --changed` runs the tests that ran a changed file there, and `ubq mutate ../b/src/x.ts` changes a file there. If that package is in the git repository of this one, `ubq mutate --diff` also changes its changed lines. The reports (`ubq uncovered`, the `coverage` check, the LSP) list only the files of this package. The type check uses the tsconfig of this package, as with vitest. |
| `exclude` | list of glob patterns | none | Files that are not test files, after `include`. |
| `helpers` | list of glob patterns | `**/{test,tests,__tests__}/**` | Test helpers: files that are part of the tests and are not test files, such as a setup module or the scenario of an end-to-end test. `ubq uncovered` leaves them out, and `ubq mutate --diff` does not change them. The list replaces the default. An empty list means that no file is a helper. A test file is never a helper: `include` and `exclude` choose the test files, and this key is for the other files that the tests load. `ubq uncovered` names the helpers that it leaves out. |
| `build` | list of glob patterns | `dist/**`, `scripts/**`, `**/*.config.{ts,js,mts,mjs,cts,cjs}` | Files that are not source of the program: the output of a build, and the tools of the build. `ubq uncovered` and the `since` line of a failure leave them out, and `ubq mutate --diff` does not change them. The list replaces the default. An empty list means that each file is source. A built file with a source map gives its coverage to the source files that the map names. |
| `timeout` | number | 5000 | The time limit of a test in milliseconds, if the test and its groups set none. |
| `retries` | number | 0 | How many times a test that failed runs again, at most. Each retry is a new process with only the tests of the file that failed, right after the file. If a retry passes, the test is a pass. The run prints the first failure in a `FLAKY` block, and the last line counts the flaky tests. If the file has an error that belongs to no test, such as a process that ended, all the selected tests of the file run again. `ubq --repeat` and `ubq mutate` have no retries, and so does a test file that runs as a plain program (`node test/a.test.ts`). It is a key for all tests of the project, or of an entry of `runs`, and not an option of a test. |
| `hangRerun` | boolean | true | `false` turns off the rerun of a test that timed out with something open, and of a file whose process did not exit. Bun has no rerun. |
| `bunInspectorCoverage` | boolean | false | `true` records coverage for a test file that runs as a plain program on Bun (`bun test/foo.ts`). The places are a guess and can be wrong. If the Bun version gives no places, the run says so on stderr. |
| `browser` | object | none | For tests that use `'ubqtest/browser'`. Each part is optional, and `command` needs `url`. `type`: `"chromium"` (the default), `"firefox"`, or `"webkit"`. A test reads it as `browserName` from `'ubqtest/browser'`. Only Chromium records coverage of the code that a page runs. `launch`: the options of `launchServer` of Playwright, such as `{ "channel": "chromium" }`. `url`: the base of `page.goto('/path')`. `command`: the shell command that starts the server at `url`, or a list of commands if the tests need more than one server. `ubq` runs each from the project root for each run, if nothing answers at `url`, waits for an answer at `url`, and stops them after the run. `timeout`: how long the servers have to answer, in milliseconds. The default is 60000. `trace`: with `true`, a failed test keeps a Playwright trace of each page in `.ubq/traces`, and the failure names the file. `pageErrors`: with `"allow"`, an error that a page does not catch fails no test. A test reads `url` as `baseURL` from `'ubqtest/browser'`. Its output is in `.ubq/browser-server.log`. With no `url`, a page loads the files of the project from the disk. |
| `parallel` | boolean, number, or percentage | `true` | How many test files run at once, at most. `true`: the count of the CPUs, plus one. A number, such as `4`: that count, also if it is more than the CPUs. A percentage, such as `"50%"`: that part of the CPUs, rounded down, and 1 at least. Use one of the two for tests that start heavy processes. `false`, or `1`: the test files run one at a time, for test files that share something, such as one server or one database. The tests of a file always run one at a time. `UBQ_PARALLEL` in the environment, with one of the same values (`UBQ_PARALLEL=2`, `UBQ_PARALLEL=50%`), replaces the key for one run, such as on a small CI machine. An empty value keeps the key. A value of a different form is an error (exit code 4). ubq does not change the count when the machine is busy. `ubq mutate` uses the same key and variable: with none, it runs one test file for each CPU. `ubq convert` writes the key from a vitest config. |
| `baseline` | string | none | A command that `ubq --baseline <commit>` runs in its checkout of the commit, before the tests. The checkout has only the files of the commit: use the command for a build, or to copy a file such as `.env`. If the command fails, the run stops with exit code 4. |
| `workers` | list of objects | none | Test files that run in workerd, the runtime of Cloudflare Workers. Each object has `config` (required: the path of a wrangler config, from the project root) and `include` (required: glob patterns of test files, from the project root). `vars` (optional) is an object of test values for vars: they go on top of the `vars` of the wrangler config. The values of `.dev.vars` and `.env` are not read. A test file that matches gets the bindings of that config. A file must also be a test file by the `include` and `exclude` keys of this table. The first object that matches a file wins. The project must have the `wrangler` package. |
| `define` | object | none | Global values that the source reads, as the `define` of vite gives them. Each key is a global name, and each value is a JSON value: `{ "__DEBUG_BUILD__": true }`. A test process of Node, Bun, or Deno sets each one on `globalThis` before the test file loads. A test file that runs as a plain program sets them when it loads `ubqtest`, so it must import `ubqtest` before the source. ubq does not put the value in place of the name in the source, as vite does: `typeof` of the name differs, and code in an `if (__DEBUG_BUILD__)` block stays. `ubq convert` writes the key from a vite or vitest config. |
| `transform` | `"typescript"` or `"swc"` | none | The compiler for source that Node cannot run with only its types removed: a decorator, an `enum`, a parameter property, and the JSX of a `.tsx` or `.jsx` file. The `typescript` package (version 5 or 6) or the `@swc/core` package of the project makes the JavaScript of each TypeScript file and each JSX file of the project, with the options of the `tsconfig.ubq.json` or `tsconfig.json` of the folder of the file. The JavaScript is in the cache of `.ubq/counters/`, so a file is compiled one time for each change. `ubq convert --transform=<name>` sets the key. Bun and Deno do not read it. |
| `compile` | path of a module | none | A module of the project, from the project root, such as `"./test/compile.ts"`. Its default export is a function `(source, file)` that returns the code of a file, or `undefined` for no change. `file` is the path from the project root. A test process calls it for each file of the project that it loads, before the counters of coverage go in, and for no file of a package. For a `.ts` or `.js` file, the result is source of the same kind. For each other file, such as `.tsx`, `.jsx`, or `.svelte`, the result is the JavaScript of an ES module: Node and Deno then load a file that they cannot load themselves. On Bun, the function gets only JavaScript and TypeScript files. Coverage has the places of the result, so a function that keeps each position of the source gives the places of the source. ubq loads the module with `require`: it has no `await` at the top level, and the function does not return a promise. The module and what it imports run as they are. `ubq --changed` runs each test again after a change of the module, and a change only in comments is then a change. `ubq doctor` has no question about JSX files and no FIX for a file that Node cannot load. With the `transform` key, the compiler of that key gets the result. A test file that runs as a plain program does not get the function. |
| `decoratorVersion` | `"2022-03"` or `"2023-11"` | `"2023-11"` | With `"transform": "swc"`, the version of the decorators proposal that swc compiles a decorator of JavaScript to. A decorator of JavaScript is one in a file whose tsconfig does not set `experimentalDecorators`. The default is the version that `tsc` implements. `"2022-03"` is an older draft: a field gets its value after the initializers of its decorators run, not before. A change of the key compiles each file again. `"transform": "typescript"` does not read it. |
| `env` | object | none | Values of the environment for each test process, as `test.env` of vitest gives them: `{ "MODE": "dev" }`. Each value is text. A test process sets them before the test file loads, and a test file that runs as a plain program sets them when it loads `ubqtest`. A value of the key is before a value of the shell with the same name, so a test has the same result on each machine. `NODE_OPTIONS` is different: ubq adds the value of the key to the value of the shell, and the runner starts each test process with it. A Bun test process gets each export condition of the value (`--conditions=x`, `-C x`) in `BUN_OPTIONS`, and a Deno test process in `DENO_CONDITIONS`. A test file that runs as a plain program does not get it: the process started before ubq read the key. `ubq convert` writes the key from a vitest config. |
| `conditions` | list of names | none | Export conditions for the imports of each test process, such as `["browser"]` or `["workerd", "worker"]`, as `resolve.conditions` of vite. A Node test process gets each one as `--conditions=<name>` in `NODE_OPTIONS`, after the value of the `env` key. A Bun test process gets them in `BUN_OPTIONS`, and a Deno test process in `DENO_CONDITIONS`. A process that a test starts gets them too. A test file that runs as a plain program does not: give it the option on the command line. |
| `alias` | object | none | Import names, and the module that each one loads, as `resolve.alias` of vite and the `paths` of a tsconfig give them: `{ "$lib/*": "./src/lib/*", "solid-js": "solid-js-2" }`. A name has one `*` at most, and its target has the text of the `*` in the place of its own `*`. A target that starts with `./` is a path from the project root. A different target is a name that the runtime finds, such as a package. The first entry that matches wins. On Node and Deno, a resolve hook of the test process applies the key to each import, also in a package. On Bun, ubq writes the target into each import of a project file, and a name with no `*` also works in a package. `mockImport` replaces a module that an import with such a name loads. `ubq doctor` reads the key to find the files that the tests import. The type checker does not read it. A test file that runs as a plain program does not get it. |
| `restoreEnv` | list of names | none | Environment variables that a test can leave changed. A test that changes a different variable and does not put it back fails. For a variable of this list, the old value comes back after each test, with no failure. It is for a variable that the code under test sets, such as `NODE_ENV` in a build. For a variable that the test sets, use `env()`. |
| `coverage` | `"full"` | none | A run of all tests fails if code ran in no test: the ranges that `ubq uncovered` lists, with no test helper, no build file, and no range with a `ubq: not measured:` comment. The summary has the count, and the exit code is 1. The output lists the ranges if there are fewer than 5. A longer list is only in `ubq uncovered`. A run of some tests (files, test IDs, `--failed`, `--changed`, `--exclude`, `--shard`) does not check. `UBQ_COVERAGE=null` in the environment turns the check off for one run. It is the full coverage of tap. |
| `dom` | object | none | The DOM of test files, as `environment` of vitest gives it. `package` (required): `"jsdom"` or `"happy-dom"`, a package of the project. `include` (optional): glob patterns of the test files that get the DOM, from the project root. With none, each test file gets it. `url` (optional): the address of the page. The default is `http://localhost:3000/`. A test process of Node or Bun makes the DOM before the test file loads, and puts each name of the window on `globalThis`. A name that the runtime has stays, but for the names that an element needs from its own window, such as `Event` and `AbortController`. In such a file the four hooks are also globals: Testing Library gives its cleanup to a global `afterEach`. Not on Deno, and not for a file of the `workers` key. `ubq guide dom` has the rules. |
| `junit` | string | none | A path from the project root, such as `"results.xml"`. After each run, ubq writes the JUnit XML of the run to the file, as `ubq show --junit` prints it. The file has only the tests of the last run: a run of one file gives a report of one file. |
| `pretest` | string | none | A command that runs to its end before the tests of a run start. It runs in a shell, in the project root. If it fails, no test runs: the run shows its output, and the exit code is 4. A run with no test to run does not run it. |
| `service` | string | none | A command that runs while the tests run, such as a server. It runs in a shell, in the project root, after `pretest`. It is ready when it writes its first line to stdout: each test process gets that line, with no newline, in `UBQ_SERVICE_OUTPUT`. If it writes no line in 30 seconds, or ends before it writes one, no test runs, and the exit code is 4. If it ends before the tests end, the run shows a warning with the last lines of its output. Its stdout and stderr are in `.ubq/service.log`. After the tests, ubq sends SIGHUP to it and to the processes that it started, then SIGTERM after 1.5 seconds, then SIGKILL after 1.5 more seconds. On Windows, ubq stops them with no signal. Each run starts its own service, also with `ubq server`. |
| `posttest` | string | none | A command that runs after the tests of a run and after the service stops, such as `docker compose down`. It runs also if a test or `pretest` failed, and also after Ctrl-C. If it fails, the run shows its output, and the exit code is 4. |
| `runs` | list of objects, or the path of a module | none | Runs of the tests, each with its own files, environment, and time limit, as the `projects` of vitest. Each object has `name` (required: unique, with letters, digits, `_`, `-`, and `.`), and `include`, `exclude`, `env`, `conditions`, `timeout`, `retries`, and `browser` (optional). A path, such as `"./ubq-runs.ts"`, names a module from the project root whose default export is the list, for a list that code computes. ubq loads the module with `require` in each process of a run, so it has no `await` at the top level, and it gives the same list each time. `ubq --changed` runs each test again when the list is different. The top-level keys are the default of each entry: a key of the entry replaces the top-level key, and its `env` and `browser` add to the top-level ones. `ubq` runs each entry, one after the other, each in its own process, with the same arguments: a file, a test ID, `--failed`, `--changed`, and `--shard` work in each entry. A file argument runs only in the entries whose files include it. After the last entry, one line has the count of the entries that passed, and the sum of their test counts: `runs: 2 passed. Total: 40 tests`. `ubq --run <name>` runs one entry. Each entry has its own results in the store, and a rerun line names the entry: `ubq --run bun test/a.test.ts:12`. `ubq failures` shows the last run of each entry, and `ubq show` and `ubq history` name the entry of each result. `ubq mutate` runs each test in its entry, and `ubq mutate --run <name>` checks one entry. The `pretest`, `service`, and `posttest` commands run for each entry. The `junit` file of an entry has its name: `results.bun.xml`. So has each snapshot file: `ubq-snapshots/test/a.test.ts.bun.snap`. An entry with no such file reads `ubq-snapshots/test/a.test.ts.snap`. The `coverage` check is for the coverage of all entries, after the last one. |
| `typecheck` | boolean or `"warn"` | `true` | `true`: a type error fails the run. `"warn"`: the run prints the type errors on stderr and does not fail for them, and `ubq check` does not report them. A type error in a file of type tests (`*.test-d.ts`) still fails the run. `false`: a run does not check the types, and the project runs its type checker as a separate step. It is a key and not an option of the command: it is a rule of the project, and a project would put the option in its `test` script. `ubq convert` writes `"warn"` if the type checker finds more than 5 errors after the conversion. The old form of `false` is `"skipTypecheck": true`. It still works if there is no `typecheck` key. |

Rules:

- A key that is not in the table is an error (exit code 4), but for the old `skipTypecheck` key. The
  message lists the keys.
- A value of the wrong type is an error (exit code 4). The message
  gives an example of a correct value.
- The three always-left-out folders above stay left out with
  `include`.
- Patterns have no `!` negation. Use `exclude`.
- There is no config file. Only `runs` and `compile` can name a module. JSON has no
  logic, each tool can read it, and ubq reads `package.json` in
  any case.

Source: `src/config.ts`. Tests: `test/select.test.ts`.

## A key from the environment

A variable of the environment replaces a key for one run:
`UBQ_<KEY>`, with the name of the key in upper case and `_` before
each upper case letter of it (`UBQ_HANG_RERUN` for `hangRerun`).
It is for a job of CI that must differ from the configuration,
such as jobs that do not check the types because a different job
does: `UBQ_TYPECHECK=false`.

The keys are those whose value is not a list or an object:
`timeout`, `retries`, `hangRerun`, `bunInspectorCoverage`,
`baseline`, `transform`, `compile`, `decoratorVersion`,
`typecheck`, `skipTypecheck`, `coverage`, `junit`, `pretest`,
`posttest`, `service`, and `parallel`. `UBQ_PARALLEL` takes only
the values of the `parallel` row: `null` and a value in quotes
are errors.

The value is JSON (`false`, `30000`, `"warn"`), or text if it is
not JSON or if the key does not take that JSON value (`warn`,
`results.xml`). `null` removes the key: `UBQ_COVERAGE=null`. An
empty value changes nothing. A value that the key does not take
is an error (exit code 4). A key of an entry of `runs` replaces
the top-level key, also one from the environment. `ubq failures`
and `ubq show` name these variables if they differ from the run
before.

## A monorepo

At a project root that has `workspaces` in its `package.json`, or
`packages` in a `pnpm-workspace.yaml`, and no test files of its
own, `ubq` runs the command in each
workspace (`ubq`, `ubq --failed`, `ubq --changed`). The workspaces
run at the same time. Their test files share the slots of
one run: the count of the CPUs, plus one, or the count of the
`parallel` key of the root or of `UBQ_PARALLEL`. The variable does
not replace the key of a workspace: a workspace with `"parallel":
false` still runs its files one at a time. A type checker holds a
slot too. The output of each workspace is in the order of the list:
the first workspace that has not ended prints as it runs, and the
others wait. Each workspace is a project with its own store, and
the paths in its report are from its own folder. The last line
is `workspaces: 3 passed`, or `workspaces: 1 of 3 failed:
packages/b. Run ubq in the folder of a workspace for its tests.`
A workspace with no tests does not count.

For a question about stored runs, or for one test, run `ubq` in
the folder of the workspace.
