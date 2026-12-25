// `ubqtest/browser`: a page of a real browser, and `assert.eventually`.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, firefox, webkit } from 'playwright-core'
import { assert, cleanup, test } from 'ubqtest'
import { browser } from 'ubqtest/browser'
import { project, remove } from './setup.ts'

// `ubq browser install` downloads the browser. CI runs it.
const installed = existsSync(chromium.executablePath().replace(/chromium-(\d+).*/, 'chromium_headless_shell-$1'))
const skip = installed ? {} : { skip: 'the browser is not installed: node src/cli.ts browser install' }

/** The other browsers that are here. One CI job has them. */
const others = [firefox, webkit].filter(type => existsSync(type.executablePath())).map(type => type.name())

// The first test of a file starts the browser. On a slow machine
// that takes seconds, so the tests that use it have a long limit.
test('a page loads a file of the project, with a module script', { ...skip }, async () => {
  const page = await browser()
  await page.goto('/test/fixtures/browser/page.html')
  await page.click('#b')
  // The text changes 50 ms after the click.
  await assert.eventually(() => page.textContent('#b'), '1')
  assert.equal((await page.goto('/no-such-file.html'))?.status(), 404)
  assert.equal((await page.goto('/../outside'))?.status(), 404)
})

test('eventually: a value that never matches fails with the last value', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  writeFileSync(
    join(p.dir, 'wait.test.ts'),
    `import { any, assert, test } from 'ubqtest'
test('never', async () => {
  let n = 0
  await assert.eventually(() => ({ n: ++n > 0 ? 1 : 0, more: true }), { n: 2 })
})
test('not awaited', () => {
  assert.eventually(() => 1, 1)
})
test('later', async () => {
  const from = Date.now()
  await assert.eventually(async () => Date.now() - from > 100, true)
  // The result is the value that matched.
  const n: number = await assert.eventually(() => Date.now() - from, any.number)
  assert(n >= 100)
})
test('a short limit', async () => {
  await assert.eventually(() => 1, 2, { timeout: 60 }, 'with a message')
})
test('a long limit', async () => {
  const from = Date.now()
  await assert.eventually(() => Date.now() - from > 2100, true, { timeout: 4000 })
})
test('an interval', async () => {
  let calls = 0
  const from = Date.now()
  // Calls at 0 ms, 150 ms, and 300 ms.
  await assert.eventually(() => ++calls, 3, { interval: 150 })
  assert(Date.now() - from >= 290)
  // The last call is at the time limit, before the next interval.
  calls = 0
  await assert.eventually(() => ++calls, 2, { timeout: 100, interval: 5000 })
})
test('wrong options', () => {
  // @ts-expect-error a key that is not an option
  assert.throws(() => assert.eventually(() => 1, 1, { timeout: 60, more: 1 }), /options of assert\\.eventually\\(\\) are \\{ timeout: ms, interval: ms \\}/)
  assert.throws(() => assert.eventually(() => 1, 1, {}), TypeError)
  assert.throws(() => assert.eventually(() => 1, 1, { interval: 0 }), TypeError)
  assert.throws(() => assert.eventually(() => 1, 1, { timeout: 0 }), TypeError)
  // @ts-expect-error not a number
  assert.throws(() => assert.eventually(() => 1, 1, { timeout: '60' }), TypeError)
})
`,
  )
  const r = p.ubq('wait.test.ts')
  assert.match(r.out, /FAIL wait\.test\.ts > never\n  the value did not match the pattern in 2000 ms\n/)
  assert.match(r.out, /n: 1 → 2|actual: +1/)
  assert.match(
    r.out,
    /FAIL wait\.test\.ts > not awaited\n  assert\.eventually was not awaited\. Write: await assert\.eventually\(\.\.\.\)\n/,
  )
  assert.match(
    r.out,
    /FAIL wait\.test\.ts > a short limit\n  with a message: the value did not match the pattern in 60 ms\n/,
  )
  assert.equal(r.last, 'fail: 3 failed, 4 passed')
})

test('an error in the page fails the test, and a missing element names the element', { ...skip }, () => {
  const p = project()
  cleanup(() => remove(p.dir))
  writeFileSync(
    join(p.dir, 'page.html'),
    '<button onclick="setTimeout(() => { throw new Error(\'bad click\') })">go</button>',
  )
  writeFileSync(
    join(p.dir, 'page.test.ts'),
    `import { assert, test } from 'ubqtest'
import { browser } from 'ubqtest/browser'
test('page error', { timeout: 30_000 }, async () => {
  const page = await browser()
  await page.goto('/page.html')
  await page.click('button')
  await assert.eventually(() => page.title(), 'never')
})
test('no element', { timeout: 30_000 }, async () => {
  await browser()
  const page = await browser()
  await page.goto('/page.html')
  await page.click('#absent')
})
test('allowed page error', { timeout: 30_000 }, async () => {
  const page = await browser({ pageErrors: 'allow' })
  const seen = page.waitForEvent('pageerror')
  await page.goto('/page.html')
  await page.click('button')
  assert.equal((await seen).message, 'bad click')
})
test('wrong option', async () => {
  // @ts-expect-error: the only value is 'allow'
  await assert.rejects(browser({ pageErrors: true }), {
    name: 'TypeError',
    message: "the pageErrors option of browser() is 'allow', or absent",
  })
})
`,
  )
  const r = p.ubq('page.test.ts')
  assert.equal(r.last, 'fail: 2 failed, 2 passed')
  assert.match(
    r.out,
    /FAIL page\.test\.ts > page error\n  an error in the page: bad click\n  hint: for a page that makes this error on purpose: browser\(\{ pageErrors: 'allow' \}\)\n/,
  )
  assert.match(r.out, /FAIL page\.test\.ts > no element\n  .*Timeout 2000ms exceeded/)
  assert.match(r.out, /waiting for locator\('#absent'\)/)
  assert.equal(r.code, 1)
  assert.equal(existsSync(join(p.dir, '.ubq/traces')), false)
  // The keys of the configuration: each page allows its errors, and
  // each failed test keeps a trace.
  p.configure({ browser: { pageErrors: 'allow', trace: true } })
  const kept = p.ubq('page.test.ts')
  assert.equal(kept.last, 'fail: 2 failed, 2 passed')
  assert.equal(kept.out.includes('an error in the page'), false)
  assert.match(
    kept.out,
    /waiting for locator\('#absent'\)[^]*?\n  trace: npx playwright-core show-trace \.ubq\/traces\/page\.test\.ts\/no-element\.zip\n/,
  )
  assert.deepEqual(readdirSync(join(p.dir, '.ubq/traces/page.test.ts')).sort(), [
    'no-element-2.zip',
    'no-element.zip',
    'page-error.zip',
  ])
  // The next run removes the traces.
  assert.equal(p.ubq('pass.ts').code, 0)
  assert.equal(existsSync(join(p.dir, '.ubq/traces')), false)
  for (const bad of [{ trace: 1 }, { pageErrors: true }, { url: 'http://localhost:1', timeout: 0 }]) {
    p.configure({ browser: bad })
    assert.match(p.ubq('pass.ts').err, /"ubq\.browser" in package\.json must be an object with "url"/)
  }
})

/**
 * A project with a server (`app/server.js`) and a test of a page of
 * that server. Each test has its own port: `offset` makes it.
 */
const served = (offset: number) => {
  const p = project()
  cleanup(() => remove(p.dir))
  // Below 32768: the system gives ports from 32768 up to a server
  // that asks for any port.
  const port = 20000 + ((process.pid + offset) % 12000)
  mkdirSync(join(p.dir, 'app'))
  writeFileSync(
    join(p.dir, 'app/server.js'),
    `import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
writeFileSync('server.pid', String(process.pid))
createServer((req, res) =>
  setTimeout(() => res.setHeader('content-type', 'text/html').end('<title>served ' + req.url + '</title>'), req.url === '/slow' ? 2300 : 0),
).listen(${port})
`,
  )
  writeFileSync(
    join(p.dir, 'served.test.ts'),
    `import { assert, test } from 'ubqtest'
import { browser } from 'ubqtest/browser'
test('served', { timeout: 30_000 }, async () => {
  const page = await browser()
  await page.goto('/a')
  assert.equal(await page.title(), 'served /a')
})
`,
  )
  /** Waits until nothing answers at the URL. True if that came in 5 seconds. */
  const stopped = (): boolean =>
    spawnSync('node', [
      '-e',
      `const end = Date.now() + 5000
const check = () => fetch('http://localhost:${port}').then(() => (Date.now() > end ? process.exit(1) : setTimeout(check, 50)), () => process.exit(0))
check()`,
    ]).status === 0
  return { p, port, stopped }
}

// Many runs of `ubq`, each with a browser: slow on a machine with
// much work. Two tests, so that each one has its own time limit.
test('the runner starts the server of the configuration, and stops it', { ...skip, timeout: 240_000 }, () => {
  const { p, port, stopped } = served(0)
  p.configure({ browser: { url: `http://localhost:${port}`, command: 'node app/server.js' } })
  const one = p.ubq('served.test.ts')
  assert.equal(one.last, 'pass: 1 test', one.out + one.err)
  assert.equal(stopped(), true)
  // The runner on Bun and on Deno starts the server and stops it.
  for (const [runtime, ...args] of [['bun'], ['deno', 'run', '-A']] as const) {
    if (spawnSync(runtime, ['--version']).status !== 0) continue
    const cli = createRequire(import.meta.url).resolve('../src/cli.ts')
    const r = spawnSync(runtime, [...args, cli, 'served.test.ts'], {
      cwd: p.dir,
      encoding: 'utf8',
      env: { ...process.env, CI: '' },
    })
    assert.match(r.stdout, /^pass: 1 test/, r.stdout + r.stderr)
    assert.equal(stopped(), true)
  }
  // A run with no browser test starts the server too: a test file
  // can get its browser tests from a helper.
  rmSync(join(p.dir, 'server.pid'))
  assert.equal(p.ubq('pass.ts').code, 0)
  assert.equal(existsSync(join(p.dir, 'server.pid')), true)
  assert.equal(stopped(), true)
  // Two files: the test processes are children of the runner.
  const two = p.ubq('served.test.ts', 'pass.ts')
  assert.deepEqual([two.last, two.err], ['pass: 6 tests, 1 skipped', ''], two.out)
  assert.equal(existsSync(join(p.dir, 'server.pid')), true)
  assert.equal(stopped(), true)
})

test('a list of server commands, and a server that answers before the run', { ...skip, timeout: 120_000 }, () => {
  const { p, port, stopped } = served(2)
  // A list of commands, and a test with no page that reads the address.
  writeFileSync(
    join(p.dir, 'app/second.js'),
    "import { writeFileSync } from 'node:fs'\nwriteFileSync('second.pid', String(process.pid))\nsetInterval(() => {}, 1000)\n",
  )
  writeFileSync(
    join(p.dir, 'address.test.ts'),
    `import { assert, test } from 'ubqtest'
import { apiRequest, baseURL, browser } from 'ubqtest/browser'
test('address', async () => {
  assert.equal(baseURL, 'http://localhost:${port}')
  assert.match(await (await fetch(baseURL + '/b')).text(), /served \\/b/)
  // A process that runs tests of ubq has this variable.
  assert.equal(process.env.UBQ_TEST, '1')
})
const outside = await apiRequest().catch((error: Error) => error.message)
let kept: Awaited<ReturnType<typeof apiRequest>>
test('a request with no browser', async () => {
  kept = await apiRequest({ extraHTTPHeaders: { a: 'b' } })
  assert.match(await (await kept.get('/b')).text(), /served \\/b/)
})
test('the request context ended with its test', async () => {
  await assert.rejects(kept.get('/b'), /has been closed/)
  assert.equal(outside, 'apiRequest() must run in a test, before the test ends. Await the call.')
})
test('a request to a slow server', { timeout: 30_000 }, async () => {
  const request = (await browser()).request
  assert.match(await (await request.get('/slow')).text(), /served \\/slow/)
})
`,
  )
  p.configure({ browser: { url: `http://localhost:${port}`, command: ['node app/second.js', 'node app/server.js'] } })
  const list = p.ubq('address.test.ts')
  assert.equal(list.last, 'pass: 4 tests', list.out + list.err)
  assert.equal(stopped(), true)
  const second = +readFileSync(join(p.dir, 'second.pid'), 'utf8')
  // ubq: not measured: the process of the second command ended
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  for (let i = 0; i < 50 && alive(second); i++) spawnSync('node', ['-e', 'setTimeout(() => {}, 100)'])
  assert.equal(alive(second), false)
  p.configure({ browser: { url: `http://localhost:${port}`, command: ['node app/second.js', 'node app/quiet2.js'] } })
  // This command ends after the other one started.
  rmSync(join(p.dir, 'second.pid'))
  writeFileSync(
    join(p.dir, 'app/quiet2.js'),
    "import { existsSync, readFileSync } from 'node:fs'\nconst check = () => (existsSync('second.pid') && readFileSync('second.pid', 'utf8') ? process.exit(0) : setTimeout(check, 20))\ncheck()\n",
  )
  assert.match(
    p.ubq('served.test.ts').err,
    /"ubq\.browser\.command" in package\.json \(node app\/quiet2\.js\) ended with exit code 0\./,
  )
  // The command that did not fail is stopped too.
  const left = +readFileSync(join(p.dir, 'second.pid'), 'utf8')
  for (let i = 0; i < 50 && alive(left); i++) spawnSync('node', ['-e', 'setTimeout(() => {}, 100)'])
  assert.equal(alive(left), false)

  p.configure({ browser: { url: `http://localhost:${port}`, command: 'node app/absent.js' } })
  const bad = p.ubq('served.test.ts')
  assert.equal(bad.code, 4)
  assert.match(
    bad.err,
    /"ubq\.browser\.command" in package\.json \(node app\/absent\.js\) ended with exit code 1\. Its output is in \.ubq[\\/]browser-server\.log/,
  )
  // A server that does not answer in the time of the `timeout` key.
  p.configure({ browser: { url: `http://localhost:${port}`, command: 'node app/second.js', timeout: 300 } })
  assert.match(
    p.ubq('served.test.ts').err,
    /\(node app\/second\.js\) did not answer at http:\/\/localhost:\d+ in 300 ms\. If the server needs more time: "timeout" in "ubq\.browser"\. Its output/,
  )
  // A command that ends with no output.
  writeFileSync(join(p.dir, 'app/quiet.js'), '')
  p.configure({ browser: { url: `http://localhost:${port}`, command: 'node app/quiet.js' } })
  assert.match(
    p.ubq('served.test.ts').err,
    /\(node app\/quiet\.js\) ended with exit code 0\. Its output is in \.ubq[\\/]browser-server\.log\n$/,
  )
  // A server that answers before the run: the runner does not start one.
  const server = spawn('node', ['app/server.js'], { cwd: p.dir, stdio: 'ignore' })
  cleanup(() => void server.kill())
  spawnSync('node', [
    '-e',
    `const check = () => fetch('http://localhost:${port}').then(() => process.exit(0), () => setTimeout(check, 50))\ncheck()`,
  ])
  assert.equal(p.ubq('served.test.ts').last, 'pass: 1 test')
  p.configure({ browser: { command: 'x' } })
  assert.match(p.ubq('pass.ts').err, /"ubq\.browser" in package\.json must be an object with "url"/)
})

const APP = `export const add = (a, b) => a + b
export const never = () => 'never'
export const sign = n => (n < 0 ? 'minus' : 'plus')
document.title = String(add(1, 2)) + sign(1)
`

test('the code that a page runs is coverage of the test', { ...skip }, () => {
  const p = project()
  cleanup(() => remove(p.dir))
  writeFileSync(join(p.dir, 'src/app.js'), APP)
  writeFileSync(join(p.dir, 'page.html'), '<script type="module" src="/src/app.js"></script>')
  writeFileSync(
    join(p.dir, 'app.test.ts'),
    `import { assert, test } from 'ubqtest'
import { browser } from 'ubqtest/browser'
test('title', { timeout: 30_000 }, async () => {
  const page = await browser()
  await page.goto('/page.html')
  await assert.eventually(() => page.title(), '3plus')
})
test('minus', async () => {
  const page = await browser()
  await page.goto('/page.html')
  // The function runs in the page. It has counters of this file in its text.
  assert.equal(await page.evaluate(() => import('/src/app.js').then(m => m.sign(-1))), 'minus')
})
`,
  )
  const first = p.ubq('app.test.ts:3')
  assert.equal(first.last, 'pass: 1 test, 1 not selected', first.out + first.err)
  assert.deepEqual(p.ubq('uncovered', 'src/app.js').out.split('\n'), [
    "src/app.js:2:22  () => 'never'",
    "src/app.js:3:33  ? 'minus'",
    '2 uncovered ranges in src/app.js',
    '',
  ])
  const both = p.ubq('app.test.ts')
  assert.equal(both.last, 'pass: 2 tests', both.out + both.err)
  assert.deepEqual(p.ubq('uncovered', 'src/app.js').out.split('\n'), [
    "src/app.js:2:22  () => 'never'",
    '1 uncovered range in src/app.js',
    '',
  ])
  assert.deepEqual(p.ubq('covers', 'src/app.js:3').out.split('\n'), ['app.test.ts > minus', 'app.test.ts > title', ''])
  // A change to code that the pages ran selects the tests. A change
  // to code that no page ran selects none.
  writeFileSync(join(p.dir, 'src/app.js'), APP.replace('a + b', 'b + a'))
  assert.deepEqual(p.ubq('--changed').out.split('\n').slice(0, 2), ['changed: src/app.js', 'pass: 2 tests (run 3)'])
  writeFileSync(join(p.dir, 'src/app.js'), APP.replace('a + b', 'b + a').replace("'never'", "'not one time'"))
  assert.equal(p.ubq('--changed').err, 'ubq: no tests for changes in src/app.js\n')
})

test('a script that a server made from a file has coverage through its source map', { ...skip }, () => {
  const p = project()
  cleanup(() => remove(p.dir))
  const port = 20000 + ((process.pid + 1) % 20000)
  const esbuild = pathToFileURL(createRequire(import.meta.url).resolve('esbuild')).href
  writeFileSync(
    join(p.dir, 'src/app.ts'),
    `export const add = (a: number, b: number): number => a + b
export const never = (): string => 'never'
// A comment, so that the lines of the script are not the lines of the file.
export const sign = (n: number): string => (n < 0 ? 'minus' : 'plus')
document.title = String(add(1, 2)) + sign(1)
`,
  )
  writeFileSync(
    join(p.dir, 'server.js'),
    `import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { transformSync } from ${JSON.stringify(esbuild)}
createServer((req, res) => {
  if (req.url === '/src/app.ts')
    res.setHeader('content-type', 'text/javascript').end(transformSync(readFileSync('src/app.ts', 'utf8'), { loader: 'ts', sourcemap: 'inline', sourcefile: 'app.ts' }).code)
  else res.setHeader('content-type', 'text/html').end('<script type="module" src="/src/app.ts"></script>')
}).listen(${port})
`,
  )
  writeFileSync(
    join(p.dir, 'app.test.ts'),
    `import { assert, test } from 'ubqtest'
import { browser } from 'ubqtest/browser'
test('title', { timeout: 30_000 }, async () => {
  const page = await browser()
  await page.goto('/')
  await assert.eventually(() => page.title(), '3plus')
})
`,
  )
  p.configure({ browser: { url: `http://localhost:${port}`, command: 'node server.js' } })
  const run = p.ubq('app.test.ts')
  assert.equal(run.last, 'pass: 1 test', run.out + run.err)
  assert.deepEqual(p.ubq('uncovered', 'src/app.ts').out.split('\n'), [
    "src/app.ts:2:22  (): string => 'never'",
    "src/app.ts:4:53  'minus'",
    '2 uncovered ranges in src/app.ts',
    '',
  ])
})

test('the launch options of the configuration and of a call', { ...skip, timeout: 60_000 }, () => {
  const p = project()
  cleanup(() => remove(p.dir))
  p.configure({ timeout: 30_000, browser: { launch: { args: ['--user-agent=from-config'] } } })
  writeFileSync(
    join(p.dir, 'launch.test.ts'),
    `import { assert, test } from 'ubqtest'
import { browser, browserName } from 'ubqtest/browser'
const agent = () => navigator.userAgent
test('launch', async () => {
  assert.equal(browserName, 'chromium')
  const page = await browser()
  assert.equal(await page.evaluate(agent), 'from-config')
  const launch = { args: ['--user-agent=from-call'] }
  const own = await browser({ launch })
  assert.equal(await own.evaluate(agent), 'from-call')
  // One browser for each set of options.
  const running = (p: typeof page) => p.context().browser()
  assert.equal(running(await browser({ launch })), running(own))
  assert.equal(running(await browser()), running(page))
  assert.notEqual(running(own), running(page))
})
`,
  )
  const r = p.ubq('launch.test.ts')
  assert.equal(r.last, 'pass: 1 test', r.out + r.err)
})

test(
  'each entry of the runs key has its browser, and its snapshots',
  { skip: !others.length && 'Firefox and WebKit are not installed', timeout: 120_000 },
  () => {
    const p = project()
    cleanup(() => remove(p.dir))
    p.configure({ timeout: 60_000, runs: others.map(name => ({ name, browser: { type: name } })) })
    writeFileSync(join(p.dir, 'src/app.js'), APP)
    writeFileSync(join(p.dir, 'page.html'), '<script type="module" src="/src/app.js"></script>')
    writeFileSync(
      join(p.dir, 'type.test.ts'),
      `import { assert, test } from 'ubqtest'
import { browser, browserName } from 'ubqtest/browser'
test('type', async () => {
  const page = await browser()
  await page.goto('/page.html')
  await assert.eventually(() => page.title(), '3plus')
  assert.equal(page.context().browser()?.browserType().name(), browserName)
  assert.snapshot(browserName)
})
`,
    )
    const r = p.ubq('--update', 'type.test.ts')
    assert.equal(r.code, 0, r.out + r.err)
    for (const name of others)
      assert(readFileSync(join(p.dir, `ubq-snapshots/type.test.ts.${name}.snap`), 'utf8').includes(`\n${name}\n`))
    assert.equal(p.ubq('type.test.ts').code, 0)
    // Only Chromium records coverage.
    assert(!p.ubq('covers', 'src/app.js:1').out.includes('type.test.ts'))
  },
)

test('ubq browser install: the browsers of each entry of the runs key', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  // A package that prints the arguments of its command.
  const folder = join(p.dir, 'node_modules/playwright-core')
  mkdirSync(folder)
  writeFileSync(join(folder, 'package.json'), '{}')
  writeFileSync(join(folder, 'cli.js'), "console.log(process.argv.slice(2).join(' '))\n")
  const install = (ubq?: object, ...args: string[]) => {
    p.configure(ubq)
    const r = p.ubq('browser', 'install', ...args)
    return r.out + r.err
  }
  const entry = (name: string, launch?: object) => ({ name, browser: { type: name, ...(launch && { launch }) } })
  assert.equal(install(), 'install chromium --only-shell\n')
  assert.equal(install({ browser: { type: 'firefox' } }), 'install firefox\n')
  assert.equal(install({ browser: { launch: { channel: 'msedge' } } }), 'install msedge\n')
  const all = { runs: [{ name: 'a' }, entry('firefox'), entry('webkit')] }
  assert.equal(install(all), 'install chromium firefox webkit --only-shell\n')
  assert.equal(install(all, '--run', 'webkit'), 'install webkit\n')
  // The complete Chromium has its headless program too.
  assert.equal(
    install({ runs: [{ name: 'a' }, entry('chromium', { headless: false }), entry('webkit')] }),
    'install chromium webkit\n',
  )
  const bad = p.ubq('browser', 'remove')
  assert.deepEqual([bad.code, bad.err], [4, 'ubq: the command is: ubq browser install [--run <name>]\n'])
})

test('a browser that is not there: in UBQ_BROWSER, or not installed', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  writeFileSync(
    join(p.dir, 'page.test.ts'),
    "import { test } from 'ubqtest'\nimport { browser } from 'ubqtest/browser'\ntest('page', async () => {\n  await browser()\n})\n",
  )
  const run = (vars: Record<string, string>) =>
    spawnSync('node', [createRequire(import.meta.url).resolve('../src/cli.ts'), 'page.test.ts'], {
      cwd: p.dir,
      encoding: 'utf8',
      env: { ...process.env, CI: '', ...vars },
    })
  const path = run({ UBQ_BROWSER: join(p.dir, 'no-such-browser') })
  assert.deepEqual([path.status, path.stdout.split('\n')[0]], [1, 'FAIL page.test.ts > page'])
  assert.match(path.stdout, /no-such-browser/)
  const missing = { PLAYWRIGHT_BROWSERS_PATH: join(p.dir, 'no-browsers') }
  const none = run(missing)
  assert.match(none.stdout, /^  Error: the browser is not installed\. Run: npx ubq browser install$/m)
  // The variable names a Chromium program: it is not for Firefox.
  p.configure({ browser: { type: 'firefox' } })
  assert.match(
    run({ ...missing, UBQ_BROWSER: join(p.dir, 'no-such-browser') }).stdout,
    /^  Error: the browser is not installed\. Run: npx ubq browser install$/m,
  )
  // The install command does not read the options of a call.
  p.configure()
  for (const [launch, name] of [
    ["{ channel: 'chromium' }", 'chromium'],
    ['{ headless: false }', 'chromium'],
  ]) {
    writeFileSync(
      join(p.dir, 'page.test.ts'),
      `import { test } from 'ubqtest'\nimport { browser } from 'ubqtest/browser'\ntest('page', async () => {\n  await browser({ launch: ${launch} })\n})\n`,
    )
    assert.match(
      run(missing).stdout,
      new RegExp(`^  Error: the browser is not installed\\. Run: npx playwright-core install ${name}$`, 'm'),
    )
  }
})

test(
  'a browser that the test starts itself: a function for the page has no counters in its text',
  { ...skip, timeout: 60_000 },
  () => {
    const p = project()
    cleanup(() => remove(p.dir))
    symlinkSync(
      join(createRequire(import.meta.url).resolve('playwright-core/package.json'), '..'),
      join(p.dir, 'node_modules/playwright-core'),
      'junction',
    )
    writeFileSync(
      join(p.dir, 'own.test.ts'),
      `import { chromium } from 'playwright-core'
import { assert, cleanup, test } from 'ubqtest'
import { prepareContext } from 'ubqtest/browser'

const started = chromium.launch()
cleanup(async () => (await started).close())
const title = (prefix: string) => (document.title ? prefix + document.title : prefix)

test('with the call', { timeout: 30_000 }, async () => {
  const context = await (await started).newContext()
  await prepareContext(context)
  const page = await context.newPage()
  assert.equal(await page.evaluate(title, 'a'), 'a')
})
test('with no call', { timeout: 30_000 }, async () => {
  const page = await (await started).newPage()
  assert.equal(await page.evaluate(title, 'a'), 'a')
})
`,
    )
    // The start and the stop of the browser can take seconds on a
    // slow machine: the limit of a cleanup function of the file is
    // the limit of the configuration.
    p.configure({ timeout: 30_000 })
    const r = p.ubq('own.test.ts')
    assert.equal(r.out, 'pass: 2 tests (run 1)\n')
  },
)

test(
  'a bundle is coverage of its sources: a chain of maps, a different package, and a script of page.route',
  { ...skip, timeout: 240_000 },
  () => {
    // A repository with two packages: the tests are in `app`, and the
    // code is in `lib`, which has a build with a map next to each file.
    const p = project()
    cleanup(() => remove(p.dir))
    const app = join(p.dir, 'app')
    const lib = join(p.dir, 'lib')
    spawnSync('git', ['init', '-q'], { cwd: p.dir })
    for (const dir of ['app/test', 'app/node_modules', 'lib/src']) mkdirSync(join(p.dir, dir), { recursive: true })
    symlinkSync(join(p.dir, 'node_modules/ubqtest'), join(app, 'node_modules/ubqtest'), 'junction')
    writeFileSync(join(app, 'package.json'), '{"type":"module"}')
    const math = `export const add = (a: number, b: number): number => a + b
// A comment, so that the lines of the build are not the lines of the source.
export const sign = (n: number): string => (n < 0 ? 'minus' : 'plus')
export const never = (): string =>
  'never'
`
    writeFileSync(join(lib, 'src/math.ts'), math)
    writeFileSync(
      join(app, 'init.js'),
      "import { add, never, sign } from '../lib/build/math.js'\ndocument.title = location.hash ? never() : String(add(1, 2)) + sign(1)\n",
    )
    const esbuild = pathToFileURL(createRequire(import.meta.url).resolve('esbuild')).href
    writeFileSync(
      join(app, 'build.mjs'),
      `import { build, transformSync } from ${JSON.stringify(esbuild)}
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
mkdirSync('../lib/build', { recursive: true })
const made = transformSync(readFileSync('../lib/src/math.ts', 'utf8'), { loader: 'ts', sourcemap: 'external', sourcefile: '../src/math.ts' })
writeFileSync('../lib/build/math.js', made.code)
writeFileSync('../lib/build/math.js.map', made.map)
const bundle = sourcemap => build({ entryPoints: ['init.js'], bundle: true, sourcemap, outfile: 'dist/' + sourcemap + '.js', format: 'iife' })
await bundle('inline')
await bundle('linked')
// The names of webpack, and a source that is not a file.
const text = readFileSync('dist/inline.js', 'utf8')
const at = text.lastIndexOf('base64,') + 7
const map = JSON.parse(Buffer.from(text.slice(at), 'base64').toString())
// The built file of \`lib\` has a name that lost its folder.
map.sources = map.sources.map(name => 'webpack://@scope/app/' + (name.includes('math') ? '../../../../build/math.js' : './init.js'))
map.sources.push('http://other.test/x.js', 'webpack://@scope/app/./no-such-file.js')
writeFileSync('dist/inline.js', text.slice(0, at) + Buffer.from(JSON.stringify(map)).toString('base64') + '\\n')
`,
    )
    writeFileSync(
      join(app, 'test/a.test.ts'),
      `import { assert, test } from 'ubqtest'
import { browser } from 'ubqtest/browser'
const served = async (name: string) => {
  const page = await browser()
  await page.route('http://bundle.test/**', route => {
    const path = new URL(route.request().url()).pathname
    return path === '/'
      ? route.fulfill({ contentType: 'text/html', body: '<script src="/' + name + '.js"></script>' })
      : route.fulfill({ path: 'dist' + path })
  })
  await page.goto('http://bundle.test/')
  await assert.eventually(() => page.title(), '3plus', { timeout: 20_000 })
}
test('inline', { timeout: 30_000 }, () => served('inline'))
test('linked', { timeout: 30_000 }, () => served('linked'))
// The same script in a second test.
test('linked again', { timeout: 30_000 }, () => served('linked'))
`,
    )
    // A script of the project folder: its map is a file on the disk.
    writeFileSync(
      join(app, 'test/b.test.ts'),
      `import { assert, test } from 'ubqtest'
import { browser } from 'ubqtest/browser'
test('static', { timeout: 30_000 }, async () => {
  const page = await browser()
  await page.goto('/page.html')
  await assert.eventually(() => page.title(), '3plus', { timeout: 20_000 })
})
`,
    )
    writeFileSync(join(app, 'page.html'), '<script src="/dist/linked.js"></script>')
    const cli = join(p.dir, 'node_modules/ubqtest/src/cli.ts')
    const run = (...args: string[]) => {
      const r = spawnSync('node', [cli, ...args], { cwd: app, encoding: 'utf8', env: { ...process.env, CI: '' } })
      return (r.stdout + r.stderr)
        .replace(/ \(run \d+[^)]*\)/, '')
        .trimEnd()
        .split('\n')
    }
    const build = () => assert.equal(spawnSync('node', ['build.mjs'], { cwd: app, encoding: 'utf8' }).stderr, '')
    build()
    assert.deepEqual(run(), ['pass: 4 tests'])
    const all = [
      'test/a.test.ts > inline',
      'test/a.test.ts > linked',
      'test/a.test.ts > linked again',
      'test/b.test.ts > static',
    ]
    assert.deepEqual(run('covers', '../lib/src/math.ts:1'), all)
    assert.deepEqual(run('covers', 'init.js:2'), all)
    // The function that no page ran.
    assert.deepEqual(run('covers', '../lib/src/math.ts:5'), ['no test ran ../lib/src/math.ts:5'])
    // A source that is newer than the build: the change selects the
    // tests, and then the new build does.
    writeFileSync(join(lib, 'src/math.ts'), math.replace('a + b', 'b + a'))
    assert.deepEqual(run('--changed'), ['changed: ../lib/src/math.ts', 'pass: 4 tests'])
    assert.deepEqual(run('--changed'), ['ubq: no changes, no new tests, no failed tests'])
    build()
    assert.deepEqual(run('--changed').slice(-1), ['pass: 4 tests'])
    assert.deepEqual(run('--changed'), ['ubq: no changes, no new tests, no failed tests'])
    assert.deepEqual(run('covers', '../lib/src/math.ts:5'), ['no test ran ../lib/src/math.ts:5'])
    // A change to code that no page ran selects no test.
    writeFileSync(join(lib, 'src/math.ts'), math.replace('a + b', 'b + a').replace("'never'", "'not one time'"))
    build()
    assert.deepEqual(run('--changed'), ['ubq: no tests for changes in ../lib/src/math.ts'])
    // With no repository, only the files of the project have coverage.
    rmSync(join(p.dir, '.git'), { recursive: true })
    assert.deepEqual(run('test/b.test.ts'), ['pass: 1 test'])
    assert.deepEqual(run('covers', '../lib/src/math.ts:1'), all.slice(0, 3))
    assert.deepEqual(run('covers', 'init.js:2'), all)
  },
)

test('a map that the server does not give, and a page that the test closed', { ...skip, timeout: 60_000 }, async () => {
  const page = await browser()
  await page.route('http://map.test/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<script src="/a.js"></script>' })
    if (path === '/a.js')
      return route.fulfill({
        contentType: 'text/javascript',
        body: 'document.title = "ran"\n//# sourceMappingURL=a.js.map\n',
      })
    return route.abort()
  })
  await page.goto('http://map.test/')
  await assert.eventually(() => page.title(), 'ran')
  const closed = await browser()
  await closed.close()
})
