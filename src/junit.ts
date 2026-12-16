// A JUnit XML report of a stored run, for CI tools that read test
// results in that form. The form is that of the JUnit reporter of
// vitest: a `testsuite` for each test file, and a `testcase` for each
// test, with the path of the file as its `classname`.
import { hostname } from 'node:os'
import type { DatabaseSync } from 'node:sqlite'
import { stripVTControlCharacters } from 'node:util'
import type { Failure, Location } from './events.ts'

/**
 * Text for XML 1.0. XML has no form for most control characters
 * and for a half of a surrogate pair, so the text drops them.
 */
const text = (s: string): string =>
  stripVTControlCharacters(s)
    .replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
    .replace(
      /[\0-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
      '',
    )

/** An attribute value. A parser changes a line break in it to a space, if it is not a reference. */
const attr = (s: string): string => text(s).replace(/[\t\n\r]/g, c => `&#${c.charCodeAt(0)};`)

const attrs = (values: Record<string, string | number | null>): string =>
  Object.entries(values)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => ` ${k}="${attr(String(v))}"`)
    .join('')

const seconds = (ms: number): string => (ms / 1000).toFixed(3)

const loc = (at: Location): string => `${at.file}:${at.line}:${at.column}`

/** The text of a failure, as `ubq show` gives it. */
const details = (f: Failure): string =>
  [
    f.message,
    ...(f.at ? [`at ${loc(f.at)}`] : []),
    ...(f.diff ? [f.diff] : []),
    ...(f.pending ? [`still open: ${f.pending.join(', ')}`] : []),
    ...(f.opened ?? []).map(o => `${o.type} opened at ${loc(o.at)}`),
    ...(f.stack ?? []).slice(1).map(s => `at ${loc(s)}`),
  ].join('\n')

/** The console output of a test or of a file, in `system-out` and `system-err`. */
const output = (rows: { stream: string; text: string }[]): string =>
  ['stdout', 'stderr']
    .map(stream => {
      const all = rows
        .filter(r => r.stream === stream)
        .map(r => r.text)
        .join('')
      const name = stream === 'stdout' ? 'system-out' : 'system-err'
      return all ? `<${name}>${text(all)}</${name}>` : ''
    })
    .join('')

interface Test {
  id: string
  file: string
  line: number | null
  status: 'pass' | 'fail' | 'skip'
  ms: number
  reason: string | null
  failure: string | null
}

/** The JUnit XML of a run. */
export const junit = (db: DatabaseSync, run: number): string => {
  const row = db.prepare('select time from run where id = ?').get(run) as { time: number }
  const tests = db
    .prepare('select id, file, line, status, ms, reason, failure from test where run = ? order by line, id')
    .all(run) as unknown as Test[]
  const errors = (
    db.prepare('select file, failure from file_error where run = ? order by rowid').all(run) as {
      file: string
      failure: string
    }[]
  ).map(e => ({ file: e.file, failure: JSON.parse(e.failure) as Failure }))
  const out = db.prepare('select file, test, stream, text from output where run = ? order by rowid').all(run) as {
    file: string
    test: string | null
    stream: string
    text: string
  }[]
  const timestamp = new Date(row.time).toISOString()
  const host = hostname()
  const files = [...new Set([...tests.map(t => t.file), ...errors.map(e => e.file)])].sort()
  const totals = { tests: 0, failures: 0, errors: 0, skipped: 0 }
  // As in vitest: the sum of the times of the files.
  let total = 0
  const suites = files.map(file => {
    const own = tests.filter(t => t.file === file)
    const errs = errors.filter(e => e.file === file)
    const counts = {
      tests: own.length + errs.length,
      failures: own.filter(t => t.status === 'fail').length,
      errors: errs.length,
      skipped: own.filter(t => t.status === 'skip').length,
    }
    for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += counts[k]
    const cases = own.map(t => {
      const head = `<testcase${attrs({
        classname: file,
        name: t.id.slice(file.length + 3),
        file,
        line: t.line,
        time: seconds(t.ms),
      })}`
      // A flaky test passed, and has the failure before its retry.
      const f = t.status === 'fail' && t.failure ? (JSON.parse(t.failure) as Failure) : undefined
      const body =
        (f
          ? `<failure${attrs({ message: f.message, type: f.kind })}>${text(details(f))}</failure>`
          : t.status === 'skip'
            ? `<skipped${attrs({ message: t.reason })}/>`
            : '') + output(out.filter(o => o.test === t.id))
      return body ? `${head}>${body}</testcase>` : `${head}/>`
    })
    // A file that did not load, or that failed outside its tests.
    for (const e of errs)
      cases.push(
        `<testcase${attrs({ classname: file, name: file, file, time: seconds(0) })}><error${attrs({
          message: e.failure.message,
          type: e.failure.kind,
        })}>${text(details(e.failure))}</error></testcase>`,
      )
    const time = own.reduce((n, t) => n + t.ms, 0)
    total += time
    return `<testsuite${attrs({ name: file, ...counts, time: seconds(time), timestamp, hostname: host })}>\n${cases
      .map(c => `  ${c}\n`)
      .join('')}${output(out.filter(o => o.file === file && o.test === null))}</testsuite>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites${attrs({
    name: 'ubq',
    ...totals,
    time: seconds(total),
    timestamp,
  })}>\n${suites.join('\n')}\n</testsuites>\n`
}
