// A worker thread that stops the process when a test is in a loop
// that does not return. The main thread cannot do this: its timers
// do not run while it is in the loop. A process with no runner
// above it has this thread. The runner does the same job for its
// children, at no cost to them.
import { writeSync } from 'node:fs'
import type { Session } from 'node:inspector'
import { parentPort, workerData } from 'node:worker_threads'
import { placeFromCache } from './counter-collector.ts'
import type { Failure, Location, Sink, UbqEvent } from './events.ts'
import { type CallFrame, GRACE_MS, PROBE_MS, STOPPED, STUCK, stuckMessage, userFrames } from './probe.ts'

/** From the main thread, at the start and the end of each test. */
export type WatchMessage = { start: string; timeout: number; at?: Location } | { end: 'pass' | 'fail' | 'skip' }

export interface WatchData {
  file: string
  unselected: number
  /** True if the process runs changed source with counters. */
  counters: boolean
}

const data = workerData as WatchData
const counts = { pass: 0, fail: 0, skip: 0 }
let timer: ReturnType<typeof setTimeout> | undefined

/** The session of the inspector that paused the main thread. */
let session: Session | undefined

/**
 * The stack of the main thread. A session of the inspector in this
 * thread pauses the main thread. It needs no port and no signal.
 */
// ubq: not measured: the process ends before this thread writes coverage
const mainStack = async (): Promise<Location[]> => {
  // ubq: not measured: the process ends before this thread writes coverage
  if (process.versions.bun || process.versions.deno) return []
  // The inspector loads only here: it takes time to load.
  const { Session } = await import('node:inspector')
  // ubq: not measured: the process ends before this thread writes coverage
  return new Promise(resolve => {
    setTimeout(resolve, PROBE_MS, [])
    const main = new Session()
    main.connectToMainThread()
    const urls = new Map<string, string>()
    // ubq: not measured: the process ends before this thread writes coverage
    main.on('Debugger.scriptParsed', m => urls.set(m.params.scriptId, m.params.url))
    // ubq: not measured: the process ends before this thread writes coverage
    main.on('Debugger.paused', m => {
      session = main
      resolve(userFrames(m.params.callFrames as CallFrame[], urls, process.cwd()))
    })
    // ubq: not measured: the process ends before this thread writes coverage
    main.post('Debugger.enable', () => main.post('Debugger.pause'))
  })
}

// ubq: not measured: the process ends before this thread writes coverage
const stuck = async (id: string, timeout: number, at?: Location): Promise<void> => {
  const frames = await mainStack()
  // With source counters, the columns are those of the changed source.
  // ubq: not measured: the process ends before this thread writes coverage
  const stack = data.counters ? frames.map(placeFromCache) : frames
  const failure: Failure = {
    kind: 'timeout',
    message: stuckMessage(timeout),
    // ubq: not measured: the process ends before this thread writes coverage
    ...(stack[0] ? { at: stack[0], stack } : at && { at }),
  }
  const events: UbqEvent[] = [
    { type: 'test-end', id, status: 'fail', ms: timeout + GRACE_MS, asserts: 0, failure },
    {
      type: 'file-error',
      file: data.file,
      failure: {
        kind: 'error',
        message: STOPPED,
      },
    },
  ]
  // The paused main thread writes the report and the store, and
  // ends the process with the exit code of a failure.
  // ubq: not measured: the process ends before this thread writes coverage
  if (session) {
    const call = `globalThis[Symbol.for(${JSON.stringify(STUCK)})](${JSON.stringify(JSON.stringify(events))})`
    session.post('Runtime.evaluate', { expression: call })
    await new Promise(r => setTimeout(r, PROBE_MS))
  }
  // With no pause, this thread writes the report. It cannot write
  // the store or set the exit code.
  // ubq: not measured: the process ends before this thread writes coverage
  counts.fail++
  events.push({ type: 'file-end', file: data.file, unselected: data.unselected })
  const { textSink } = await import('./sink-text.ts')
  // ubq: not measured: the process ends before this thread writes coverage
  const sink: Sink = textSink(text => void writeSync(1, text))
  // ubq: not measured: the process ends before this thread writes coverage
  sink({ type: 'test-start', id, timeout, ...(at && { at }) })
  events.push({
    type: 'run-end',
    ms: 0,
    ...counts,
    errors: 1,
    unselected: data.unselected,
    code: 1,
  })
  // ubq: not measured: the process ends before this thread writes coverage
  for (const event of events) sink(event)
  process.kill(process.pid, 'SIGKILL')
}

parentPort!.on('message', (m: WatchMessage) => {
  clearTimeout(timer)
  if ('end' in m) counts[m.end]++
  else timer = setTimeout(stuck, m.timeout + GRACE_MS, m.start, m.timeout, m.at)
})
