// `ubq doctor` and `ubq guide`.
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { assert, cleanup, test } from 'ubqtest'
import { project } from './setup.ts'

test('doctor states the fix for each problem of the setup', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const doctor = () => {
    const r = p.ubq('doctor')
    return { code: r.code, lines: r.out.trimEnd().split('\n').slice(2) }
  }
  // The fixture files have names that are not test file names.
  const none = doctor()
  assert.equal(none.code, 1)
  assert.match(none.lines[1]!, /^FIX  no test files\. The name of a test file must end in \.test\.ts/)
  assert.match(
    none.lines[2]!,
    /^FIX  9 files have tests, and "ubq" with no arguments does not run them: fail\.ts, fix\.ts, flip\.ts, leak\.ts, load-error\.ts, and 4 more\. Give each one/,
  )
  assert.equal(none.lines.at(-1), 'doctor: 2 problems')

  p.configure({ include: ['*.ts'] })
  // With no tsconfig.json, no run checks the types: a note says so.
  const untyped =
    'note 10 TypeScript test files are in no tsconfig.json, and the project has none: empty.ts, fail.ts, fix.ts, flip.ts, leak.ts, and 5 more. No run checks the types of the tests. The type check of ubq reads tsconfig.json (tsconfig.ubq.json, if the folder has one), and no other file name. To check the types, add tsconfig.json'
  assert.deepEqual(doctor(), {
    code: 0,
    lines: [
      "ok   import from 'ubqtest' works in this project",
      'ok   10 test files',
      `${untyped}.`,
      'doctor: 0 problems',
    ],
  })
  // The config of the tests has a different name: the note has the file to add.
  writeFileSync(join(p.dir, 'tsconfig.test.json'), '{}')
  assert.equal(doctor().lines[2], `${untyped}: {"extends":"./tsconfig.test.json"}.`)
  rmSync(join(p.dir, 'tsconfig.test.json'))
  // The project chose no type check.
  p.configure({ include: ['*.ts'], typecheck: false })
  assert.deepEqual(doctor().lines.slice(1), ['ok   10 test files', 'doctor: 0 problems'])
  p.configure({ include: ['*.ts'] })

  p.configure({ include: ['empty.ts', 'fail.ts', 'fix.ts', 'flip.ts', 'leak.ts', 'load-error.ts'] })
  assert.match(
    doctor().lines[2]!,
    /^FIX  4 files have tests, and "ubq" with no arguments does not run them: mock\.ts, pass\.ts, snap\.ts, sometimes\.ts\. Give each one/,
  )
  // The tests of a file that a test file imports run.
  writeFileSync(join(p.dir, 'helper.test.ts'), "import './pass.ts'\nimport './snap.ts'\n")
  p.configure({ include: ['empty.ts', 'fail.ts', 'fix.ts', 'flip.ts', 'leak.ts', 'load-error.ts', 'helper.test.ts'] })
  assert.match(
    doctor().lines[2]!,
    /^FIX  2 files have tests, and "ubq" with no arguments does not run them: mock\.ts, sometimes\.ts\. Give each one/,
  )
  rmSync(join(p.dir, 'helper.test.ts'))

  // An error of the configuration: the checks after it do not run.
  p.configure({ include: ['*.ts'], retry: 2 })
  assert.deepEqual(doctor().lines.slice(1), [
    'FIX  unknown key "retry" in "ubq" in package.json. The keys are: include, exclude, helpers, build, timeout, retries, hangRerun, bunInspectorCoverage, browser, parallel, baseline, workers, define, transform, compile, decoratorVersion, env, conditions, alias, restoreEnv, typecheck, skipTypecheck, coverage, dom, junit, pretest, posttest, service, runs',
    'doctor: 1 problem. The other checks need a configuration with no error: correct it, and run ubq doctor again.',
  ])

  p.configure({ include: ['*.ts'] })
  // Files with no import, such as the snapshot files of tap.
  const names = ['s1', 's2', 's3', 's4', 's5', 's6'].map(name => `${name}.ts`)
  for (const name of names) writeFileSync(join(p.dir, name), 'exports[`a`] = 1\n')
  assert.equal(
    doctor().lines[2],
    'FIX  6 test files do not import ubqtest: s1.ts, s2.ts, s3.ts, s4.ts, s5.ts, and 1 more. Convert each test file: ubq convert <file>. Remove each file that is not a test file, or add it to "ubq": { "exclude": [...] } in package.json.',
  )
  for (const name of names) rmSync(join(p.dir, name))
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    '{ // comment\n  "compilerOptions": { "strict": true, "erasableSyntaxOnly": true, },\n}',
  )
  // A tsconfig that makes JavaScript files also needs the option
  // that changes the extension of an import.
  assert.match(
    doctor().lines[2]!,
    /^FIX  tsconfig\.json: set "rewriteRelativeImportExtensions": true in compilerOptions\. .* tsc then changes the \.ts extension of an import to \.js\./,
  )
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "compilerOptions": { "noEmit": true, "erasableSyntaxOnly": true } }')
  assert.match(doctor().lines[2]!, /^FIX  tsconfig\.json: set "allowImportingTsExtensions": true in compilerOptions\./)
  // rewriteRelativeImportExtensions also permits the import.
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    '{ "compilerOptions": { "noEmit": true, "erasableSyntaxOnly": true, "rewriteRelativeImportExtensions": true } }',
  )
  assert.deepEqual(doctor().lines.slice(2), ['ok   tsconfig.json', 'doctor: 0 problems'])
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    '{ "compilerOptions": { "erasableSyntaxOnly": true, "rewriteRelativeImportExtensions": true } }',
  )
  assert.deepEqual(doctor().lines.slice(2), ['ok   tsconfig.json', 'doctor: 0 problems'])
  // Syntax that Node cannot run. The project then needs Bun, and
  // its tsconfig does not need the option that refuses the syntax.
  const hard = ['hard', 'h2', 'h3', 'h4', 'h5', 'h6'].map(name => `src/${name}.ts`)
  for (const file of hard) writeFileSync(join(p.dir, file), 'export enum E {\n  A,\n}\n')
  // A decorator, with a doc comment that is not one.
  writeFileSync(
    join(p.dir, 'src/h6.ts'),
    '/**\n * @param x\n */\n@Injectable()\nexport class S {\n  @Inject(T) t = 1\n}\n',
  )
  writeFileSync(join(p.dir, 'src/doc.ts'), '/**\n * @param x a value\n */\nexport const f = (x: number): number => x\n')
  // CSS in a string is not a decorator.
  writeFileSync(
    join(p.dir, 'src/styles.ts'),
    'export const css = `\n.a {\n  color: red;\n}\n@media (max-width: 600px) {\n  .a {\n    color: blue;\n  }\n}\n`\n',
  )
  p.configure({ include: ['*.ts'], build: hard.slice(1) })
  writeFileSync(join(p.dir, 'src/types.d.ts'), 'export enum D {\n  A,\n}\n')
  const full = readFileSync(join(p.dir, 'tsconfig.json'), 'utf8')
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    '{ "compilerOptions": { "noEmit": true, "allowImportingTsExtensions": true } }',
  )
  assert.deepEqual(
    doctor()
      .lines.slice(2)
      .map(line =>
        line.replace(
          /(Do not choose for the person who owns the project\.) Ask them to choose one of three\. .*$/,
          '$1',
        ),
      ),
    [
      'FIX  1 file has syntax that Node cannot run (enum, namespace, a parameter property, a decorator, or the JSX of a .tsx or .jsx file): src/hard.ts. Node runs only TypeScript syntax that it can erase. Do not choose for the person who owns the project.',
      'ok   tsconfig.json',
      'doctor: 1 problem',
    ],
  )
  // A build tool is not code that a test loads.
  p.configure({ include: ['*.ts'], build: hard })
  assert.deepEqual(doctor().lines.slice(2, 4), [
    'ok   tsconfig.json',
    'note tsconfig.json does not set "erasableSyntaxOnly". With "erasableSyntaxOnly": true in compilerOptions, the type check reports new syntax that Node cannot run. The runtime runs only TypeScript syntax that it can erase (no enum, no namespace, no parameter properties).',
  ])
  p.configure({ include: ['*.ts'] })
  assert.match(
    doctor().lines[2]!,
    /^FIX  6 files have syntax that Node cannot run \(enum, namespace, a parameter property, a decorator, or the JSX of a \.tsx or \.jsx file\): src\/h2\.ts, src\/h3\.ts, src\/h4\.ts, src\/h5\.ts, src\/h6\.ts, and 1 more\. /,
  )
  // The files with such syntax that a test imports, also through a
  // file with no such syntax.
  writeFileSync(join(p.dir, 'src/mid.ts'), "export * from './h2.js'\nexport * from './h3'\n")
  writeFileSync(join(p.dir, 'uses.test.ts'), "import './src/mid.ts'\n")
  assert.match(
    doctor().lines.find(line => line.includes('files have syntax'))!,
    /and 1 more\. The tests import 2 of them: src\/h2\.ts, src\/h3\.ts\. No test imports the others now\. Node runs only/,
  )
  rmSync(join(p.dir, 'uses.test.ts'))
  rmSync(join(p.dir, 'src/mid.ts'))
  for (const file of hard) rmSync(join(p.dir, file))
  rmSync(join(p.dir, 'src/types.d.ts'))
  writeFileSync(join(p.dir, 'tsconfig.json'), full)

  writeFileSync(join(p.dir, 'worker.ts'), "import { env } from 'cloudflare:test'\n")
  // The file still imports the old tool.
  assert.match(doctor().lines[2]!, /^FIX  1 test file does not import ubqtest: worker\.ts\. Convert each test file/)
  writeFileSync(join(p.dir, 'worker.ts'), "import { env } from 'cloudflare:workers'\n")
  // With no vitest config: one entry for each wrangler config, as JSON on its own lines.
  assert.match(
    doctor().lines[2]!,
    /^FIX  this project has tests of a Cloudflare Worker .* Add to "ubq" in package\.json, and check /,
  )
  assert.deepEqual(JSON.parse(doctor().lines.slice(3, -2).join('\n')), {
    workers: [{ config: 'wrangler.jsonc', include: ['**/*.test.ts'] }],
  })
  p.configure({ include: ['*.ts'], workers: [{ config: 'wrangler.jsonc', include: ['worker.ts'] }] })
  assert.equal(
    doctor().lines[2],
    'FIX  "ubq.workers" in package.json names a wrangler config that does not exist: wrangler.jsonc',
  )
  writeFileSync(join(p.dir, 'wrangler.jsonc'), '{}')
  assert.match(
    doctor().lines[2]!,
    /^FIX  "ubq\.workers" is set, and the project does not have wrangler\..* Run: npm install --save-dev wrangler$/,
  )
})

test('guide prints the core of the guide, one topic, or all of it', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const text = readFileSync(new URL('../GUIDE.md', import.meta.url), 'utf8')
  assert.equal(p.ubq('guide', 'all').out, text)
  // The core ends with the table of topics.
  const core = p.ubq('guide').out
  assert(text.startsWith(core), core.slice(-200))
  assert.match(core, /\n## Topics\n[^]*\| `ubq guide requirements` \| Requirements \| [^\n]+\|\n$/)
  // Each topic is one section of the guide, after the core.
  const topics = [...core.matchAll(/^\| `ubq guide (\S+)` \| ([^|]+?) \|/gm)]
  assert.equal(topics.length, 15)
  for (const [, topic, heading] of topics) {
    const part = p.ubq('guide', topic!).out
    assert(part.startsWith(`## ${heading}\n`), `${topic}: ${part.slice(0, 80)}`)
    assert(!part.slice(3).includes('\n## '), `${topic} has one section`)
    assert(text.indexOf(part.trimEnd()) > core.length, topic)
  }
})

test('skill writes to the skill folders of the project and to the folder of the agent', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  // The agent that runs this test can set these variables.
  const env = { ...process.env }
  for (const name of [
    'CLAUDECODE',
    'CLAUDE_CODE',
    'CURSOR_AGENT',
    'GEMINI_CLI',
    'ANTIGRAVITY_AGENT',
    'COPILOT_AGENT',
    'COPILOT_CLI',
    'CODEX_THREAD_ID',
    'CODEX_SANDBOX',
    'AI_AGENT',
  ])
    // An empty value, and not a missing one: a child of a Deno
    // process keeps each variable that is missing from `env`.
    env[name] = ''
  const skill = (more: Record<string, string> = {}, ...args: string[]) =>
    spawnSync('node', [cli, 'skill', ...args], { cwd: p.dir, encoding: 'utf8', env: { ...env, ...more } })
      .stdout.trimEnd()
      .split('\n')
  const hookLine =
    'wrote .claude/settings.json: a stop hook of Claude Code. While ubq check finds a problem, the agent cannot end its turn. The hook does nothing in a project that does not have ubqtest. To remove it, delete its entry in "hooks.Stop" of that file'
  // The command has no `$`, and only `"` and `'` as quotes.
  const command = `node -e "const p=require('path');let m;try{m=require.resolve('ubqtest')}catch{process.exit(0)}process.exit(require('child_process').spawnSync(process.execPath,[p.join(m,'..','cli'+p.extname(m)),'check','--hook'],{stdio:'inherit'}).status??1)"`
  const settings = join(p.dir, '.claude/settings.json')
  const note =
    'note: ubq can add a stop hook to .claude/settings.json. While ubq check finds a problem, the agent cannot end its turn. Ask the user if they want it. If they do: npx ubq skill --hook'
  // With no --hook, the settings stay as they are, and the agent
  // asks the user.
  mkdirSync(join(p.dir, '.claude'))
  const before = { model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'a' }] }] } }
  writeFileSync(settings, JSON.stringify(before))
  assert.deepEqual(skill(), ['wrote .claude/skills/use-ubq/SKILL.md', note])
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), before)
  // With --hook, the settings of Claude Code get the stop hook, one
  // time, next to their other settings.
  assert.deepEqual(skill({}, '--hook'), ['wrote .claude/skills/use-ubq/SKILL.md', hookLine])
  const hook = { hooks: [{ type: 'command', command, timeout: 120 }] }
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), {
    model: 'x',
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'a' }] }, hook] },
  })
  assert.deepEqual(skill({}, '--hook'), ['wrote .claude/skills/use-ubq/SKILL.md'])
  assert.deepEqual(skill(), ['wrote .claude/skills/use-ubq/SKILL.md'])
  // The hook of an older ubq gets the command of this one, also with
  // no --hook.
  const old = { hooks: [{ type: 'command', command: 'npx --no ubq check --hook', timeout: 120 }] }
  writeFileSync(settings, JSON.stringify({ hooks: { Stop: [old] } }))
  assert.deepEqual(skill(), ['wrote .claude/skills/use-ubq/SKILL.md', hookLine])
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { hooks: { Stop: [hook] } })
  // A hook of the user that runs the check stays, with no second hook.
  const own = { hooks: [{ type: 'command', command: 'cd app && npx ubq check --hook' }] }
  // An entry with no "hooks" key has no hook.
  writeFileSync(settings, JSON.stringify({ hooks: { Stop: [{}, own] } }))
  assert.deepEqual(skill(), ['wrote .claude/skills/use-ubq/SKILL.md'])
  // The command runs the check of the package of the project, and
  // does nothing in a project that does not have the package.
  const run = (cwd: string) => spawnSync(command, { cwd, shell: true, encoding: 'utf8', input: '{}' })
  const blocked = run(p.dir)
  assert.deepEqual([blocked.status, blocked.stdout.startsWith('{"decision":"block"')], [0, true], blocked.stderr)
  // Not in a folder below the project: Node finds the package of a folder above.
  const outside = mkdtempSync(join(tmpdir(), 'ubq-no-package-'))
  cleanup(() => rmSync(outside, { recursive: true }))
  const none = run(outside)
  assert.deepEqual([none.status, none.stdout, none.stderr], [0, '', ''])
  rmSync(settings)
  assert.deepEqual(skill(), ['wrote .claude/skills/use-ubq/SKILL.md', note])
  assert(!existsSync(settings))
  // With --hook for a different agent, the folder of Claude Code gets
  // the settings.
  rmSync(join(p.dir, '.claude'), { recursive: true })
  assert.deepEqual(skill({}, 'cursor', '--hook'), ['wrote .cursor/skills/use-ubq/SKILL.md', hookLine])
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { hooks: { Stop: [hook] } })
  rmSync(join(p.dir, '.cursor'), { recursive: true })
  // A file that is not JSON stays as it is.
  writeFileSync(settings, '{ // a comment\n}')
  assert.deepEqual(skill(), ['wrote .claude/skills/use-ubq/SKILL.md', note])
  assert.deepEqual(skill({}, '--hook'), [
    'wrote .claude/skills/use-ubq/SKILL.md',
    `.claude/settings.json is not JSON, so it has no stop hook. Add "Stop": ${JSON.stringify(hook)} to its "hooks"`,
  ])
  assert.equal(readFileSync(settings, 'utf8'), '{ // a comment\n}')
  rmSync(join(p.dir, '.claude'), { recursive: true })
  assert.deepEqual(skill({ GEMINI_CLI: '1' }), ['wrote .gemini/skills/use-ubq/SKILL.md'])
  mkdirSync(join(p.dir, '.cursor/skills'), { recursive: true })
  assert.deepEqual(skill({ CODEX_SANDBOX: 'seatbelt' }), [
    'wrote .agents/skills/use-ubq/SKILL.md',
    'wrote .cursor/skills/use-ubq/SKILL.md',
    'wrote .gemini/skills/use-ubq/SKILL.md',
  ])
  assert(!existsSync(join(p.dir, '.claude')))
  // Claude Code also sets AI_AGENT, which more than one agent sets:
  // that name alone is the folder of agents in general.
  for (const dir of ['.agents', '.cursor', '.gemini']) rmSync(join(p.dir, dir), { recursive: true })
  assert.deepEqual(skill({ CLAUDECODE: '1', AI_AGENT: 'claude-code' })[0], 'wrote .claude/skills/use-ubq/SKILL.md')
  assert(!existsSync(join(p.dir, '.agents')))
  rmSync(join(p.dir, '.claude'), { recursive: true })
  assert.deepEqual(skill({ AI_AGENT: 'other' }), ['wrote .agents/skills/use-ubq/SKILL.md'])
  // A named agent or folder is the only place.
  assert.deepEqual(skill({ GEMINI_CLI: '1' }, 'copilot', '.mine/skills'), [
    'wrote .github/skills/use-ubq/SKILL.md',
    'wrote .mine/skills/use-ubq/SKILL.md',
  ])
  assert.equal(
    readFileSync(join(p.dir, '.agents/skills/use-ubq/SKILL.md'), 'utf8'),
    readFileSync(new URL('../skills/use-ubq/SKILL.md', import.meta.url), 'utf8'),
  )
})

test('doctor: a folder with no package.json, a browser test, a Workers project, and tsconfig files', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  const doctor = (cmd = 'node', ...args: string[]): string[] =>
    spawnSync(cmd, [...args, cli, 'doctor'], { cwd: p.dir, encoding: 'utf8', env: { ...process.env, CI: '' } })
      .stdout.trimEnd()
      .split('\n')
  const find = (lines: string[], start: string): string | undefined => lines.find(line => line.startsWith(start))

  // A test file for a browser, and the project has no driver.
  writeFileSync(
    join(p.dir, 'page.test.ts'),
    "import { test } from 'ubqtest'\nimport { browser } from 'ubqtest/browser'\ntest('a', async () => void (await browser()))\n",
  )
  assert.equal(
    find(doctor(), 'FIX  a test file imports'),
    "FIX  a test file imports browser from 'ubqtest/browser', and the project does not have playwright-core. Run: npm install --save-dev playwright-core, then: npx ubq browser install",
  )
  // A test that reads only the address of the server needs no driver.
  writeFileSync(
    join(p.dir, 'page.test.ts'),
    "import { test } from 'ubqtest'\nimport { baseURL } from 'ubqtest/browser'\ntest('a', () => void baseURL)\n",
  )
  assert.equal(find(doctor(), 'FIX  a test file imports'), undefined)
  rmSync(join(p.dir, 'page.test.ts'))

  // More than one wrangler config, and no vitest config: one entry for each, a folder first.
  mkdirSync(join(p.dir, 'api'))
  writeFileSync(join(p.dir, 'wrangler.jsonc'), '{}')
  writeFileSync(join(p.dir, 'api/wrangler.toml'), '')
  mkdirSync(join(p.dir, 'web'))
  writeFileSync(join(p.dir, 'web/wrangler.toml'), '')
  writeFileSync(
    join(p.dir, 'w.test.ts'),
    "import { env } from 'cloudflare:workers'\nimport { test } from 'ubqtest'\ntest('a', () => void env)\n",
  )
  const lines = doctor()
  const at = lines.findIndex(line => line.startsWith('FIX  this project has tests of a Cloudflare Worker'))
  assert.deepEqual(JSON.parse(lines.slice(at + 1, lines.indexOf('}', at) + 1).join('\n')), {
    workers: [
      { config: 'api/wrangler.toml', include: ['api/**/*.test.ts'] },
      { config: 'web/wrangler.toml', include: ['web/**/*.test.ts'] },
      { config: 'wrangler.jsonc', include: ['**/*.test.ts'] },
    ],
  })
  // The key is set, and the project has wrangler.
  p.configure({ workers: [{ config: 'wrangler.jsonc', include: ['w.test.ts'] }] })
  symlinkSync(
    fileURLToPath(new URL('../node_modules/wrangler', import.meta.url)),
    join(p.dir, 'node_modules/wrangler'),
    'junction',
  )
  assert.equal(find(doctor(), 'ok   wrangler'), 'ok   wrangler, for tests in the Workers runtime')

  // A tsconfig that the check cannot read, one that extends a second one, and one with no options.
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ not json')
  assert.equal(find(doctor(), 'FIX  tsconfig'), undefined)
  // A base that is not there: the check cannot read the options.
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "extends": "./base.json" }')
  assert.deepEqual([find(doctor(), 'FIX  tsconfig'), find(doctor(), 'ok   tsconfig')], [undefined, undefined])
  // The options come from the bases, in order, and the config's own
  // options come last. A base can extend a different base.
  const erasable = 'note tsconfig.json does not set "erasableSyntaxOnly"'
  writeFileSync(join(p.dir, 'base.json'), '{ "extends": "./base2", "compilerOptions": { "strict": true } }')
  writeFileSync(
    join(p.dir, 'base2.json'),
    '{ "compilerOptions": { "allowImportingTsExtensions": true, "erasableSyntaxOnly": true, "emitDeclarationOnly": true } }',
  )
  assert.equal(find(doctor(), 'ok   tsconfig'), 'ok   tsconfig.json')
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    '{ "extends": "./base.json", "compilerOptions": { "erasableSyntaxOnly": false } }',
  )
  assert.match(find(doctor(), 'note tsconfig') ?? '', new RegExp(`^${erasable}`))
  // A base from a package, and a list of bases.
  mkdirSync(join(p.dir, 'node_modules/@cfg/strict'), { recursive: true })
  writeFileSync(
    join(p.dir, 'node_modules/@cfg/strict/tsconfig.json'),
    '{ "compilerOptions": { "allowImportingTsExtensions": true, "erasableSyntaxOnly": false, "noEmit": true } }',
  )
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "extends": "@cfg/strict" }')
  assert.match(find(doctor(), 'note tsconfig') ?? '', new RegExp(`^${erasable}`))
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "extends": ["@cfg/strict", "./base2.json"] }')
  assert.equal(find(doctor(), 'ok   tsconfig'), 'ok   tsconfig.json')
  // A file of a package by its full name, and a package file with no
  // folder.
  writeFileSync(join(p.dir, 'node_modules/@cfg/erasable.json'), '{ "compilerOptions": { "erasableSyntaxOnly": true } }')
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "extends": ["@cfg/erasable", "@cfg/strict/tsconfig.json"] }')
  assert.match(find(doctor(), 'note tsconfig') ?? '', new RegExp(`^${erasable}`))
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "extends": ["@cfg/strict/tsconfig.json", "@cfg/erasable"] }')
  assert.equal(find(doctor(), 'ok   tsconfig'), 'ok   tsconfig.json')
  // A package that names its config in the `tsconfig` key of its
  // package.json, and a package.json with no such key.
  mkdirSync(join(p.dir, 'node_modules/@cfg/field/configs'), { recursive: true })
  writeFileSync(join(p.dir, 'node_modules/@cfg/field/package.json'), '{ "tsconfig": "./configs/base.json" }')
  writeFileSync(
    join(p.dir, 'node_modules/@cfg/field/configs/base.json'),
    '{ "compilerOptions": { "allowImportingTsExtensions": true, "erasableSyntaxOnly": true, "noEmit": true } }',
  )
  writeFileSync(join(p.dir, 'node_modules/@cfg/strict/package.json'), '{}')
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "extends": "@cfg/field" }')
  assert.equal(find(doctor(), 'ok   tsconfig'), 'ok   tsconfig.json')
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "extends": "@cfg/strict" }')
  assert.match(find(doctor(), 'note tsconfig') ?? '', new RegExp(`^${erasable}`))
  // No options: both are necessary, also when no test file imports
  // with the .ts extension.
  writeFileSync(join(p.dir, 'tsconfig.json'), '{}')
  assert.equal(
    find(doctor(), 'FIX  tsconfig'),
    'FIX  tsconfig.json: set "rewriteRelativeImportExtensions": true in compilerOptions. fail.ts imports a file with the .ts extension. This tsconfig makes JavaScript files: tsc then changes the .ts extension of an import to .js. It needs TypeScript 5.7 or later. If this tsconfig makes no files, set "noEmit": true and "allowImportingTsExtensions": true, and not this option.',
  )

  // The project cannot import ubqtest. The link is a junction on Windows.
  const link = join(p.dir, 'node_modules/ubqtest')
  if (process.platform === 'win32') rmdirSync(link)
  else rmSync(link)
  assert.equal(
    find(doctor(), 'FIX  the project cannot'),
    "FIX  the project cannot import 'ubqtest'. Run: npm install --save-dev ubqtest",
  )
  // No package.json at or above the folder.
  rmSync(join(p.dir, 'package.json'))
  assert.equal(
    find(doctor(), 'FIX  no package.json'),
    `FIX  no package.json at or above ${p.dir}. The folder of package.json is the project. Run: npm init -y`,
  )
})

for (const [cmd, name, ...args] of [
  ['bun', 'Bun'],
  ['deno', 'Deno', 'run', '-A'],
] as const)
  test(
    `doctor names the runtime: ${name}`,
    { skip: spawnSync(cmd, ['--version']).status !== 0 && `${cmd} is not installed` },
    () => {
      const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
      const first = spawnSync(cmd, [...args, cli, 'doctor'], {
        cwd: fileURLToPath(new URL('./fixtures/cov/', import.meta.url)),
        encoding: 'utf8',
      }).stdout.split('\n')[0]!
      assert.match(first, new RegExp(`^ok   ${name} \\d+\\.\\d+`))
    },
  )

test('doctor: the tsconfig.json that has the test files', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const lines = (): string[] =>
    p
      .ubq('doctor')
      .out.split('\n')
      .filter(line => /tsconfig/.test(line))
  mkdirSync(join(p.dir, 'test/deep'), { recursive: true })
  const source = "import { assert, test } from 'ubqtest'\ntest('a', () => assert(true))\n"
  for (const file of ['test/a.test.ts', 'test/deep/b.test.ts', 'test/c.test.js'])
    writeFileSync(join(p.dir, file), source)
  p.configure({ include: ['test/**/*.test.*'] })
  const options =
    '"compilerOptions": { "noEmit": true, "allowImportingTsExtensions": true, "erasableSyntaxOnly": true }'
  // The config of the source does not have the test files.
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "compilerOptions": { "noEmit": true }, "include": ["src"] }')
  const start =
    'FIX  2 test files are in no tsconfig.json: test/a.test.ts, test/deep/b.test.ts. The type check of ubq reads the tsconfig.json of each folder from a test file up to the project root (tsconfig.ubq.json, if the folder has one), and no other file name. Add test/tsconfig.json: '
  const end = '. Do not add the test files to the tsconfig.json of the source.'
  assert.deepEqual(lines(), [
    `${start}{"extends":"../tsconfig.json","compilerOptions":{"noEmit":true,"allowImportingTsExtensions":true,"erasableSyntaxOnly":true},"include":["."]}${end}`,
  ])
  // A config for the tests with a different name.
  writeFileSync(join(p.dir, 'tsconfig.test.json'), `{ ${options}, "include": ["test/**/*"] }`)
  assert.deepEqual(lines(), [`${start}{"extends":"../tsconfig.test.json"}${end}`])
  // A project of Nx: tsconfig.json has only references, and the
  // config of the tests is tsconfig.spec.json. The type check makes
  // its own config from that one.
  const before = readFileSync(join(p.dir, 'tsconfig.json'), 'utf8')
  rmSync(join(p.dir, 'tsconfig.test.json'))
  writeFileSync(join(p.dir, 'tsconfig.spec.json'), `{ ${options}, "include": ["test/**/*"] }`)
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    '{ "files": [], "include": [], "references": [{ "path": "./tsconfig.lib.json" }, { "path": "./tsconfig.spec.json" }] }',
  )
  assert.deepEqual(lines(), ['ok   tsconfig.spec.json'])
  // No referenced config has the test files.
  writeFileSync(join(p.dir, 'tsconfig.spec.json'), `{ ${options}, "include": ["spec/**/*"] }`)
  assert.match(
    lines()[0]!,
    /are in no tsconfig\.json: .*\. tsconfig\.json has only "references" to other configs, and no config of its folder that it references has these files\. .* Add test\/tsconfig\.json: \{"extends":"\.\.\/tsconfig\.json",/,
  )
  // The config that the type check made.
  writeFileSync(join(p.dir, 'tsconfig.ubq.json'), `{ ${options}, "include": ["test/**/*"] }`)
  assert.deepEqual(lines(), ['ok   tsconfig.ubq.json'])
  // It is the config of the folder, also if it does not have the files.
  writeFileSync(join(p.dir, 'tsconfig.ubq.json'), `{ ${options}, "include": ["spec/**/*"] }`)
  assert.match(lines()[0]!, /^FIX  2 test files are in no tsconfig\.json: /)
  // A tsconfig.json that is not JSON.
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ not json')
  assert.match(lines()[0]!, /^FIX  2 test files are in no tsconfig\.json: /)
  rmSync(join(p.dir, 'tsconfig.ubq.json'))
  // No files, and the word is only in a comment.
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "files": [] /* no "references" */ }')
  assert.match(lines()[0]!, /^FIX  2 test files are in no tsconfig\.json: /)
  writeFileSync(join(p.dir, 'tsconfig.json'), before)
  rmSync(join(p.dir, 'tsconfig.spec.json'))
  writeFileSync(join(p.dir, 'tsconfig.test.json'), `{ ${options}, "include": ["test/**/*"] }`)
  // The options are checked in the config that has the tests.
  writeFileSync(join(p.dir, 'test/tsconfig.json'), '{ "extends": "../tsconfig.test.json" }')
  assert.deepEqual(lines(), ['ok   test/tsconfig.json'])
  writeFileSync(
    join(p.dir, 'test/tsconfig.json'),
    '{ "compilerOptions": { "noEmit": true }, "include": ["."], "exclude": ["deep"] }',
  )
  // The project leaves the file out of its type check on purpose.
  assert.match(
    lines().join('\n'),
    /^note 1 test file is in the "exclude" of a tsconfig\.json: test\/deep\/b\.test\.ts\. ubq does not type check it\.\nFIX  test\/tsconfig\.json: set "allowImportingTsExtensions": true in compilerOptions\..*\nnote test\/tsconfig\.json does not set "erasableSyntaxOnly"\. With "erasableSyntaxOnly": true/,
  )
  rmSync(join(p.dir, 'test/tsconfig.json'))
  // A list of files, a folder with a pattern, and a config with references.
  for (const [config, fine] of [
    ['"files": ["./test/a.test.ts", "test/deep/b.test.ts"]', true],
    ['"files": ["src/a.ts"]', false],
    ['"include": ["test/**/*.ts"]', true],
    ['"include": ["./test/"]', true],
    ['"include": ["test/*/*.js"]', false],
    // References with a list of its own: the check cannot know.
    ['"include": ["lib"], "references": [{ "path": "./src" }]', true],
    // Only references: `tsc -p` of this file reads no file.
    ['"files": [], "references": [{ "path": "./src" }]', false],
  ] as const) {
    writeFileSync(join(p.dir, 'tsconfig.json'), `{ ${options}, ${config} }`)
    assert.deepEqual(
      lines().map(line => line.slice(0, 4)),
      [fine ? 'ok  ' : 'FIX '],
      config,
    )
  }
  writeFileSync(join(p.dir, 'tsconfig.json'), `{ ${options}, "include": ["."], "exclude": ["test"] }`)
  assert.deepEqual(lines(), [
    'note 2 test files are in the "exclude" of a tsconfig.json: test/a.test.ts, test/deep/b.test.ts. ubq does not type check them.',
    'ok   tsconfig.json',
  ])
  // Test files at the root of the project.
  writeFileSync(join(p.dir, 'root.test.ts'), source)
  p.configure({ include: ['root.test.ts'] })
  writeFileSync(join(p.dir, 'tsconfig.json'), `{ ${options}, "include": ["src"] }`)
  assert.deepEqual(lines(), [
    'FIX  1 test file is in no tsconfig.json: root.test.ts. The type check of ubq reads the tsconfig.json of each folder from a test file up to the project root (tsconfig.ubq.json, if the folder has one), and no other file name. Add them to "include" of tsconfig.json.',
  ])
  // More files than the line names.
  for (const n of [1, 2, 3, 4, 5]) writeFileSync(join(p.dir, `test/n${n}.test.ts`), source)
  p.configure({ include: ['test/**/*.test.ts'] })
  assert.match(lines()[0]!, /^FIX  7 test files are in no tsconfig\.json: test\/a\.test\.ts, .*, and 2 more\. /)
  // With no TypeScript test file, the config of the project.
  p.configure({ include: ['test/c.test.js'] })
  assert.deepEqual(lines(), ['ok   tsconfig.json'])
  // A target or an option with which tsc does not define a class
  // field that has no value. Node defines it.
  const fields = (more: string): string[] => {
    writeFileSync(join(p.dir, 'tsconfig.json'), `{ ${options.replace('{', `{ ${more}, `)}, "include": ["test"] }`)
    return lines()
      .slice(1)
      .map(line => line.slice(0, 60))
  }
  assert.deepEqual(fields('"target": "ES2020"'), ['note tsconfig.json has "target": "ES2020". Code that tsc mak'])
  assert.deepEqual(fields('"target": "esnext", "useDefineForClassFields": false'), [
    'note tsconfig.json has "useDefineForClassFields": false. Cod',
  ])
  assert.deepEqual(fields('"target": "es2022"'), [])
  assert.deepEqual(fields('"target": "es5", "useDefineForClassFields": true'), [])
  assert.deepEqual(fields('"noEmit": true'), [])
  // A project with no import of a .ts path needs no option for it:
  // an import with no extension finds its file.
  for (const file of [
    'fail.ts',
    'fix.ts',
    'flip.ts',
    'leak.ts',
    'load-error.ts',
    'mock.ts',
    'pass.ts',
    'snap.ts',
    'sometimes.ts',
    'empty.ts',
  ])
    rmSync(join(p.dir, file), { force: true })
  rmSync(join(p.dir, 'src'), { recursive: true })
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    '{ "compilerOptions": { "erasableSyntaxOnly": true }, "include": ["test"] }',
  )
  assert.deepEqual(lines(), ['ok   tsconfig.json'])
  writeFileSync(join(p.dir, 'test/a.test.ts'), "import './deep/b.test.ts'\n" + source)
  assert.deepEqual(lines(), [
    'FIX  tsconfig.json: set "rewriteRelativeImportExtensions": true in compilerOptions. test/a.test.ts imports a file with the .ts extension. This tsconfig makes JavaScript files: tsc then changes the .ts extension of an import to .js. It needs TypeScript 5.7 or later. If this tsconfig makes no files, set "noEmit": true and "allowImportingTsExtensions": true, and not this option.',
  ])
  writeFileSync(join(p.dir, 'test/a.test.ts'), source)
  // The compiler of the transform key has the options of the tsconfig.
  p.configure({ include: ['test/c.test.js'], transform: 'typescript' })
  assert.deepEqual(fields('"target": "ES2020"'), [])
})

test('doctor on Node: a project with code for Bun must run on Bun', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const lines = (): string[] =>
    p
      .ubq('doctor')
      .out.split('\n')
      .filter(line => /Bun/.test(line))
  // A parameter property, which Bun runs.
  writeFileSync(join(p.dir, 'src/serve.ts'), 'export class A {\n  constructor(public n: number) {}\n}\nBun.serve({})\n')
  writeFileSync(join(p.dir, 'src/sql.ts'), "import { Database } from 'bun:sqlite'\nexport const db = Database\n")
  // Code for each runtime tests for the global.
  writeFileSync(join(p.dir, 'src/any.ts'), "export const bun = typeof Bun !== 'undefined' && Bun.version\n")
  // The name only in a comment or a string is not code for Bun.
  writeFileSync(
    join(p.dir, 'src/comment.ts'),
    "// Node cannot read Bun.version.\n/* import 'bun:sqlite' */\nexport const a = 'Bun.serve'\nexport const fs = require('node:fs')\n",
  )
  // No test imports the files: a note, and the question about the
  // syntax.
  assert.deepEqual(
    lines().map(line => line.split('Do not choose')[0]),
    [
      'note 2 files use the Bun global or a bun: module: src/serve.ts, src/sql.ts. No test imports them now. This code runs only on Bun: a test that imports it must run on Bun (bun node_modules/ubqtest/cli.js).',
      'FIX  1 file has syntax that Node cannot run (enum, namespace, a parameter property, a decorator, or the JSX of a .tsx or .jsx file): src/serve.ts. Node runs only TypeScript syntax that it can erase. ',
    ],
  )
  // A test imports one of them.
  writeFileSync(join(p.dir, 'src/serve.test.ts'), "import './serve.ts'\n")
  assert.deepEqual(lines().slice(0, 1), [
    'FIX  2 files use the Bun global or a bun: module: src/serve.ts, src/sql.ts. The tests import 1 of them: src/serve.ts. This code runs only on Bun, so run ubq on Bun too: bun node_modules/ubqtest/cli.js doctor, and "test": "bun node_modules/ubqtest/cli.js" in the scripts of package.json. ubq needs Bun 1.4 or later.',
  ])
  assert.match(lines()[1]!, /^FIX  1 file has syntax that Node cannot run .*: src\/serve\.ts\./)
  // The tests import each of them.
  writeFileSync(join(p.dir, 'src/serve.test.ts'), "import './serve.ts'\nimport './sql.ts'\n")
  assert.match(
    lines()[0]!,
    /^FIX  2 files use the Bun global or a bun: module: src\/serve\.ts, src\/sql\.ts\. This code/,
  )
  rmSync(join(p.dir, 'src/serve.test.ts'))
  // A file that does not parse: the text is all there is.
  writeFileSync(join(p.dir, 'src/sql.ts'), "import { Database } from 'bun:sqlite'\nexport const db = (\n")
  assert.match(lines()[0]!, /^note 2 files use the Bun global or a bun: module: src\/serve\.ts, src\/sql\.ts\. /)
  // With no such code, only the question about the syntax.
  rmSync(join(p.dir, 'src/sql.ts'))
  writeFileSync(join(p.dir, 'src/serve.ts'), 'export class A {\n  constructor(public n: number) {}\n}\n')
  assert.match(lines()[0]!, /^FIX  1 file has syntax that Node cannot run .*: src\/serve\.ts\./)
  // Not a file of types, and not a file that git ignores.
  writeFileSync(join(p.dir, 'src/bun.d.ts'), 'export declare const version: typeof Bun.version\n')
  mkdirSync(join(p.dir, 'build'))
  writeFileSync(join(p.dir, 'build/serve.js'), 'Bun.serve({})\n')
  assert.match(lines()[0]!, /^note 1 file uses the Bun global .*: build\/serve\.js\. No test imports it now\./)
  spawnSync('git', ['init', '-q'], { cwd: p.dir })
  writeFileSync(join(p.dir, '.gitignore'), 'build\n')
  assert.match(lines()[0]!, /^FIX  1 file has syntax that Node cannot run .*: src\/serve\.ts\./)
})

test('doctor names the test files that set process.env above an import', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const pass = "import { assert, test } from 'ubqtest'\ntest('t', () => assert(true))\n"
  writeFileSync(join(p.dir, 'level.test.ts'), "process.env.LEVEL = '0'\nimport './base.ts'\n")
  writeFileSync(join(p.dir, 'base.ts'), pass)
  writeFileSync(join(p.dir, 'after.test.ts'), `${pass}process.env.LEVEL = '1'\n`)
  writeFileSync(join(p.dir, 'old.test.cts'), "process.env.LEVEL = '2'\nrequire('./base.ts')\n")
  assert.deepEqual(
    p
      .ubq('doctor')
      .out.split('\n')
      .filter(line => line.includes('process.env')),
    [
      'note 1 test file sets a value of process.env above an import: level.test.ts. The imports of an ES module run before the first line of the file. If a module reads this value while it loads, load that module after the line: await import(path).',
    ],
  )
})

test('doctor names each call of passes() with no use of the result', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    `import { assert, test } from 'ubqtest'
import { check } from './check.ts'
test('t', async () => {
  check(1)
  assert(true)
})
`,
  )
  writeFileSync(
    join(p.dir, 'check.ts'),
    `import { assert, passes } from 'ubqtest'
// passes(() => assert(x)) in a comment is no call
export const check = async (n: number): Promise<boolean> => {
  passes(() => assert.equal(n, 1))
  await passes(async () => assert.equal(n, 2))
  if (passes(() => assert.equal(n, 3))) return true
  return [n].some(v => passes(() => assert.equal(v, 4)))
}
`,
  )
  // A file that does not parse has no list of calls.
  writeFileSync(join(p.dir, 'bad.test.ts'), "import { passes } from 'ubqtest'\npasses(() => {\n")
  assert.deepEqual(
    p
      .ubq('doctor')
      .out.split('\n')
      .filter(line => line.includes('passes()')),
    [
      'FIX  2 calls of passes() have no use of the result: check.ts:4, check.ts:5. passes(fn) gives true or false, and does not fail the test, so such a call checks nothing. Use the result, as in items.find(item => passes(() => check(item))), or assert in the test with no passes.',
    ],
  )
})

test('doctor names the test files of a different tool that ubq does not run', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  mkdirSync(join(p.dir, 'test/deep'), { recursive: true })
  const tap = "import t from 'tap'\nt.test('a', async t => t.pass())\n"
  for (const file of ['test/a.ts', 'test/deep/b.ts', 'c.spec.ts']) writeFileSync(join(p.dir, file), tap)
  // Text in a string that looks like an import is not an import.
  writeFileSync(join(p.dir, 'text.ts'), 'export const sample = "import { test } from \'vitest\'"\n')
  // The config of a tool is not a test file.
  writeFileSync(
    join(p.dir, 'vitest.config.ts'),
    "import { defineConfig } from 'vitest/config'\nexport default defineConfig({})\n",
  )
  const lines = spawnSync('node', [fileURLToPath(new URL('../src/cli.ts', import.meta.url)), 'doctor'], {
    cwd: p.dir,
    encoding: 'utf8',
  }).stdout.split('\n')
  assert.equal(
    lines.find(line => line.includes('a different test tool')),
    'FIX  3 files import a different test tool, and "ubq" does not run them: c.spec.ts, test/a.ts, test/deep/b.ts. Read "ubq guide convert", then: ubq convert c.spec.ts test',
  )
  rmSync(join(p.dir, 'test'), { recursive: true })
  assert.equal(
    p
      .ubq('doctor')
      .out.split('\n')
      .find(line => line.includes('a different test tool')),
    'FIX  1 file imports a different test tool, and "ubq" does not run it: c.spec.ts. Read "ubq guide convert", then: ubq convert c.spec.ts',
  )
  // More than 5 files: the line names 5.
  for (const n of [1, 2, 3, 4, 5]) writeFileSync(join(p.dir, `d${n}.spec.ts`), tap)
  assert.match(
    p.ubq('doctor').out,
    /^FIX  6 files import .*: c\.spec\.ts, d1\.spec\.ts, d2\.spec\.ts, d3\.spec\.ts, d4\.spec\.ts, and 1 more\. /m,
  )
})

test('doctor: an import in a string or of only types is not an import of code', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const file of globSync('*.ts', { cwd: p.dir })) rmSync(join(p.dir, file))
  rmSync(join(p.dir, 'src'), { recursive: true })
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "compilerOptions": { "erasableSyntaxOnly": true } }')
  const text = `import { assert, test } from 'ubqtest'
import type { DurableObject } from 'cloudflare:workers'
const code = \`
import { env } from 'cloudflare:workers'
import { x } from './x.ts'
\`
test('a', () => assert(code as unknown as DurableObject))
`
  writeFileSync(join(p.dir, 'a.test.ts'), text)
  // A file that does not parse has no list of imports.
  writeFileSync(join(p.dir, 'bad.test.ts'), "import { env } from 'cloudflare:workers'\nimport { x } from './x.ts'\n{")
  const doctor = () => p.ubq('doctor').out.trimEnd().split('\n').slice(2)
  assert.deepEqual(doctor(), [
    "ok   import from 'ubqtest' works in this project",
    'ok   2 test files',
    'ok   tsconfig.json',
    'doctor: 0 problems',
  ])
  // An import of code: the FIX names the file.
  writeFileSync(join(p.dir, 'b.test.ts'), "import { env } from 'cloudflare:workers'\nconst x = require('./x.ts')\n")
  writeFileSync(join(p.dir, 'c.test.ts'), "import { migrate } from 'ubqtest/workers'\n")
  const lines = doctor()
  assert.match(
    lines[2]!,
    /^FIX  this project has tests of a Cloudflare Worker \(b\.test\.ts, c\.test\.ts import from 'cloudflare:' or 'ubqtest\/workers'\)\. They must run/,
  )
  assert.match(
    lines.at(-2)!,
    /^FIX  tsconfig\.json: set "rewriteRelativeImportExtensions": true in compilerOptions\. b\.test\.ts imports a file with the \.ts extension\./,
  )
  rmSync(join(p.dir, 'c.test.ts'))
  assert.match(doctor()[2]!, /^FIX  this project has tests of a Cloudflare Worker \(b\.test\.ts imports from /)
  // With no such import, package.json is the reason.
  rmSync(join(p.dir, 'b.test.ts'))
  writeFileSync(
    join(p.dir, 'package.json'),
    JSON.stringify({ type: 'module', devDependencies: { '@cloudflare/vitest-pool-workers': '1' } }),
  )
  assert.match(
    doctor()[2]!,
    /^FIX  this project has tests of a Cloudflare Worker \(package\.json has the vitest plugin for Workers\)\. They must run/,
  )
})

test('doctor: a file of type tests with no assertion is for the type check', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const file of globSync('*.ts', { cwd: p.dir })) rmSync(join(p.dir, file))
  rmSync(join(p.dir, 'src'), { recursive: true })
  writeFileSync(join(p.dir, 'tsconfig.json'), '{ "compilerOptions": { "erasableSyntaxOnly": true } }')
  writeFileSync(join(p.dir, 'a.test.ts'), "import { assert, test } from 'ubqtest'\ntest('a', () => assert(1))\n")
  writeFileSync(
    join(p.dir, 'types.test-d.ts'),
    "import { test } from 'ubqtest'\ntest('a', () => {\n  const n: number = 1\n  void n\n})\n",
  )
  writeFileSync(
    join(p.dir, 'with.test-d.ts'),
    "import { assert, test } from 'ubqtest'\ntest('a', () => assert.type<number, number>())\n",
  )
  const doctor = () => p.ubq('doctor').out.trimEnd().split('\n').slice(3)
  assert.deepEqual(doctor(), [
    'ok   1 test file',
    'note 1 file of type tests has no call of assert: types.test-d.ts. "ubq" does not run it, and must not: a test with no assertion fails. The type check of each run reads a file that the tsconfig.json of its folder has. Do not add it to "include" of the ubq configuration.',
    'FIX  1 file has tests, and "ubq" with no arguments does not run them: with.test-d.ts. Give each one a name that ends in .test.ts, or add them to "ubq": { "include": [...] } in package.json.',
    'ok   tsconfig.json',
    'doctor: 1 problem',
  ])
  // The type check does not read a file that the tsconfig.json does not have.
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    '{ "compilerOptions": { "erasableSyntaxOnly": true }, "include": ["a.test.ts"] }',
  )
  assert.match(doctor()[3]!, /^FIX  1 test file is in no tsconfig\.json: types\.test-d\.ts\. /)
})

test('doctor offers the typescript compiler only for a version that can compile one file', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const file of globSync('*.ts', { cwd: p.dir })) rmSync(join(p.dir, file))
  rmSync(join(p.dir, 'src'), { recursive: true })
  writeFileSync(join(p.dir, 'kind.ts'), 'export enum Kind {\n  A,\n}\n')
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    "import { assert, test } from 'ubqtest'\nimport { Kind } from './kind.ts'\ntest('a', () => assert.equal(Kind.A, 0))\n",
  )
  writeFileSync(
    join(p.dir, 'tsconfig.json'),
    '{ "compilerOptions": { "noEmit": true, "allowImportingTsExtensions": true, "target": "es2020" } }',
  )
  mkdirSync(join(p.dir, 'node_modules/typescript'))
  const choice = (version: string) => {
    writeFileSync(join(p.dir, 'node_modules/typescript/package.json'), JSON.stringify({ version }))
    return p
      .ubq('doctor')
      .out.split('\n')
      .find(line => line.startsWith('FIX  1 file has syntax'))!
  }
  assert.match(
    choice('6.0.2'),
    /one of three\. \(1\) .* ubq convert --transform=typescript\. .* \(2\) .*--transform=swc/,
  )
  for (const version of ['7.0.1', '4.9.5']) {
    const line = choice(version)
    assert.match(
      line,
      new RegExp(
        `one of two\\. \\(1\\) Compile with swc: ubq convert --transform=swc, .* \\(2\\) Run the tests on Bun .* The typescript package of the project \\(version ${version.replaceAll('.', '\\.')}\\) cannot compile for the tests: that needs version 5 or 6\\.$`,
      ),
    )
    assert.notContains(line, '--transform=typescript')
  }
  // The note on class fields names a compiler that the project can use.
  writeFileSync(join(p.dir, 'kind.ts'), 'export const Kind = { A: 0 }\n')
  const note = () =>
    p
      .ubq('doctor')
      .out.split('\n')
      .find(line => line.startsWith('note tsconfig.json has "target"'))!
  assert.match(note(), /\(ubq convert --transform=swc\)\.$/)
  // The note names each file with a subclass that declares a field
  // with no value.
  assert.contains(
    note(),
    ' Few tests see this. No file of the project has a class that extends a class and declares a field with no value. If a test sees this: ',
  )
  writeFileSync(
    join(p.dir, 'sub.ts'),
    'class Base {\n  a = 1\n}\nexport class Sub extends Base {\n  declare c: number\n  b = 2\n  a!: number\n}\n',
  )
  writeFileSync(join(p.dir, 'expr.ts'), 'export const E = class extends Object {\n  x?: string\n}\n')
  // No base class, a file of types, and a file that does not parse.
  writeFileSync(join(p.dir, 'plain.ts'), '// extends\nexport class P {\n  a!: number\n}\n')
  writeFileSync(join(p.dir, 'types.d.ts'), 'export class D extends Object {\n  a: number\n}\n')
  writeFileSync(join(p.dir, 'bad.ts'), 'class B extends Object {\n')
  assert.contains(
    note(),
    ' Few tests see this. 2 files have a class that extends a class and declares a field with no value: expr.ts:2, sub.ts:7. With "declare" before the field, Node does not keep the declaration. If a test sees this: ',
  )
  rmSync(join(p.dir, 'node_modules/typescript'), { recursive: true })
  assert.match(note(), /\(ubq convert --transform=typescript\)\.$/)
})

test('doctor names the test files that import ubqtest and a different tool', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  const pass = "import { assert, test } from 'ubqtest'\ntest('t', () => assert(true))\n"
  writeFileSync(join(p.dir, 'left.test.ts'), `import { vi } from 'vitest'\n${pass}vi.resetAllMocks()\n`)
  // An import of only types, and the text of an import, make no call.
  writeFileSync(join(p.dir, 'types.test.ts'), `import type { Mock } from 'vitest'\n${pass}export type M = Mock\n`)
  writeFileSync(join(p.dir, 'text.test.ts'), `${pass}export const code = "import { vi } from 'vitest'"\n`)
  const line = () =>
    p
      .ubq('doctor')
      .out.split('\n')
      .find(line => line.includes('and a different test tool'))
  assert.equal(
    line(),
    'FIX  1 test file imports ubqtest and a different test tool: left.test.ts (vitest). A call of the old tool in a test of ubq, such as vi.resetAllMocks() or expect(x).toBe(y), has no effect, or fails with a message of that tool. Do each TODO(ubq) of the file, change each call that remains, and remove the import.',
  )
  for (const n of [1, 2, 3, 4, 5])
    writeFileSync(join(p.dir, `m${n}.test.ts`), `import { jest } from '@jest/globals'\n${pass}`)
  assert.match(
    line()!,
    /^FIX  6 test files import ubqtest and a different test tool: left\.test\.ts \(vitest\), m1\.test\.ts \(@jest\/globals\), .*, m4\.test\.ts \(@jest\/globals\), and 1 more\. /,
  )
})

test('doctor names each import of a module that is not there, in the files that the tests load', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const file of globSync('*.ts', { cwd: p.dir })) rmSync(join(p.dir, file))
  writeFileSync(join(p.dir, 'package.json'), JSON.stringify({ name: 'own', type: 'module' }))
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    `import { assert, mockImport, test } from 'ubqtest'
const { a } = await mockImport(() => import('./src/a.ts'), [[() => import('virtual-module'), {}]])
test('a', () => assert(a))
`,
  )
  writeFileSync(
    join(p.dir, 'src/a.ts'),
    `import './gone.ts'
import { x } from 'no-such-package'
import { y } from '~/alias'
import { z } from '@/alias'
import { s } from '@scope/none/sub'
export * from './gone-too'
// These are there, or are not names of files or packages.
import type { T } from 'only-types'
import { U } from 'used-as-a-type'
import fs from 'node:fs'
import path from 'path'
import '#internal'
import '/full/path.js'
import { o } from 'own'
import { b } from 'bun'
import { t } from './types'
import { j } from './b.js'
import { d } from './dir'
import { u } from 'ubqtest'
import { v } from 'virtual-module'
const late = () => import('./late.ts')
const text = "import { n } from 'in-a-string'"
export const a = [x, y, z, s, fs, path, o, b, t, j, d, u, v, late, text] as unknown as T & U
`,
  )
  writeFileSync(join(p.dir, 'src/types.d.ts'), 'export declare const t: number\n')
  writeFileSync(join(p.dir, 'src/b.ts'), "import 'also-gone'\nexport const j = 1\n")
  mkdirSync(join(p.dir, 'src/dir'))
  writeFileSync(join(p.dir, 'src/dir/index.ts'), 'export const d = 1\n')
  // A file that no test loads.
  writeFileSync(join(p.dir, 'src/unused.ts'), "import 'not-loaded'\n")
  const line = () =>
    p
      .ubq('doctor')
      .out.split('\n')
      .find(line => line.includes('is not there'))
  // Bun has more names for a package than Node has: the check
  // there is of relative paths only.
  const relative =
    "FIX  2 imports in the files that the tests load name a module that is not there: src/a.ts imports './gone.ts', src/a.ts imports './gone-too'. The file does not load."
  const first =
    "src/a.ts imports './gone.ts', src/a.ts imports 'no-such-package', src/a.ts imports '~/alias', src/a.ts imports '@/alias', src/a.ts imports '@scope/none/sub'"
  const end =
    'The file does not load. Node finds a relative path, a package in node_modules, and a name of the "imports" key of package.json. For a name of the "paths" of a tsconfig, or of an alias of the old test tool, add the "alias" key: see "Aliases and export conditions" in: ubq guide config'
  // Node keeps an import with names that the code uses only as types.
  assert.equal(
    line(),
    `FIX  8 imports in the files that the tests load name a module that is not there: ${first}, and 3 more. ${end}`,
  )
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  if (spawnSync('bun', ['--version']).status === 0)
    assert.equal(
      spawnSync('bun', [cli, 'doctor'], { cwd: p.dir, encoding: 'utf8' })
        .stdout.split('\n')
        .find(line => line.includes('is not there')),
      relative,
    )
  // A compiler removes it.
  writeFileSync(join(p.dir, 'package.json'), JSON.stringify({ name: 'own', type: 'module', ubq: { transform: 'swc' } }))
  assert.equal(
    line(),
    `FIX  7 imports in the files that the tests load name a module that is not there: ${first}, and 2 more. ${end}`,
  )
  // A package.json that is not JSON has no name.
  writeFileSync(join(p.dir, 'package.json'), '{')
  writeFileSync(join(p.dir, 'src/a.ts'), "import 'one-gone'\nimport './one-gone.ts'\nexport const a = 1\n")
  assert.match(
    line()!,
    /^FIX  2 imports in the files that the tests load name a module that is not there: src\/a\.ts imports 'one-gone', /,
  )
})

test('doctor names the imports that Node refuses, and the calls of Deno.test', () => {
  const p = project()
  cleanup(() => rmSync(p.dir, { recursive: true }))
  for (const file of globSync('*.ts', { cwd: p.dir })) rmSync(join(p.dir, file))
  writeFileSync(
    join(p.dir, 'a.test.ts'),
    `import { assert, mockImport, test } from 'ubqtest'
import { a } from './src/a.ts'
import './src/made.cjs'
import './src/own.ts'
const mocked = await mockImport(() => import('./src/b.ts'), [[() => import('./src/mocked.svelte'), {}]])
test('a', () => assert(a && mocked))
`,
  )
  writeFileSync(
    join(p.dir, 'src/a.ts'),
    `import page from './page.svelte'
import style from './style.css?inline'
import data from './data.json'
import more from './data.json' with { type: 'json' }
import type { T } from './data.json'
export const a = [page, style, data, more, () => require('node:fs'), () => import('./page.svelte')] as T[]
`,
  )
  writeFileSync(join(p.dir, 'src/b.ts'), "import mocked from './mocked.svelte'\nexport default mocked\n")
  // A CommonJS file has require, and so has a module that makes it.
  writeFileSync(join(p.dir, 'src/made.cjs'), "require('node:fs')\n")
  writeFileSync(
    join(p.dir, 'src/own.ts'),
    "import { createRequire } from 'node:module'\nconst require = createRequire(import.meta.url)\nrequire('node:fs')\n",
  )
  for (const file of ['page.svelte', 'style.css', 'mocked.svelte']) writeFileSync(join(p.dir, 'src', file), '')
  writeFileSync(join(p.dir, 'src/data.json'), '{}')
  writeFileSync(join(p.dir, 'deno.test.ts'), "Deno.test('a', () => {})\n")
  const fixes = (out: string) => out.split('\n').filter(line => line.startsWith('FIX'))
  assert.deepEqual(fixes(p.ubq('doctor').out), [
    'FIX  1 test file calls Deno.test: deno.test.ts. ubq does not run a test of Deno.test, and "ubq convert" does not change it. Change each one by hand: test(name, fn) and assert from \'ubqtest\'. To keep these tests in "deno test", add the files to "ubq": { "exclude": [...] } in package.json.',
    "FIX  1 import of a JSON file has no attribute: src/a.ts imports './data.json'. Node loads a JSON file only with the attribute: import data from './data.json' with { type: 'json' }",
    "FIX  2 imports in the files that the tests load name a file that Node cannot load: src/a.ts imports './page.svelte', src/a.ts imports './style.css?inline'. Node loads JavaScript, TypeScript, JSON, and WebAssembly files. ubq has no plugins that make code from a file of a different type. Import a file that a build made, or give the test a mock of the module with mockImport.",
    "FIX  1 call of require() is in an ES module that the tests load: src/a.ts requires 'node:fs'. An ES module has no require: the call throws when it runs. Use import, or make the function: const require = createRequire(import.meta.url), with createRequire from 'node:module'.",
  ])
  // Bun loads each of them.
  if (spawnSync('bun', ['--version']).status === 0)
    assert.deepEqual(
      fixes(
        spawnSync('bun', [fileURLToPath(new URL('../src/cli.ts', import.meta.url)), 'doctor'], {
          cwd: p.dir,
          encoding: 'utf8',
        }).stdout,
      ).map(line => line.slice(0, 35)),
      ['FIX  1 test file calls Deno.test: d'],
    )
})
