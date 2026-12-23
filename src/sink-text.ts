// The compact text sink: nothing for a pass, one block for each
// failure, one summary line.
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Failure, Location, Repeat, Since, Sink, TestId } from './events.ts'
import { annotation, inActions } from './annotate.ts'
import { paint } from './color.ts'
import { projectRoot } from './project.ts'
import { snapshotFile } from './snapshot.ts'
import { counted } from './counted.ts'

/** The command for a rerun: in an entry of the `runs` key, it names the entry. */
const ubq = (): string => (process.env.UBQ_RUN ? `ubq --run ${process.env.UBQ_RUN}` : 'ubq')

const sourceLine = (at: Location): string | undefined => {
  try {
    return readFileSync(join(projectRoot(), at.file), 'utf8').split('\n')[at.line - 1]?.trim()
  } catch {
    return undefined
  }
}

/** Type errors that get a block. A wrong type can give hundreds. */
const TYPE_ERRORS = 20

/** Lines of console output in a failure block, outside CI. */
const OUTPUT_LINES = 20

/** Blocks of failed tests and file errors in a run, outside CI. */
const FAILURES = 20

/** The most rows of the table of failures in the summary of a step of GitHub Actions. */
const SUMMARY_ROWS = 20

/**
 * An argument of a command, as a shell reads it. A path can have
 * `$`, `(`, or a space: a person or an agent copies the command.
 */
export const shellArg = (text: string): string =>
  /^[\w./:@+,=-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`

const loc = (at: Location): string => `${at.file}:${at.line}:${at.column}`

const indent = (text: string): string => '  ' + text.replaceAll('\n', '\n  ')

/** The most places that the `since` line of a failure names. */
const SINCE = 5

/** The line of a failure block that says what changed after the last pass of the test. */
export const sinceLine = (s: Since, id: TestId): string => {
  const places = (list: string[]): string =>
    `${list.slice(0, SINCE).join(', ')}${list.length > SINCE ? `, and ${list.length - SINCE} more` : ''}`
  return s.changed.length
    ? `since run ${s.run}, where it passed, these lines that it runs changed: ${places(s.changed)}`
    : s.loaded
      ? `since run ${s.run}, where it passed, no line that it runs changed. These lines that ran while its file loaded changed: ${places(s.loaded)}`
      : s.ubq
        ? `since run ${s.run}, where it passed, no code that it runs changed, and ubq changed from ${s.ubq.then} to ${s.ubq.now}. The new version can be the cause`
        : `since run ${s.run}, where it passed, no code that it runs changed. The cause is in its data or its environment, or it is flaky: ${ubq()} --repeat 10 ${shellArg(id)}`
}

/**
 * A sink that writes compact text with `write`. With `all`, it
 * writes each failure block, also outside CI. `warn` writes the
 * type errors that do not fail the run.
 */
export const textSink = (write: (text: string) => void, all = false, warn = write): Sink => {
  // A run in GitHub Actions puts its failures in the view of the
  // changes. Not a second print of stored failures.
  const annotate = inActions() && !all
  // The file of the summary of a step of GitHub Actions: one
  // table of the failures, at the end of the run.
  const summary = all ? undefined : process.env.GITHUB_STEP_SUMMARY || undefined
  /** For the summary: the kind, the test or file, the message, the place, and the command that runs it again. */
  const rows: string[][] = []
  const row = (kind: string, what: string, failure: { message: string; at?: Location }, rerun = ''): void =>
    void (summary && rows.push([kind, what, failure.message.split('\n')[0]!, failure.at ? loc(failure.at) : '', rerun]))
  const starts = new Map<TestId, Location | undefined>()
  const skips: string[] = []
  const output = new Map<TestId, string>()
  /** Output of the `console` of the test file, for each test or file. */
  const printed = new Map<string, string>()
  /** Tests with other output. */
  const quiet = new Set<TestId>()
  /** Tests that passed with output that the run does not show. */
  const hidden: TestId[] = []
  const log = (key: string): void => {
    const text = printed.get(key)?.trimEnd()
    printed.delete(key)
    if (text)
      write(
        `LOG ${key}\n${indent(
          text
            .split('\n')
            .map(l => `| ${l}`)
            .join('\n'),
        )}\n\n`,
      )
  }
  let ci = false
  let run: number | undefined
  /** The shard of the run, such as `1/4`. */
  let shard: string | undefined

  let typeErrors = 0
  /** True if the type errors do not fail the run. */
  let warned = false
  /** True if the project has `"typecheck": "warn"`. */
  let warnMode = false
  let failures = 0
  /** False if the failure gets no block, because of the limit. */
  const shown = (): boolean => ++failures <= FAILURES || ci || all
  const repeats = new Map<TestId, Repeat>()
  const rate = (r: Repeat, what: string): string =>
    counted`  failed ${r.fails} of ${r.runs} time|times.${r.fails < r.runs ? ` The first ${what}:` : ''}`

  /** The command that runs a test again. */
  const rerunOf = (id: TestId): string => {
    const at = starts.get(id)
    // ubq: not measured: each test of the tests has a line
    return `${ubq()} ${shellArg(at ? `${at.file}:${at.line}` : id)}`
  }

  const block = (head: string, failure: Failure, id?: TestId, repeat?: Repeat, kept: string[] = []): void => {
    const passed = head.startsWith('FLAKY')
    const lines = [head.replace(/^\S+/, paint), indent(failure.message)]
    if (repeat) lines.splice(1, 0, rate(repeat, id === undefined ? 'error' : 'failure'))
    if (failure.at) {
      lines.push(`  at ${loc(failure.at)}`)
      const source = sourceLine(failure.at)
      if (source) lines.push(`  > ${source.length > 100 ? source.slice(0, 100) + '…' : source}`)
    }
    if (failure.diff) lines.push(indent(failure.diff))
    if (failure.pending) lines.push(`  still open: ${failure.pending.join(', ')}`)
    for (const o of failure.opened ?? [])
      lines.push(`  ${o.type} opened at ${loc(o.at)}${o.test ? `, in test: ${o.test}` : ''}`)
    const text = id === undefined ? undefined : output.get(id)?.trimEnd()
    if (text) {
      // In CI, stdout is all that a reader has, so nothing is cut.
      const all = text.split('\n')
      const shown = ci ? all : all.slice(-OUTPUT_LINES)
      const cut = all.length - shown.length
      lines.push(`  output${cut ? counted` (last ${shown.length} of ${all.length} line|lines)` : ''}:`)
      lines.push(indent(shown.map(l => `| ${l}`).join('\n')))
    }
    for (const frame of failure.stack?.slice(1) ?? []) lines.push(`  at ${loc(frame)}`)
    for (const dir of kept) lines.push(`  testdir: ${dir}`)
    if (failure.since && id !== undefined) lines.push(`  ${sinceLine(failure.since, id)}`)
    const at = id === undefined ? undefined : starts.get(id)
    if (at) lines.push(`  rerun: ${ubq()} ${shellArg(`${at.file}:${at.line}`)}`)
    // The type errors come after each other failure.
    const put = warned ? warn : write
    if (annotate)
      put(
        annotation(
          warned || passed ? 'warning' : 'error',
          failure.at,
          head,
          [failure.message, failure.diff, at && `rerun: ${ubq()} ${shellArg(`${at.file}:${at.line}`)}`]
            .filter(Boolean)
            .join('\n'),
        ),
      )
    put(lines.join('\n') + '\n\n')
  }

  return event => {
    switch (event.type) {
      case 'run-start':
        run = event.run
        shard = event.shard
        ci = event.ci
        // In CI, stdout is all that a reader has.
        if (event.ci)
          write(
            `ubq: ${event.runtime.name} ${event.runtime.version}, ${event.platform} ${event.arch}, ${event.command.join(' ')}\n`,
          )
        break
      case 'test-start':
        starts.set(event.id, event.at)
        // The output of the file while it loaded.
        log(event.id.slice(0, event.id.indexOf(' > ')))
        break
      case 'output':
        // Text from outside a test is output of the file: it can
        // say why the file ended.
        output.set(event.id ?? event.file, (output.get(event.id ?? event.file) ?? '') + event.text)
        if (event.print) printed.set(event.id ?? event.file, (printed.get(event.id ?? event.file) ?? '') + event.text)
        else if (event.id) quiet.add(event.id)
        break
      case 'test-end':
        if (event.repeat) repeats.set(event.id, event.repeat)
        if (event.failure) {
          const word = event.status === 'fail' ? 'FAIL' : 'FLAKY'
          row(word, event.id, event.failure, rerunOf(event.id))
          if (shown()) block(`${word} ${event.id}`, event.failure, event.id, event.repeat, event.kept)
        } else if (event.status === 'skip') skips.push(`skip ${event.id}: ${event.reason}`)
        // A failure block has all of the output.
        if (event.status === 'fail' || event.failure) printed.delete(event.id)
        else {
          log(event.id)
          if (quiet.has(event.id)) hidden.push(event.id)
        }
        quiet.delete(event.id)
        output.delete(event.id)
        break
      case 'late-failure':
        row('FAIL', event.id, event.failure, rerunOf(event.id))
        if (shown()) block(`FAIL ${event.id}`, event.failure, event.id, repeats.get(event.id))
        break
      case 'file-error': {
        const word = event.flaky ? 'FLAKY' : 'ERROR'
        row(word, event.file, event.failure, `${ubq()} ${shellArg(event.file)}`)
        if (shown())
          block(
            `${word} ${event.file}`,
            event.failure,
            // A file that calls process.exit says why in its output.
            // For an error that the file threw, the output is the
            // same error, as the runtime prints it.
            event.failure.message.startsWith('process.exit(') ? event.file : undefined,
            event.repeat,
          )
        if (event.failure.message.startsWith('process.exit(')) printed.delete(event.file)
        break
      }
      case 'file-end':
        log(event.file)
        if (event.updated) write(counted`updated ${event.updated} snapshot|snapshots: ${snapshotFile(event.file)}\n`)
        break
      case 'hang': {
        const lines = [`HANG ${event.id}`]
        for (const o of event.opened) {
          lines.push(`  ${o.type} opened at ${loc(o.at)}${o.test ? `, in test: ${o.test}` : ''}`)
          const source = sourceLine(o.at)
          // ubq: not measured: no hang of the tests has a long line
          if (source) lines.push(`  > ${source.length > 100 ? source.slice(0, 100) + '…' : source}`)
        }
        write(lines.join('\n') + '\n\n')
        break
      }
      case 'type-error':
        // An error of a file that the run did not use is only in
        // the count of the last line.
        if (event.other && !all) break
        warned = !!event.warn
        warnMode ||= event.warn !== undefined
        // The table of the summary is of failures.
        if (!warned)
          row('TYPE', event.at?.file ?? '(no file)', {
            message: `${event.code}: ${event.message}`,
            ...(event.at && { at: event.at }),
          })
        if (++typeErrors <= TYPE_ERRORS || all)
          block(`TYPE ${event.at?.file ?? '(no file)'}`, {
            kind: 'error',
            message: `${event.code}: ${event.message}`,
            ...(event.at && { at: event.at }),
          })
        break
      case 'run-end': {
        if (failures > FAILURES && !ci && !all) write(counted`and ${failures - FAILURES} more failure|failures.\n`)
        if (typeErrors > TYPE_ERRORS && !all)
          (warned ? warn : write)(
            // The last line of a pass does not name the command.
            counted`and ${typeErrors - TYPE_ERRORS} more type error|errors.${warned && run !== undefined ? ` See them: ubq failures ${run}` : ''}\n`,
          )
        if (typeErrors && !warned && !warnMode)
          write(
            'set "ubq": { "typecheck": "warn" } in package.json to make type errors a warning instead of a failure.\n',
          )
        if (skips.length) write(skips.join('\n') + '\n')
        if (hidden.length && !all)
          write(
            counted`ubq does not show the console output of ${hidden.length} test|tests that passed. ${hidden.length > 1 ? 'The first' : 'See it'}: ubq show ${shellArg(hidden.sort()[0]!)}\n`,
          )
        // A pass has no failure to count. A run of only skips has
        // only that count.
        const parts = event.code
          ? [`${event.fail} failed`, `${event.pass} passed`]
          : event.pass || !event.skip
            ? [counted`${event.pass} test|tests`]
            : []
        if (event.errors) parts.unshift(counted`${event.errors} error|errors`)
        if (event.skip) parts.push(`${event.skip} skipped`)
        if (event.flaky) parts.push(`${event.flaky} flaky`)
        if (event.unselected) parts.push(`${event.unselected} not selected`)
        if (event.types) parts.push(counted`${event.types} type error|errors`)
        if (event.otherTypes) parts.push(counted`${event.otherTypes} type error|errors in other files`)
        if (event.full) {
          parts.push(counted`${event.uncovered!} uncovered range|ranges`)
          const text = counted`${event.uncovered!} range|ranges of code ran in no test, and the configuration has "coverage": "full"`
          // A short list is in the output. A long one is a command.
          if (!event.ranges) write(`${text}. See them: ubq uncovered\n`)
          else {
            write(`${text}:\n`)
            for (const r of event.ranges)
              write(
                `  ${r.file}:${r.line}:${r.column}  ${r.text}${r.moreLines ? counted` (+${r.moreLines} line|lines)` : ''}\n`,
              )
          }
        }
        // A run of a shard has only a part of the files.
        if (shard) parts.push(`shard ${shard}`)
        const status = event.code ? 'fail' : 'pass'
        // A failed run names the command with its number: a different
        // run can be the newest one of the store when the reader asks.
        const again = event.code && !all ? `: ubq failures ${run}` : ''
        const stored = run === undefined ? '' : ` (run ${run}${again})`
        const result = `${status}: ${parts.join(', ')}${stored}`
        write(`${paint(status)}${result.slice(status.length)}\n`)
        if (summary) {
          const md = [`### ubq: ${result}`, '']
          if (rows.length) {
            md.push('| | Test or file | Failure | At | Run again |', '| --- | --- | --- | --- | --- |')
            for (const r of rows.slice(0, SUMMARY_ROWS))
              md.push(
                `| ${r.map((cell, i) => (i === 4 && cell ? `\`${cell}\`` : cell.replaceAll('|', '\\|'))).join(' | ')} |`,
              )
            if (rows.length > SUMMARY_ROWS)
              md.push(
                '',
                // ubq: not measured: each run of the tests is stored
                `And ${rows.length - SUMMARY_ROWS} more.${run === undefined ? '' : ` For all of them: \`ubq failures ${run}\``}`,
              )
            md.push('')
          }
          if (event.otherTypes)
            md.push(counted`- ${event.otherTypes} type error|errors in files that this run did not use.`)
          if (event.uncovered)
            md.push(
              counted`- ${event.uncovered} range|ranges of code in the files of this run ran in no test: \`ubq uncovered\``,
            )
          try {
            appendFileSync(summary, md.join('\n').trimEnd() + '\n\n')
          } catch {
            // ubq: not measured: GitHub makes the file, and a step can write it
          }
        }
        break
      }
    }
  }
}
