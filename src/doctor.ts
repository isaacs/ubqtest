// `ubq doctor`: checks the setup of the project, and states the fix
// for each problem.
import { existsSync, globSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
// Not a named import: Bun does not have the function that removes types.
import * as nodeModule from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { aliasOf, config, isBuild, OLD_COVERAGE_CHECK } from './config.ts'
import { gitIgnored } from './git.ts'
import { names } from './load-hook.ts'
import { projectRoot } from './project.ts'
import { otherProjects, select, UsageError, workspaces } from './runner.ts'
import type { Node } from './instrument.ts'
import { transformer } from './transform.ts'
import { listed, OWN_CONFIG, plainJson, type Tsconfig, tsOptions } from './tsconfig.ts'
import { ownConfig, TYPE_TEST_FILE } from './typecheck.ts'
import { vitestWorkers } from './vitest-config.ts'
import { counted } from './counted.ts'

// The source is `.ts`, and the bundle is `.js`.
const INSTRUMENT = import.meta.url.endsWith('.ts') ? './instrument.ts' : './instrument.js'

/** The module names of the test tools that a project removes after the change to ubq. */
const TOOLS = String.raw`vitest|@vitest\/[^'"]+|@cloudflare\/vitest-[^'"]+|cloudflare:test|jest|@jest\/[^'"]+|tap|@tapjs\/[^'"]+|tape|ava|mocha|@playwright\/test`
/** Text that names such a tool: an import, a module declaration, or a reference to its types. */
export const OLD_TOOL = new RegExp(
  String.raw`(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bdeclare\s+module\s+|\btypes=)(['"])(${TOOLS})\1`,
)
const TOOL_NAME = new RegExp(`^(?:${TOOLS})$`)
/** A module declaration, or a reference to types: the syntax tree has no import for them. */
const TOOL_TYPES = new RegExp(String.raw`(?:\bdeclare\s+module\s+|\btypes=)(['"])(${TOOLS})\1`)

/** An import of a relative path with the extension of a TypeScript file. */
const TS_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])\.{1,2}\/[^'"\n]*\.[cm]?tsx?\1/

/** An import from the Workers runtime, or from the Workers helpers of ubq. */
const WORKERS_IMPORT = /^(cloudflare:|ubqtest\/workers$)/

/** TypeScript syntax that has code: a name in it can be a value. */
const TS_CODE =
  /^TS(As|Satisfies|NonNull|Instantiation)Expression$|^TS(TypeAssertion|Enum|Module|ExportAssignment|ParameterProperty)/

interface Import {
  from: string
  /** A statement of only types. */
  type: boolean
  /** `import()` and `require()` run only when their code runs. */
  late: boolean
  /**
   * False if a compiler removes the statement: the code uses none
   * of its names as a value. Node, which only removes types, keeps
   * such a statement.
   */
  kept: boolean
  /** A call of `require()`. */
  require: boolean
  /** The statement has import attributes: `with { type: 'json' }`. */
  attributes: boolean
}

/**
 * The module names that the code of a file imports, with `import`,
 * `export ... from`, `import()`, and `require()`. Text in a string
 * or a comment is not an import. Empty for a file that does not
 * parse.
 */
const importsOf = (source: string, file: string): Import[] => {
  const { parse, children } = createRequire(import.meta.url)(INSTRUMENT) as typeof import('./instrument.ts')
  const found: (Import & { names?: string[] })[] = []
  /** The names that the code uses as a value. */
  const values = new Set<unknown>()
  const find = (node: Node, types = false): void => {
    const call = node.type === 'CallExpression' && (node.callee as Node).name === 'require'
    const from = (call ? (node.arguments as Node[])[0] : node.source) as Node | undefined
    const names = node.type === 'ImportDeclaration' ? (node.specifiers as Node[]) : []
    if (typeof from?.value === 'string')
      found.push({
        from: from.value,
        type: (node.importKind ?? node.exportKind) === 'type',
        late: call || node.type === 'ImportExpression',
        kept: true,
        require: call,
        attributes: !!(node.attributes as Node[] | undefined)?.length,
        ...(names.length && {
          names: names.filter(name => name.importKind !== 'type').map(name => String((name.local as Node).name)),
        }),
      })
    if (names.length) return
    if (node.type === 'Identifier' && !types) values.add(node.name)
    types ||= node.type.startsWith('TS') && !TS_CODE.test(node.type)
    for (const child of children(node)) find(child, types)
  }
  try {
    find(parse(source, file))
  } catch {
    // The run reports a file that does not parse.
  }
  return found.map(({ names, ...item }) => ({ ...item, kept: !names || names.some(name => values.has(name)) }))
}

/**
 * True if the code of a file imports an old test tool, or names its
 * types. The text of a string or a comment that looks like an
 * import is not one: the tests of a tool that converts have it.
 */
const usesOldTool = (source: string, file: string): boolean =>
  OLD_TOOL.test(source) && (TOOL_TYPES.test(source) || importsOf(source, file).some(i => TOOL_NAME.test(i.from)))

/** True if the code of a test file imports a module of the Workers runtime. Not an import of only types. */
export const workersTest = (source: string, file: string): boolean =>
  /from\s+['"](cloudflare:|ubqtest\/workers)/.test(source) &&
  importsOf(source, file).some(i => !i.type && WORKERS_IMPORT.test(i.from))

/**
 * True for a file of type tests, by the name that vitest gives them
 * (`*.test-d.ts`), with no call of `assert`: its tests check only
 * types, and each fails in a run, because it has no assertion.
 */
export const typeTests = (file: string, source: string): boolean =>
  TYPE_TEST_FILE.test(file) && !/\bassert\b/.test(source)

/** The text of an import statement, and of an `import()` call, with the name of the module. */
const IMPORT_FROM = /(?:\bfrom\s*|\bimport\s*)(['"])([^'"\n]+)\1/g
const IMPORT_CALL = /\bimport\s*\(\s*(['"])([^'"\n]+)\1/g

/** The extensions of the files that Node loads, and of JSX files, which have their own check. */
const LOADS = /\.([cm]?[jt]s|[jt]sx|json|node|wasm)$/

/** Code that only Bun runs: the global, or a module of Bun. */
const BUN_CODE = /\bBun\.[A-Za-z]|(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])bun(?::[\w/]+)?\1/

/**
 * The choice for a project with source that Node cannot run with
 * only its types removed. The person who owns the project makes it.
 */
const hardChoice = (root: string): string => {
  const swc = 'Compile with swc: ubq convert --transform=swc, which installs @swc/core as a devDependency.'
  const bun =
    'Run the tests on Bun (bun node_modules/ubqtest/cli.js). Coverage on Bun has gaps that coverage on Node does not have, and on Bun a class with decorators does not load if a parameter of its constructor has a type that the file imports with no "import type".'
  const version = tsVersion(root)
  const start = 'Do not choose for the person who owns the project. Ask them to choose one of'
  // "transform": "typescript" needs version 5 or 6.
  return version && !/^[56]\./.test(version)
    ? `${start} two. (1) ${swc} (2) ${bun} With each of the two, tsconfig.json does not set "erasableSyntaxOnly". The typescript package of the project (version ${version}) cannot compile for the tests: that needs version 5 or 6.`
    : `${start} three. (1) Compile with the typescript package of the project (version 5 or 6): ubq convert --transform=typescript. A file of 10 KB then costs about 4 ms, one time for each change of the file. (2) ${swc.replace('swc:', 'swc, which is about 10 times faster:')} (3) ${bun} With each of the three, tsconfig.json does not set "erasableSyntaxOnly".`
}

/** The version of the typescript package of the project. Undefined if it has none. */
const tsVersion = (root: string): string | undefined => {
  try {
    const file = createRequire(join(root, 'package.json')).resolve('typescript/package.json')
    return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version
  } catch {
    return undefined
  }
}

/**
 * False if the tsconfig file names its files, and the test file is
 * not one of them. True if this check cannot know: a config that
 * does not parse, one with `references`, or one that gets its list
 * from a base config.
 */
const tsIncludes = (config: string, file: string): boolean => {
  let json: Tsconfig
  try {
    json = JSON.parse(plainJson(readFileSync(config, 'utf8')))
  } catch {
    return true
  }
  // A config with only references to other configs, as Nx makes:
  // `tsc -p` of this file checks no file.
  if (Array.isArray(json.files) && !json.files.length && !json.include?.length) return false
  if (json.references || (json.extends && !json.include && !json.files)) return true
  return listed(json, dirname(config), file)
}

/** True if an `exclude` pattern of the tsconfig file names the file. */
const tsExcludes = (config: string, file: string): boolean => {
  let json: Tsconfig
  try {
    json = JSON.parse(plainJson(readFileSync(config, 'utf8')))
  } catch {
    // ubq: not measured: tsIncludes is true for a config that does not parse
    return false
  }
  return !!json.exclude && listed({ include: json.exclude }, dirname(config), file)
}

/** Prints one line for each check. Returns the count of problems. */
export const doctor = (out: (text: string) => void): number => {
  let problems = 0
  const ok = (text: string): void => out(`ok   ${text}`)
  const fix = (text: string): void => {
    problems++
    out(`FIX  ${text}`)
  }
  const root = projectRoot()
  const some = (files: string[]): string =>
    `${files.slice(0, 5).join(', ')}${files.length > 5 ? `, and ${files.length - 5} more` : ''}`

  const v = process.versions
  if (v.deno) ok(`Deno ${v.deno}`)
  else if (v.bun) ok(`Bun ${v.bun}`)
  // The two functions of Node that ubq needs, not a version number:
  // load hooks in the thread of the program, and TypeScript files
  // with no flag. Node 22.18 is the first version with the two.
  else if (typeof nodeModule.registerHooks === 'function' && process.features.typescript) ok(`Node ${v.node}`)
  // ubq: not measured: the tests run on a Node that has the two
  else fix(`Node ${v.node} is too old. ubq needs Node 22.18 or later. Install it, and put it first on the path.`)

  if (existsSync(join(root, 'package.json'))) ok(`project: ${root}`)
  else fix(`no package.json at or above ${root}. The folder of package.json is the project. Run: npm init -y`)
  // The root of a monorepo: each folder with a package.json is its
  // own project.
  const projects = workspaces()
  if (projects.length)
    out(
      counted`note this folder is the root of a monorepo with ${projects.length} project|projects (${projects.slice(0, 3).join(', ')}${projects.length > 3 ? ', ...' : ''}). ubq runs the tests of one project: run ubq and ubq doctor in the folder of a project. At the root, ubq runs each project, one after the other, only if the root has no test files of its own.`,
    )

  try {
    createRequire(join(root, 'package.json')).resolve('ubqtest')
    ok("import from 'ubqtest' works in this project")
  } catch {
    fix("the project cannot import 'ubqtest'. Run: npm install --save-dev ubqtest")
  }

  let tests: string[] = []
  try {
    tests = select([]).map(s => s.file)
    if (tests.length) ok(counted`${tests.length} test file|files`)
    else
      fix(
        'no test files. The name of a test file must end in .test.ts (or .test.js, .test.mts, ...). Rename the files, or set "ubq": { "include": ["test/**/*.ts"] } in package.json.',
      )
  } catch (error) {
    // ubq: not measured: select() throws only usage errors
    if (!(error instanceof UsageError)) throw error
    fix(error.message)
    // Each check below reads the configuration.
    out(
      counted`doctor: ${problems} problem|problems. The other checks need a configuration with no error: correct it, and run ubq doctor again.`,
    )
    return problems
  }

  // The root of a monorepo has its own note above.
  const nested = projects.length ? new Map<string, number>() : otherProjects()
  if (nested.size) {
    const dirs = [...nested.keys()]
    const count = [...nested.values()].reduce((a, b) => a + b, 0)
    out(
      counted`note ${count} file|files with the name of a test file is|are in ${dirs.length} folder|folders with a package.json of its|their own (${dirs.join(', ')}). Such a folder is a different project, and ubq in this folder does not run its tests. To run them: ubq in that folder, or ubq with the files as arguments.`,
    )
  }

  const sources = tests.map(file => readFileSync(join(root, file), 'utf8'))
  const denoTests = tests.filter((_, i) => /^\s*Deno\.test\s*\(/m.test(sources[i]!))
  if (denoTests.length)
    fix(
      counted`${denoTests.length} test file|files calls|call Deno.test: ${some(denoTests)}. ubq does not run a test of Deno.test, and "ubq convert" does not change it. Change each one by hand: test(name, fn) and assert from 'ubqtest'. To keep these tests in "deno test", add the files to "ubq": { "exclude": [...] } in package.json.`,
    )

  // A file with no import can have no tests, such as a snapshot file
  // of tap. A file can also get ubqtest through a helper.
  const other = tests.filter(
    (file, i) =>
      !denoTests.includes(file) &&
      !sources[i]!.includes('ubqtest') &&
      (usesOldTool(sources[i]!, tests[i]!) || !/\b(import|require)\b/.test(sources[i]!)),
  )
  if (other.length)
    fix(
      counted`${other.length} test file|files does|do not import ubqtest: ${other.slice(0, 5).join(', ')}${other.length > 5 ? `, and ${other.length - 5} more` : ''}. Convert each test file: ubq convert <file>. Remove each file that is not a test file, or add it to "ubq": { "exclude": [...] } in package.json.`,
    )

  // A call of the old tool in a test of ubq runs with no effect, or
  // fails with a message of that tool. An import of only types
  // makes no call.
  const both = tests.flatMap((file, i) => {
    if (!sources[i]!.includes('ubqtest') || !OLD_TOOL.test(sources[i]!)) return []
    const tool = importsOf(sources[i]!, file).find(from => !from.type && TOOL_NAME.test(from.from))
    return tool ? [`${file} (${tool.from})`] : []
  })
  if (both.length)
    fix(
      counted`${both.length} test file|files imports|import ubqtest and a different test tool: ${both.slice(0, 5).join(', ')}${both.length > 5 ? `, and ${both.length - 5} more` : ''}. A call of the old tool in a test of ubq, such as vi.resetAllMocks() or expect(x).toBe(y), has no effect, or fails with a message of that tool. Do each TODO(ubq) of the file, change each call that remains, and remove the import.`,
    )

  // The variable of ubq 1 for the coverage check, in a script or in
  // a workflow of the project.
  let workflows: string[] = []
  try {
    workflows = readdirSync(join(root, '.github/workflows')).map(name => `.github/workflows/${name}`)
  } catch {
    // The project has no workflows.
  }
  const oldCheck = ['package.json', ...workflows].filter(file => {
    try {
      return readFileSync(join(root, file), 'utf8').includes('UBQ_COVERAGE_CHECK')
    } catch {
      return false
    }
  })
  if (oldCheck.length) fix(`${some(oldCheck)}: ${OLD_COVERAGE_CHECK}`)

  let workersPool = false
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    const all = { ...pkg.dependencies, ...pkg.devDependencies }
    workersPool = '@cloudflare/vitest-pool-workers' in all || '@cloudflare/vitest-plugin' in all
  } catch {
    // The check of package.json above reports this.
  }
  /** Folders that are not part of the project: packages, hidden folders, and other projects. */
  const skip = (path: string): boolean =>
    /(^|[\\/])(node_modules$|\.)/.test(path) || existsSync(join(root, path, 'package.json'))

  const { typecheck, workers, dom, alias, compile } = config()
  // Bun and Deno compile TypeScript themselves.
  const transform = v.bun || v.deno ? undefined : config().transform
  if (dom) {
    let found = true
    try {
      createRequire(join(root, 'package.json')).resolve(dom.package)
    } catch {
      found = false
    }
    if (v.deno)
      fix(
        '"ubq.dom" is set, and jsdom and happy-dom do not load in a test process of Deno. Run the test files that need a DOM on Node or on Bun.',
      )
    else if (found) ok(`${dom.package}, for test files with a DOM`)
    else
      fix(
        `"ubq.dom" names the package ${dom.package}, and the project does not have it. Run: npm install --save-dev ${dom.package}`,
      )
  }
  const inWorkers = workers ? [] : tests.filter((file, i) => workersTest(sources[i]!, file))
  if (workers) {
    const absent = workers.map(entry => entry.config).filter(path => !existsSync(join(root, path)))
    let wrangler = true
    try {
      createRequire(join(root, 'package.json')).resolve('wrangler')
    } catch {
      wrangler = false
    }
    if (absent.length)
      fix(`"ubq.workers" in package.json names a wrangler config that does not exist: ${absent.join(', ')}`)
    else if (!wrangler)
      fix(
        '"ubq.workers" is set, and the project does not have wrangler. Tests in the Workers runtime need it. Run: npm install --save-dev wrangler',
      )
    else ok('wrangler, for tests in the Workers runtime')
  } else if (workersPool || inWorkers.length) {
    // One entry for each Worker: from the vitest config of the
    // project, or from the wrangler configs that the project has.
    const { parse, children } = createRequire(import.meta.url)(INSTRUMENT) as typeof import('./instrument.ts')
    const vitest = vitestWorkers(root, parse, children)
    const configs = globSync('**/wrangler.{jsonc,json,toml}', { cwd: root, exclude: skip })
      .map(file => file.split('\\').join('/'))
      // The first entry that has a file wins: a folder goes before the root.
      .sort((a, b) => b.split('/').length - a.split('/').length || a.localeCompare(b))
    const entries =
      vitest?.projects.map(project => project.entry) ??
      (configs.length ? configs : ['wrangler.jsonc']).map(config => ({
        config,
        include: [config.includes('/') ? `${config.slice(0, config.lastIndexOf('/'))}/**/*.test.ts` : '**/*.test.ts'],
      }))
    const about = `this project has tests of a Cloudflare Worker (${
      inWorkers.length
        ? `${some(inWorkers)} ${inWorkers.length > 1 ? 'import' : 'imports'} from 'cloudflare:' or 'ubqtest/workers'`
        : 'package.json has the vitest plugin for Workers'
    }). They must run in the Workers runtime, which needs the "workers" key of the ubq configuration.`
    // `ubq convert` writes the key. A person who adds it by hand
    // first does the work two times. It is not a problem now.
    if (vitest)
      out(`note ${about} Do not add it by hand: "ubq convert" writes it to package.json, from ${vitest.file}.`)
    else
      fix(
        `${about} Add to "ubq" in package.json, and check the path of each wrangler config and the globs of its test files:\n${JSON.stringify({ workers: entries }, null, 2)}`,
      )
  }

  // A file that imports only `baseURL` opens no page.
  if (sources.some(source => /\{[^}]*\bbrowser\b[^}]*\}[^\n;]*['"]ubqtest\/browser['"]/.test(source))) {
    try {
      createRequire(join(root, 'package.json')).resolve('playwright-core')
      ok(
        "playwright-core, for 'ubqtest/browser'. If a test says that the browser is not installed: npx ubq browser install",
      )
    } catch {
      fix(
        "a test file imports browser from 'ubqtest/browser', and the project does not have playwright-core. Run: npm install --save-dev playwright-core, then: npx ubq browser install",
      )
    }
  }

  // Not a file that git ignores, such as the output of a build.
  const ignored = gitIgnored(root)
  const code = globSync('**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}', { cwd: root, exclude: skip })
    .map(file => file.split('\\').join('/'))
    .filter(file => !ignored(file))
  // The test files, and the files that they import, by the text of
  // each import with a relative path.
  let loadedFiles: Set<string> | undefined
  const imported = (): Set<string> => {
    if (loadedFiles) return loadedFiles
    loadedFiles = new Set(tests)
    for (const file of loadedFiles) {
      let text = ''
      try {
        text = readFileSync(join(root, file), 'utf8')
      } catch {
        // ubq: not measured: the list has only files that exist
      }
      for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g)) {
        // A relative path, or a name of the `alias` key for a file of the project.
        const to = /^\.{1,2}\//.test(m[2]!) ? resolve(root, dirname(file), m[2]!) : alias && aliasOf(m[2]!, alias)
        if (!to || !isAbsolute(to)) continue
        const path = relative(root, to).split('\\').join('/')
        const base = path.replace(/\.[cm]?js$/, '')
        const found = [
          path,
          ...['.ts', '.tsx', '.mts', '.cts', '/index.ts'].flatMap(end => [base + end, path + end]),
        ].find(name => code.includes(name))
        if (found) loadedFiles.add(found)
      }
    }
    return loadedFiles
  }
  // Files that look like test files, and that `ubq` does not run.
  // The tests of a file that a test file imports run.
  /** Such files with tests of types only: the type check is their run. */
  const typeOnly: string[] = []
  const stray = code
    .filter(file => {
      if (tests.includes(file)) return false
      const source = readFileSync(join(root, file), 'utf8')
      if (!/^import .* from ['"]ubqtest['"]/m.test(source) || !/^\s*test\(/m.test(source)) return false
      if (typeTests(file, source)) typeOnly.push(file)
      return !typeOnly.includes(file)
    })
    .filter(file => !imported().has(file))
    .sort()
  if (typeOnly.length)
    out(
      counted`note ${typeOnly.length} file|files of type tests has|have no call of assert: ${some(typeOnly.sort())}. "ubq" does not run it|them, and must not: a test with no assertion fails. The type check of each run reads a file that the tsconfig.json of its folder has. Do not add it|them to "include" of the ubq configuration.`,
    )
  if (stray.length) {
    const more = stray.length > 5 ? `, and ${stray.length - 5} more` : ''
    fix(
      counted`${stray.length} file|files has|have tests, and "ubq" with no arguments does not run them: ${stray.slice(0, 5).join(', ')}${more}. Give each one a name that ends in .test.ts, or add them to "ubq": { "include": [...] } in package.json.`,
    )
  }

  // Test files of a different tool that `ubq` does not run: a tap
  // file has no `.test.` in its name.
  const old = code
    .filter(
      file => !tests.includes(file) && !isBuild(file) && usesOldTool(readFileSync(join(root, file), 'utf8'), file),
    )
    .sort()
  if (old.length) {
    const folders = [...new Set(old.map(file => (file.includes('/') ? file.slice(0, file.indexOf('/')) : file)))]
    fix(
      counted`${old.length} file|files imports|import a different test tool, and "ubq" does not run it|them: ${old.slice(0, 5).join(', ')}${old.length > 5 ? `, and ${old.length - 5} more` : ''}. Read "ubq guide convert", then: ubq convert ${folders.join(' ')}`,
    )
  }

  if (transform)
    try {
      transformer(root, transform)
      ok(`transform: ${transform}`)
    } catch (error) {
      fix((error as Error).message)
    }
  // Node removes the types of a file and makes no other change.
  // Bun has no function that does only that, and runs each syntax.
  // With the `transform` key, a compiler makes the JavaScript.
  const strip = transform || v.deno ? undefined : nodeModule.stripTypeScriptTypes
  const hard: string[] = []
  // Node has no loader for a file with JSX. A project can have
  // such files for a web site, with no test of them.
  const jsx: string[] = []
  if (strip) {
    // Node prints a warning the first time that a program removes types.
    const emitWarning = process.emitWarning
    process.emitWarning = () => {}
    for (const file of code) {
      if (!/(?<!\.d)\.[cm]?ts$|\.[jt]sx$/.test(file)) continue
      try {
        if (isBuild(file)) continue
        if (file.endsWith('sx')) {
          jsx.push(file)
          continue
        }
        const source = readFileSync(join(root, file), 'utf8')
        strip(source)
        // A decorator is JavaScript syntax that Node does not have
        // yet. Its line starts with `@Name`, as a line of CSS in
        // a string can: the syntax tree has only the code.
        if (/^[ \t]*@[A-Za-z_$][\w$.]*[ \t]*(\(|$)/m.test(source)) {
          const { parse, children } = createRequire(import.meta.url)(INSTRUMENT) as typeof import('./instrument.ts')
          const decorated = (node: Node): boolean => node.type === 'Decorator' || children(node).some(decorated)
          if (decorated(parse(source, file))) hard.push(file)
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX') hard.push(file)
      }
    }
    process.emitWarning = emitWarning
  }
  // Code for Bun does not run on a different runtime. Not a file
  // that tests for the global: it has code for other runtimes too.
  const forBun = v.bun
    ? []
    : code.filter(file => {
        // A file of types has no code that runs.
        if (/\.d\.[cm]?ts$/.test(file)) return false
        try {
          const source = readFileSync(join(root, file), 'utf8')
          if (!BUN_CODE.test(source) || /\btypeof Bun\b/.test(source)) return false
          // The text can be in a comment or a string: the syntax
          // tree has only the code.
          const { parse, children } = createRequire(import.meta.url)(INSTRUMENT) as typeof import('./instrument.ts')
          const bun = (node: Node): boolean => {
            const object = node.object as Node | undefined
            const callee = node.callee as Node | undefined
            const from = (callee?.name === 'require' ? (node.arguments as Node[])[0] : node.source) as Node | undefined
            return (
              (node.type === 'MemberExpression' && object?.type === 'Identifier' && object.name === 'Bun') ||
              (typeof from?.value === 'string' && /^bun(?::[\w/]+)?$/.test(from.value)) ||
              children(node).some(bun)
            )
          }
          try {
            return bun(parse(source, file))
          } catch {
            // A file that does not parse: the text is all there is.
            return true
          }
          // ubq: not measured: the list has only files that exist
        } catch {
          return false
        }
      })
  // An import statement, in a file that the tests load, of a module
  // that is not there: the file does not load. A compiler, Bun, and
  // Deno remove an import of only types that has no `type` keyword.
  // Bun and Deno have more names for a package than Node has: the
  // check there is of relative paths only. A module that a test
  // file names in `import()` can be a mock.
  const compiled = !!transform || !!v.bun || !!v.deno
  const ownNames = !!v.bun || !!v.deno
  {
    const mocked = new Set(sources.flatMap(source => [...source.matchAll(IMPORT_CALL)].map(m => m[2]!)))
    let own: unknown
    try {
      own = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name
    } catch {
      // The check of package.json above reports this.
    }
    const lost: string[] = []
    // Imports that load on Bun, and that Node refuses. Deno has
    // messages of its own for them.
    const onNode = !v.bun && !v.deno
    /** The files that a test file names in `import()`: each can be a mock. */
    const mockedFiles = new Set(
      tests.flatMap((file, i) => [...sources[i]!.matchAll(IMPORT_CALL)].map(m => resolve(root, dirname(file), m[2]!))),
    )
    const noAttribute: string[] = []
    const noLoader: string[] = []
    const requires: string[] = []
    for (const file of [...imported()].sort()) {
      const dir = dirname(join(root, file))
      const missing = (from: string): boolean => {
        if (mocked.has(from)) return false
        // The target of the `alias` key: a path, or a different name.
        const to = alias && aliasOf(from, alias)
        if (to !== undefined) from = to
        if (/^\.{1,2}\//.test(from) || (to !== undefined && isAbsolute(to))) {
          const path = from.replace(/[?#].*$/, '')
          // A file of types has no code: tsc reports its imports.
          return ![path, `${path}.d.ts`, ...names(path)].some(name => existsSync(resolve(dir, name)))
        }
        // The name of a package: `~/lib` is the package `~`. Not
        // `node:fs`, `#name`, a URL, or a full path.
        if (ownNames || /^[#/]|:/.test(from) || nodeModule.isBuiltin(from)) return false
        const name = from.split('/', from.startsWith('@') ? 2 : 1).join('/')
        if (name === 'bun' || name === own) return false
        for (let folder = dir; ; folder = dirname(folder)) {
          if (existsSync(join(folder, 'node_modules', name))) return false
          if (folder === dirname(folder)) return true
        }
      }
      let source = ''
      try {
        source = readFileSync(join(root, file), 'utf8')
      } catch {
        // ubq: not measured: the list has only files that exist
      }
      /** The path of a relative import of a file that is there, with an extension. */
      const path = (from: string): string => {
        const name = from.replace(/[?#].*$/, '')
        const full = resolve(dir, name)
        return /^\.{1,2}\/.*\.\w+$/.test(name) && existsSync(full) && !mockedFiles.has(full) ? name : ''
      }
      // An ES module has no `require`, unless its code makes one.
      const esm =
        onNode &&
        !/\.c[jt]s$/.test(file) &&
        /\brequire\s*\(\s*['"]/.test(source) &&
        !/createRequire|\b(const|let|var|function)\s+require\b/.test(source)
      const named = [...source.matchAll(IMPORT_FROM)].map(m => m[2]!)
      // The search of the text selects the files to parse.
      if (!esm && !named.some(from => missing(from) || (onNode && path(from) && !/\.[cm]?[jt]s$/.test(path(from)))))
        continue
      const imports = importsOf(source, file)
      for (const { from, type, late, kept, require, attributes } of imports) {
        if (require && esm && imports.some(i => !i.late)) requires.push(`${file} requires '${from}'`)
        if (type || late || (compiled && !kept)) continue
        if (missing(from)) lost.push(`${file} imports '${from}'`)
        else if (onNode && path(from).endsWith('.json') && !attributes) noAttribute.push(`${file} imports '${from}'`)
        else if (onNode && !compile && path(from) && !LOADS.test(path(from))) noLoader.push(`${file} imports '${from}'`)
      }
    }
    if (noAttribute.length)
      fix(
        counted`${noAttribute.length} import|imports of a JSON file has|have no attribute: ${some(noAttribute)}. Node loads a JSON file only with the attribute: import data from './data.json' with { type: 'json' }`,
      )
    if (noLoader.length)
      fix(
        counted`${noLoader.length} import|imports in the files that the tests load names|name a file that Node cannot load: ${some(noLoader)}. Node loads JavaScript, TypeScript, JSON, and WebAssembly files. ubq has no plugins that make code from a file of a different type. Import a file that a build made, or give the test a mock of the module with mockImport.`,
      )
    if (requires.length)
      fix(
        counted`${requires.length} call|calls of require() is|are in an ES module that the tests load: ${some(requires)}. An ES module has no require: the call throws when it runs. Use import, or make the function: const require = createRequire(import.meta.url), with createRequire from 'node:module'.`,
      )
    if (lost.length)
      fix(
        counted`${lost.length} import|imports in the files that the tests load names|name a module that is not there: ${some(lost)}. The file does not load.${ownNames ? '' : ' Node finds a relative path, a package in node_modules, and a name of the "imports" key of package.json. For a name of the "paths" of a tsconfig, or of an alias of the old test tool, add the "alias" key: see "Aliases and export conditions" in: ubq guide config'}`,
      )
  }
  // A question about a file that no test loads is not necessary.
  // With the `compile` key, its function makes the code of a JSX file.
  if (!compile) hard.push(...jsx.filter(file => imported().has(file)).sort())
  const reached = hard.filter(file => imported().has(file))
  const which =
    reached.length && reached.length < hard.length
      ? ` The tests import ${reached.length} of them: ${some(reached)}. No test imports the others now.`
      : ''
  const bunReached = forBun.filter(file => imported().has(file))
  const bunCode = counted`${forBun.length} file|files uses|use the Bun global or a bun: module: ${some(forBun)}.`
  if (bunReached.length)
    fix(
      `${bunCode}${bunReached.length < forBun.length ? ` The tests import ${bunReached.length} of them: ${some(bunReached)}.` : ''} This code runs only on Bun, so run ubq on Bun too: bun node_modules/ubqtest/cli.js doctor, and "test": "bun node_modules/ubqtest/cli.js" in the scripts of package.json. ubq needs Bun 1.4 or later.`,
    )
  else if (forBun.length)
    out(
      `note ${bunCode} No test imports ${forBun.length > 1 ? 'them' : 'it'} now. This code runs only on Bun: a test that imports it must run on Bun (bun node_modules/ubqtest/cli.js).`,
    )
  // On Bun, each syntax runs. A project with code for Bun that
  // also runs its tests on Node gets the question too.
  if (hard.length)
    fix(
      counted`${hard.length} file|files has|have syntax that Node cannot run (enum, namespace, a parameter property, a decorator, or the JSX of a .tsx or .jsx file): ${some(hard)}.${which} Node runs only TypeScript syntax that it can erase. ${hardChoice(root)}`,
    )

  // A call of passes() is a question. With no use of the result, it
  // checks nothing.
  const unused: string[] = []
  for (const file of [...imported()].sort()) {
    let source = ''
    try {
      source = readFileSync(join(root, file), 'utf8')
    } catch {
      // ubq: not measured: the list has only files that exist
    }
    if (!/\bpasses\s*\(/.test(source) || !source.includes('ubqtest')) continue
    const { parse, children } = createRequire(import.meta.url)(INSTRUMENT) as typeof import('./instrument.ts')
    const find = (node: Node): void => {
      let call = node.type === 'ExpressionStatement' ? (node.expression as Node) : undefined
      if (call?.type === 'AwaitExpression' || call?.type === 'UnaryExpression') call = call.argument as Node
      const callee = call?.type === 'CallExpression' ? (call.callee as Node) : undefined
      if (callee?.type === 'Identifier' && callee.name === 'passes')
        unused.push(`${file}:${source.slice(0, node.start).split('\n').length}`)
      children(node).forEach(find)
    }
    try {
      find(parse(source, file))
    } catch {
      // A file that does not parse: the run reports it.
    }
  }
  if (unused.length)
    fix(
      counted`${unused.length} call|calls of passes() has|have no use of the result: ${some(unused)}. passes(fn) gives true or false, and does not fail the test, so such a call checks nothing. Use the result, as in items.find(item => passes(() => check(item))), or assert in the test with no passes.`,
    )

  /** The first file of the project that imports a relative path with a `.ts` extension. */
  let withTs: string | undefined | null = null
  const tsImport = (): string | undefined =>
    (withTs ??= code.find(file => {
      try {
        const source = readFileSync(join(root, file), 'utf8')
        return TS_IMPORT.test(source) && importsOf(source, file).some(i => /^\.{1,2}\/.*\.[cm]?tsx?$/.test(i.from))
        // ubq: not measured: the list has only files that exist
      } catch {
        return false
      }
    }))
  // The type check reads the tsconfig.json of each folder from a
  // test file up to the root. The options must be in a config
  // that has the test files.
  const configs = new Set<string>()
  const bare: string[] = []
  // Test files that the project leaves out of its type check.
  const excluded: string[] = []
  for (const file of [...tests, ...typeOnly].filter(file => /\.[cm]?tsx?$/.test(file))) {
    let found: string | undefined
    let left = false
    for (let dir = dirname(join(root, file)); !found; dir = dirname(dir)) {
      const config = join(dir, 'tsconfig.json')
      const own = join(dir, OWN_CONFIG)
      // The type check reads the config of ubq, or makes it from a
      // config that the tsconfig.json of the folder references.
      if (existsSync(own)) found = tsIncludes(own, join(root, file)) ? own : undefined
      else if (existsSync(config))
        found = tsIncludes(config, join(root, file)) ? config : ownConfig(dir, [join(root, file)])?.base
      const used = existsSync(own) ? own : config
      if (!found && existsSync(used) && tsExcludes(used, join(root, file))) left = true
      if (dir === root) break
    }
    if (found) configs.add(found)
    else if (left) excluded.push(file)
    else bare.push(file)
  }
  if (excluded.length)
    out(
      counted`note ${excluded.length} test file|files is|are in the "exclude" of a tsconfig.json: ${some(excluded)}. ubq does not type check it|them.`,
    )
  const main = join(root, 'tsconfig.json')
  if (bare.length && existsSync(main)) {
    const folder = bare[0]!.includes('/') ? bare[0]!.slice(0, bare[0]!.indexOf('/')) : undefined
    let solution = false
    try {
      const json = JSON.parse(plainJson(readFileSync(main, 'utf8'))) as { files?: unknown[]; references?: unknown }
      solution = !!json.references && Array.isArray(json.files) && !json.files.length
    } catch {
      // Not JSON: the type checker reports it.
    }
    // The config of the tests: `tsconfig.spec.json` is its name in
    // a project of Nx.
    const base = ['tsconfig.test.json', 'tsconfig.spec.json'].find(
      name => existsSync(join(root, name)) && tsIncludes(join(root, name), join(root, bare[0]!)),
    )
    const made = base
      ? { extends: `../${base}` }
      : {
          extends: '../tsconfig.json',
          compilerOptions: {
            noEmit: true,
            ...(tsImport() && { allowImportingTsExtensions: true }),
            ...(!v.bun && !v.deno && !hard.length && !transform && { erasableSyntaxOnly: true }),
          },
          include: ['.'],
        }
    fix(
      counted`${bare.length} test file|files is|are in no tsconfig.json: ${bare.slice(0, 5).join(', ')}${bare.length > 5 ? `, and ${bare.length - 5} more` : ''}. ${solution ? 'tsconfig.json has only "references" to other configs, and no config of its folder that it references has these files. ' : ''}The type check of ubq reads the tsconfig.json of each folder from a test file up to the project root (tsconfig.ubq.json, if the folder has one), and no other file name. ${folder ? `Add ${folder}/tsconfig.json: ${JSON.stringify(made)}. Do not add the test files to the tsconfig.json of the source.` : 'Add them to "include" of tsconfig.json.'}`,
    )
  }
  // With no tsconfig.json from a test file up to the root, no run
  // checks the types of the test files.
  if (bare.length && !existsSync(main) && typecheck !== false) {
    const base = ['tsconfig.test.json', 'tsconfig.spec.json'].find(name => existsSync(join(root, name)))
    out(
      counted`note ${bare.length} TypeScript test file|files is|are in no tsconfig.json, and the project has none: ${some(bare)}. No run checks the types of the tests. The type check of ubq reads tsconfig.json (tsconfig.ubq.json, if the folder has one), and no other file name. To check the types, add tsconfig.json${base ? `: ${JSON.stringify({ extends: `./${base}` })}` : ''}.`,
    )
  }
  // With no TypeScript test file, the config of the project.
  if (!configs.size && !bare.length && existsSync(main)) configs.add(main)
  let fieldNote = false
  for (const tsconfig of configs) {
    const name = relative(root, tsconfig).split('\\').join('/')
    let options: Record<string, unknown> | undefined
    try {
      options = tsOptions(tsconfig)
    } catch {
      // Not a form that this check can read, or a base that is not there.
    }
    if (options) {
      const reasons = {
        allowImportingTsExtensions: `${tsImport()} imports a file with the .ts extension.`,
        erasableSyntaxOnly:
          'The runtime runs only TypeScript syntax that it can erase (no enum, no namespace, no parameter properties).',
        rewriteRelativeImportExtensions: `${tsImport()} imports a file with the .ts extension. This tsconfig makes JavaScript files: tsc then changes the .ts extension of an import to .js. It needs TypeScript 5.7 or later. If this tsconfig makes no files, set "noEmit": true and "allowImportingTsExtensions": true, and not this option.`,
      }
      const emits = options.noEmit !== true && options.emitDeclarationOnly !== true
      const missing = (
        [
          // Only for a project with such an import: an import with
          // no extension needs no option. tsc refuses it with
          // emit, and rewriteRelativeImportExtensions also permits
          // such an import.
          ...(tsImport() && !emits && options.rewriteRelativeImportExtensions !== true
            ? (['allowImportingTsExtensions'] as const)
            : []),
          // Not for a project that must run on Bun, and not on
          // Deno, which runs each syntax.
          ...(v.bun || v.deno || hard.length || transform ? [] : (['erasableSyntaxOnly'] as const)),
          ...(emits && tsImport() ? (['rewriteRelativeImportExtensions'] as const) : []),
        ] as const
      ).filter(key => options[key] !== true)
      // The check above found no file with such syntax: the option
      // only keeps new such syntax out.
      const needed = missing.filter(key => key !== 'erasableSyntaxOnly')
      if (needed.length)
        fix(
          `${name}: set ${new Intl.ListFormat('en').format(needed.map(key => `"${key}": true`))} in compilerOptions. ${needed.map(key => reasons[key]).join(' ')}`,
        )
      else ok(name)
      if (missing.includes('erasableSyntaxOnly'))
        out(
          `note ${name} does not set "erasableSyntaxOnly". With "erasableSyntaxOnly": true in compilerOptions, the type check reports new syntax that Node cannot run. ${reasons.erasableSyntaxOnly}`,
        )
      // TypeScript defines a class field with no value only for a
      // target of ES2022 or later, unless the option says so. Node
      // keeps each field declaration.
      const target = typeof options.target === 'string' ? options.target.toLowerCase() : undefined
      const old = target !== undefined && /^es(3|5|6|20(1\d|2[01]))$/.test(target)
      const defines = options.useDefineForClassFields ?? (target === undefined ? undefined : !old)
      if (defines === false && !transform && !v.bun && !v.deno && !fieldNote) {
        fieldNote = true
        // The first such field of each file: a class that extends
        // a class, and declares a field with no value and with no
        // `declare`.
        const { parse, children } = createRequire(import.meta.url)(INSTRUMENT) as typeof import('./instrument.ts')
        const fields = code.flatMap(file => {
          if (!/(?<!\.d)\.[cm]?tsx?$/.test(file) || isBuild(file)) return []
          let source = ''
          let at: number | undefined
          const find = (node: Node): boolean => {
            const field =
              node.type.startsWith('Class') && node.superClass
                ? ((node.body as Node).body as Node[]).find(
                    m => m.type === 'PropertyDefinition' && m.value === null && !m.declare,
                  )
                : undefined
            at ??= field?.start
            return at !== undefined || children(node).some(find)
          }
          try {
            source = readFileSync(join(root, file), 'utf8')
            if (/\bextends\b/.test(source)) find(parse(source, file))
          } catch {
            // A file that does not parse: the run reports it.
          }
          return at === undefined ? [] : [`${file}:${source.slice(0, at).split('\n').length}`]
        })
        out(
          `note ${name} has ${options.useDefineForClassFields === false ? '"useDefineForClassFields": false' : `"target": "${String(options.target)}"`}. Code that tsc makes with it has a class field with no value only after code assigns the field. Node keeps the declaration of the field, so in a test the field is there after "new", with the value undefined. A test that reads the keys of such an object ('x' in object, Object.keys), or a class that has a field with the name of a field of its base class, gets a different result from the built code. Few tests see this. ${fields.length ? counted`${fields.length} file|files has|have a class that extends a class and declares a field with no value: ${some(fields)}. With "declare" before the field, Node does not keep the declaration.` : 'No file of the project has a class that extends a class and declares a field with no value.'} If a test sees this: the "transform" key compiles with the options of the tsconfig (ubq convert --transform=${/^[56]\./.test(tsVersion(root) ?? '5.') ? 'typescript' : 'swc'}).`,
        )
      }
    }
  }

  // The imports of an ES module run before its first line. A value
  // of the environment that a line above an import sets is not
  // there while the imported module loads.
  const early = tests.filter(file => {
    if (/\.c[jt]sx?$/.test(file)) return false
    let lines: string[] = []
    try {
      lines = readFileSync(join(root, file), 'utf8').split('\n')
      // ubq: not measured: the list has only files that exist
    } catch {
      return false
    }
    const last = lines.findLastIndex(line => /^import\s+(?!type\b|\()/.test(line))
    return lines.slice(0, last).some(line => /^process\.env\b[^=]*=[^=]/.test(line))
  })
  if (early.length)
    out(
      counted`note ${early.length} test file|files sets|set a value of process.env above an import: ${some(early)}. The imports of an ES module run before the first line of the file. If a module reads this value while it loads, load that module after the line: await import(path).`,
    )

  out(counted`doctor: ${problems} problem|problems`)
  return problems
}
