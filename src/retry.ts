// The `retries` key: a test that fails runs again, and passes if one
// of its runs passes. Each retry is in a new process, so it also
// works for a test that ends its process or blocks it.
import type { Exit, Failure, FileEnd, FileError, FileEvent, FileStart, Sink, TestEnd, TestId } from './events.ts'
import type { Selected } from './runner.ts'

/** The events of one run of a test file. */
interface Attempt {
  start?: FileStart
  /** Events that belong to no test: code and output while the file loads. */
  load: FileEvent[]
  tests: Map<TestId, FileEvent[]>
  errors: FileError[]
  end?: FileEnd
  exit?: Exit
}

interface Result {
  /** The events of the first run that passed, or of the first run. */
  events: FileEvent[]
  passed: boolean
  runs: number
  fails: number
  /** The first run that failed. */
  failed?: { events: FileEvent[]; failure: Failure }
}

const isEnd = (event: FileEvent): event is TestEnd => event.type === 'test-end'

/**
 * Runs a test file, and runs what failed again, `retries` times at
 * most. If the file had an error, all the selected tests run again:
 * the error can be the reason that a test did not run. `send` gets
 * one result for each test and for the file, after the last run.
 * `live` gets the start of each test when it comes.
 */
export const runWithRetries = async (
  selected: Selected,
  retries: number,
  runOnce: (selected: Selected, to: Sink) => Promise<void>,
  send: Sink,
  live: Sink,
  stopped: () => boolean,
): Promise<void> => {
  const tests = new Map<TestId, Result>()
  let file: Attempt | undefined
  let runs = 0
  /** The count of runs in which the file had an error, and the errors of the first one. */
  let errorRuns = 0
  let firstErrors: FileError[] = []
  for (let again: Selected | undefined = selected; again;) {
    const now: Attempt = { load: [], tests: new Map(), errors: [] }
    const ofTest = (id: TestId, event: FileEvent): void => {
      const events = now.tests.get(id) ?? []
      now.tests.set(id, events)
      events.push(event)
    }
    await runOnce(again, event => {
      if (event.type === 'test-start') live(event)
      if (event.type === 'file-start') now.start = event
      else if (event.type === 'file-end') now.end = event
      else if (event.type === 'file-error') now.errors.push(event)
      else if (event.type === 'exit') now.exit = event
      else if ('id' in event && event.id !== undefined) ofTest(event.id, event as FileEvent)
      else now.load.push(event as FileEvent)
    })
    runs++
    for (const [id, events] of now.tests) {
      let result = tests.get(id)
      if (!result?.runs) tests.set(id, (result = { events, passed: false, runs: 0, fails: 0 }))
      const end = events.find(isEnd)
      // The process ended in the test. The error of the file says so.
      if (!end) continue
      result.runs++
      const failure = end.failure ?? events.find(event => event.type === 'late-failure')?.failure
      if (failure) {
        result.fails++
        result.failed ??= { events, failure }
      } else if (!result.passed) Object.assign(result, { events, passed: true })
    }
    if (now.errors.length && !errorRuns++) firstErrors = now.errors
    // A run of only some tests does not have the code and the counts
    // of the others.
    if (!file || again === selected) file = now
    else file.errors = now.errors
    const ids = [...tests].filter(([, result]) => result.runs && !result.passed).map(([id]) => id)
    if (runs > retries || stopped() || !(now.errors.length || ids.length)) break
    again = now.errors.length ? selected : { file: selected.file, lines: [], ids }
  }

  const { start, load, errors, end, exit } = file!
  if (start) send(start)
  for (const event of load) send(event)
  for (const { events, passed, runs, fails, failed } of tests.values()) {
    const more = runs > 1 && { repeat: { runs, fails } }
    if (!passed || !failed) {
      for (const event of events) send(isEnd(event) ? { ...event, ...more } : event)
      continue
    }
    // A flaky test: the output is that of the run that failed. Its
    // `testdir` folders are gone: the retry used the same paths.
    const output = failed.events.filter(event => event.type === 'output')
    for (const event of events)
      if (isEnd(event)) {
        for (const line of output) send(line)
        send({ ...event, ...more, failure: failed.failure })
      } else if (event.type !== 'output') send(event)
  }
  const repeat = { runs, fails: errorRuns }
  for (const error of errors) send(runs > 1 ? { ...error, repeat } : error)
  if (!errors.length) for (const error of firstErrors) send({ ...error, repeat, flaky: true })
  if (end) send(end)
  if (exit) send(exit)
}
