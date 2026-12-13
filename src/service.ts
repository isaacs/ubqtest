// The `pretest`, `posttest`, and `service` keys of the
// configuration. `pretest` runs before the tests of a run, and
// `posttest` after them. The service runs while the tests run. The
// runner loads this module only for a project that has a key.
import { spawn, spawnSync } from 'node:child_process'
import { UsageError } from './config.ts'
import { projectRoot } from './project.ts'
import { addGroup, killGroup } from './runner.ts'

/** The time limit for the first line of the service, as for the server of `browser.command`. */
const READY_MS = 30_000
/** The time from a stop signal to the next one. */
const SIGNAL_MS = 1500

const indent = (text: string): string => text.trim().replaceAll('\n', '\n  ')

const how = (code: number | null, signal: NodeJS.Signals | null): string =>
  signal ? `signal ${signal}` : `exit code ${code}`

/** Runs the command of `pretest` or `posttest`. Returns the message of its failure. */
const once = (key: 'pretest' | 'posttest', command: string): string | undefined => {
  const r = spawnSync(command, { cwd: projectRoot(), shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (r.status === 0) return undefined
  const output = indent(r.stdout + r.stderr)
  return `"ubq.${key}" in package.json (${command}) ended with ${how(r.status, r.signal)}${output ? `:\n  ${output}` : ''}`
}

/** Runs the `pretest` command. If it fails, no test runs. */
export const pretest = (command: string): void => {
  const error = once('pretest', command)
  if (error) throw new UsageError(error)
}

/** Runs the `posttest` command. False if it fails. */
export const posttest = (command: string): boolean => {
  const error = once('posttest', command)
  if (error) process.stderr.write(`ubq: ${error}\n`)
  return !error
}

/**
 * Starts the `service` command, and waits for the first line that
 * it writes to stdout. Gives that line, and the function that stops
 * the service. If the service ends before the stop, the run shows a
 * warning with its output.
 */
export const startService = (command: string): Promise<{ output: string; stop: () => Promise<void> }> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd: projectRoot(),
      shell: true,
      // The service leads its own process group, so that one signal
      // reaches it and the processes that it started.
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const pid = child.pid!
    addGroup(pid)
    const name = `"ubq.service" in package.json (${command})`
    let out = ''
    let err = ''
    /** True after the first line, or after a failure. */
    let ready = false
    let stopping = false
    const dump = (): string =>
      [
        ['stdout', out],
        ['stderr', err],
      ]
        .filter(([, text]) => text!.trim())
        .map(([stream, text]) => `\nIts ${stream}:\n  ${indent(text!)}`)
        .join('')
    const fail = (why: string): void => {
      ready = stopping = true
      clearTimeout(timer)
      killGroup(pid)
      reject(new UsageError(`${name} ${why}${dump()}`))
    }
    const timer = setTimeout(fail, READY_MS, `did not write a line to stdout in ${READY_MS / 1000} seconds`)
    /** Sends a signal to the group. False if the group has no processes. */
    const send = (signal: NodeJS.Signals | 0): boolean => {
      try {
        process.kill(-pid, signal)
        return true
      } catch {
        return false
      }
    }
    const stop = async (): Promise<void> => {
      stopping = true
      // Windows has no signals. `killGroup` stops the process and
      // the processes that it started.
      if (process.platform !== 'win32')
        for (const signal of ['SIGHUP', 'SIGTERM'] as const) {
          if (!send(signal)) break
          for (let i = 0; i < SIGNAL_MS / 50 && send(0); i++) await new Promise(r => setTimeout(r, 50))
        }
      killGroup(pid)
    }
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      out += data
      const end = out.indexOf('\n')
      if (ready || end < 0) return
      ready = true
      clearTimeout(timer)
      resolve({ output: out.slice(0, end).replace(/\r$/, ''), stop })
    })
    child.stderr.setEncoding('utf8').on('data', (data: string) => (err += data))
    child.on('close', (code, signal) => {
      if (stopping) return
      if (!ready) return fail(`ended with ${how(code, signal)} before it wrote a line to stdout`)
      process.stderr.write(`ubq: warning: ${name} ended with ${how(code, signal)} before the tests ended${dump()}\n`)
    })
  })
