// Source maps: the places of a built file as places of its sources.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, cleanup, test } from 'ubqtest'
import type { Region } from '../src/counters.ts'
import { builtSources, inlineMap, mapOf, sourceRegions } from '../src/source-map.ts'

// The runner loads this module before the counters start. A copy
// has counters.
const { sourcePlace, tracedPoints }: typeof import('../src/source-map.ts') = await import(
  '../src/source-map.ts?copy' as string
)

const url = (map: unknown): string =>
  `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`
const fn = (start: number, end: number, parent = -1): Region => ({ start, end, fn: true, parent })

test('the map of a built file: at its end, in a file next to it, or none', () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ubq-map-')))
  cleanup(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'out.js')
  assert.equal(mapOf('const a = 1\n', path), undefined)
  assert.deepEqual(mapOf(`a\n${url({ mappings: 'AAAA', sources: ['a.ts'] })}\n`, path), {
    map: { mappings: 'AAAA', sources: ['a.ts'] },
    text: '{"mappings":"AAAA","sources":["a.ts"]}',
    base: dir,
  })
  // Text that is not a map, and a file that is not there.
  assert.equal(mapOf('a\n//# sourceMappingURL=data:application/json;base64,bm90IGpzb24=\n', path), undefined)
  assert.equal(mapOf('a\n//# sourceMappingURL=out.js.map\n', path), undefined)
  writeFileSync(join(dir, 'out.js.map'), '{"mappings":"AAAA"}')
  assert.deepEqual(mapOf('a\n//# sourceMappingURL=out.js.map\n', path)?.map, { mappings: 'AAAA' })
  assert.equal(inlineMap('a\n//# sourceMappingURL=data:application/json;base64,bm90IGpzb24=\n'), undefined)
})

test('a place in JavaScript with no source map has no place in the source', () => {
  assert.equal(sourcePlace('const a = 1\n', 1, 1), undefined)
})

test('the regions of code that a runtime made from one source file', () => {
  // `x y` from `  x  y`: the points are for `x` and `y`. One segment has only a column.
  const made = `x y\n${url({ mappings: 'AAAE,C,CAAG' })}`
  const source = '  x  y'
  assert.equal(sourceRegions([fn(0, 3)], 'x y', source), undefined)
  assert.deepEqual(sourceRegions([fn(0, 3), fn(0, 1, 0), fn(2, 3, 0), fn(1, 2, 0)], made, source), [
    fn(0, 6),
    fn(2, 3, 0),
    fn(5, 6, 0),
    // No token of this region is in the map.
    fn(0, 0, 0),
  ])
})

test('the sources of a built file: only files of the project that the parser reads', () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ubq-built-')))
  cleanup(() => rmSync(dir, { recursive: true, force: true }))
  const regions = [fn(0, 3), fn(0, 1, 0), fn(2, 3, 0)]
  const own = (text: string): Region[] => [fn(0, text.length), fn(2, 3, 0)]
  const sources = (map: object, regionsOf: (text: string, file: string) => Region[] | undefined = own) =>
    builtSources(regions, 'x y', { map, base: dir }, dir, regionsOf)
  assert.equal(sources({ sources: ['a.ts'] }), undefined)
  assert.equal(sources({ mappings: 'AAAE' }), undefined)
  // A source outside the project, in node_modules, and one that is not there.
  assert.equal(sources({ mappings: 'AAAE', sources: ['../outside.ts'], sourcesContent: ['  x  y'] }), undefined)
  assert.equal(sources({ mappings: 'AAAE', sources: ['node_modules/dep/a.ts'], sourcesContent: ['  x  y'] }), undefined)
  assert.equal(sources({ mappings: 'AAAE', sources: ['gone.ts'] }), undefined)
  // A source that the parser cannot read.
  assert.equal(
    sources({ mappings: 'AAAE', sources: ['a.ts'], sourcesContent: ['  x  y'] }, () => undefined),
    undefined,
  )
  // The text of the source comes from the file, with no content in the map.
  writeFileSync(join(dir, 'a.ts'), '  x  y')
  const found = sources({ mappings: 'AAAE,EAAG', sources: ['a.ts'], sourceRoot: '' })
  assert.deepEqual(
    found?.map(source => [source.file, source.regions.length, source.counters]),
    // The counter of `x` counts for the region of `x`. That of `y` has no region of its own: it counts for the module.
    [['a.ts', 2, [[0, 2], [1]]]],
  )
  // Two sources: the second one has no code in the built file, so it is not in the list.
  assert.deepEqual(
    sources({ mappings: 'AAAE,EAAG', sources: ['a.ts', 'b.ts'], sourcesContent: ['  x  y', 'z'] })?.map(
      source => source.file,
    ),
    ['a.ts'],
  )
})

test('the points of a map to its sources: a chain of maps, the names of webpack, and a source that changed', () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ubq-map-')))
  cleanup(() => rmSync(dir, { recursive: true, force: true }))
  for (const name of ['src', 'build', 'node_modules', 'other/deep']) mkdirSync(join(dir, name), { recursive: true })
  const wants = (path: string): boolean => !path.includes('node_modules')
  // The mappings of one line for each list: the column, the index of
  // the source, and its line and column. Each one is relative.
  const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const mappings = (...lines: number[][][]): string => {
    const last = [0, 0, 0, 0]
    return lines
      .map(line => {
        last[0] = 0
        return line
          .map(fields =>
            fields
              .map((field, i) => {
                let value = field - last[i]!
                last[i] = field
                value = value < 0 ? (-value << 1) | 1 : value << 1
                let out = ''
                do {
                  out += CHARS[(value & 31) | (value > 31 ? 32 : 0)]
                  value >>>= 5
                } while (value)
                return out
              })
              .join(''),
          )
          .join(',')
      })
      .join(';')
  }
  const source = 'const one = 1\nconst two = 2\n'
  writeFileSync(join(dir, 'src/a.ts'), source)
  writeFileSync(join(dir, 'build/a.js'), 'var one = 1;\nvar two = 2;\n')
  // A map next to the built file, with no line in the file that names it.
  const inner = {
    sources: ['../src/a.ts'],
    sourcesContent: [source],
    mappings: mappings([[4, 0, 0, 6]], [[4, 0, 1, 6]]),
  }
  writeFileSync(join(dir, 'build/a.js.map'), JSON.stringify(inner))
  // A built file whose map names no source that is wanted.
  writeFileSync(join(dir, 'build/b.js'), 'b\n//# sourceMappingURL=b.js.map\n')
  writeFileSync(join(dir, 'build/b.js.map'), JSON.stringify({ sources: ['../node_modules/q.js'], mappings: 'AAAA' }))
  writeFileSync(join(dir, 'init.js'), 'start()\n')
  writeFileSync(join(dir, 'stale.js'), 'new text\n')
  writeFileSync(join(dir, 'node_modules/x.js'), 'x\n')
  const map = {
    sources: [
      'build/a.js',
      'webpack://app/./init.js',
      'http://other.test/x.js',
      'gone.js',
      'node_modules/x.js',
      'stale.js',
      'build/b.js',
      5 as unknown as string,
    ],
    sourcesContent: [null, null, null, null, null, 'old text\n'],
    mappings: mappings([
      [0, 0, 0, 4],
      [4, 0, 1, 4],
      [8, 1, 0, 0],
      // No point of the inner map is at or before these two places on their lines.
      [13, 0, 0, 0],
      [14, 0, 1, 0],
      [15, 5, 0, 0],
      [16, 6, 0, 0],
      // A segment with only a column.
      [17],
    ]),
  }
  const made = 'one;two;start();;;;;\n'
  const files = [
    { path: join(dir, 'src/a.ts'), text: source },
    { path: join(dir, 'init.js'), text: 'start()\n' },
  ]
  assert.deepEqual(tracedPoints(made, { map, base: dir }, dir, wants), {
    files,
    points: [
      [0, 0, 6],
      [4, 0, 20],
      [8, 1, 0],
    ],
    stale: [join(dir, 'stale.js')],
  })
  // With no step into a built file, the built file is the source.
  assert.deepEqual(
    tracedPoints(made, { map, base: dir }, dir, wants, undefined, 0)?.files.map(file => file.path),
    [join(dir, 'build/a.js'), join(dir, 'init.js'), join(dir, 'build/b.js')],
  )
  // A source whose folder is not known is a file with the same
  // text, of the files that have the end of its path.
  const elsewhere = (inside: string): string[] => [
    join(dir, 'other/deep', inside),
    join(dir, 'other', inside),
    join(dir, inside),
  ]
  writeFileSync(join(dir, 'other/init.js'), 'stop()\n')
  const lost = (sourcesContent?: string[]): ReturnType<typeof tracedPoints> =>
    tracedPoints(
      'start()\n',
      {
        map: { sources: ['../../init.js', 'webpack://@scope/app/../../../init.js'], sourcesContent, mappings: 'AAAA' },
        base: join(dir, 'other'),
      },
      dir,
      wants,
      elsewhere,
    )
  assert.deepEqual(lost(['start()\n', 'start()\n']), { files: [files[1]!], points: [[0, 0, 0]], stale: [] })
  // No file has the text. Only a file that is the only one with
  // the end of the path is the source that changed.
  assert.equal(lost(['old()\n']), undefined)
  const only = (sourcesContent?: string[]): ReturnType<typeof tracedPoints> =>
    tracedPoints(
      'begin()\n',
      { map: { sources: ['../x/init.js'], sourcesContent, mappings: 'AAAA' }, base: dir },
      dir,
      wants,
      () => [join(dir, 'init.js')],
    )
  assert.deepEqual(only(['old()\n']), { files: [], points: [], stale: [join(dir, 'init.js')] })
  assert.deepEqual(only(), { files: [], points: [], stale: [join(dir, 'init.js')] })
  // With no text in the map, the source is the file that has the
  // names of the built file at the places of the points.
  assert.deepEqual(lost(), { files: [files[1]!], points: [[0, 0, 0]], stale: [] })
  // No file has them, a point is at a line that the file does not
  // have, and the built file has no name at a point.
  assert.equal(
    tracedPoints(
      'begin()\n',
      { map: { sources: ['../../init.js'], mappings: 'AAAA' }, base: dir },
      dir,
      wants,
      elsewhere,
    ),
    undefined,
  )
  assert.deepEqual(
    tracedPoints(
      'start()\nstart()\n',
      {
        map: {
          sources: ['../../init.js'],
          mappings: mappings(
            [[0, 0, 0, 0]],
            [
              [0, 0, 0, 0],
              [5, 0, 9, 0],
            ],
          ),
        },
        base: dir,
      },
      dir,
      wants,
      elsewhere,
    )?.points,
    [
      [0, 0, 0],
      [8, 0, 0],
    ],
  )
  assert.equal(
    tracedPoints('();\n', { map: { sources: ['../../init.js'], mappings: 'AAAA' }, base: dir }, dir, wants, elsewhere),
    undefined,
  )
  // Maps with no source that is wanted, and text that is not a map.
  for (const bad of [
    { sources: ['node_modules/x.js'], mappings: 'AAAA' },
    { sources: ['init.js'], sourceRoot: 'http://other.test/', mappings: 'AAAA' },
    { sources: ['init.js'], mappings: 5 as unknown as string },
    { sources: 'init.js' as unknown as string[], mappings: 'AAAA' },
  ])
    assert.equal(tracedPoints('start()\n', { map: bad, base: dir }, dir, wants), undefined)
  // The source of the built file is newer than the built file.
  writeFileSync(join(dir, 'src/a.ts'), source + 'const three = 3\n')
  assert.deepEqual(tracedPoints(made, { map, base: dir }, dir, wants), {
    files: [files[1]!],
    points: [[8, 0, 0]],
    stale: [join(dir, 'src/a.ts'), join(dir, 'build/a.js'), join(dir, 'stale.js')],
  })
})
