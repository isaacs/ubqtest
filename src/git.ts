// The git commit of the project, read from the files of git. No
// `git` process: that costs more than the budget of a run allows.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'
import { UsageError } from './config.ts'
import { projectRoot } from './project.ts'

const read = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch {
    return undefined
  }
}

/** The hash of the commit that is checked out, or undefined if the project is not in git. */
export const headCommit = (): string | undefined => {
  for (let dir = projectRoot(); ; dir = dirname(dir)) {
    const dot = join(dir, '.git')
    if (existsSync(dot)) {
      // In a worktree, `.git` is a file that names the git folder.
      const gitDir =
        // ubq: not measured: a `.git` file that exists can be read
        statSync(dot).isDirectory() ? dot : resolve(dir, (read(dot) ?? '').replace(/^gitdir: /, ''))
      const head = read(join(gitDir, 'HEAD'))
      // ubq: not measured: git always writes HEAD
      if (!head) return undefined
      if (!head.startsWith('ref: ')) return head
      const ref = head.slice(5)
      // The refs of a worktree are in the main git folder.
      const common = resolve(gitDir, read(join(gitDir, 'commondir')) ?? '.')
      const loose = read(join(gitDir, ref)) ?? read(join(common, ref))
      if (loose) return loose
      const packed = read(join(common, 'packed-refs'))
        ?.split('\n')
        .find(line => line.endsWith(` ${ref}`))
      return packed?.slice(0, packed.indexOf(' '))
    }
    if (dir === dirname(dir)) return undefined
  }
}

/**
 * A test for a path that git ignores, such as the output of a
 * build. A path is relative to `root`, with `/`. With no git, each
 * path gives false. This starts `git`.
 */
export const gitIgnored = (root: string): ((file: string) => boolean) => {
  const { spawnSync } = process.getBuiltinModule('node:child_process')
  // An ignored folder is one line that ends with `/`.
  const r = spawnSync(
    'git',
    ['-c', 'core.quotePath=false', 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory'],
    { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 },
  )
  const list = r.status === 0 ? r.stdout.split('\n').filter(Boolean) : []
  const files = new Set(list)
  const folders = list.filter(path => path.endsWith('/'))
  return file => files.has(file) || folders.some(folder => file.startsWith(folder))
}

/**
 * The paths of `files` that git ignores, also a path that is gone.
 * A path is relative to `root`, with `/`. With no git, none. This
 * starts `git`.
 */
export const ignoredOf = (root: string, files: string[]): Set<string> => {
  const { spawnSync } = process.getBuiltinModule('node:child_process')
  const r = spawnSync('git', ['check-ignore', '-z', '--stdin'], {
    cwd: root,
    input: files.join('\0'),
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })
  // The status is 1 if git ignores none of them.
  return new Set(r.status === 0 ? r.stdout.split('\0').filter(Boolean) : [])
}

/** The first and the last line of a group of lines. Both from 1. */
export type Lines = [first: number, last: number]

/**
 * `--diff` or `--diff=<commit>` in the arguments of a command: the
 * commit, or undefined with no such option. Removes the option.
 */
export const diffOption = (args: string[]): string | undefined => {
  const at = args.findIndex(a => a === '--diff' || a.startsWith('--diff='))
  if (at < 0) return undefined
  return args.splice(at, 1)[0]!.slice('--diff='.length) || 'HEAD'
}

const ESCAPES: Record<string, string> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' }

/** A name that git wrote in quotes, as C text, as the name itself. */
const unquote = (name: string): string =>
  name.startsWith('"')
    ? name
        .slice(1, -1)
        .replace(/\\([0-7]{3}|.)/g, (_, e: string) =>
          e.length === 3 ? String.fromCharCode(parseInt(e, 8)) : (ESCAPES[e] ?? e),
        )
    : name

/**
 * The lines of each project file that are not the same as in a
 * commit: lines that changed, new lines, and all lines of a file
 * that git does not have. `others` are more folders, such as the
 * folder of a different package: those in the git repository of the
 * project count. Each path is from the project root. This starts
 * `git`, so it is not for the start of each run.
 */
export const changedLines = (commit: string, others: string[] = []): Map<string, Lines[]> => {
  const { spawnSync } = process.getBuiltinModule('node:child_process')
  const git = (...args: string[]): string => {
    const r = spawnSync('git', args, { cwd: projectRoot(), encoding: 'utf8', maxBuffer: 1 << 28 })
    // ubq: not measured: git is on the path in each test
    if (r.error) throw new UsageError(`--diff needs git: ${r.error.message}`)
    if (r.status) throw new UsageError(`--diff: ${r.stderr.trim().split('\n')[0]}`)
    return r.stdout
  }
  const [top, prefix = ''] = git('rev-parse', '--show-toplevel', '--show-prefix').split('\n')
  const dirs = [
    '.',
    ...others
      // git prints the real path of the top folder.
      .filter(dir => realpathSync(dir).startsWith(realpathSync(top!) + sep))
      .map(dir => relative(projectRoot(), dir).split(sep).join('/')),
  ]
  const out = new Map<string, Lines[]>()
  let lines: Lines[] | undefined
  // With quotePath off, git escapes only `"`, `\`, and control
  // characters. A name with a space ends with a tab.
  const diff = git('-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-ext-diff', commit, '--', ...dirs)
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      const name = unquote(line.slice(4).replace(/\t$/, ''))
      // `+++ /dev/null` is a file that went away.
      lines = name.startsWith('b/') ? [] : undefined
      // The path is from the top of the repository.
      if (lines) out.set(posix.relative(prefix.replace(/\/$/, ''), name.slice(2)), lines)
    } else if (lines) {
      const m = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line)
      const count = +(m?.[2] ?? 1)
      if (m && count) lines.push([+m[1]!, +m[1]! + count - 1])
    }
  }
  // These paths are from the project root.
  for (const file of git('ls-files', '-z', '--others', '--exclude-standard', '--', ...dirs).split('\0'))
    if (file) out.set(file, [[1, Infinity]])
  return out
}
