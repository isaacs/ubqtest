// Type checks next to the tests: the runner starts the type checker
// of the project, and reports each error as an event.
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, globSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { TypeCheckError } from './events.ts'
import type { Checking } from './plain.ts'
import { projectRoot, rel, stateDir } from './project.ts'
import { listed, OWN_CONFIG, plainJson, type Tsconfig, tsLists, tsOptions } from './tsconfig.ts'

/** A file of type tests, by the name that vitest gives them. */
export const TYPE_TEST_FILE = /\.(test|spec)-d\.[cm]?tsx?$/

/**
 * The `tsc` program of the project. Undefined if the project has
 * none. TypeScript 7 has a native program in a package for the
 * platform, and its `tsc` command is a Node program that starts it.
 * The native program starts 40 ms sooner with no Node program first.
 */
const compiler = (root: string): string[] | undefined => {
  try {
    const require = createRequire(join(root, 'package.json'))
    const manifest = require.resolve('typescript/package.json')
    // The package is for the CPU of the machine. The runtime can be
    // for a different one: an x64 program on an ARM machine.
    for (const arch of new Set([process.arch, 'arm64', 'x64'])) {
      try {
        const native = createRequire(manifest).resolve(
          `@typescript/typescript-${process.platform}-${arch}/package.json`,
        )
        const exe = join(dirname(native), 'lib', process.platform === 'win32' ? 'tsc.exe' : 'tsc')
        if (existsSync(exe)) return [exe]
      } catch {
        // An older TypeScript has no native program.
      }
    }
    // The command file is a JavaScript program. Windows cannot start
    // it with no runtime.
    const bin = (JSON.parse(readFileSync(manifest, 'utf8')) as { bin?: { tsc?: string } }).bin?.tsc
    return bin
      ? [process.execPath, ...(process.versions.deno ? ['run', '-A'] : []), join(dirname(manifest), bin)] // ubq: not measured: the tests run the command line on Node
      : undefined // ubq: not measured: the package of typescript has a bin
  } catch {
    return undefined
  }
}

// `src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.`
const ERROR = /^(?:(.+)\((\d+),(\d+)\): )?error (TS\d+): (.*)$/
/**
 * The longest line of a type error in a report. The checker can
 * print a type in full, such as the mock type of a module, as one
 * line of 40 000 characters.
 */
const MAX_LINE = 600
/** The start and the end of a line that is too long. */
const cut = (line: string): string =>
  line.length <= MAX_LINE
    ? line
    : `${line.slice(0, 400)} ... (${line.length - 550} characters not shown) ... ${line.slice(-150)}`

/**
 * The method of an assertion, if `at` (from 0) is in its expected
 * value: `assert.deepEqual(actual, <here>)`. The scan goes back out
 * of each object and array literal to the call. Text in strings is
 * not known to the scan.
 */
export const expectedOf = (source: string, at: number): string | undefined => {
  let depth = 0
  let second = false
  for (let i = at - 1; i >= 0; i--) {
    const c = source[i]!
    if (c === ')' || c === ']' || c === '}') depth++
    else if (c === '[' || c === '{') {
      if (depth) depth--
      // Out of a literal: a comma in it is not one of the call.
      else second = false
    } else if (c === '(') {
      if (depth) depth--
      else
        return second
          ? /\b(?:assert\.(?=[a-z])|(?=isMatch))(equal|notEqual|deepEqual|match|matchOnly|isMatch|isMatchOnly)(<[^>]*>)?\s*$/.exec(
              source.slice(0, i),
            )?.[1]
          : undefined
    } else if (c === ',' && !depth) second = true
  }
  return undefined
}

/**
 * The config that ubq makes for a folder whose `tsconfig.json` has
 * only references to other configs, as each project of Nx has
 *. `tsc -p` of such a file reads no file. The new config
 * extends the referenced config of the folder that has a test
 * file of `files` (absolute paths). `extends` does not copy
 * `references`, so the checker reads the source of the other
 * projects, and they need no build. Undefined if the folder has no
 * such config.
 */
export const ownConfig = (folder: string, files: string[]): { base: string; text: string } | undefined => {
  // Undefined for a file that is absent, or that this code cannot
  // read: the checker reports it.
  const read = (file: string): Tsconfig | undefined => {
    try {
      const text = readFileSync(file, 'utf8')
      // Most configs have no references: no parse for them.
      return file.endsWith(`${sep}tsconfig.json`) && !text.includes('"references"')
        ? undefined
        : (JSON.parse(plainJson(text)) as Tsconfig)
    } catch {
      return undefined
    }
  }
  const json = read(join(folder, 'tsconfig.json'))
  if (!json || !Array.isArray(json.files) || json.files.length || json.include?.length) return undefined
  const inside = files.filter(file => file.startsWith(folder + sep))
  for (const { path } of json.references ?? []) {
    const base = resolve(folder, path)
    const config = dirname(base) === folder && base.endsWith('.json') ? read(base) : undefined
    if (!config || !inside.some(file => listed(config, folder, file))) continue
    // A path of `paths` can go to a different project. With the
    // root of the monorepo as `rootDir`, that is not TS6059. The
    // base config of the monorepo is at its root.
    let top = folder
    const up = (file: string, config: Tsconfig | undefined): void => {
      for (const name of [config?.extends ?? []].flat()) {
        const next = resolve(dirname(file), name.endsWith('.json') ? name : `${name}.json`)
        if (folder.startsWith(dirname(next) + sep) && dirname(next).length < top.length) top = dirname(next)
        // A config of the folder extends the tsconfig.json of the folder.
        if (next !== join(folder, 'tsconfig.json')) up(next, read(next))
        else up(next, json)
      }
    }
    up(base, config)
    const options = { composite: false, noEmit: true, rootDir: relative(folder, top).split(sep).join('/') || '.' }
    return {
      base,
      text: `// ubq made this file for its type check. The tsconfig.json of this
// folder has only "references", and "tsc --noEmit -p" of it reads
// no file. Change this file as the project needs, and commit it.
${JSON.stringify({ extends: `./${relative(folder, base)}`, compilerOptions: options }, null, 2)}
`,
    }
  }
  return undefined
}

/**
 * The config files that have a test file of the run in their
 * folder: one of the project root, and one of each folder from a
 * test file up to the root. A project with a second program in a
 * folder (a second Worker) has a config there for its files. The
 * file of a folder is `tsconfig.ubq.json`, or `tsconfig.json`.
 */
const configFiles = (root: string, files: string[]): string[] => {
  const configs = new Map<string, string>()
  const paths = files.map(file => join(root, file))
  const add = (dir: string): void => {
    if (configs.has(dir) || !existsSync(join(dir, 'tsconfig.json'))) return
    const own = join(dir, OWN_CONFIG)
    const made = existsSync(own) ? undefined : ownConfig(dir, paths)
    if (made)
      try {
        writeFileSync(own, made.text)
        process.stderr.write(
          `note: ubq wrote ${rel(own)} for its type check. ${rel(join(dir, 'tsconfig.json'))} has only "references", and "tsc -p" of it reads no file. The new file extends ${rel(made.base)}. Commit it.\n`,
        )
      } catch {
        // ubq: not measured: a folder that the run cannot write to
      }
    configs.set(dir, existsSync(own) ? own : join(dir, 'tsconfig.json'))
  }
  add(root)
  for (const file of paths) for (let dir = dirname(file); dir.startsWith(root + sep); dir = dirname(dir)) add(dir)
  return [...configs.values()]
}

/**
 * The names of the files that the checker reads also if no test
 * file imports them: declaration files, which can declare a
 * global or a module, and files of type tests.
 */
const ALWAYS = [
  ...['ts', 'mts', 'cts'].map(ext => `*.d.${ext}`),
  ...['test', 'spec'].flatMap(kind => ['ts', 'tsx', 'mts', 'cts'].map(ext => `*.${kind}-d.${ext}`)),
]

/** The patterns for the `ALWAYS` files of one `include` pattern of a tsconfig. */
const always = (pattern: string): string[] => {
  const last = pattern.split('/').at(-1)!
  if (/\.d\.[cm]?ts$/.test(last) || TYPE_TEST_FILE.test(last)) return [pattern]
  // `src/*` and `src/**/*.ts`: the files of the same folders.
  if (/^\*(\.[cm]?tsx?)?$/.test(last)) return ALWAYS.map(name => pattern.slice(0, -last.length) + name)
  // A folder.
  if (last === '**' || !/[*?]|\.([cm]?[jt]sx?|json)$/.test(last))
    return ALWAYS.map(name => `${pattern}${pattern && '/'}${last === '**' ? '' : '**/'}${name}`)
  return []
}

/**
 * The text of a config that extends `config`, for a check of the
 * test files of the run (`files`, absolute paths) and of what they
 * import. The checker reads no other source file that `config`
 * lists, only its declaration files and its files of type tests.
 * Undefined if a config that `config` extends cannot be read: the
 * check is then of `config` itself.
 */
export const runConfig = (config: string, files: string[]): string | undefined => {
  const folder = dirname(config)
  try {
    const lists = tsLists(config)
    const options = tsOptions(config)
    const js = !!options.allowJs || !!options.checkJs
    const path = (name: string): string => resolve(folder, name).split(sep).join('/')
    // A config does not get the references of the config that it extends.
    const { references } = JSON.parse(plainJson(readFileSync(config, 'utf8'))) as Tsconfig
    return JSON.stringify({
      extends: path(config),
      ...(references && { references: references.map(ref => ({ ...ref, path: path(ref.path) })) }),
      files: [
        ...(lists.files ?? []).filter(name => always(name).length).map(path),
        ...files.filter(file => (js || /\.[cm]?tsx?$/.test(file)) && listed(lists, folder, file)).map(path),
      ],
      include: (lists.include ?? (lists.files ? [] : [''])).flatMap(always).map(path),
    })
  } catch {
    return undefined
  }
}

/**
 * Runs the checker on one config file, for the test files of the
 * run (`files`, absolute paths). `part` is true for a run of a
 * selection of the tests.
 */
const check = (
  tsc: string[],
  root: string,
  config: string,
  files: string[],
  part: boolean,
): { child?: ChildProcess; errors: Promise<TypeCheckError[]> } => {
  // The checker keeps its data for the next run. Each config has
  // its own file. A selection has a different one: its data is
  // not that of all the tests.
  const folder = dirname(config)
  const name = `tsbuildinfo${folder === root ? '' : `-${rel(folder).replaceAll('/', '-')}`}${part ? '-part' : ''}`
  // Two runs at the same time have different test files.
  const made = join(stateDir(), 'types', `${name}-${process.pid}.json`)
  const text = runConfig(config, files)
  const data = join(stateDir(), 'types', name)
  if (text !== undefined) {
    mkdirSync(dirname(made), { recursive: true })
    writeFileSync(made, text)
    // The data of the checker is for one list of declaration files.
    // TypeScript 7.0 keeps the error of a name that a new
    // declaration file gives, so a different list starts with no
    // data.
    const { include } = JSON.parse(text) as { include: string[] }
    const list = globSync(
      include.map(pattern => relative(folder, pattern).split(sep).join('/')),
      { cwd: folder, exclude: path => /(^|[\\/])node_modules$/.test(path) },
    )
      .sort()
      .join('\n')
    let before: string | undefined
    try {
      before = readFileSync(`${data}.files`, 'utf8')
    } catch {
      // The first check with this data.
    }
    if (before !== list) {
      rmSync(data, { force: true })
      writeFileSync(`${data}.files`, list)
    }
  }
  const failed = (error: Error): TypeCheckError[] => [
    { type: 'type-error', code: 'ubq', message: `the type checker did not start: ${error.message}` },
  ]
  let child: ChildProcess
  try {
    child = spawn(
      tsc[0]!,
      [
        ...tsc.slice(1),
        '--noEmit',
        '--pretty',
        'false',
        '--incremental',
        '--tsBuildInfoFile',
        data,
        '-p',
        text === undefined ? config : made,
      ],
      // PWD: a program can take its working directory from it, with
      // a symbolic link in the path. The paths of the errors are
      // then not below the root.
      { cwd: root, env: { ...process.env, PWD: root }, stdio: ['ignore', 'pipe', 'pipe'] },
    )
  } catch (error) {
    // On Windows, a file that is not a program throws here.
    return { errors: Promise.resolve(failed(error as Error)) }
  }
  const errors = new Promise<TypeCheckError[]>(done => {
    let text = ''
    let stderr = ''
    child.stdout!.setEncoding('utf8').on('data', (data: string) => (text += data))
    child.stderr!.setEncoding('utf8').on('data', (data: string) => (stderr += data))
    const errors: TypeCheckError[] = []
    child.on('error', error => done(failed(error)))
    child.on('close', (code, signal) => {
      rmSync(made, { force: true })
      const sources = new Map<string, string | undefined>()
      const read = (file: string): string | undefined => {
        if (!sources.has(file))
          try {
            sources.set(file, readFileSync(resolve(root, file), 'utf8'))
          } catch {
            // ubq: not measured: tsc names files that exist
            sources.set(file, undefined)
          }
        return sources.get(file)
      }
      for (const line of text.split('\n')) {
        const m = ERROR.exec(line)
        if (m)
          errors.push({
            type: 'type-error',
            code: m[4]!,
            message: cut(m[5]!),
            ...(m[1] && { at: { file: rel(resolve(root, m[1])), line: +m[2]!, column: +m[3]! } }),
          })
        // More lines of the same message have an indent.
        else if (line.startsWith(' ') && errors.length) errors.at(-1)!.message += '\n' + cut(line.trim())
      }
      // A folder of the project with its own package.json is a
      // different project, also for the type check: a
      // tsconfig with no `include` reads each file below it.
      const reported = errors.length
      const foreign = new Map<string, boolean>()
      const other = (dir: string): boolean => {
        // A file on a different drive of Windows has an absolute
        // path here.
        if (dir === '.' || dir.startsWith('..') || isAbsolute(dir)) return false
        let known = foreign.get(dir)
        if (known === undefined)
          foreign.set(dir, (known = existsSync(join(root, dir, 'package.json')) || other(dirname(dir))))
        return known
      }
      for (let i = errors.length - 1; i >= 0; i--)
        if (errors[i]!.at && other(dirname(errors[i]!.at!.file))) errors.splice(i, 1)
      // A checker that the system stopped, or that failed, has no
      // result. No errors from it does not mean that the types are
      // correct.
      if (signal || (code && !reported))
        errors.push({
          type: 'type-error',
          code: 'ubq',
          message: `the type checker of ${rel(config)} stopped with ${signal ?? `exit code ${code}`}, and its result is not complete. Run again.${stderr.trim() ? '\n' + stderr.trim().slice(-500) : ''}`,
        })
      // The expected value of an assertion has the type of the
      // actual value. The message of tsc names only a "parameter".
      for (const error of errors) {
        // The option that reports this syntax is for Node.
        if (error.code === 'TS1294')
          error.message +=
            '\nhint: Node cannot run this syntax with only its types removed. Change this syntax, or run `ubq doctor`: it has the other choices for the person who owns the project.'
        if (error.code === 'TS6305')
          error.message +=
            '\nhint: the tsconfig has "references", and the checker reads a referenced project from its build output, which is not there or is old. Build the referenced projects (tsc -b), in CI too, before the tests.'
        // `any` with no import is the type of TypeScript.
        if (error.code === 'TS2693' && error.message.startsWith("'any' ")) {
          error.message +=
            "\nhint: any.number and the other functions for a pattern are in the object any of ubqtest. Import it: import { any } from 'ubqtest'"
          continue
        }
        const source = error.at && read(error.at.file)
        if (!source) continue
        let at = 0
        for (let line = 1; line < error.at!.line; line++) at = source.indexOf('\n', at) + 1
        const method = expectedOf(source, at + error.at!.column - 1)
        if (method && /atch/.test(method)) {
          const name = method.startsWith('is') ? method : `assert.${method}`
          error.message += `\nhint: this is the pattern of ${name}. It must fit the type of the actual value: its keys, and the types of their values. A value of an interface type does not fit a type with an index signature, such as a JSON type. For a pattern that does not fit on purpose: ${name}<unknown>(value, pattern)`
        } else if (method)
          error.message += `\nhint: this is the expected value of assert.${method}. It must have the type of the actual value. To compare two different types on purpose: assert.${method}<unknown>(a, b)`
      }
      done(errors)
    })
  })
  return { child, errors }
}

/**
 * Runs `tsc --noEmit` for each `tsconfig.json` of the project that
 * has a test file of the run in its folder. `files` are the
 * test files of the run, as paths from the project root. The
 * checker reads those of them that the config lists, what they
 * import, and the declaration files and the files of type tests
 * of the config. `part` is true for a run of a selection of the
 * tests. Returns undefined if the project has no such config, or
 * no `typescript` package.
 *
 * With `background`, the checker does not keep the process open:
 * a test file that runs in this process must see when its own work
 * ends. `wait` of the result keeps the process open for the checker.
 */
export const typeCheck = (background = false, files: string[] = [], part = false): Checking | undefined => {
  const root = projectRoot()
  const tsc = compiler(root)
  // A path of the command can have a link to the project in it.
  // The root has none.
  files = files.map(file => {
    try {
      return rel(realpathSync(join(root, file)))
    } catch {
      // ubq: not measured: the run has only test files that exist
      return file
    }
  })
  const configs = tsc ? configFiles(root, files) : []
  if (!tsc || !configs.length) return undefined
  const paths = files.map(file => join(root, file))
  const checks = configs.map(config => check(tsc, root, config, paths, part))
  type Handle = { ref?(): void; unref?(): void }
  const handles: Handle[] = checks.flatMap(({ child }) =>
    child ? [child, child.stdout as Handle, child.stderr as Handle] : [],
  )
  if (background) for (const h of handles) h.unref?.()
  return {
    // Two configs can have the same file.
    errors: Promise.all(checks.map(one => one.errors)).then(lists => {
      const seen = new Set<string>()
      return lists.flat().filter(error => {
        const key = JSON.stringify([error.at, error.code, error.message])
        return !seen.has(key) && !!seen.add(key)
      })
    }),
    wait() {
      for (const h of handles) h.ref?.()
    },
  }
}
