// The slots that the runs of the workspaces share (D140).
import { connect } from 'node:net'
import { assert, cleanup, test } from 'ubqtest'
import { serveSlots } from '../src/slots.ts'

/** A run of a workspace: the count of slots that it got. */
const client = async (port: number) => {
  const socket = connect(port, '127.0.0.1')
  await new Promise(resolve => socket.on('connect', resolve))
  let got = 0
  let wake = (): void => {}
  socket.on('data', (data: Buffer) => {
    got += data.length
    wake()
  })
  /** Waits until the run has `count` slots. */
  const until = async (count: number): Promise<void> => {
    while (got < count) await new Promise<void>(resolve => (wake = resolve))
  }
  return { socket, got: () => got, until }
}

test('a run that ends gives back its slots, and its waits go away', async () => {
  const slots = await serveSlots(1)
  cleanup(() => slots.close())
  const a = await client(slots.port)
  const b = await client(slots.port)
  cleanup(() => void b.socket.destroy())
  // a takes the one slot, and waits for two more.
  a.socket.write('ttt')
  await a.until(1)
  // b gets no slot while a has it. No message says so, thus this
  // waits for a time. A slow machine cannot make this check fail.
  b.socket.write('t')
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(b.got(), 0)
  // a ends: its slot goes to b, and its waits do not get one. If
  // they did, b would get no slot, and the test would not end.
  a.socket.destroy()
  await b.until(1)
  b.socket.write('gt')
  await b.until(2)
  assert.deepEqual([a.got(), b.got()], [1, 2])
})
