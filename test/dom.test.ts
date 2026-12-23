// The `dom` key: a test file gets the DOM of jsdom or of happy-dom
// before it loads.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, cleanup, test } from 'ubqtest'
import { cli, project, remove } from './setup.ts'

const bun = spawnSync('bun', ['--version']).status === 0
// The first render of React in a new process is slow on a machine with much work.
const SLOW = 60_000
// A process that loaded jsdom writes more than 1000 files to the
// compile cache of a new project when it ends. The writes are slow
// on Windows, and the tests do not need the cache.
process.env.NODE_DISABLE_COMPILE_CACHE = '1'
const modules = fileURLToPath(new URL('../node_modules/', import.meta.url))

// Components of React, with Testing Library. Node does not run JSX:
// the file makes its elements with createElement.
const COMPONENT = `import { fireEvent, render, screen } from '@testing-library/react'
import { createElement as h, useEffect, useState } from 'react'
import { assert, test } from 'ubqtest'

let mounted = 0
const Counter = () => {
  const [n, setN] = useState(0)
  useEffect(() => {
    mounted++
    return () => void mounted--
  }, [])
  return h('button', { onClick: () => setN(n + 1) }, 'count ' + n)
}

test('a component renders, and an event changes it', () => {
  render(h(Counter))
  fireEvent.click(screen.getByRole('button'))
  assert.equal(screen.getByRole('button').textContent, 'count 1')
  assert.equal(mounted, 1)
})

test('the tree of the test before is gone: the library gave its cleanup to the afterEach hook', () => {
  assert.equal(mounted, 0)
  assert.equal(document.body.innerHTML, '')
  render(h(Counter))
  assert.equal(screen.getAllByRole('button').length, 1)
})

test('the globals of a page', async () => {
  assert.equal(window, globalThis)
  assert.equal(location.href, URL_OF_PAGE)
  assert.equal(document.defaultView, window)
  const div = document.createElement('div')
  assert(div instanceof HTMLElement)
  document.body.append(div)
  assert.equal(getComputedStyle(div).display, 'block')
  // An event and a signal of the runtime are not those of the DOM.
  let got = ''
  const controller = new AbortController()
  div.addEventListener('ping', event => (got = event.type), { signal: controller.signal })
  div.dispatchEvent(new Event('ping'))
  assert.equal(got, 'ping')
  localStorage.setItem('a', '1')
  assert.equal(window.localStorage.getItem('a'), '1')
  // A test can give the page a value that the DOM does not have.
  window.matchMedia = () => ({ matches: true }) as MediaQueryList
  assert.equal(matchMedia('(min-width: 1px)').matches, true)
  // fetch takes the signal of the page.
  controller.abort()
  await assert.rejects(fetch('http://127.0.0.1:9/', { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(new Request('http://localhost/', { signal: controller.signal }).signal.aborted, true)
  const later = new AbortController()
  const request = new Request('http://localhost/', { signal: later.signal })
  later.abort()
  assert.equal(request.signal.aborted, true)
  assert.equal(new Request('http://localhost/a').url, 'http://localhost/a')
  // A test can replace fetch.
  globalThis.fetch = async () => new Response('fake')
  assert.equal(await (await fetch('http://localhost/')).text(), 'fake')
  // The timers are those of the runtime.
  assert.equal(setTimeout, process.getBuiltinModule('node:timers').setTimeout)
})
`

const PLAIN = `import { assert, test } from 'ubqtest'
test('a file that the key does not name has no DOM', () => {
  assert.equal(typeof document, 'undefined')
  assert.equal(typeof (globalThis as { afterEach?: unknown }).afterEach, 'undefined')
})
`

/**
 * What the server process does, for the report of a run that failed.
 * In some runs in CI, the server did not send the events of a test
 * process for 60 s. The files of /proc are there only on Linux.
 */
// ubq: not measured: only when the run with the server fails
const serverState = async (dir: string, pid: number): Promise<string> => {
  const read = (path: string): string => {
    try {
      return readFileSync(path, 'utf8').trim()
    } catch (error) {
      return `(${(error as Error).message})`
    }
  }
  const proc = `/proc/${pid}`
  // The state, and the user and system time in clock ticks.
  const stat = (): string => {
    const fields = read(`${proc}/stat`).split(' ')
    return fields.length > 14 ? `${fields[2]} ${fields[13]} ${fields[14]}` : fields.join(' ')
  }
  const lines = [`\nserver ${pid}:`, `stat: ${stat()}`, `syscall: ${read(`${proc}/syscall`)}`]
  // SIGUSR1 starts the inspector. Its address goes to the log.
  const log = join(dir, '.ubq/server.log')
  let url: string | undefined
  try {
    process.kill(pid, 'SIGUSR1')
    for (let i = 0; i < 80 && !url; i++) {
      await new Promise(done => setTimeout(done, 25))
      url = /Debugger listening on (ws:\/\/\S+)/.exec(read(log))?.[1]
    }
  } catch (error) {
    lines.push(`signal: ${(error as Error).message}`)
  }
  // A second time: a process in a loop uses processor time.
  lines.push(`stat: ${stat()}`)
  // The stack of the main thread, if it runs JavaScript.
  if (url)
    lines.push(
      await new Promise<string>(done => {
        setTimeout(done, 5000, 'stack: no pause in 5 s').unref()
        const ws = new WebSocket(url)
        const urls = new Map<string, string>()
        ws.onerror = () => done('stack: no connection')
        ws.onopen = () => {
          ws.send('{"id":1,"method":"Debugger.enable"}')
          ws.send('{"id":2,"method":"Debugger.pause"}')
        }
        ws.onmessage = ({ data }) => {
          const m = JSON.parse(data as string)
          if (m.method === 'Debugger.scriptParsed') urls.set(m.params.scriptId, m.params.url)
          else if (m.method === 'Debugger.paused') {
            type Frame = { functionName: string; location: { scriptId: string; lineNumber: number } }
            const frames = (m.params.callFrames as Frame[]).map(
              f => `  ${f.functionName} ${urls.get(f.location.scriptId)}:${f.location.lineNumber + 1}`,
            )
            done(`stack:\n${frames.join('\n')}`)
            ws.close()
          }
        }
      }),
    )
  lines.push(`log:\n${read(log)}`)
  return lines.join('\n')
}

/** A project with a component test, a test with no DOM, and the packages for a DOM. */
const domProject = (url = 'http://localhost:3000/') => {
  const p = project()
  cleanup(() => remove(p.dir))
  mkdirSync(join(p.dir, 'node_modules/@testing-library'))
  for (const name of ['jsdom', 'happy-dom', 'react', 'react-dom', '@testing-library/react', '@testing-library/dom'])
    symlinkSync(join(modules, name), join(p.dir, 'node_modules', name), 'junction')
  mkdirSync(join(p.dir, 'ui'))
  writeFileSync(join(p.dir, 'ui/counter.test.ts'), COMPONENT.replace('URL_OF_PAGE', JSON.stringify(url)))
  // The library of ubq loads before Testing Library in this file.
  writeFileSync(
    join(p.dir, 'ui/counter-later.test.ts'),
    COMPONENT.replace('URL_OF_PAGE', JSON.stringify(url)).replace(/^(import .*\n)(import .*\n)(import .*\n)/, '$3$1$2'),
  )
  writeFileSync(join(p.dir, 'ui/plain.test.ts'), PLAIN)
  return p
}

for (const name of ['jsdom', 'happy-dom'])
  test(`${name}: React Testing Library, the globals of a page, and a file with no DOM`, () => {
    const p = domProject()
    p.configure({ dom: { package: name, include: ['ui/counter*'] }, timeout: SLOW })
    const all = p.ubq('ui')
    assert.equal(all.out, 'pass: 7 tests (run 1)\n', all.out + all.err)
    // One file, in the process of the runner.
    const one = p.ubq('ui/counter.test.ts')
    assert.equal(one.out, 'pass: 3 tests (run 2)\n', one.out + one.err)
    if (bun) {
      const onBun = spawnSync('bun', [cli, 'ui'], { cwd: p.dir, encoding: 'utf8' })
      assert.equal(onBun.stdout, 'pass: 7 tests (run 3)\n', onBun.stdout + onBun.stderr)
    }
  })

test('a .tsx test file on Node, with the transform key', () => {
  const p = domProject()
  symlinkSync(join(modules, 'typescript5'), join(p.dir, 'node_modules/typescript'), 'junction')
  p.configure({ dom: { package: 'jsdom', include: ['ui/*.test.tsx'] }, transform: 'typescript', timeout: SLOW })
  // The type check reads only this one file: the project has no types of React.
  writeFileSync(join(p.dir, 'only.d.ts'), 'export {}\n')
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "compilerOptions": { "jsx": "react-jsx" }, "include": ["only.d.ts"] }')
  writeFileSync(
    join(p.dir, 'ui/Hello.tsx'),
    'export const Hello = ({ name }: { name: string }) => <p role="note">hello {name}</p>\n',
  )
  writeFileSync(
    join(p.dir, 'ui/hello.test.tsx'),
    `import { render, screen } from '@testing-library/react'
import { assert, test } from 'ubqtest'
import { Hello } from './Hello'

test('a component of a .tsx file renders', () => {
  render(<Hello name="a" />)
  assert.equal(screen.getByRole('note').textContent, 'hello a')
})
`,
  )
  const r = p.ubq('ui/hello.test.tsx')
  assert.equal(r.out, 'pass: 1 test (run 1)\n', r.out + r.err)
})

test('the url of the page, a test process of the server, and a key with no include', async () => {
  const p = domProject('http://localhost/app')
  p.configure({ dom: { package: 'jsdom', url: 'http://localhost/app' }, timeout: SLOW })
  const started = p.ubq('server').out
  assert.match(started, /^server: pid \d+/)
  cleanup(() => void p.ubq('server', 'stop'))
  const r = p.ubq('ui/counter.test.ts', 'pass.ts')
  const expected = 'pass: 8 tests, 1 skipped'
  // ubq: not measured: only when the run with the server fails
  const state = r.last === expected ? '' : await serverState(p.dir, +/\d+/.exec(started)![0])
  assert.equal(r.last, expected, r.out + r.err + state)
  // With no include, each test file has the DOM.
  const plain = p.ubq('ui/plain.test.ts')
  assert.contains(plain.out, "actual:   'object'\n  expected: 'undefined'")
})

test('with a jsdom that has no AbortSignal.timeout, the function of the runtime is in its place', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  // The form of jsdom 21.
  mkdirSync(join(p.dir, 'node_modules/jsdom'), { recursive: true })
  writeFileSync(join(p.dir, 'node_modules/jsdom/package.json'), '{ "main": "index.js" }')
  writeFileSync(
    join(p.dir, 'node_modules/jsdom/index.js'),
    `const real = require(${JSON.stringify(join(modules, 'jsdom'))})
exports.JSDOM = class extends real.JSDOM {
  constructor(...args) {
    super(...args)
    delete this.window.AbortSignal.timeout
    delete this.window.AbortSignal.any
  }
}
`,
  )
  writeFileSync(
    join(p.dir, 'signal.test.ts'),
    `import { assert, test } from 'ubqtest'
test('timeout and any', async () => {
  const signal = AbortSignal.timeout(1)
  await new Promise(done => signal.addEventListener('abort', done))
  assert.equal(signal.reason.name, 'TimeoutError')
  assert.equal(AbortSignal.any([signal]).aborted, true)
  // The class is that of jsdom.
  assert(new AbortController().signal instanceof AbortSignal)
  assert.equal(AbortSignal, window.AbortSignal)
})
`,
  )
  p.configure({ dom: { package: 'jsdom' }, timeout: SLOW })
  const r = p.ubq('signal.test.ts')
  assert.equal(r.last, 'pass: 1 test', r.out + r.err)
})

test('a package that the project does not have, a value of the key that is not correct, and doctor', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  p.configure({ dom: { package: 'jsdom' } })
  const hint =
    'the "dom" key of "ubq" in package.json names the package jsdom, and the project does not have it. Install it: npm install --save-dev jsdom'
  const none = p.ubq('pass.ts')
  assert.deepEqual([none.code, none.err], [4, `ubq: ${hint}\n`])
  assert.contains(
    p.ubq('doctor').out,
    'FIX  "ubq.dom" names the package jsdom, and the project does not have it. Run: npm install --save-dev jsdom',
  )
  mkdirSync(join(p.dir, 'node_modules/jsdom'), { recursive: true })
  symlinkSync(join(modules, 'jsdom'), join(p.dir, 'node_modules/jsdom/real'), 'junction')
  writeFileSync(join(p.dir, 'node_modules/jsdom/package.json'), '{ "name": "jsdom", "main": "real/lib/api.js" }')
  assert.contains(p.ubq('doctor').out, 'ok   jsdom, for test files with a DOM')
  for (const dom of [
    { package: 'dom' },
    { package: 'jsdom', include: [] },
    { package: 'jsdom', url: 'page' },
    'jsdom',
  ]) {
    p.configure({ dom })
    const r = p.ubq('pass.ts')
    assert.equal(r.code, 4)
    assert.contains(r.err, '"ubq.dom" in package.json must be an object with "package" ("jsdom" or "happy-dom")')
  }
})

test('ubq convert writes the dom key from the environment of the old config, or from the files that ask for a DOM', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  const test = "import { expect, it } from 'vitest'\nit('a', () => { expect(document.title).toBe('') })\n"
  mkdirSync(join(p.dir, 'old'))
  writeFileSync(join(p.dir, 'old/a.test.ts'), `// @vitest-environment happy-dom\n${test}`)
  writeFileSync(join(p.dir, 'old/b.test.ts'), `import { render } from '@testing-library/react'\n${test}`)
  writeFileSync(join(p.dir, 'old/c.test.ts'), `/** @vitest-environment node */\n${test}`)
  const some = p.ubq('convert', 'old').out
  const key = '"dom": {"package":"happy-dom","include":["old/a.test.ts","old/b.test.ts"]}'
  assert.contains(some, `wrote "ubq.dom" to package.json: ${key}`)
  assert.contains(
    some,
    'note: the "dom" key gives 2 test files the DOM of happy-dom, before the file loads. See: ubq guide dom. The project does not have happy-dom: npm install --save-dev happy-dom',
  )
  assert.deepEqual(JSON.parse(readFileSync(join(p.dir, 'package.json'), 'utf8')).ubq.dom, {
    package: 'happy-dom',
    include: ['old/a.test.ts', 'old/b.test.ts'],
  })
  // The comment went away, and the file has no TODO for a DOM.
  assert.equal(
    readFileSync(join(p.dir, 'old/a.test.ts'), 'utf8').split('\n')[0],
    "import { assert, test } from 'ubqtest'",
  )
  // The environment of a vitest config is for each test file.
  p.configure()
  writeFileSync(join(p.dir, 'vitest.config.ts'), "export default { test: { environment: 'happy-dom' } }\n")
  mkdirSync(join(p.dir, 'node_modules/happy-dom'))
  writeFileSync(join(p.dir, 'old/n.test.ts'), `// @vitest-environment node\n${test}`)
  assert.deepEqual(
    p
      .ubq('convert', '--dry', 'old')
      .out.split('\n')
      .filter(line => line.includes('"dom"')),
    [
      'add to "ubq" in package.json: "dom": {"package":"happy-dom"}',
      'note: the "dom" key gives each test file the DOM of happy-dom, before the file loads. See: ubq guide dom',
      'note: 1 test file had a comment that asks for the node environment: old/n.test.ts. The command removed the comment, and the "dom" key gives each test file the DOM. To give a file no DOM, name the other test files in "include" of the "dom" key.',
    ],
  )
  // A package of a workspace: the folder above has the DOM.
  mkdirSync(join(p.dir, 'packages/one/test'), { recursive: true })
  writeFileSync(join(p.dir, 'packages/one/package.json'), '{ "type": "module" }\n')
  writeFileSync(join(p.dir, 'packages/one/vitest.config.ts'), "export default { test: { environment: 'happy-dom' } }\n")
  writeFileSync(join(p.dir, 'packages/one/test/a.test.ts'), test)
  assert.contains(
    spawnSync(process.execPath, [cli, 'convert', '--dry', 'test'], {
      cwd: join(p.dir, 'packages/one'),
      encoding: 'utf8',
      env: { ...process.env, CI: '' },
    }).stdout,
    'See: ubq guide dom\n',
  )
  // Files that import Testing Library, and name no DOM: jsdom.
  writeFileSync(join(p.dir, 'vitest.config.ts'), 'export default {}\n')
  mkdirSync(join(p.dir, 'more'))
  writeFileSync(join(p.dir, 'more/e.test.ts'), `import { render } from '@testing-library/react'\n${test}`)
  assert.contains(
    p.ubq('convert', '--dry', 'more').out,
    'add to "ubq" in package.json: "dom": {"package":"jsdom","include":["more/e.test.ts"]}',
  )
  // The environment of a jest config, with the address of the page of jest.
  writeFileSync(join(p.dir, 'vitest.config.ts'), 'export default {}\n')
  writeFileSync(join(p.dir, 'jest.config.js'), "module.exports = { testEnvironment: 'jest-environment-jsdom' }\n")
  writeFileSync(join(p.dir, 'old/d.spec.js'), "it('a', () => { expect(1).toBe(1) })\n")
  assert.contains(
    p.ubq('convert', '--dry', 'old').out,
    'add to "ubq" in package.json: "dom": {"package":"jsdom","url":"http://localhost/"}',
  )
})

test(
  'the dom key on Deno: the run and doctor say that it does not work there',
  { skip: spawnSync('deno', ['--version']).status !== 0 && 'deno is not installed' },
  () => {
    const p = project()
    cleanup(() => remove(p.dir))
    p.configure({ dom: { package: 'jsdom' } })
    const deno = (...args: string[]) =>
      spawnSync('deno', ['run', '-A', cli, ...args], { cwd: p.dir, encoding: 'utf8', env: { ...process.env, CI: '' } })
    const run = deno('pass.ts')
    assert.deepEqual(
      [run.status, run.stderr],
      [
        4,
        'ubq: the "dom" key of "ubq" in package.json does not work on Deno: jsdom and happy-dom do not load in a test process of Deno. Run the test files that need a DOM on Node or on Bun.\n',
      ],
    )
    assert.contains(
      deno('doctor').stdout,
      'FIX  "ubq.dom" is set, and jsdom and happy-dom do not load in a test process of Deno. Run the test files that need a DOM on Node or on Bun.',
    )
  },
)
