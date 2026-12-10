import { fetchUser } from './db.ts'

// Text that looks like an import, in two strings.
export const text = "import { other } from './db.ts'"
export const note = `see: from './db.ts'`
export const greet = (id: number): string => `hello, ${fetchUser(id)}`
