// The module that workerd runs for a test file of a Worker. The
// host process (`workers-host.ts`) sends one request with the job.
// The response is the events of the file, as JSON lines.
import { env as runtimeEnv } from 'cloudflare:workers'
import { subscribe } from 'node:diagnostics_channel'
import { format } from 'node:util'
import type { Config } from './config.ts'
import { CHANNEL } from './emit.ts'
import { RUN, WORKERD, type Workerd } from './workerd.ts'

export interface Job {
  /** The test file, as workerd names it. */
  path: string
  root: string
  config: Config
  /** The variables that the runner gives to a test process. */
  env: Record<string, string>
  migrations: Workerd['migrations']
}

/** Counts that the host changes to ranges: it has the regions. */
export interface RawCoverage {
  file: string
  counts: number[]
}

const shared = globalThis as Record<symbol, unknown>

/** The name of the binding that sends events to the host process. */
export const HOST = '__UBQ_HOST'

export default {
  async fetch(request: Request, env: Record<string, unknown>): Promise<Response> {
    const job = (await request.json()) as Job
    // Events wait here until `flush` sends them. A request that the
    // host answers is the only way to know that the host has them.
    const queue: string[] = []
    const send = (event: unknown): void => void queue.push(JSON.stringify(event))
    // The binding to the host is not a binding of the Worker. The
    // tests must not see it in `env`.
    const toHost = env[HOST] as { fetch(url: string, init: object): Promise<Response> }
    delete env[HOST]
    delete runtimeEnv[HOST]
    const flush = async (): Promise<void> => {
      // ubq: not measured: each flush in the tests has events
      if (!queue.length) return
      const body = queue.splice(0).join('\n')
      await toHost.fetch('http://ubq/', { method: 'POST', body })
    }
    const host: Workerd = { root: job.root, config: job.config, env, migrations: job.migrations, flush }
    shared[WORKERD] = host
    Object.assign(process.env, job.env)
    subscribe(CHANNEL, send)
    // The console of workerd does not write through `process.stdout`,
    // so the capture of the test API does not see it.
    const state = (): { current: { getStore(): { id: string } | undefined } } | undefined =>
      shared[Symbol.for('ubqtest.state')] as ReturnType<typeof state>
    const first: Record<string, unknown> = {}
    const printing: Record<string, unknown> = {}
    for (const [method, stream] of [
      ['log', 'stdout'],
      ['info', 'stdout'],
      ['debug', 'stdout'],
      ['warn', 'stderr'],
      ['error', 'stderr'],
    ] as const) {
      const write =
        (print?: true) =>
        (...args: unknown[]): void => {
          const id = state()?.current.getStore()?.id
          const text = format(...args) + '\n'
          send({ type: 'output', file: job.env.UBQ_FILE, ...(id && { id }), stream, text, ...(print && { print }) })
        }
      first[method] = console[method] = write()
      printing[method] = write(true)
    }
    // The console of the test file: its output shows also when the
    // test passes. A method that a test replaced is the one of the
    // global console.
    shared[Symbol.for('ubqtest.console')] = new Proxy(console, {
      get: (target, key) => {
        const value = Reflect.get(target, key)
        return key in printing && first[key as string] === value ? printing[key as string] : value
      },
    })
    try {
      const loaded = (await import(job.path)) as { [RUN]?: () => Promise<void> }
      try {
        await loaded[RUN]?.()
      } catch (error) {
        // The test API reports an error of the file, if it loaded.
        // The tests that the file has run, as in Node.
        // ubq: not measured: a file with no test API sends no coverage
        if (!process.emit('uncaughtException', error as Error)) throw error
      }
      await host.finish?.()
      // ubq: not measured: a file with no test API sends no coverage
    } catch (error) {
      send({ type: 'load-error', text: String((error as Error)?.stack ?? error) })
    }
    // ubq: not measured: the coverage went to the host before this
    await flush()
    return new Response('done')
  },
}
