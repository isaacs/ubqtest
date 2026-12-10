// In place of `node:timers` for the project files on Bun and Deno.
// There, a name that a file imports from the module does not change
// when the module object changes. Each function here calls the
// function that the module object has now, so `fakeClock` can
// replace it.
import real from 'node:timers'
import { promisify } from 'node:util'

export * from 'node:timers'

type Name = 'setTimeout' | 'setInterval' | 'setImmediate' | 'clearTimeout' | 'clearInterval' | 'clearImmediate'
const live = <N extends Name>(name: N): (typeof real)[N] => {
  const fn = (...args: unknown[]): unknown => (real[name] as (...args: unknown[]) => unknown)(...args)
  // `promisify` reads the promise form from the function.
  Object.defineProperty(fn, promisify.custom, {
    get: () => (real[name] as { [promisify.custom]?: unknown })[promisify.custom],
  })
  return fn as (typeof real)[N]
}

export const setTimeout = live('setTimeout')
export const setInterval = live('setInterval')
export const setImmediate = live('setImmediate')
export const clearTimeout = live('clearTimeout')
export const clearInterval = live('clearInterval')
export const clearImmediate = live('clearImmediate')
export default real
