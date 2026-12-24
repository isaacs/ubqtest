// The server of the pages for `ubqtest/browser`: the `browser` key
// of the configuration. The runner starts each command of
// `browser.command` if nothing answers at `browser.url`.
import { spawn } from 'node:child_process'
import { closeSync, openSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { config, eachEntry, runName, UsageError } from './config.ts'
import { projectRoot, rel, stateDir } from './project.ts'

const START_MS = 60_000

/**
 * The arguments of `install` of Playwright for the browsers of the
 * configuration, in each entry of the `runs` key. With its default
 * options, Chromium needs only its headless program, which is a
 * smaller download.
 */
export const installArgs = (): string[] => {
  const names = eachEntry(() => {
    const { type = 'chromium', launch } = config().browser ?? {}
    if (type !== 'chromium') return type
    return typeof launch?.channel === 'string' ? launch.channel : launch?.headless === false ? type : ''
  })
  const full = [...new Set(names)].filter(Boolean)
  // The option is for Chromium only, and it leaves out the complete one.
  return !names.includes('') || full.includes('chromium') ? full : ['chromium', ...full, '--only-shell']
}

/** The folder of the traces of the run, or of its entry of `runs`. */
export const traceDir = (): string => join(stateDir(), 'traces', runName())

const answers = async (url: string): Promise<boolean> => {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1000) })
    return true
  } catch {
    return false
  }
}

/**
 * Removes the traces of the run before this one, and starts the
 * servers if nothing answers at the address. `started` gets the process ID of each server
 * at its start, which is the leader of a new process group (not on
 * Windows): the caller stops it, also if a different server fails.
 */
export const startBrowserServer = async (started: (pid: number) => void): Promise<void> => {
  const { url, command, timeout = START_MS, trace } = config().browser ?? {}
  if (trace) rmSync(traceDir(), { recursive: true, force: true })
  if (!url || !command) return
  const root = projectRoot()
  if (await answers(url)) return
  const log = join(stateDir(), 'browser-server.log')
  const fd = openSync(log, 'w')
  /** The command that ended, and its exit code. */
  let ended: [string, number] | undefined
  for (const one of [command].flat()) {
    const child = spawn(one, {
      cwd: root,
      shell: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', fd, fd],
    })
    // The server must not keep the runner open.
    child.unref()
    // ubq: not measured: the code is null only after a signal
    child.on('exit', code => (ended ??= [one, code ?? 1]))
    started(child.pid!)
  }
  closeSync(fd)
  const end = Date.now() + timeout
  while (!(await answers(url))) {
    const why = ended
      ? `(${ended[0]}) ended with exit code ${ended[1]}`
      : Date.now() > end
        ? `(${[command].flat().join(', ')}) did not answer at ${url} in ${timeout} ms. If the server needs more time: "timeout" in "ubq.browser"`
        : undefined
    if (why) {
      const output = readFileSync(log, 'utf8').trim().split('\n').slice(-5).join('\n  ')
      throw new UsageError(
        `"ubq.browser.command" in package.json ${why}. Its output is in ${rel(log)}${output ? `:\n  ${output}` : ''}`,
      )
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}
