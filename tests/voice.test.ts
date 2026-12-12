import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { transcribe } from '../src/voice/main'
import { Microphone, Speaker } from '../src/voice/renderer'
import { encodeWav, samplesPerFrame, SpeechGate } from '../src/voice/vad'

const frame = (level: number) => new Float32Array(samplesPerFrame).fill(level)
const recording = encodeWav([frame(0.05)])

test('WAV is mono 16 kHz PCM with clipping and minimum duration', () => {
  const bytes = encodeWav([Float32Array.from([2, -2, 0.5])])
  const data = new DataView(bytes.buffer)
  assert.equal(data.getUint16(22, true), 1)
  assert.equal(data.getUint32(24, true), 16000)
  assert.equal(data.getUint16(34, true), 16)
  assert.equal(data.getUint32(40, true), 32000)
  assert.deepEqual(
    [44, 46, 48, 50].map((i) => data.getInt16(i, true)),
    [32767, -32768, 16384, 0],
  )
})

test('noise and a single click stay silent, speech interrupts within 60 ms, one pause ends the turn', () => {
  const events: string[] = []
  const gate = new SpeechGate({
    onStart: () => {
      events.push('start')
    },
    onEnd: () => {
      events.push('end')
    },
  })
  const feed = (n: number, level: number) => {
    for (let i = 0; i < n; i++) gate.accept(frame(level))
  }
  feed(3000, 0.002)
  feed(1, 0.9)
  feed(5, 0)
  assert.deepEqual(events, [])
  feed(3, 0.08)
  assert.deepEqual(events, ['start'])
  feed(18, 0)
  feed(4, 0.03)
  feed(22, 0)
  feed(24, 0)
  assert.deepEqual(events, ['start', 'end'])
  feed(3, 0.02)
  assert.deepEqual(events, ['start', 'end', 'start'])
})

test('continuous speech keeps the first 30 seconds and cannot cancel itself before a full pause', () => {
  const clips: Uint8Array[] = []
  let starts = 0
  const gate = new SpeechGate({
    onStart: () => {
      starts++
    },
    onEnd: (clip) => {
      clips.push(clip)
    },
  })
  const feed = (n: number, level: number) => {
    for (let i = 0; i < n; i++) gate.accept(frame(level))
  }
  feed(1050, 0.25)
  assert.equal(clips.length, 0)
  feed(450, 0.25)
  assert.equal(clips[0]?.length, 44 + 32000 * 30)
  assert.equal(new DataView(clips[0]!.buffer).getInt16(44, true), 8192)
  feed(1600, 0.25)
  feed(21, 0)
  feed(5, 0.2)
  assert.equal(starts, 1)
  assert.equal(clips.length, 1)
  feed(22, 0)
  feed(3, 0.25)
  assert.equal(starts, 2)
  feed(22, 0)
  assert.equal(clips.length, 2)
})

test('a pause that crosses the clip limit still counts and the transport enforces the same limit', async () => {
  let starts = 0
  const gate = new SpeechGate({
    onStart: () => {
      starts++
    },
    onEnd: () => {},
  })
  for (let i = 0; i < 1490; i++) gate.accept(frame(0.15))
  for (let i = 0; i < 22; i++) gate.accept(frame(0))
  for (let i = 0; i < 3; i++) gate.accept(frame(0.15))
  assert.equal(starts, 2)
  const opts = { mode: 'cloud' as const, baseUrl: 'http://example.org' }
  await assert.rejects(transcribe(encodeWav([new Float32Array(30 * 16000)]), opts), /HTTPS/)
  await assert.rejects(transcribe(encodeWav([new Float32Array(30 * 16000 + 1)]), opts), /时长无效/)
})

test('a late device permission grant after pause immediately releases the microphone', async (t) => {
  const prior = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
  let grant!: (stream: unknown) => void
  const permission = new Promise((resolve) => {
    grant = resolve
  })
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: () => permission },
  })
  t.after(() => {
    if (prior) Object.defineProperty(navigator, 'mediaDevices', prior)
    else Reflect.deleteProperty(navigator, 'mediaDevices')
  })
  const mic = new Microphone({
    onStart: () => assert.fail('no speech allowed after pause'),
    onEnd: () => assert.fail('no WAV allowed after pause'),
    onError: (message) => assert.fail(message),
  })
  const pending = mic.start()
  mic.stop()
  let stops = 0
  grant({
    getTracks: () => [
      {
        stop: () => {
          stops++
        },
      },
    ],
  })
  await pending
  assert.equal(stops, 1)
})

test('cancelling the current utterance also invalidates the queued line and stale completion events', (t) => {
  class Utterance {
    text: string
    onstart?: () => void
    onend?: () => void
    onerror?: () => void
    constructor(text: string) {
      this.text = text
    }
  }
  const spoken: Utterance[] = []
  const events: string[] = []
  const synth = {
    getVoices: () => [{ lang: 'zh-CN', localService: true, name: 'Tingting' }],
    speak: (u: Utterance) => {
      spoken.push(u)
      u.onstart?.()
    },
    cancel: () => {
      events.push('cancel')
      spoken.at(-1)?.onerror?.()
    },
  }
  const env = { speechSynthesis: synth, SpeechSynthesisUtterance: Utterance }
  for (const [key, value] of Object.entries(env)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (before) Object.defineProperty(globalThis, key, before)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const speaker = new Speaker({
    onStart: () => {
      events.push('start')
    },
    onEnd: () => {
      events.push('end')
    },
    onError: () => {
      events.push('error')
    },
  })
  speaker.push('第一句')
  speaker.push('旧轮次第二句')
  assert.equal(speaker.speaking, true)
  speaker.stop()
  speaker.push('新轮次')
  spoken[0]!.onend?.()
  assert.equal(speaker.speaking, true)
  spoken[1]!.onend?.()
  assert.equal(speaker.speaking, false)
  assert.deepEqual(
    spoken.map((u) => u.text),
    ['第一句', '新轮次'],
  )
  assert.deepEqual(events, ['start', 'cancel', 'start', 'end'])
})

test('ASR abort, invalid audio and cleartext external URLs fail before the request', async () => {
  await assert.rejects(transcribe(recording, {}, AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(transcribe(new Uint8Array(42)), /格式/)
  await assert.rejects(transcribe(recording, { mode: 'cloud', baseUrl: 'http://example.org' }), /HTTPS/)
})

test('ASR adapter posts bounded WAV to the configured endpoint and handles an in-flight abort', async (t) => {
  const server = createServer(async (req, res) => {
    if (req.url?.startsWith('/slow')) return
    const chunks: Uint8Array[] = []
    for await (const data of req) chunks.push(data)
    const body = Buffer.concat(chunks)
    const ok =
      req.url === '/v1/audio/transcriptions' &&
      req.method === 'POST' &&
      req.headers.authorization === 'Bearer test-only' &&
      body.includes(Buffer.from(recording)) &&
      body.includes('asr-test')
    res.end(JSON.stringify({ text: ok ? ' 好险！ ' : 'error' }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert(address && typeof address === 'object')
  const endpoint = 'http://127.0.0.1:' + address.port
  const text = await transcribe(recording, {
    mode: 'cloud',
    baseUrl: endpoint + '/v1/',
    apiKey: 'test-only',
    model: 'asr-test',
  })
  assert.equal(text, '好险！')
  const controller = new AbortController()
  const pending = transcribe(recording, { mode: 'cloud', baseUrl: endpoint + '/slow' }, controller.signal)
  await once(server, 'request')
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})
