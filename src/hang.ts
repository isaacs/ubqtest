// Hang reruns: a test that timed out with something open runs
// one more time, alone, with async tracking on. The rerun names the
// place that opened each thing that was still open. A file whose
// process did not exit runs one more time in the same way, with
// all of its tests.
import { createHook } from 'node:async_hooks'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { config } from './config.ts'
import type { Hang, Opened, TestId } from './events.ts'
import { projectRoot, stateDir } from './project.ts'
import { userFrames } from './stack.ts'
import { current } from './state.ts'

/** Reruns for each run, at most. Each one waits for a time limit. */
const MAX_RERUNS = 3

/** The types that keep a process alive, with their names in the list of the runtime. */
const KEEP_ALIVE = [
  'Timeout',
  'Immediate',
  'TCPServerWrap',
  'TCPSocketWrap',
  'PipeServerWrap',
  'PipeWrap',
  'UDPWrap',
  'ProcessWrap',
  'FSEventWrap',
  'StatWatcher',
  'MessagePort',
  'Worker',
]

/**
 * In the rerun process: records the stack of each resource that a
 * test opens. Tracking makes code with many promises much slower,
 * so a normal run does not have it.
 *
 * The result writes the user code locations that opened the
 * resources that are still open, for the types in `pending` (`Type`
 * or `Type xN`), to `file`, for the process that started the rerun.
 * Then it ends the process. With `whole`, the rerun is of a file:
 * the result also has what the file opened outside of a test, each
 * type counts, and each place has the name of its test.
 */
export const trackOpened = (file: string, whole: boolean): ((pending: string[]) => never) => {
  // The user frame can be below many frames of the runtime.
  Error.stackTraceLimit = 50
  type Resource = { hasRef?: () => boolean }
  const alive = new Map<number, { type: string; stack: string | undefined; resource: Resource; test?: TestId }>()
  createHook({
    init(id, type, _trigger, resource: Resource) {
      const test = current.getStore()
      if (type !== 'PROMISE' && (whole || test))
        alive.set(id, { type, stack: new Error().stack, resource, ...(whole && test && { test: test.id }) })
    },
    destroy(id) {
      alive.delete(id)
    },
  }).enable()
  return pending => {
    // The hook has `TCPSERVERWRAP` for the `TCPServerWrap` of the list.
    const types = new Map(pending.map(p => p.replace(/( x\d+)?( \(.*\))?$/, '')).map(t => [t.toLowerCase(), t]))
    // The list of a file can lack a type: the counts of the type at
    // the start and at the end of the file can be the same.
    if (whole) for (const name of KEEP_ALIVE) types.set(name.toLowerCase(), name)
    const opened = new Map<string, Opened>()
    for (const { type: raw, stack, resource, test } of alive.values()) {
      // A timer or a handle with unref() does not keep the process
      // alive.
      if (resource.hasRef?.() === false) continue
      // The hook has `TCPWRAP` for the `TCPSocketWrap` of the list.
      const type = types.get(raw === 'TCPWRAP' ? 'tcpsocketwrap' : raw.toLowerCase())
      // ubq: not measured: each type in the list has a type of the hook
      const at = type ? userFrames(stack, 1)[0] : undefined
      if (type && at) opened.set(`${type} ${at.file}:${at.line}:${at.column}`, { type, at, ...(test && { test }) })
    }
    writeFileSync(file, JSON.stringify([...opened.values()]))
    // The rerun has its answer. What the test left open must not
    // keep the process alive.
    process.exit(0)
  }
}

/**
 * Runs one test again with tracking on. Returns what its timeout
 * names. The rerun process writes the result to a file: a sync
 * child process has no pipe for events on Deno.
 */
const rerun = (file: string, id?: TestId): Opened[] => {
  const result = join(stateDir(), `hang-${process.pid}.json`)
  // Not an import: each test process loads this file, and few need
  // `node:child_process`, which takes time to load.
  const { spawnSync } = process.getBuiltinModule('node:child_process')
  spawnSync(process.execPath, [...(process.versions.deno ? ['run', '-A'] : []), join(projectRoot(), file)], {
    cwd: projectRoot(),
    stdio: ['ignore', 'ignore', 'ignore', 'ignore'],
    timeout: 60_000,
    killSignal: 'SIGKILL',
    env: {
      ...process.env,
      UBQ_CHILD: '1',
      UBQ_CAPTURE: '1',
      UBQ_HANG: result,
      UBQ_FILE: file,
      UBQ_LINES: '',
      UBQ_IDS: JSON.stringify(id === undefined ? [] : [id]),
    },
  })
  try {
    return JSON.parse(readFileSync(result, 'utf8')) as Opened[]
    // ubq: not measured: each rerun in the tests times out again
  } catch {
    // The rerun did not time out, or the process died.
    return []
  } finally {
    rmSync(result, { force: true })
  }
}

/**
 * The `hang` events for the tests of a run that timed out with
 * something open, and for the files of `files`, whose process did
 * not exit. A file with such a test has no rerun of its own: the
 * rerun of the test names the place. Bun has no async tracking, so
 * it has no reruns.
 */
export const hangReruns = (ids: TestId[], files: string[] = []): Hang[] => {
  if (process.versions.bun || config().hangRerun === false) return []
  files = files.filter(file => !ids.some(id => id.startsWith(file + ' > ')))
  return [...ids, ...files].slice(0, MAX_RERUNS).flatMap((id, i) => {
    const opened = i < ids.length ? rerun(id.slice(0, id.indexOf(' > ')), id) : rerun(id)
    // ubq: not measured: each rerun in the tests times out again
    return opened.length ? [{ type: 'hang' as const, id, opened }] : []
  })
}
