// The public API.
import { startCapture } from './capture.ts'
import { setDefines } from './config.ts'
import { startCoverage } from './coverage.ts'
import { setDom } from './dom.ts'
import { type Files, makeTestdir } from './fixtures.ts'
import { startPlain } from './plain.ts'
import { startPipe } from './sink-pipe.ts'
import { setUpdate } from './snapshot.ts'
import { currentFile, libraryLoaded, setCollector } from './test.ts'

export { any } from './any.ts'
export {
  assert,
  type Assert,
  type EventuallyOptions,
  isDeepEqual,
  isMatch,
  isMatchOnly,
  passes,
  type Pattern,
  type SameType,
} from './assert.ts'
export { fakeClock, type FakeClock, type FakeClockOptions } from './clock.ts'
export { cleanup, env, onTestFailed, stub, type Files } from './fixtures.ts'
export { markSource } from './mark.ts'
export { mockImport, type MockImportOptions, type MockOf } from './mock.ts'
export { spy, spyOn, type MethodSpy, type Spy, type SpyCall, type SpyFunction } from './spy.ts'
export {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  test,
  timersMayStay,
  type TestContext,
  type TestFn,
  type HookOptions,
  type TestOptions,
} from './test.ts'

/**
 * Makes a new folder with `files` in it and returns its path:
 * `.ubq/testdir/<test file>/<test name>`. The folder is removed
 * when the test ends. If the test fails, the folder stays.
 *
 * ```ts
 * const dir = testdir({ 'package.json': '{}', src: { 'a.ts': 'export {}' } })
 * assert.deepEqual(list(dir), ['package.json', 'src/a.ts'])
 * ```
 */
export const testdir = (files?: Files): string => makeTestdir(currentFile(), files)

// A worker of vitest loaded this file: a test file of ubq matches the
// patterns of a vitest config that the project still has. As a
// plain program, the file would write a run to the store on each
// load, and vitest would find no tests in it.
if ((globalThis as { __vitest_worker__?: unknown }).__vitest_worker__ && !process.env.UBQ_CHILD)
  throw new Error(
    'vitest loaded a test file of ubq. Run it with ubq, and take it out of the files of vitest: the "exclude" list of the vitest config.',
  )

// For a plain program. A test process of the runner did this in its
// preload, before the source loaded.
setDefines()
setDom(currentFile())
// A child of the runner sends its events to the runner. Any other
// process has the runner role for itself.
if (process.env.UBQ_CHILD) startPipe()
else startPlain()
// `ubq` shows output only for a test that failed. A plain program
// keeps its console, so that it is easy to debug.
if (process.env.UBQ_CAPTURE) startCapture(currentFile)
libraryLoaded()
// A helper that a different test tool also loads reads this
// variable: it is in each process that runs tests of ubq.
process.env.UBQ_TEST = '1'
// Processes that the tests start must not get these.
setUpdate(!!process.env.UBQ_UPDATE)
for (const name of [
  'UBQ_CHILD',
  'UBQ_FILE',
  'UBQ_LINES',
  'UBQ_IDS',
  'UBQ_COMMAND',
  'UBQ_CAPTURE',
  'UBQ_UPDATE',
  'UBQ_FULL',
  'UBQ_HANG',
  'UBQ_MUTANT',
  'UBQ_LIMIT',
  'UBQ_EVENTS',
])
  delete process.env[name]
setCollector(startCoverage())
