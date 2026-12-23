// Imports a module with state, by a statement and by a name in a
// variable.
import { next } from './counter.ts'

export const take = (): number => next()
const name = './late.ts'
export const late = async (): Promise<number> =>
  ((await import(new URL(name, import.meta.url).href)) as { next: () => number }).next()
