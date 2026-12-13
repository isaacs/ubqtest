// JUnit XML of a stored run: `ubq show --junit`, and the `junit` key.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, cleanup, test } from 'ubqtest'
import { project, remove } from './setup.ts'

test('the junit key writes the XML of each run, and ubq show --junit prints it', () => {
  const p = project()
  cleanup(() => remove(p.dir))
  p.configure({ junit: 'out/results.xml' })
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    `import { assert, describe, test } from 'ubqtest'
const check = (v: unknown) => assert.equal(v, { a: 2 })
describe('g <x>', () => {
  test('logs "q" & \\x01', () => {
    console.log('one \\x1b[31mred\\x1b[0m')
    console.error('two')
    assert(true)
  })
  test('fails', () => check({ a: 1 }))
})
test('quiet', () => assert(true))
test('later', { skip: 'todo: not now' }, () => {})
console.log('while the file loads')
`,
  )
  writeFileSync(join(p.dir, 'b.test.ts'), "import { test } from 'ubqtest'\nthrow new Error('boom\\nline two')\n")
  assert.equal(p.ubq().code, 1)
  const file = readFileSync(join(p.dir, 'out/results.xml'), 'utf8')
  const shown = p.ubq('show', '--junit')
  assert.equal(shown.out, file)
  // The times and the host differ in each run.
  assert.equal(
    file.replace(/ (time|timestamp|hostname)="[^"]*"/g, ''),
    `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="ubq" tests="5" failures="1" errors="1" skipped="1">
<testsuite name="a.test.ts" tests="4" failures="1" errors="0" skipped="1">
  <testcase classname="a.test.ts" name="g &lt;x&gt; &gt; logs &quot;q&quot; &amp; " file="a.test.ts" line="4"><system-out>one red
</system-out><system-err>two
</system-err></testcase>
  <testcase classname="a.test.ts" name="g &lt;x&gt; &gt; fails" file="a.test.ts" line="9"><failure message="expected values to be equal" type="assert">expected values to be equal
at a.test.ts:2:38
actual:   { a: 1 }
expected: { a: 2 }
at a.test.ts:9:23</failure></testcase>
  <testcase classname="a.test.ts" name="quiet" file="a.test.ts" line="11"/>
  <testcase classname="a.test.ts" name="later" file="a.test.ts" line="12"><skipped message="todo: not now"/></testcase>
<system-out>while the file loads
</system-out></testsuite>
<testsuite name="b.test.ts" tests="1" failures="0" errors="1" skipped="0">
  <testcase classname="b.test.ts" name="b.test.ts" file="b.test.ts"><error message="Error: boom&#10;line two" type="error">Error: boom
line two
at b.test.ts:2:7</error></testcase>
</testsuite>
</testsuites>
`,
  )
  assert.match(
    file,
    /^<testsuites name="ubq" tests="5" failures="1" errors="1" skipped="1" time="\d+\.\d{3}" timestamp="\d{4}-.+Z">$/m,
  )
  // A run that the store does not have.
  assert.deepEqual(
    [p.ubq('show', '--junit', '99').code, p.ubq('show', '--junit', '99').err],
    [4, 'ubq: run 99 is not in the store\n'],
  )
  // A store with no run, from `ubq merge`.
  const empty = project()
  cleanup(() => remove(empty.dir))
  empty.ubq('merge', p.dir)
  assert.equal(empty.ubq('show', '--junit').err, 'ubq: run (last) is not in the store\n')
})
