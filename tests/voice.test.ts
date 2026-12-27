import { writeFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import childProcess, { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { createServer, type RequestListener } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { encodeWav, rate, samplesPerFrame, SpeechGate, realtimePcm } from '../src/voice/vad'
import { localVoiceReady, validWav, transcribe } from '../src/voice/main'
import { Microphone, Speaker } from '../src/voice/renderer'

// The synthetic voiced frames contain a fundamental and a harmonic. Flat
// nonzero buffers represent DC offset, not someone talking.
const frame = (level: number) =>
  Float32Array.from(
    { length: samplesPerFrame },
    (_, i) => level * (Math.cos((i * Math.PI) / 40) + 0.4 * Math.sin((i * Math.PI) / 20)),
  )
const recording = encodeWav([frame(0.05)])

function replay(signal: (t: number, noise: number) => number, offset = 0) {
  let seed = 82,
    starts = 0,
    ends = 0,
    now = 0,
    first = 0
  const gate = new SpeechGate({
    onStart: () => {
      starts++
      first ||= now
    },
    onEnd: () => {
      ends++
    },
  })
  for (let n = 0; n < 70; n++) {
    now = (n + 1) * 20
    gate.accept(
      Float32Array.from({ length: samplesPerFrame }, (_, i) => {
        const t = (n * samplesPerFrame + i) / rate - offset / 1000
        seed = (Math.imul(1664525, seed) + 1013904223) | 0
        return t >= 0 && t < 0.75 ? signal(t, seed / 2147483648) : 0
      }),
    )
  }
  return { starts, ends, first }
}

test('notification tones, short key taps and impulsive noise do not claim the turn', () => {
  const sine = (hz: number, t: number) => Math.sin(2 * Math.PI * hz * t)
  const count = { tones: 0, taps: 0, bursts: 0 }
  for (const offset of [0, 7, 17]) {
    for (const hz of [147, 317.4, 440, 880, 1372, 2900, 4112]) {
      const hit = replay((t, noise) => 0.1 * sine(hz, t) + 0.002 * noise, offset)
      count.tones += hit.starts
    }
    for (const decay of [0.005, 0.012, 0.018, 0.024]) {
      const tap = (t: number, noise: number) =>
        t < 0 ? 0 : Math.exp(-t / decay) * (0.35 * noise + 0.22 * sine(682, t) + 0.11 * sine(2100, t))
      count.taps += replay((t, noise) => tap(t, noise) + 0.6 * tap(t - 0.11, noise), offset).starts
    }
    for (const ms of [4, 21, 34, 49, 65]) {
      count.bursts += replay((t, noise) => (t < ms / 1000 ? 0.7 * noise : 0), offset).starts
    }
  }
  assert.deepEqual(count, { tones: 0, taps: 0, bursts: 0 })
})

test('a changing harmonic voice over a continuing notification can still interrupt', () => {
  const events = replay((t, noise) => {
    const tone = 0.07 * Math.sin(2 * Math.PI * 733 * t) + 0.001 * noise
    const phase = 2 * Math.PI * (142 * t + 35 * t * t)
    return t < 0.3 ? tone : tone + 0.055 * (Math.sin(phase) + 0.5 * Math.sin(2 * phase))
  })
  assert.equal(events.starts, 1)
  assert.equal(events.ends, 1)
  assert(events.first >= 300 && events.first <= 440, 'Wait through the tone, then yield to speech')
})

// Opt in separately so normal regression runs need no OS voices or hardware.
if (process.platform === 'darwin' && process.env.AWY_VOICE_REPLAY === '1') {
  test('short Mandarin turns at two levels, including a second voice', (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'awy-speech-'))
    t.after(() => rmSync(folder, { recursive: true, force: true }))
    const fixtures = {
      Tingting: [
        '这局打得有点难，你看见刚才的比赛结果了吗？',
        '等一下',
        '别急',
        '停',
        '咱们一起看吧',
        '哎呀',
        '嗯？',
      ],
      Meijia: ['好险啊', '哇', '这什么情况', '看得到吗', '再来一把吧'],
    }
    for (const [voice, phrases] of Object.entries(fixtures)) {
      const starts: number[] = []
      for (const phrase of phrases) {
        const aiff = join(folder, 'fixture.aiff'),
          wav = join(folder, 'fixture.wav')
        execFileSync('say', ['-v', voice, '-o', aiff, phrase])
        execFileSync('afconvert', [aiff, wav, '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1'])
        const bytes = readFileSync(wav)
        const start = bytes.indexOf('data') + 8
        assert(start > 8)
        const count = bytes.readUInt32LE(start - 4) / 2
        for (const gain of [1, 0.4]) {
          let now = 0,
            ends = 0
          const gate = new SpeechGate({
            onStart: () => starts.push(now),
            onEnd: () => {
              ends++
            },
          })
          for (let n = 0; n < count + rate; n += samplesPerFrame) {
            now += 20
            gate.accept(
              Float32Array.from({ length: samplesPerFrame }, (_, i) =>
                n + i < count ? (gain * bytes.readInt16LE(start + 2 * (n + i))) / 32768 : 0,
              ),
            )
          }
          assert.equal(ends, 1, voice + ' ' + phrase)
        }
      }
      t.diagnostic(voice + ' onset ms: ' + starts.join(', '))
      assert.equal(starts.length, phrases.length * 2)
      assert(starts.every((ms) => ms <= 300))
    }
  })
}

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

async function asrService(t: TestContext, handler: RequestListener) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert(address && typeof address === 'object')
  return 'http://127.0.0.1:' + address.port
}

test('API mode without a key or with a credential in the URL cannot upload audio', async (t) => {
  const send = t.mock.method(globalThis, 'fetch', () => assert.fail('No network access allowed'))
  await assert.rejects(transcribe(recording, { mode: 'cloud' }), /密钥/)
  await assert.rejects(
    transcribe(recording, { mode: 'cloud', baseUrl: 'https://example.org/v1?token=dummy' }),
    /HTTPS/,
  )
  assert.equal(send.mock.callCount(), 0)
})

test('API WAV, language hints, authorization and text normalization for OpenAI and compatible services', async (t) => {
  const apiKey = 'synthetic-asr-only'
  const requests: Array<{
    path?: string
    method?: string
    auth?: string
    contentType: string
    body: Buffer
  }> = []
  const endpoint = await asrService(t, async (req, res) => {
    const chunks: Uint8Array[] = []
    for await (const data of req) chunks.push(data)
    requests.push({
      path: req.url,
      method: req.method,
      auth: req.headers.authorization,
      contentType: req.headers['content-type'] || '',
      body: Buffer.concat(chunks),
    })
    res.end(
      JSON.stringify({ text: '  [BLANK_AUDIO] 好险！ \n  刚才差一点。  ', languages: [{ code: 'zh' }] }),
    )
  })
  for (const model of [undefined, 'whisper-1']) {
    const text = await transcribe(recording, {
      mode: 'cloud',
      baseUrl: model ? endpoint + '/proxy/v1/' : endpoint,
      apiKey,
      model,
    })
    assert.equal(text, '好险！ 刚才差一点。')
    const received = requests.at(-1)!
    assert.equal(received.path, model ? '/proxy/v1/audio/transcriptions' : '/v1/audio/transcriptions')
    assert.equal(received.method, 'POST')
    assert.equal(received.auth, 'Bearer ' + apiKey)
    assert(!received.body.includes(apiKey))
    const form = await new Response(new Uint8Array(received.body), {
      headers: { 'Content-Type': received.contentType },
    }).formData()
    assert.equal(form.get('model'), model || 'gpt-transcribe')
    assert.equal(form.get('languages[]'), model ? null : 'zh')
    assert.equal(form.get('language'), model ? 'zh' : null)
    const file = form.get('file')
    assert(file && typeof file !== 'string')
    assert.equal(file.type, 'audio/wav')
    assert.equal(file.name, 'speech.wav')
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), recording)
  }
})

test('API adapter blocks redirects and keeps reflected credentials and malformed replies out of UI errors', async (t) => {
  const apiKey = 'synthetic-asr-only'
  let redirected = false
  const endpoint = await asrService(t, (req, res) => {
    if (req.url?.startsWith('/redirect/')) res.writeHead(307, { Location: '/unexpected' }).end()
    else if (req.url === '/unexpected') {
      redirected = true
      res.end()
    } else if (req.url?.startsWith('/errors/')) res.writeHead(401).end(apiKey)
    else if (req.url?.startsWith('/broken/')) res.end(apiKey)
    else res.end(JSON.stringify({ text: 'Bearer ' + apiKey }))
  })
  for (const path of ['redirect', 'errors', 'broken', 'echo']) {
    await assert.rejects(
      transcribe(recording, { mode: 'cloud', baseUrl: endpoint + '/' + path, apiKey }),
      (error: Error) => {
        assert(!error.message.includes(apiKey))
        assert.match(
          error.message,
          path === 'errors' ? /401/ : path === 'redirect' ? /无法连接/ : /未返回有效文字/,
        )
        return true
      },
    )
  }
  assert.equal(redirected, false)
})

test('ASR rejects stale text even when HTTP response headers have arrived', async (t) => {
  let sent!: () => void
  const started = new Promise<void>((resolve) => {
    sent = resolve
  })
  const endpoint = await asrService(t, (_req, res) => {
    res.write('{"text":"unfinished')
    sent()
  })
  const controller = new AbortController()
  const pending = transcribe(
    recording,
    { mode: 'cloud', baseUrl: endpoint, apiKey: 'synthetic-only' },
    controller.signal,
  )
  await started
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})

test('empty VAD frames are ignored and odd PCM resampling emits only complete samples', () => {
  const levels: number[] = []
  const gate = new SpeechGate({ onStart() {}, onEnd() {}, onLevel: (l) => levels.push(l) })
  for (let i = 0; i < 4; i++) gate.accept(new Float32Array())
  assert.deepEqual(levels, [])
  for (let i = 0; i < 4; i++) gate.accept(frame(0.001))
  assert(Number.isFinite(levels[0]))
  for (const n of [0, 1, 3, 19, 319])
    assert.equal(realtimePcm(new Float32Array(n)).length, 2 * Math.floor(n * 1.5))
})
test('native recognizer only accepts the canonical mono 16k PCM header', async () => {
  assert(validWav(recording))
  for (const offset of [0, 4, 8, 12, 16, 20, 22, 24, 28, 32, 34, 36, 40]) {
    const bad = recording.slice()
    bad[offset] ^= 1
    await assert.rejects(transcribe(bad), /录音格式/)
  }
})
test('ASR rejects oversized JSON even when transcript is valid', async (t) => {
  const baseUrl = await asrService(t, (_req, res) =>
    res.end(JSON.stringify({ text: 'OK', padding: 'x'.repeat(1000000) })),
  )
  await assert.rejects(transcribe(recording, { mode: 'cloud', baseUrl }), /有效文字/)
})
test('local Whisper validates absolute files, strips environment, bounds stdout and kills on abort', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'awy-voice-'))
  const model = join(dir, 'model')
  const cli = join(dir, 'cli.cjs')
  writeFileSync(model, 'synthetic')
  const env = {
    AWY_WHISPER_MODEL: model,
    AWY_WHISPER_VAD: model,
    AWY_WHISPER_CLI: dir,
    AWY_TEST_PRIVATE: 'fixture',
  }
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key]
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
    process.env[key] = value
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert(!localVoiceReady())
  process.env.AWY_WHISPER_CLI = './relative'
  await assert.rejects(transcribe(recording), /未就绪/)
  process.env.AWY_WHISPER_CLI = cli
  const spawn = childProcess.spawn
  let child!: childProcess.ChildProcess
  t.mock.method(childProcess, 'spawn', (bin: string, args: string[], opts: childProcess.SpawnOptions) => {
    assert.equal(bin, cli)
    assert.equal(opts.killSignal, 'SIGKILL')
    assert(!opts.env?.AWY_TEST_PRIVATE)
    return (child =
      process.platform === 'win32' ? spawn(process.execPath, [cli, ...args], opts) : spawn(bin, args, opts))
  })
  const script = (body: string) =>
    writeFileSync(
      cli,
      '#!' + process.execPath + '\nprocess.stdin.resume();process.stdin.on("end",()=>{' + body + '})',
      { mode: 0o700 },
    )
  script('if(process.env.AWY_TEST_PRIVATE)process.exit(2);process.stdout.write("  测试  通过  ")')
  process.env.AWY_WHISPER_MODEL = dir
  assert(!localVoiceReady())
  process.env.AWY_WHISPER_MODEL = model
  assert(localVoiceReady())
  assert.equal(await transcribe(recording), '测试 通过')
  script('process.stdout.write("x".repeat(65537))')
  await assert.rejects(transcribe(recording), /识别失败/)
  if (child.exitCode === null && child.signalCode === null) await once(child, 'close')
  script('process.on("SIGTERM",()=>{});process.stdout.write("ready");setInterval(()=>{},1000)')
  const ctl = new AbortController()
  const pending = transcribe(recording, {}, ctl.signal)
  await once(child.stdout!, 'data')
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  ctl.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await closed
  if (process.platform !== 'win32') assert.equal(child.signalCode, 'SIGKILL')
})
