// Node loads this file from `--require` in `NODE_OPTIONS`. Deno
// reads that option too, but cannot require the preload module. A
// Deno child gets the module from an argument (`forDeno` in
// `child-coverage.ts`).
//
// Node 22 ends the process with a fatal error if a thread stops
// while `require` loads an ES module. The main thread stops each
// worker thread when the process ends. So a worker thread on Node
// 22 loads the module with `import`, which has no such fault. The
// counters there start a moment after the code of the thread.
// ubq: not measured: this file loads before the counters start
if (!process.versions.deno) {
  if (require('node:worker_threads').isMainThread || !process.version.startsWith('v22.')) require('./child-preload.ts')
  else import('./child-preload.ts')
}
