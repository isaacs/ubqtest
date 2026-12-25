// `ubqtest/browser`: a page of a real browser for a test. The
// driver is Playwright, with Chromium, Firefox, or WebKit. The
// project installs the `playwright-core` package, and `ubq browser
// install` downloads the browser.
import { existsSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import type {
  APIRequest,
  APIRequestContext,
  Browser,
  BrowserContextOptions,
  BrowserServer,
  BrowserType,
  Page,
} from 'playwright-core'
import { pageCoverage } from './browser-coverage.ts'
import { traceDir } from './browser-server.ts'
import { type BrowserName, config } from './config.ts'
import { COUNTER_NAME } from './counters.ts'
import { fileCleanups, safe } from './fixtures.ts'
import { projectRoot, rel } from './project.ts'
import { current, moreCoverage } from './state.ts'

/**
 * The address of the files of the project, if the configuration has
 * no `browser.url`. No server is at this address: the files come
 * from the disk. A page from a `file:` address cannot load a module
 * script, and a page from this address can.
 */
const STATIC = 'http://project.localhost/'

/**
 * Import from `'ubqtest/browser'`. The `browser.url` key of the
 * configuration: the address of the server of the tests. Undefined
 * if the configuration has no such key. For a test that sends a
 * request to the server: fetch(baseURL + '/api').
 */
export const baseURL: string | undefined = config().browser?.url

/**
 * Import from `'ubqtest/browser'`. The browser of `browser()`: the
 * `browser.type` key of the configuration, or `'chromium'`. For a
 * test that is different in one browser:
 *
 * ```ts
 * test('paste', { skip: browserName === 'webkit' && 'no clipboard' }, fn)
 * ```
 */
export const browserName: BrowserName = config().browser?.type ?? 'chromium'

/** The options of the start of a browser, as `launchServer` of Playwright takes them. */
export type BrowserLaunch = NonNullable<Parameters<BrowserType['launchServer']>[0]>

/** The time limit of an action on a page. `assert.eventually` has the same limit. */
const ACTION_MS = 2000

/** Trace files of the process, by path. For the `-2` of a second page of a test. */
const traces = new Map<string, number>()

/** The browsers of the file. The key is the JSON of the `launch` option. */
const started = new Map<string, Promise<Browser>>()

/** The Playwright of the project. */
const load = async (): Promise<typeof import('playwright-core')> => {
  try {
    return await import('playwright-core')
    // ubq: not measured: ubq's own playwright-core loads in each test
  } catch (error) {
    if (!/playwright-core/.test(String(error)) || !/not found|cannot find|cannot resolve/i.test(String(error)))
      throw error
    throw new Error(
      "'ubqtest/browser' needs the playwright-core package. Run: npm install --save-dev playwright-core, then: npx ubq browser install",
    )
  }
}

/** Starts a browser. `own` are the options of the call, which come before those of the configuration. */
const start = async (own: BrowserLaunch): Promise<Browser> => {
  const playwright = await load()
  // The variable names a Chromium program.
  const executablePath = browserName === 'chromium' ? process.env.UBQ_BROWSER : undefined
  const options = { ...config().browser?.launch, ...own, ...(executablePath && { executablePath }) }
  // A separate server process for the browser, so that the end of the
  // file can stop it at once. To close a browser in the normal way
  // can take seconds on Windows, and the test process must not wait.
  let server: BrowserServer
  try {
    server = await playwright[browserName].launchServer(options)
  } catch (error) {
    if (!executablePath && /Executable doesn't exist/.test(String(error)))
      throw new Error(
        `the browser is not installed. Run: npx ${
          // `ubq browser install` reads only the configuration.
          own.channel || own.headless === false
            ? `playwright-core install ${own.channel ?? browserName}`
            : 'ubq browser install'
        }`,
      )
    throw error
  }
  // Playwright removes the folder of the browser, and that can take
  // seconds on Windows on a machine with much work, so this cleanup
  // has a long limit.
  fileCleanups.push(
    Object.assign(
      async () => {
        // On Windows, the process ends at once. On the other systems
        // this call sends SIGTERM, and `kill` then waits for the
        // browser to end by itself, which can take seconds. After
        // the signal, `kill` of WebKit does not end.
        if (process.platform === 'win32' && browserName !== 'webkit') server.process().kill()
        await server.kill()
      },
      { limit: 60_000 },
    ),
  )
  const browser = await playwright[browserName].connect(server.wsEndpoint())
  return browser
}

/**
 * Import from `'ubqtest/browser'`.
 *
 * A test does not need this call: the text of a function that the
 * test gives to `page.evaluate` has no coverage counters. The
 * function stays for tests that call it.
 *
 * It gives a browser context that the test started itself, with
 * the Playwright of the project, an object for the counters of ubq
 * that keeps nothing.
 *
 * ```ts
 * const context = await chromium.launch().then(b => b.newContext())
 * await prepareContext(context)
 * ```
 */
export const prepareContext = async (context: { addInitScript(script: string): Promise<unknown> }): Promise<void> => {
  await context.addInitScript(`globalThis.${COUNTER_NAME} = new Proxy({}, { get: () => 0, set: () => true })`)
}

/** The options of `browser()`. */
export interface BrowserOptions extends BrowserContextOptions {
  /**
   * `'allow'`: an error that the page does not catch does not fail
   * the test. The `browser.pageErrors` key of the configuration
   * gives this option to each call.
   */
  pageErrors?: 'allow'
  /**
   * Options for the start of the browser, such as `{ channel:
   * 'chromium' }` or `{ args: [...] }`. They add to the
   * `browser.launch` key of the configuration. The calls of a file
   * with the same `launch` share one browser, and a different
   * `launch` starts one more.
   */
  launch?: BrowserLaunch
}

/**
 * Import from `'ubqtest/browser'`. The project needs the
 * `playwright-core` package, and `ubq browser install`.
 *
 * A new page of a browser, as a `Page` of Playwright. The browser is
 * Chromium, or the one of the `browser.type` key. Use the API of
 * Playwright for all work with the page. The page closes
 * when the test ends. An error that the page does not catch fails
 * the test. With `pageErrors: 'allow'` it does not: for a page that
 * makes such an error on purpose.
 *
 * `page.goto('/a/page.html')` loads a file of the project, from the
 * project root. If the configuration has `browser.url`, the path is
 * from that URL.
 *
 * `options` are the options of `browser.newContext` of Playwright,
 * such as `viewport` or `locale`, and `pageErrors` and `launch`.
 *
 * With the `browser.trace` key of the configuration, a failed test
 * keeps a trace of the page in `.ubq/traces`, and the failure names
 * the file.
 *
 * The code that a page runs is coverage of the test in Chromium
 * only: Firefox and WebKit do not record it.
 */
export const browser = async ({
  pageErrors = config().browser?.pageErrors,
  launch = {},
  ...options
}: BrowserOptions = {}): Promise<Page> => {
  const state = current.getStore()
  if (!state || state.ended) throw new Error('browser() must run in a test, before the test ends. Await the call.')
  if (pageErrors !== undefined && pageErrors !== 'allow')
    throw new TypeError("the pageErrors option of browser() is 'allow', or absent")
  // The cleanup functions of the file close the browser. A test that
  // starts after that gets a new one.
  const key = JSON.stringify(launch)
  let running = started.get(key)
  if (!running || !(await running).isConnected()) started.set(key, (running = start(launch)))
  const url = config().browser?.url
  const context = await (await running).newContext({ baseURL: url ?? STATIC, ...options })
  state.cleanups.push(() => context.close())
  if (config().browser?.trace) {
    await context.tracing.start({ screenshots: true, snapshots: true })
    // This cleanup runs before the one that closes the context.
    state.cleanups.push(async () => {
      if (!state.failure) return context.tracing.stop()
      const [file, ...names] = state.id.split(' > ')
      const base = join(traceDir(), ...file!.split('/').map(safe), safe(names.join(' > ')))
      const n = (traces.get(base) ?? 0) + 1
      traces.set(base, n)
      const path = `${base}${n > 1 ? `-${n}` : ''}.zip`
      await context.tracing.stop({ path })
      state.failure.message += `\ntrace: npx playwright-core show-trace ${rel(path)}`
    })
  }
  // A wait for an element that never comes ends before the test does,
  // with a message that names the element. The limit is for each
  // page, and not for the context: a request of `context.request`
  // to a slow server keeps the limit of Playwright.
  context.on('page', opened => {
    opened.setDefaultTimeout(ACTION_MS)
    opened.setDefaultNavigationTimeout(30_000)
  })
  if (!url) {
    const root = projectRoot()
    await context.route(STATIC + '**', route => {
      const path = join(root, decodeURIComponent(new URL(route.request().url()).pathname))
      return path.startsWith(root + sep) && existsSync(path) && statSync(path).isFile()
        ? route.fulfill({ path })
        : route.fulfill({ status: 404, body: 'no such file in the project' })
    })
  }
  await prepareContext(context)
  const page = await context.newPage()
  // The code of the project that the page runs is coverage of the
  // test. This cleanup runs before the one that closes the context.
  // Only Chromium records coverage.
  if (browserName === 'chromium') {
    await page.coverage.startJSCoverage({ resetOnNavigation: false })
    state.cleanups.push(async () => {
      if (page.isClosed()) return
      // The page reads a source map that is in a file of its own.
      const load = (map: string): Promise<string | undefined> =>
        page
          .evaluate<string | undefined>(`fetch(${JSON.stringify(map)}).then(r => (r.ok ? r.text() : undefined))`)
          .catch(() => undefined)
      moreCoverage.push(...(await pageCoverage(await page.coverage.stopJSCoverage(), url ?? STATIC, load)))
    })
  }
  if (!pageErrors)
    page.on('pageerror', error => {
      if (!state.ended)
        state.fail({
          kind: 'error',
          message: `an error in the page: ${error.message}\nhint: for a page that makes this error on purpose: browser({ pageErrors: 'allow' })`,
        })
    })
  return page
}

/**
 * Import from `'ubqtest/browser'`. The project needs the
 * `playwright-core` package. No browser starts.
 *
 * A request context of Playwright, for a test of a server that
 * needs no page. A path is from the `browser.url` key of the
 * configuration. The context ends when the test ends.
 *
 * ```ts
 * const request = await apiRequest()
 * assert.equal((await request.get('/api/health')).status(), 200)
 * ```
 *
 * `options` are the options of `request.newContext` of Playwright,
 * such as `extraHTTPHeaders`.
 */
export const apiRequest = async (
  options: NonNullable<Parameters<APIRequest['newContext']>[0]> = {},
): Promise<APIRequestContext> => {
  const state = current.getStore()
  if (!state || state.ended) throw new Error('apiRequest() must run in a test, before the test ends. Await the call.')
  const context = await (await load()).request.newContext({ baseURL: config().browser?.url, ...options })
  state.cleanups.push(() => context.dispose())
  return context
}
