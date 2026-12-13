// Fixture projects import `ubqtest` as a real project does: through
// `node_modules`. This makes the link to the repository root.
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url))

// In CI, ubq prints a first line with the runtime, and does not cut
// the output of a failed test. The tests give CI to the runs that
// check this.
delete process.env.CI
// In GitHub Actions, ubq prints annotations, and a run summary. The
// tests that check them give these to the runs that they start.
for (const name of ['GITHUB_ACTIONS', 'GITHUB_WORKSPACE', 'GITHUB_STEP_SUMMARY']) delete process.env[name]

// A relative link, so that it stays correct if the repository moves.
// On Windows the link is a junction, which has a full path: Deno
// makes a junction that goes nowhere from a relative path.
const link = `${fixtures}node_modules/ubqtest`
const root = fileURLToPath(new URL('..', import.meta.url))
const correct = (): boolean => {
  try {
    return realpathSync.native(link) === realpathSync.native(root)
  } catch {
    return false
  }
}
mkdirSync(`${fixtures}node_modules`, { recursive: true })
if (!correct()) {
  try {
    rmSync(link, { force: true })
    // A junction needs no special right on Windows.
    symlinkSync(process.platform === 'win32' ? root : '../../..', link, 'junction')
  } catch (error) {
    // Test files run in parallel, and each one loads this module.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/**
 * Removes a folder. On Windows, a process that ends keeps its
 * folder for a short time, so this tries for 5 seconds.
 */
export const remove = (dir: string): void => {
  for (let i = 0; ; i++) {
    try {
      return rmSync(dir, { recursive: true, force: true })
    } catch (error) {
      if (i === 50) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  }
}

/** Removes the run store of a fixture project. */
export const resetStore = (project: string): void => rmSync(`${project}.ubq`, { recursive: true, force: true })

export const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))

/**
 * A new project in a temporary folder, so that its store has only
 * the runs of one test. `flip.ts` fails if `set('fail')` ran last.
 * `extra` names more files and folders of the fixture project to
 * copy.
 */
export const project = (...extra: string[]) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ubq-project-')))
  const configure = (ubq?: unknown) => writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module', ubq }))
  configure()
  for (const f of [
    'empty.ts',
    'fail.ts',
    'fix.ts',
    'flip.ts',
    'load-error.ts',
    'leak.ts',
    'mock.ts',
    'pass.ts',
    'snap.ts',
    'sometimes.ts',
    'src',
    ...extra,
  ])
    cpSync(`${fixtures}${f}`, join(dir, f), { recursive: true, filter: path => !path.endsWith('.ubq') })
  mkdirSync(join(dir, 'node_modules'))
  symlinkSync(fileURLToPath(new URL('..', import.meta.url)), join(dir, 'node_modules/ubqtest'), 'junction')
  const flip = join(dir, 'flip.txt')
  // Node does not start with `--require` in NODE_OPTIONS in a folder
  // whose package.json is not JSON. There the run loads the coverage
  // module of this run with `--import`.
  const options = (): string | undefined => {
    try {
      JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      return process.env.NODE_OPTIONS
    } catch {
      return process.env.NODE_OPTIONS?.replace(
        /--require "([^"]*)\.cjs"/,
        (_, path: string) => `--import ${pathToFileURL(path + (existsSync(path + '.ts') ? '.ts' : '.js')).href}`,
      )
    }
  }
  const ubq = (...args: string[]) => {
    const r = spawnSync('node', [cli, ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, CI: '', FLIP_FILE: flip, NODE_OPTIONS: options() },
    })
    return {
      code: r.status,
      last: r.stdout
        .replace(/( \(run \d+[^)]*\))?\n$/, '')
        .split('\n')
        .at(-1),
      err: r.stderr,
      out: r.stdout,
    }
  }
  return { dir, ubq, configure, set: (v: string) => writeFileSync(flip, v) }
}

/**
 * Adds source that imports a file with no extension (`./two`) and a
 * folder (`./dir`), and its test file (`one.ts`), to a project.
 */
/**
 * A `define` key, and `flag.ts`, which imports source that reads its
 * values before it imports ubqtest.
 */
export const addDefine = (p: { dir: string; configure: (ubq?: unknown) => void }): void => {
  p.configure({ define: { __DEBUG_BUILD__: true, LABEL: 'x' } })
  writeFileSync(
    join(p.dir, 'src/flag.ts'),
    'declare const __DEBUG_BUILD__: boolean\ndeclare const LABEL: string\nexport const flag = __DEBUG_BUILD__ && LABEL\n',
  )
  writeFileSync(
    join(p.dir, 'flag.ts'),
    "import { flag } from './src/flag.ts'\nimport { assert, test } from 'ubqtest'\ntest('flag', () => assert.equal(flag, 'x'))\n",
  )
}

export const addBare = (dir: string): void => {
  mkdirSync(join(dir, 'src/dir'))
  writeFileSync(
    join(dir, 'src/one.ts'),
    "import { two } from './two'\nimport { three } from './dir'\nexport const one = (): number => three() - two()\n",
  )
  writeFileSync(join(dir, 'src/two.ts'), 'export const two = (): number => 2\n')
  writeFileSync(join(dir, 'src/dir/index.ts'), 'export const three = (): number => 3\n')
  writeFileSync(
    join(dir, 'one.ts'),
    [
      "import { assert, mockImport, test } from 'ubqtest'",
      "import { one } from './src/one'",
      "test('one', () => {",
      '  assert.equal(one(), 1)',
      '})',
      "test('mock', async () => {",
      "  const mocked = await mockImport(() => import('./src/one'), [[() => import('./src/dir'), { three: () => 5 }]])",
      '  assert.equal(mocked.one(), 3)',
      '})',
      '',
    ].join('\n'),
  )
}

/**
 * Adds a JSX component (`src/view.tsx`) and its test file
 * (`view.tsx`) to a project. Bun and Deno can run them.
 */
export const addJsx = (dir: string): void => {
  writeFileSync(
    join(dir, 'src/view.tsx'),
    `// Deno makes calls to this name. Bun imports the functions of React.
const React = { createElement: (type: unknown, props: unknown) => ({ type, props }) }
void React

export const many = (n: number): boolean => n > 2

export function View({ items }: { items: string[] }) {
  const size = many(items.length) ? <b>many</b> : <i>few</i>
  return (
    <div className="view">
      {size}
      {items.length > 0 && <ul>{items.map(i => <li key={i}>{i}</li>)}</ul>}
    </div>
  )
}

export const Never = <T,>({ value }: { value: T }) => <i>{String(value)}</i>
`,
  )
  writeFileSync(
    join(dir, 'view.tsx'),
    `import { assert, test } from 'ubqtest'
import { many, View } from './src/view.tsx'

const shape = (v: unknown) => JSON.stringify(v)

test('a view of no items', () => {
  assert.match(shape(View({ items: [] })), /"view"/)
})
test('many is more than two', () => {
  assert.deepEqual([many(2), many(3)], [false, true])
})
test('a view of two items', () => {
  assert.match(shape(View({ items: ['a', 'b'] })), /"view"/)
})
`,
  )
  // Bun reads JSX in a `.js` file too.
  writeFileSync(join(dir, 'src/plain.js'), 'export const Plain = on => (on ? <b>on</b> : <i>off</i>)\n')
  const react = join(dir, 'node_modules/react')
  mkdirSync(react)
  writeFileSync(
    join(react, 'package.json'),
    '{"type":"module","exports":{"./jsx-dev-runtime":"./jsx.js","./jsx-runtime":"./jsx.js"}}',
  )
  writeFileSync(
    join(react, 'jsx.js'),
    'export const jsxDEV = (type, props) => ({ type, props })\nexport const jsx = jsxDEV\nexport const jsxs = jsxDEV\nexport const Fragment = "f"\n',
  )
}
