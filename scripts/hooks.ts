// Makes git use the hooks of `.githooks/`. Only in a clone of the
// repository: a copy with no `.git` folder has no commits.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const root = new URL('..', import.meta.url)
if (existsSync(new URL('.git', root))) spawnSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root })
