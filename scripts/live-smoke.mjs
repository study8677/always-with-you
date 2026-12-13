// Real Electron audio/IPC, synthetic mic and local authenticated WebSocket / HTTP servers.
import { _electron } from 'playwright'
import { WebSocketServer } from 'ws'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'awy-live-ui-')))
const total = Number(process.argv.slice(2).find((arg) => /^\d+$/.test(arg)) ?? 2)
assert(total >= 1 && total <= 100)
const packaged = process.argv.includes('--packaged')
const executablePath =
  process.platform === 'darwin'
    ? join(
        process.cwd(),
        'release',
        process.arch === 'arm64' ? 'mac-arm64' : 'mac',
        'AWY.app/Contents/MacOS/AWY',
      )
    : join(process.cwd(), 'release/win-unpacked/AWY.exe')
const stat = { chat: 0, tts: 0, audio: 0, replies: 0, stream: 0, native: 0 }
let failure, app
const verify = (value, msg) => {
  if (!value) failure ??= new Error(msg)
}
const server = createServer(async (req, res) => {
  const data = []
  for await (const chunk of req) data.push(chunk)
  const body = JSON.parse(Buffer.concat(data).toString())
  if (req.url === '/synthesis/audio/speech') {
    verify(
      req.headers.authorization === 'Bearer synth-key' && body.response_format === 'pcm',
      'TTS credentials/format',
    )
    stat.tts++
    res.writeHead(200, { 'Content-Type': 'audio/pcm' })
    res.write(Buffer.alloc(121))
    return res.end(Buffer.alloc(4679))
  }
  verify(
    req.url === '/v1/chat/completions' && req.headers.authorization === 'Bearer chat-key',
    'chat service mismatch',
  )
  stat.chat++
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  res.end('data: {"choices":[{"delta":{"content":"听到了。"}}]}\n\ndata: [DONE]\n\n')
})
const wss = new WebSocketServer({ server })
wss.on('connection', (socket, req) => {
  const native = req.url.startsWith('/speech/realtime?model=')
  verify(native || req.url === '/listen/realtime?intent=transcription', 'WS URL')
  verify(
    req.headers.authorization === 'Bearer ' + (native ? 'speech-key' : 'listen-key'),
    'wrong WebSocket credential',
  )
  const send = (obj) => socket.send(JSON.stringify(obj))
  let audio = 0,
    committed = false,
    context = false
  const n = ++stat[native ? 'native' : 'stream']
  socket.on('message', (data) => {
    const e = JSON.parse(data.toString())
    switch (e.type) {
      case 'session.update':
        verify(
          e.session.type === (native ? 'realtime' : 'transcription') &&
            e.session.audio.input.format.rate === 24000 &&
            e.session.audio.input.turn_detection === null,
          'session config',
        )
        send({ type: 'session.updated', session: e.session })
        break
      case 'input_audio_buffer.append': {
        const b = Buffer.from(e.audio, 'base64')
        verify(!committed && b.length === 960, 'PCM24 framing')
        if (b.some((x) => x !== 0)) audio++
        stat.audio++
        if (audio === 2) send({ type: 'conversation.item.input_audio_transcription.delta', delta: '你好' })
        break
      }
      case 'input_audio_buffer.commit':
        verify(!committed && audio > 6, 'commit order')
        committed = true
        send({
          type: 'conversation.item.input_audio_transcription.completed',
          transcript: native && n === total + 1 ? '安静一会儿' : '听得到我吗？',
        })
        break
      case 'conversation.item.create':
        context = JSON.stringify(e).includes('听得到我吗')
        break
      case 'response.create':
        verify(native && committed && context, 'unexpected or ungrounded native response')
        stat.replies++
        send({ type: 'response.output_audio.delta', delta: Buffer.alloc(9600).toString('base64') })
        if (n === total + 2) break // intentionally stalled, the next onset must stop playback
        send({ type: 'response.output_audio_transcript.done', transcript: '我在呢。' })
        send({ type: 'response.done', response: { status: 'completed' } })
    }
  })
})
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  app = await _electron.launch({
    ...(packaged ? { executablePath } : {}),
    args: [
      '--user-data-dir=' + dir,
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      ...(packaged ? [] : ['.']),
    ],
  })
  assert.equal(realpathSync(await app.evaluate(({ app }) => app.getPath('userData'))), dir)
  const page = await app.firstWindow()
  page.setDefaultTimeout(6000)
  await page.getByText('配置 API Key').waitFor()
  await page.evaluate(async () => {
    window.trace = { starts: 0, stops: 0, partial: 0, errors: [], secret: false }
    const context = new AudioContext()
    await context.resume()
    navigator.mediaDevices.getUserMedia = async () => {
      const out = context.createMediaStreamDestination()
      window.feed = () => {
        const src = context.createBufferSource()
        src.buffer = context.createBuffer(1, 4800, 16000)
        const data = src.buffer.getChannelData(0)
        for (let i = 0; i < data.length; i++) data[i] = 0.14 * Math.sin(i * 0.08) + 0.07 * Math.sin(i * 0.16)
        src.connect(out)
        src.start()
      }
      return out.stream
    }
    window.awy.listen((e) => {
      if (JSON.stringify(e).includes('-key')) window.trace.secret = true
      if (e.kind === 'error') window.trace.errors.push(e.text)
      if (e.kind !== 'view') return
      const prior = window.v?.session.speaking
      if (e.data.session.speaking && !prior) window.trace.starts++
      if (!e.data.session.speaking && prior) window.trace.stops++
      if (e.data.partial) window.trace.partial++
      window.v = e.data
    })
  })
  const action = (a) => page.evaluate((a) => window.awy.action(a), a)
  const routes = {
    realtime: { baseUrl: origin + '/speech', apiKey: 'speech-key' },
    tts: { baseUrl: origin + '/synthesis', apiKey: 'synth-key' },
    asr: { baseUrl: origin + '/listen', apiKey: 'listen-key' },
  }
  const start = async (mode) => {
    await action({
      type: 'settings',
      patch: { baseUrl: origin + '/v1', apiKey: 'chat-key', voiceMode: mode, ttsMode: 'api', routes },
    })
    await action({ type: 'start' })
    await page.getByText('正在聆听').waitFor()
  }
  await start('stream')
  await page.evaluate(() => window.feed())
  await page.waitForFunction(() => window.trace.stops === 1)
  assert.equal(stat.tts, 1)
  assert.equal(stat.chat, 1)
  await action({ type: 'end' })
  await start('native')
  for (let i = 0; i < total; i++) {
    await page.evaluate(() => window.feed())
    await page.waitForFunction((n) => window.trace.stops === n, i + 2)
    assert.equal(await page.evaluate(() => window.v.session.lines.at(-1)?.text), '我在呢。')
  }
  await page.evaluate(() => window.feed())
  await page.waitForFunction(() => window.v.session.quietUntil)
  assert.equal(stat.replies, total)
  await page.evaluate(() => window.feed())
  await page.waitForFunction(() => window.v.session.speaking)
  await page.evaluate(() => window.feed())
  await page.waitForFunction((n) => window.trace.stops >= n, total + 3)
  const trace = await page.evaluate(() => window.trace)
  assert.deepEqual(trace.errors, [])
  assert(!trace.secret && trace.partial > 0)
  assert.equal(stat.chat, 1)
  assert.equal(stat.tts, 1)
  assert.equal(stat.replies, total + 2)
  await action({ type: 'end' })
  for (const f of ['settings.json', 'events.log'])
    assert(!readFileSync(join(dir, f), 'utf8').includes('-key'))
  if (failure) throw failure
  console.log({ stat, trace })
} catch (error) {
  console.log(
    await app
      ?.firstWindow()
      .then((w) => w.evaluate(() => window.trace))
      .catch(() => null),
    stat,
  )
  throw failure ?? error
} finally {
  await app?.close()
  for (const ws of wss.clients) ws.terminate()
  wss.close()
  server.closeAllConnections()
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
