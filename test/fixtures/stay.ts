// A timer that the file cannot stop, and a server that it can.
import { createServer } from 'node:net'
import { assert, test, timersMayStay } from 'ubqtest'

timersMayStay('a package starts this interval when it loads')
setInterval(() => {}, 300_000)

test('a test with a timer of its own', () => {
  setTimeout(() => {}, 300_000)
  if (process.env.STAY_SERVER) createServer().listen(0)
  assert.throws(() => timersMayStay(''), /timersMayStay\(\) needs the reason, as text/)
})
