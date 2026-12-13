// Node loads this file from `--require` in `NODE_OPTIONS`. Deno
// reads that option too, but cannot require the preload module. A
// Deno child gets the module from an argument (`forDeno` in
// `child-coverage.ts`).
// ubq: not measured: this file loads before the counters start
if (!process.versions.deno) require('./child-preload.ts')
