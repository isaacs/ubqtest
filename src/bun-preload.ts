// Coverage on Bun: `bun --preload ubqtest/bun-preload test/foo.ts`.
// A load plugin adds counters to each project file before Bun
// compiles it. The runner starts each Bun test process this way.
import { readFileSync } from 'node:fs'
import { announce } from './child-coverage.ts'
import { setDefines } from './config.ts'
import { startCounters } from './counter-collector.ts'
import { liveTimers } from './load-hook.ts'
import { setDom } from './dom.ts'
import { SOURCE } from './counters.ts'
import { projectRoot } from './project.ts'

// The part of the Bun plugin API that this file uses.
declare const Bun: {
  plugin(options: {
    name: string
    setup(build: {
      onResolve(
        options: { filter: RegExp; namespace: string },
        callback: (args: { path: string; importer: string }) => { path: string } | undefined,
      ): void
      onLoad(
        options: { filter: RegExp },
        callback: (args: { path: string }) => { contents: string; loader: string },
      ): void
    }): void
  }): void
}

setDefines()
setDom(process.env.UBQ_FILE)
Bun.plugin({
  name: 'ubqtest timers',
  setup(build) {
    // Bun names a module of the runtime with no `node:`.
    // ubq: not measured: this module loads before the counters start
    build.onResolve({ filter: /^timers(\/promises)?$/, namespace: 'node' }, ({ path, importer }) => {
      const live = liveTimers(path, importer)
      return live ? { path: live } : undefined
    })
  },
})
const counters = startCounters()
if (counters) {
  // The processes that the tests start count too.
  announce()
  const read = (path: string): string => {
    const source = readFileSync(path, 'utf8')
    // ubq: not measured: this module loads before the counters start
    return (counters.wants(path) ? counters.change(path, source)?.source : undefined) ?? source
  }
  ;(globalThis as Record<symbol, unknown>)[Symbol.for(SOURCE)] = read
  Bun.plugin({
    name: 'ubqtest coverage',
    setup(build) {
      // Bun has no way to pass a file on to its own loader, so the
      // filter must match only project files.
      const escaped = projectRoot().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const filter = new RegExp(`^${escaped}[\\\\/](?!.*node_modules).*\\.([cm]?[jt]s|[jt]sx)$`)
      build.onLoad({ filter }, ({ path }) => ({
        contents: read(path),
        // Bun reads JSX in a `.js` file.
        // ubq: not measured: this module loads before the counters start
        loader: /[jt]sx$/.exec(path)?.[0] ?? (path.endsWith('ts') ? 'ts' : path.endsWith('.js') ? 'jsx' : 'js'),
      }))
    },
  })
}
