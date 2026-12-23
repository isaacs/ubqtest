// `markSource`: a test names a file that it reads as data.
import { readdirSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { gitIgnored } from './git.ts'
import { projectRoot, rel } from './project.ts'
import { current, moreCoverage } from './state.ts'
import { notInWorkerd } from './workerd.ts'

/** Folders that are not source: packages, and the data of git and of ubq. */
const SKIP = new Set(['node_modules', '.git', '.ubq'])

/** The files below a folder, as absolute paths. A link is not in the list. */
const filesOf = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (SKIP.has(entry.name)) return []
    const path = join(dir, entry.name)
    return entry.isDirectory() ? filesOf(path) : entry.isFile() ? [path] : []
  })

/** The size of a file in bytes. 0 for a file that does not exist. */
const sizeOf = (file: string): number => {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

/** The test for a path that git ignores. It starts `git`: one time for each process. */
let ignored: ((file: string) => boolean) | undefined

/**
 * Says that a file is part of the source of the test: a file that
 * the test reads as data, with `readFileSync` or in a child
 * process. ubq has no record of such a read. After the call, the
 * file counts as code that the test ran: a change to it selects
 * the test for `ubq --changed`, and `ubq check` asks for a new run.
 *
 * In a test, a `beforeEach` hook, or a function that the test
 * calls, the mark is for that test. At the top level of a test
 * file or in a `beforeAll` hook, it is for each test of the file.
 *
 * `path` is a file or a folder. A relative path is from the project
 * root. A folder is each file below it at the time of the call,
 * without the files that git ignores, and without `node_modules`. A
 * file that does not exist is permitted: when it exists, that is a
 * change. A path outside the project is an error.
 *
 * ```ts
 * const dir = import.meta.dirname
 * markSource(join(dir, 'fixtures'))
 * test('parses each fixture', () => { ... })
 * ```
 */
export const markSource = (path: string): void => {
  notInWorkerd('markSource')
  if (typeof path !== 'string' || !path) throw new TypeError('markSource() needs the path of a file or a folder')
  if (current.getStore()?.ended)
    throw new Error(
      'markSource() was called after its test ended. Call it before the test function returns, or await the code that calls it.',
    )
  const full = resolve(projectRoot(), path)
  const name = rel(full)
  if (name.startsWith('../') || name === '..' || isAbsolute(name))
    throw new TypeError(`markSource: ${path} is outside the project`)
  let files = [full]
  try {
    if (statSync(full).isDirectory()) {
      const skip = (ignored ??= gitIgnored(projectRoot()))
      files = filesOf(full).filter(file => !skip(rel(file)))
    }
  } catch {
    // No such file. A file with that name is a change.
  }
  // The size in bytes is not less than the length of the text.
  for (const file of files) moreCoverage.push({ file: rel(file), ranges: [0, sizeOf(file), 1] })
}
