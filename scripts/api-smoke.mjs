// Run after npm run build. Loopback only. No provider keys, recording equipment,
// screen permission, local model installation, or live services are needed.
import { _electron as electron } from 'playwright'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'awy-api-')))
const token = 'fixture-' + randomUUID()
const typed = '今晚的风挺舒服。'
const spoken = '一起看会儿云吧。'
const scene = { app: '窗边', summary: '云朵飘过', event: '', focused: false, importance: 0, confidence: 1 }
const calls = []
let app, failure

async function respond(req, res) {
  assert(req.headers.authorization === 'Bearer ' + token, 'Every request must authenticate')
  const buffers = []
  for await (const chunk of req) buffers.push(chunk)
  const bytes = Buffer.concat(buffers)
  assert(!bytes.includes(token) && !req.url.includes(token), 'Credential outside the authorization header')
  const json = (value) =>
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
  if (req.url === '/v1/models') {
    calls.push('models')
    return json({ data: ['fixture-chat', 'fixture-vision', 'gpt-transcribe'].map((id) => ({ id })) })
  }
  assert.equal(req.method, 'POST')
  if (req.url === '/v1/audio/transcriptions') {
    const form = await new Response(bytes, {
      headers: { 'Content-Type': req.headers['content-type'] },
    }).formData()
    assert.equal(form.get('model'), 'gpt-transcribe')
    assert.equal(form.get('languages[]'), 'zh')
    const file = form.get('file')
    assert.equal(file.type, 'audio/wav')
    const wav = Buffer.from(await file.arrayBuffer())
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
    assert.equal(wav.readUInt32LE(24), 16000)
    assert(wav.length >= 32044 && wav.subarray(44).some((v) => v !== 0))
    calls.push('asr')
    return json({ text: '  ' + spoken + '  ' })
  }
  assert.equal(req.url, '/v1/chat/completions')
  const body = JSON.parse(bytes.toString())
  if (body.model === 'fixture-vision') {
    assert(!body.stream)
    const image = body.messages.flatMap((m) => m.content).find((part) => part.type === 'image_url')
    assert(image?.image_url?.url.startsWith('data:image/jpeg;base64,/9j/'), 'Expected JPEG fixture')
    calls.push('vision')
    return json({ choices: [{ message: { content: JSON.stringify(scene) } }] })
  }
  assert.equal(body.model, 'fixture-chat')
  const prompt = JSON.stringify(body.messages.at(-1))
  if (!body.stream) {
    calls.push('probe')
    return json({ choices: [{ message: { content: 'OK' } }] })
  }
  const kind = prompt.includes(spoken) ? 'voice' : prompt.includes(typed) ? 'text' : 'probe'
  if (kind !== 'probe') assert(prompt.includes(scene.summary), 'Chat must receive the shared context')
  calls.push(kind)
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const parts = kind === 'voice' ? ['好，', '一起看。'] : ['风吹过来，', '确实舒服。']
  for (const content of parts)
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n')
  res.end('data: [DONE]\n\n')
}

const server = createServer((req, res) => {
  respond(req, res).catch((error) => {
    failure ??= error
    res.writeHead(400).end()
  })
})

async function exercise() {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  app = await electron.launch({
    args: [
      '--user-data-dir=' + dir,
      '--use-fake-device-for-media-stream',
      '--disable-background-networking',
      '--autoplay-policy=no-user-gesture-required',
      '.',
    ],
    env: {
      DISPLAY: process.env.DISPLAY,
      XAUTHORITY: process.env.XAUTHORITY,
      HOME: dir,
      USERPROFILE: dir,
      TMPDIR: dir,
      PATH: process.env.PATH,
      LANG: 'en_US.UTF-8',
    },
  })
  assert.equal(realpathSync(await app.evaluate(({ app }) => app.getPath('userData'))), dir)
  const page = await app.firstWindow()
  page.setDefaultTimeout(7000)
  await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences, session }, origin) => {
    const fetch0 = globalThis.fetch
    globalThis.outside = false
    globalThis.fetch = (url, opts) => {
      if (new URL(url).origin !== origin) {
        globalThis.outside = true
        throw new Error('External requests forbidden')
      }
      return fetch0(url, opts)
    }
    session.defaultSession.setPermissionRequestHandler((_, __, reply) => reply(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    const thumbnail = nativeImage.createFromBitmap(Buffer.alloc(64 * 64 * 4, 255), { width: 64, height: 64 })
    globalThis.grabs = 0
    desktopCapturer.getSources = async () => {
      globalThis.grabs++
      return [{ id: 'window:996622:0', name: 'Synthetic window', thumbnail }]
    }
    const status = systemPreferences.getMediaAccessStatus?.bind(systemPreferences)
    systemPreferences.getMediaAccessStatus = (type) => (type === 'screen' ? 'granted' : status?.(type))
  }, origin)
  await page.waitForFunction(() => !!window.awy)
  const action = (command) => page.evaluate((a) => window.awy.action(a), command)
  await page.evaluate((token) => {
    const context = new AudioContext()
    const output = context.createMediaStreamDestination()
    const test = (window.fixture = { context, output, leaked: false, errors: [] })
    navigator.mediaDevices.getUserMedia = async () => {
      test.mic = true
      return output.stream
    }
    window.awy.listen((msg) => {
      if (JSON.stringify(msg).includes(token)) test.leaked = true
      if (msg.kind === 'view') test.view = msg.data
      if (msg.kind === 'error') test.errors.push(msg.text)
    })
  }, token)
  await action({ type: 'refresh' })
  await page.waitForFunction(() => !!window.fixture.view)
  const patch = {
    provider: 'api',
    baseUrl: origin + '/v1',
    chatModel: 'fixture-chat',
    visionModel: 'fixture-vision',
    cloudAsr: true,
    asrModel: 'gpt-transcribe',
    mic: true,
    sound: false,
    frequency: 'quiet',
  }
  const blocked = await action({ type: 'start' }).then(
    () => '',
    (e) => e.message,
  )
  await action({ type: 'refresh' })
  const initial = await page.evaluate(() => {
    const { view, mic, errors } = window.fixture
    return {
      status: view.session.status,
      hasKey: view.hasKey,
      mic: !!mic,
      feedback: errors.join(' ') + ' ' + (view.modelIssue || ''),
    }
  })
  assert.equal(initial.status, 'idle')
  assert(!initial.hasKey && !initial.mic && calls.length === 0)
  assert.match(blocked + initial.feedback, /密钥|key/i)
  await assert.rejects(
    page.evaluate(() => window.awy.sources()),
    /密钥|key/i,
  )
  assert.equal(await app.evaluate(() => globalThis.grabs), 0, 'No picker access without a connection')
  const configured = { ...patch, apiKey: token }
  const probe = await action({ type: 'probe', patch: configured })
  assert(!JSON.stringify(probe ?? null).includes(token), 'Credential in probe result')
  assert(calls.includes('probe'), 'Expected a test request before saving settings')
  assert(!(await page.evaluate(() => window.fixture.view.hasKey)), 'Probe should not save credentials')
  await action({ type: 'settings', patch: configured, saveKey: false })
  await page.waitForFunction(
    () => window.fixture.view.hasKey && window.fixture.view.settings.provider === 'api',
  )
  const persisted = readFileSync(join(dir, 'settings.json'), 'utf8')
  assert(!persisted.includes(token), 'Credential written when saveKey=false')
  assert(!JSON.parse(persisted).encryptedKey, 'Session-only credential persisted')
  await page.evaluate(async () => {
    window.fixture.errors = []
    const items = await window.awy.sources()
    if (items.length !== 1 || items[0].id !== 'window:996622:0') throw new Error('Unexpected source')
    await window.awy.action({ type: 'source', id: items[0].id })
    await window.awy.action({ type: 'start' })
  })
  await page.waitForFunction(
    (summary) => window.fixture.mic && window.fixture.view.session.scene?.summary === summary,
    scene.summary,
  )
  await action({ type: 'submit', text: typed })
  await page.waitForFunction(() => window.fixture.view.session.lines.at(-1)?.text === '风吹过来，确实舒服。')
  // Synthetic harmonic, sent through real AudioWorklet, VAD, IPC and ASR adapter.
  await page.evaluate(async () => {
    const { context, output } = window.fixture
    await context.resume()
    const clip = context.createBufferSource()
    clip.buffer = context.createBuffer(1, 6400, 16000)
    const channel = clip.buffer.getChannelData(0)
    for (let i = 0; i < channel.length; i++)
      channel[i] = 0.18 * Math.sin((i * Math.PI) / 40) + 0.08 * Math.sin((i * Math.PI) / 20)
    clip.connect(output)
    clip.start()
  })
  await page.waitForFunction(() => window.fixture.view.session.lines.at(-1)?.text === '好，一起看。')
  const ok = await page.evaluate(
    ({ typed, spoken }) => {
      const { view, leaked, errors } = window.fixture
      const turns = view.session.lines.map((line) => line.text)
      return (
        !leaked &&
        !errors.length &&
        !view.settings.apiKey &&
        turns[0] === typed &&
        turns[2] === spoken &&
        ['chat', 'vision', 'asr'].every((kind) => view.metrics.some((m) => m.kind === kind && m.ok))
      )
    },
    { typed, spoken },
  )
  assert(ok, 'Check the transcript, model metrics and masked API key')
  await action({ type: 'end' })
  await page.waitForFunction(() => window.fixture.view.session.status === 'idle')
  await action({ type: 'settings', patch: { baseUrl: origin + '/v2' } })
  await page.waitForFunction(() => !window.fixture.view.hasKey)
  await assert.rejects(action({ type: 'start' }), /密钥|key/i)
  assert(!(await app.evaluate(() => globalThis.outside)))
  assert(!(await page.evaluate(() => window.fixture.leaked)))
  await app.close()
  app = undefined
  for (const file of ['settings.json', 'events.log']) {
    const data = readFileSync(join(dir, file), 'utf8')
    assert(
      !data.includes(token) && !data.includes(typed) && !data.includes(spoken),
      'Sensitive content in ' + file,
    )
    if (file === 'settings.json') assert(!JSON.parse(data).apiKey)
    else assert(data.includes('SESSION_STARTED') && data.includes('MODEL'))
  }
  for (const name of ['vision', 'text', 'asr', 'voice']) assert(calls.includes(name), name)
  console.log(
    'Loopback API fixture OK: blocked missing key, authorized requests, redacted IPC/settings/logs',
    calls,
  )
}

try {
  await exercise()
  if (failure) throw failure
} catch (error) {
  throw failure ?? error
} finally {
  server.close()
  server.closeAllConnections()
  try {
    await app?.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
