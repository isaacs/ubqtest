// In place of `node:timers/promises` for the project files on Bun
// and Deno: see `timers.ts`.
import real from 'node:timers/promises'

export * from 'node:timers/promises'

export const setTimeout = ((...args: Parameters<typeof real.setTimeout>) =>
  real.setTimeout(...args)) as typeof real.setTimeout
export const setImmediate = ((...args: Parameters<typeof real.setImmediate>) =>
  real.setImmediate(...args)) as typeof real.setImmediate
export const setInterval = ((...args: Parameters<typeof real.setInterval>) =>
  real.setInterval(...args)) as typeof real.setInterval
export default real
