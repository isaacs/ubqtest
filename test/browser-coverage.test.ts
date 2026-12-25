// The coverage of the scripts of a page: the scripts that it leaves
// out, and a file that the page loads two times.
import { assert, test } from 'ubqtest'
import { pageCoverage } from '../src/browser-coverage.ts'

test('scripts of other servers, packages, and paths that are not files give no coverage', async () => {
  const ran = [{ ranges: [{ startOffset: 0, endOffset: 10, count: 1 }] }]
  const base = 'http://ubq.test/'
  assert.deepEqual(
    await pageCoverage(
      [
        { url: 'http://other.test/package.json', functions: ran },
        { url: `${base}node_modules/x/index.js`, functions: ran },
        { url: `${base}no-such-file.js`, functions: ran },
        { url: `${base}src`, functions: ran },
        { url: `${base}package.json`, functions: [] },
        // A map that cannot be read.
        {
          url: `${base}package.json`,
          source: `x\n//# sourceMappingURL=data:application/json;base64,${btoa(JSON.stringify({ version: 3, sources: ['a'], names: [], mappings: 5 }))}`,
          functions: ran,
        },
        // Two loads of one file.
        { url: `${base}package.json`, functions: ran },
        { url: `${base}package.json`, functions: ran },
      ],
      base,
    ),
    [{ file: 'package.json', ranges: [0, 10, 2] }],
  )
})

test('a script of an other server with a map: the sources of the repository, and a map that cannot be read', async () => {
  const map = (value: unknown): string =>
    `ab\n//# sourceMappingURL=data:application/json;base64,${btoa(JSON.stringify(value))}`
  const functions = [{ ranges: [{ startOffset: 0, endOffset: 2, count: 3 }] }]
  assert.deepEqual(
    await pageCoverage(
      [
        // The second token of the script is before the first one in the source.
        {
          url: 'http://other.test/a.js',
          source: map({ version: 3, sources: ['package.json'], names: [], mappings: 'AAAK,CAAL' }),
          functions,
        },
        // Text that is not a map, and a map in a file that nothing gives.
        {
          url: 'http://other.test/b.js',
          source: 'ab\n//# sourceMappingURL=data:application/json;base64,e30',
          functions,
        },
        { url: 'http://other.test/c.js', source: 'ab\n//# sourceMappingURL=c.js.map', functions },
        { url: 'http://other.test/d.js', source: 'ab\n//# sourceMappingURL=http://[', functions },
        {
          url: 'http://other.test/e.js',
          source: map({ version: 3, sources: ['package.json'], mappings: 5 }),
          functions,
        },
      ],
      'http://ubq.test/',
    ),
    [{ file: 'package.json', ranges: [0, 9, 3] }],
  )
})
