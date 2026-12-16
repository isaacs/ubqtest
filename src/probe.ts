// Reads the stack of a process that is in a loop that does not
// return. The inspector can pause such a process, because it
// interrupts the JavaScript engine.
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Location } from './events.ts'

// The folder of this code, and the source and the build of ubq. In
// the repository of ubq, a test process can load the code of both.
const OWN = [import.meta.dirname, join(import.meta.dirname, '../src'), join(import.meta.dirname, '../dist')].map(
  dir => dir + sep,
)
// A run of ubq in a test of ubq: the first run puts its coverage
// code in each process below it, and that code can be in a folder
// that is not one of the three above. It changes `process.emit`,
// so a pause can stop in it.
const outer = /--require "([^"]*\/)child-preload\.cjs"/.exec(String(process.env.NODE_OPTIONS))?.[1]
if (outer) OWN.push(join(outer))

/** Time after the limit of a test before a watchdog acts. */
export const GRACE_MS = 2000
/**
 * The longest time to wait for a stack. It takes less than 100 ms on
 * a machine with no load.
 */
export const PROBE_MS = 5000

/** A call frame of a `Debugger.paused` event of the inspector. */
export interface CallFrame {
  callFrameId: string
  location: { scriptId: string; lineNumber: number; columnNumber: number }
}

/**
 * The user code frames of `callFrames`, innermost first. `urls` has
 * the URL of each script ID. Paths are relative to `root`.
 */
export const userFrames = (callFrames: CallFrame[], urls: Map<string, string>, root: string): Location[] => {
  const frames: Location[] = []
  for (const f of callFrames) {
    const script = urls.get(f.location.scriptId)
    if (!script?.startsWith('file:')) continue
    const path = fileURLToPath(script)
    if (path.includes(`${sep}node_modules${sep}`) || OWN.some(dir => path.startsWith(dir))) continue
    frames.push({
      file: relative(root, path).split(sep).join('/'),
      line: f.location.lineNumber + 1,
      column: f.location.columnNumber + 1,
    })
  }
  return frames.slice(0, 6)
}

/**
 * The user code frames of the process whose inspector is at `url`,
 * innermost first. Empty if the process is not `pid`, or on an error.
 * Paths are relative to `root`.
 */
export const pausedStack = (url: string, pid: number, root: string): Promise<Location[]> =>
  new Promise(resolve => {
    setTimeout(resolve, PROBE_MS, []).unref()
    const ws = new WebSocket(url)
    let frames: Location[] = []
    const urls = new Map<string, string>()
    ws.onerror = () => resolve([])
    ws.onopen = () => {
      ws.send(JSON.stringify({ id: 1, method: 'Debugger.enable' }))
      ws.send(JSON.stringify({ id: 2, method: 'Debugger.pause' }))
    }
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data as string)
      // A call frame has the ID of its script, not the URL.
      if (m.method === 'Debugger.scriptParsed') urls.set(m.params.scriptId, m.params.url)
      else if (m.method === 'Debugger.paused') {
        frames = userFrames(m.params.callFrames as CallFrame[], urls, root)
        // The inspector port can belong to a different process.
        ws.send(
          JSON.stringify({
            id: 3,
            method: 'Debugger.evaluateOnCallFrame',
            params: { callFrameId: m.params.callFrames[0].callFrameId, expression: 'process.pid' },
          }),
        )
      } else if (m.id === 3) {
        // ubq: not measured: the inspector at the URL is of this process
        resolve(m.result?.result?.value === pid ? frames : [])
        ws.close()
      }
    }
  })

/**
 * Starts the inspector of a Node process on Windows, which has no
 * SIGUSR1. Does nothing on a runtime that does not have the function.
 */
export const debugProcess = (pid: number): void => {
  try {
    ;(process as { _debugProcess?: (pid: number) => void })._debugProcess?.(pid)
    // ubq: not measured: this call to a live process does not throw
  } catch {
    // The process ended, or it is not a Node process.
  }
}

/** The message of the failure for a test that is in such a loop. */
export const stuckMessage = (timeout: number): string =>
  `the test did not end in ${timeout} ms, and the process does not respond. The code is in a loop that does not return.`

export const STOPPED = 'ubq stopped the process. The tests after the stuck test did not run.'

/**
 * The name of the symbol of the function that a process with no
 * runner has for its watchdog thread. The thread calls it in the
 * paused main thread, with the events of the stuck test as JSON.
 */
export const STUCK = 'ubqtest.stuck'

/** The key of the function that the library calls when it loads, in a run of one file. */
export const LOADED = 'ubqtest.loaded'
