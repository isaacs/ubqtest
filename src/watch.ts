// `ubq --watch`: runs `ubq --changed` now, and again after each
// change to a file of the project.
import { spawn } from 'node:child_process'
import { watch as watchFiles } from 'node:fs'
import { ignoredOf } from './git.ts'
import { projectRoot } from './project.ts'

/** The folders that no change of the source is in. */
const NOT_SOURCE = /(^|\/)(\.ubq|\.git|node_modules)(\/|$)/

/** The time with no new change before a run starts, in milliseconds. */
const QUIET_MS = 100

/**
 * Runs `ubq --changed` with `args` now, and after each change to a
 * file of the project that git does not ignore. A change while the
 * tests run starts one more run after it. It ends with exit code 4
 * if the command has an error. If not, it runs until a signal stops
 * the process.
 */
export const watch = (args: string[]): Promise<number> =>
  new Promise(done => {
    const root = projectRoot()
    let running = false
    /** The files that changed after the start of the last run. */
    const changed = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    const start = (): void => {
      running = true
      changed.clear()
      const child = spawn(
        process.execPath,
        // ubq: not measured: the tests run the command line on Node
        [...(process.versions.deno ? ['run', '-A'] : []), process.argv[1]!, '--changed', ...args],
        { stdio: 'inherit' },
      )
      child.on('close', code => {
        running = false
        if (code === 4) {
          watcher.close()
          return done(4)
        }
        process.stdout.write('watch: waiting for a change. Stop with Ctrl-C.\n')
        next()
      })
    }
    const next = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        // A file that a test writes, such as build output, must not
        // start a run.
        const files = [...changed]
        const ignored = ignoredOf(root, files)
        for (const file of files) if (ignored.has(file)) changed.delete(file)
        if (changed.size && !running) start()
      }, QUIET_MS)
    }
    const watcher = watchFiles(root, { recursive: true }, (_, name) => {
      // ubq: not measured: each system of the tests gives the name
      if (!name) return
      const file = name.split('\\').join('/')
      if (NOT_SOURCE.test(file)) return
      changed.add(file)
      if (!running) next()
    })
    start()
  })
