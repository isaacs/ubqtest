# Events

This page is the wire format of ubq: the events that a test
process sends, and that the runner reads. Read it if you evaluate
the tool, or if you write a tool that reads its data. The design
is in [design.md](design.md). The tables that the events become
are in [store.md](store.md).

The types in `src/events.ts` are the exact reference. Each field
has a comment there. This page gives the model and the rules.

## Model

A **test process** runs one test file. The test library publishes
each event in that process on the `diagnostics_channel` channel
`ubq.event`. One of two parts of the library listens:

- If the runner started the process (`UBQ_CHILD` is set), the
  pipe sink writes each event to the runner.
- If the file runs as a plain program (`node test/parse.ts`), the
  process has the runner role itself. It adds the events of a run
  and gives all events to its sinks in the same process.

The **runner role** makes one **run stream** from the events of
all test files. It gives each event to each sink. A sink is a
function that takes one event (`Sink` in `src/events.ts`). The
sinks are the text on stdout, the store, and the status file. So
the sinks have the same input from the `ubq` runner and from a
plain program.

## Transport and framing

A test process writes each event as one JSON object on one line,
with `\n` at the end. The text is UTF-8.

| Runtime | Where the test process writes |
| --- | --- |
| Node, Bun | file descriptor 3, a pipe from the runner |
| Deno | the file that `UBQ_EVENTS` names. The runner reads the file while it grows, then removes it. |
| workerd (Workers tests) | The Worker sends groups of JSON lines to a host process. The host writes them to file descriptor 3. |

Each write is a sync write, one event for each write. An event
that the process wrote is not lost if the process dies after it.
If a write fails, the process stops its writes: the runner went
away.

Stdout and stderr of the test process do not carry events. The
library captures what the tests write there, and sends it as
`output` events. For text that arrives on the two real streams,
the runner makes an `output` event with no `id`.

## Streams

A test process writes a **file stream**:

```
file-start
  coverage            (code that ran while the file loaded)
  test-start
    output ...
  test-end
  coverage            (code that ran in that test)
  ...
  late-failure ...
  file-error ...
file-end
```

The runner role writes a **run stream**:

```
run-start
  <file stream> exit
  <file stream> exit
  ...
  hang ...
  type-error ...
run-end
```

## Events

`FileEvent` in `src/events.ts` is the set that a test process
writes. `RunEvent` is the set that the runner role writes.

| Event | Written by | Fields |
| --- | --- | --- |
| `run-start` | runner role | `v`, `run?`, `time`, `command`, `cwd`, `runtime` (`name`, `version`), `platform`, `arch`, `ci`, `commit?`, `seed?`, `shard?` |
| `file-start` | test process | `v`, `file`, `pid`, `coverage` (`full`, `partial`, or `none`) |
| `test-start` | test process | `id`, `timeout` (milliseconds), `at?` (the `test()` call, or the call in the test file of a wrapper function that calls `test()`) |
| `test-end` | test process | `id`, `status` (`pass`, `fail`, or `skip`), `ms`, `asserts`, `failure?`, `reason?` (for `skip`), `kept?`, `repeat?` (`runs`, `fails`) |
| `late-failure` | test process | `id`, `failure` |
| `output` | test process, runner role | `file`, `id?`, `stream` (`stdout` or `stderr`), `text`, `print?` |
| `coverage` | test process | `tfile` (the test file), `id?`, `late?`, `files` (each: `file`, `ranges`) |
| `file-error` | test process, runner role | `file`, `failure`, `repeat?`, `flaky?` |
| `file-end` | test process | `file`, `unselected`, `ids?`, `updated?` |
| `exit` | runner role | `file`, `code`, `signal` |
| `hang` | runner role | `id` (the test that timed out, or the file whose process did not exit), `opened` (each: `type`, `at`, `test?`) |
| `type-error` | runner role | `code`, `message`, `at?`, `other?`, `warn?` (`true` with `"typecheck": "warn"`: the error does not change `code` of `run-end`) |
| `run-end` | runner role | `ms`, `pass`, `fail`, `errors`, `skip`, `unselected`, `flaky?`, `types?`, `otherTypes?`, `uncovered?`, `full?`, `ranges?`, `code` |

A `?` marks a field that can be absent.

A `Location` (`at`, and each item of `stack`) has `file`, `line`,
and `column`. The path is from the project root, with `/`
separators. Lines and columns start at 1.

A `Failure` has `kind` and `message`. It can have `at`, `stack`,
`assertion`, `actual`, `expected`, `diff`, `undefinedKeys`,
`pending`, `opened`, and `since`. The values of `kind` are
`assert`, `error`, `timeout`, `no-assertions`, `not-awaited`,
`cleanup`, `late`, `never-settled`, `leak`, `not-failed`, and
`no-tests`.

`coverage.files[].ranges` is a flat list of numbers, three for
each segment: start offset, end offset, count. The segments do
not overlap. A count of 0 marks code that did not run.

## Rules

1. **`type` names the event.** Each line is one JSON object.
2. **`file-start` is the first event that a test process writes,
   and `file-end` is the last.** Only an `output` event with no
   `id`, from code that ran while the file loaded, can come
   before `file-start`. `run-start` is the first event
   of a run, and `run-end` is the last.
3. **Events of one file keep their order.** Events of different
   files can mix in a run stream, because files run at the same
   time. Thus `output`, `coverage`, `file-error`, and `exit` name
   their test file, and a test ID starts with it.
4. **A test that runs has one `test-start`, then one `test-end`.**
   A skipped test has the two events. A test that the selection
   left out has none, and `file-end.unselected` counts it.
5. **Tests of one file run one at a time.** One `test-end` comes
   before the next `test-start` of that file.
6. **A passing assertion has no event.** `test-end.asserts` has
   the count.
7. **A `test-end` has at most one failure:** the first one of the
   test. A problem that comes after the end of the test is a
   `late-failure`. A test has at most one `late-failure`, and
   only if its `test-end` had no failure. A reader must change
   the status of that test to `fail`.
8. **A `coverage` event has the code that ran after the last
   `coverage` event of that process.** One with no `id` is for
   code that ran outside a test, such as while the file loaded.
   One with an `id` comes after the `test-end` of that test. A
   process sends no `coverage` event if no code is in it. A test
   can have a second event, with `late: true`: the code that a
   child process of the test ran after the test ended. A reader
   adds it to the first.
9. **An `output` event with no `id` is text from outside a
   test.** It can come at any place in the file stream, also
   before `file-start`.
10. **The test process makes the text of values.**
    `failure.actual`, `failure.expected`, and `failure.diff` are
    text.
11. **`stack` holds frames of user code only,** innermost first.
12. **A file stream can end with no `file-end`:** the process
    died. Then the runner role writes a `file-error` for the
    file. If the runner stops a file (a test that blocks its
    thread, or a time limit of the run), the runner role writes
    the `file-error` and the `file-end`. For a test that blocks
    its thread, it first writes a `test-end` with a `timeout`
    failure for that test. It drops later events of that
    process.
13. **`exit` comes after all other events of its file,** one for
    each test process.
14. **`hang` and `type-error` events come after the events of the
    test files,** `hang` first.
15. **The runner role adds `failure.since`** from the store,
    before the sinks get the event. A test process does not write
    it.
16. **A run with `--repeat` has one `test-end` for each test
    also.** The runner makes it from the repeats: the events of
    the first failure, or of the last repeat if the test did not
    fail. `repeat` has the count of the repeats and the count of
    the failures.
17. **A run with the `retries` key has one `test-end` for each
    test also.** The runner sends the events of a file after its
    last retry. For a test that ran more than one time, `repeat`
    has the counts. If one of its runs passed, the status is
    `pass`, and `failure` and the `output` events are those of the
    first failure. If a file had an error and a retry had none,
    the `file-error` has `flaky: true`, and the run does not count
    it as an error.

## Test IDs

A test ID is the file, the groups, and the name, with ` > `
between them:

```
test/parse.ts > parse > circle
```

- The file is the path from the project root, with `/`
  separators.
- A ` > ` in a test name or a group name is ` \> ` in the ID:
  `test/a.test.ts > a \> b > x \> y`.
- A name must be unique in its group. For a second test with the
  same ID, the file has a `file-error`.

The part before the first ` > ` is always the test file.

## Version

`EVENT_VERSION` in `src/events.ts` is 1. It is the field `v` of
the first event of each stream: `run-start.v` and `file-start.v`.
Other events do not have it. The version changes when an event
loses a field or a field changes meaning. A new event or a new
optional field does not change it.

The code has no rule for an unknown event or an unknown field,
and the runner does not check `v`. A test process and its runner
are from the same copy of the package. The text sink and the
store select by `type`, and do nothing for a type that they do
not know.

## Example

The file stream of `test/parse.ts`, with one test that passes and
one that fails:

```json
{"type":"file-start","v":1,"file":"test/parse.ts","pid":87531,"coverage":"partial"}
{"type":"coverage","tfile":"test/parse.ts","files":[{"file":"test/parse.ts","ranges":[0,55,1,55,89,0,89,107,1,107,165,0,165,256,1]}]}
{"type":"test-start","id":"test/parse.ts > circle","timeout":5000,"at":{"file":"test/parse.ts","line":3,"column":1}}
{"type":"test-end","id":"test/parse.ts > circle","status":"pass","ms":0.23433300000000656,"asserts":1}
{"type":"coverage","tfile":"test/parse.ts","id":"test/parse.ts > circle","files":[{"file":"test/parse.ts","ranges":[55,89,1]}]}
{"type":"test-start","id":"test/parse.ts > square","timeout":5000,"at":{"file":"test/parse.ts","line":7,"column":1}}
{"type":"output","file":"test/parse.ts","id":"test/parse.ts > square","stream":"stdout","text":"side 3\n"}
{"type":"test-end","id":"test/parse.ts > square","status":"fail","ms":0.43983300000000725,"asserts":1,"failure":{"at":{"file":"test/parse.ts","line":9,"column":10},"kind":"assert","assertion":"equal","message":"expected values to be equal","stack":[{"file":"test/parse.ts","line":9,"column":10}],"actual":"3","expected":"2","diff":"actual:   3\nexpected: 2"}}
{"type":"coverage","tfile":"test/parse.ts","id":"test/parse.ts > square","files":[{"file":"test/parse.ts","ranges":[107,165,1]}]}
{"type":"file-end","file":"test/parse.ts","unselected":0}
```

In a run stream, `run-start` comes before these events. After
them come an `exit` event for the file, and then `run-end`.
