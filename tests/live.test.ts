import assert from 'node:assert/strict'
import { once, getEventListeners } from 'node:events'
import test, { type TestContext } from 'node:test'
import { WebSocketServer } from 'ws'
import { LiveVoice, probeVoice, synthesize } from '../src/voice/live'
import { defaults, type ChatInput } from '../src/shared'

const key = 'sk-proj-' + 'x'.repeat(156)
const input: ChatInput = {
  action: 'RESPOND',
  text: '你好',
  name: '雾',
  style: '轻松',
  memories: [],
  recent: [],
}
const signal = new AbortController().signal
const asr = 'conversation.item.input_audio_transcription.'
const pcm = { type: 'response.output_audio.delta', delta: 'AAA=' }
const done = { type: 'response.done', response: { status: 'completed' } }
const text = 'response.output_audio_transcript.'
const completed = { type: asr + 'completed', transcript: '你好' }
async function loopback(t: TestContext, apiKey = key) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  const partials: string[] = []
  const failures: string[] = []
  let failed!: (reason: string) => void
  const failure = new Promise<string>((resolve) => (failed = resolve))
  const frames: Uint8Array[] = []
  const play = (chunk: Uint8Array) => frames.push(chunk)
  const connected = once(server, 'connection')
  const client = new LiveVoice(
    { ...defaults, apiKey, baseUrl: 'http://127.0.0.1:' + address.port, voiceMode: 'native' },
    (delta) => partials.push(delta),
    (error) => {
      failures.push(error)
      failed(error)
    },
  )
  t.after(async () => {
    client.close()
    for (const connection of server.clients) connection.terminate()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const [socket] = await connected
  const send = (data: unknown) => socket.send(JSON.stringify(data))
  const request = async () => JSON.parse((await once(socket, 'message'))[0].toString())
  const update = await request()
  assert.equal(update.type, 'session.update')
  const ready = async () => {
    send({ type: 'session.updated', session: update.session })
    await client.connected()
  }
  const transcribe = async () => {
    await ready()
    const commit = request()
    const result = client.finish()
    assert.equal((await commit).type, 'input_audio_buffer.commit')
    send(completed)
    assert.equal(await result, '你好')
  }
  return { failure, client, socket, send, request, ready, transcribe, partials, failures, frames, play }
}

test('live session requires explicit manual turn detection before any audio is sent', async (t) => {
  const { client, send, failures } = await loopback(t)
  client.append(Uint8Array.of(1, 2))
  send({ type: 'session.updated', session: { audio: { input: {} } } })
  await assert.rejects(client.connected(), /自动发言/)
  assert.equal(failures.length, 1)
})
test('queued PCM and commit retain ordering, partials are safe and final output is bounded', async (t) => {
  const { client, socket, send, ready, partials, frames, play } = await loopback(t)
  const seen: string[] = []
  socket.on('message', (data: Buffer) => {
    const e = JSON.parse(data.toString())
    seen.push(e.type)
    if (e.type === 'input_audio_buffer.commit') {
      send({ type: asr + 'delta', delta: '你' })
      send(completed)
    }
  })
  client.append(Uint8Array.of(1, 2))
  const result = client.finish()
  client.append(Uint8Array.of(3, 4))
  await ready()
  assert.equal(await result, '你好')
  assert.deepEqual(seen, ['input_audio_buffer.append', 'input_audio_buffer.commit'])
  assert.deepEqual(partials, ['你'])
  const reply = client.respond(input, signal, play)
  send(pcm)
  send({ type: text + 'delta', delta: '好' })
  send({ type: text + 'done', transcript: '好'.repeat(2300) })
  send(done)
  assert.equal((await reply).length, 2000)
  assert.deepEqual(frames, [Buffer.alloc(2)])
  await assert.rejects(client.respond(input, signal, play), /无法继续/)
})
for (const apiKey of [key, 'test#*key,12!345'])
  test('partial credential reflection is withheld across deltas of length ' + apiKey.length, async (t) => {
    const { client, ready, partials, send } = await loopback(t, apiKey)
    await ready()
    const result = client.finish()
    for (const delta of apiKey.match(/.{1,4}/g)!) send({ type: asr + 'delta', delta })
    send(completed)
    await assert.rejects(result, (e: Error) => !e.message.includes(apiKey))
    assert.deepEqual(partials, [])
  })
test('disconnect while speaking is reported immediately and only once', async (t) => {
  const { client, socket, ready, failures, failure } = await loopback(t)
  await ready()
  socket.terminate()
  assert.match(await failure, /断开/)
  await assert.rejects(client.finish(), /断开/)
  assert.equal(failures.length, 1)
})
test('duplicate ASR completion cannot cancel an active response deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { client, send, transcribe } = await loopback(t)
  await transcribe()
  let received!: () => void
  const played = new Promise<void>((resolve) => (received = resolve))
  const reply = client.respond(input, signal, received)
  send(completed)
  send(pcm)
  await played
  t.mock.timers.tick(30000)
  await assert.rejects(reply, /回复超时/)
})
test('idle after transcript has a deadline and abort cancels a live response', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { client, transcribe, play } = await loopback(t)
  await transcribe()
  t.mock.timers.tick(35000)
  await assert.rejects(client.respond(input, signal, play), /等待超时/)
})
test('live cancellation suppresses subsequent audio', async (t) => {
  const { client, transcribe, play, frames } = await loopback(t)
  await transcribe()
  const ctl = new AbortController()
  const reply = client.respond(input, ctl.signal, play)
  ctl.abort()
  await assert.rejects(reply, /取消/)
  assert.equal(frames.length, 0)
})
for (const [name, events] of Object.entries({
  empty: [{ ...pcm, delta: '' }],
  odd: [{ ...pcm, delta: 'AA==' }],
  invalid: [{ ...pcm, delta: 'AAA=!*' }],
  nonstring: [{ type: text + 'delta', delta: 42 }],
  badFinal: [{ type: text + 'done', transcript: {} }],
  tailKey: [{ type: text + 'done', transcript: '好'.repeat(2001) + key }],
  splitKey: [
    { type: text + 'delta', delta: '好'.repeat(2000) + key.slice(0, 10) },
    { type: text + 'delta', delta: key.slice(10) },
  ],
  incomplete: [done],
}))
  test('invalid voice output fails closed and stays silent for ' + name, async (t) => {
    const { client, send, transcribe, play, frames } = await loopback(t)
    await transcribe()
    const reply = client.respond(input, signal, play)
    for (const event of events) send(event)
    await assert.rejects(reply, (e: Error) => !e.message.includes(key))
    assert.deepEqual(frames, [])
  })
test('voice probe timeout differs from cancellation and removes its listener', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const timeout of [true, false]) {
    const ctl = new AbortController()
    let reject!: (e: Error) => void
    const probe = probeVoice(
      {
        connected: () => new Promise<void>((_, no) => (reject = no)),
        close: (reason = '取消') => reject(Error(reason)),
      },
      ctl.signal,
    )
    if (timeout) t.mock.timers.tick(12000)
    else ctl.abort()
    await assert.rejects(probe, timeout ? /测试超时/ : /取消/)
    assert.equal(getEventListeners(ctl.signal, 'abort').length, 0)
  }
})
test('PCM transport rejects arbitrary types, size overflow, trailing bytes and empty payloads', async (t) => {
  const cfg = { ...defaults, apiKey: key }
  let response: Response
  t.mock.method(globalThis, 'fetch', async () => response)
  const chunks: Uint8Array[] = []
  const run = () => synthesize(cfg, '你好', signal, (chunk) => chunks.push(chunk))
  for (const type of ['text/html', 'audio/mpeg', 'text/plain', 'application/json', 'audio/pcmx', '']) {
    response = new Response(new Uint8Array(2), { headers: { 'content-type': type } })
    await assert.rejects(run(), /音频/)
  }
  for (const size of [0, 1, 48000 * 60 + 2]) {
    response = new Response(new Uint8Array(size), { headers: { 'content-type': 'audio/pcm' } })
    await assert.rejects(run())
  }
  assert.deepEqual(chunks, [])
  for (const type of ['audio/pcm; rate=24000', 'audio/L16', 'application/octet-stream']) {
    response = new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(Uint8Array.of(1))
          c.enqueue(Uint8Array.of(2, 3, 4))
          c.close()
        },
      }),
      { headers: { 'content-type': type } },
    )
    await run()
    assert.deepEqual(chunks.pop(), Buffer.from([1, 2, 3, 4]))
  }
})

test('pre-cancelled voice probes release the channel without starting a handshake', async () => {
  let closed = 0
  const channel = {
    connected: async () => assert.fail('unexpected handshake'),
    close: () => {
      closed++
    },
  }
  await assert.rejects(probeVoice(channel, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(closed, 1)
})
test('audio input overflow stops the live turn before a commit', async (t) => {
  const { client, ready, failures } = await loopback(t)
  await ready()
  client.append(new Uint8Array(48000 * 31 + 2))
  await assert.rejects(client.finish(), /输入超出/)
  assert.equal(failures.length, 1)
})
