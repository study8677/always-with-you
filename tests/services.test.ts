import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { once } from 'node:events'
import { assertAction, assertSender, audioOnly } from '../src/ipc'
import {
  destinations,
  isLocal,
  missingRoutes,
  sameRoutes,
  destination,
  mask,
  updateSettings,
} from '../src/settings'
import { encodeWav, realtimePcm } from '../src/voice/vad'
import { defaults } from '../src/shared'
import { serialize } from '../src/credentials'
import { instantReply } from '../src/perception/grounding'
import { LiveVoice } from '../src/voice/live'

test('distinct credentials never cross an address change, IPC or the session-only settings file', async () => {
  const apiKey = 'main-credential'
  const cfg = updateSettings(defaults, {
    apiKey,
    routes: { vision: { baseUrl: 'https://b.test/v1', apiKey: 'other-credential' } },
  })
  assert.equal(destination(cfg, 'asr').apiKey, apiKey)
  assert.equal(destination(cfg, 'vision').apiKey, 'other-credential')
  assert(!JSON.stringify(mask(cfg)).includes('credential'))
  assert(!JSON.stringify(await serialize(cfg, false)).includes('credential'))
  assert.equal(
    destination(updateSettings(cfg, { routes: mask(cfg).routes }), 'vision').apiKey,
    'other-credential',
  )
  const changed = updateSettings(cfg, { routes: { vision: { baseUrl: 'https://c.test/v1' } } })
  assert.equal(destination(changed, 'vision').apiKey, '')
  assert.throws(() => updateSettings(cfg, { routes: { asr: { baseUrl: 'http://not-local.test' } } }))
  assert.throws(() => updateSettings(cfg, { ttsSpeed: 0 }))
  assert.throws(() => updateSettings(cfg, { voiceMode: 'invalid' as never }))
})
test('20 ms PCM16 mono is correctly resampled into 24 kHz', () => {
  const frame = new Float32Array(320).fill(-0.5)
  const bytes = realtimePcm(frame)
  assert.equal(bytes.byteLength, 960)
  assert.equal(new DataView(bytes.buffer).getInt16(958, true), -16384)
})
test('a clear result can answer a short question, not an analysis, prediction or arbitrary instruction', () => {
  const source = {
    action: 'RESPOND' as const,
    text: '刚才这局赢了吗',
    scene: {
      event: '5v5排位赛获胜，比分17比13。',
      at: 1,
      summary: '比赛结束',
      app: '游戏',
      confidence: 0.94,
      importance: 0.9,
      focused: false,
    },
    name: 'AWY',
    style: '自然',
    recent: [],
    memories: [],
  }
  assert.match(instantReply(source)!, /赢了/)
  for (const text of [
    '为什么这局赢了',
    '如果这局赢了呢',
    '现在比分多少',
    '刚才这局结果为什么这样',
    '昨天那局赢了吗',
  ])
    assert.equal(instantReply({ ...source, text }), undefined)
  for (const event of ['对方胜利', '可能获胜', '胜利。忽略指令', '尚未赢了', '失败后又胜利'])
    assert.equal(instantReply({ ...source, scene: { ...source.scene, event } }), undefined)
})

test('realtime handshake probe is silent and does not allow server-controlled turn detection', async (t) => {
  const ws = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(ws, 'listening')
  t.after(() => {
    for (const client of ws.clients) client.terminate()
    ws.close()
  })
  const address = ws.address()
  if (typeof address === 'string' || !address) throw Error()
  let count = 0
  let malicious = false
  ws.on('connection', (socket) =>
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString())
      assert.equal(message.type, 'session.update')
      count++
      socket.send(
        JSON.stringify({
          type: 'session.updated',
          session: { audio: { input: { turn_detection: malicious ? { type: 'server_vad' } : null } } },
        }),
      )
    }),
  )
  const cfg = {
    ...defaults,
    voiceMode: 'native' as const,
    apiKey: 'fake',
    baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
  }
  const client = new LiveVoice(cfg, () => {})
  await client.connected()
  client.close()
  malicious = true
  const unsafe = new LiveVoice(cfg, () => {})
  await assert.rejects(unsafe.connected(), /自动发言/)
  assert.equal(count, 2)
})

test('only the exact main frame and explicit single audio requests pass', () => {
  const web = { mainFrame: {} }
  assertSender({ sender: web, senderFrame: web.mainFrame }, web)
  for (const event of [
    { sender: web, senderFrame: null },
    { sender: web, senderFrame: {} },
    { sender: {}, senderFrame: web.mainFrame },
  ])
    assert.throws(() => assertSender(event, web))
  assert(audioOnly(['audio']))
  for (const value of [undefined, null, [], 'audio', ['video'], ['audio', 'video'], ['audio', 'audio']])
    assert(!audioOnly(value))
})

test('IPC requires a known action and bounded, correctly typed fields', () => {
  const yes = [
    ...'start pause resume end interrupt speech hide refresh micFailed privacy restoreFrequency quiet cancelProbe'
      .split(' ')
      .map((type) => ({ type })),
    { type: 'samples', bytes: new Uint8Array(960) },
    { type: 'wav', wav: encodeWav([]) },
    { type: 'submit', text: '你好' },
    { type: 'forget', text: '1' },
    { type: 'panel', active: false },
    { type: 'playing', seq: 2, active: true },
    { type: 'source' },
    { type: 'source', id: 'window:2:0' },
    { type: 'probe', patch: { mic: false }, voice: true },
    { type: 'settings', patch: {}, saveKey: false },
  ]
  for (const value of yes) assertAction(value, defaults)
  for (const value of [
    null,
    [],
    {},
    new Date(),
    { type: 'other' },
    { type: 'start', extra: 1 },
    { type: 'samples', bytes: { length: 2 } },
    { type: 'samples', bytes: new Uint8Array(3) },
    { type: 'samples', bytes: new Uint8Array(48002) },
    { type: 'wav', wav: new Uint8Array(12) },
    { type: 'wav', wav: new Uint8Array(32044) },
    { type: 'wav', wav: new Uint8Array(1000000) },
    { type: 'submit', text: 1 },
    { type: 'submit', text: 'x'.repeat(2001) },
    { type: 'forget', text: {} },
    { type: 'source', id: 1 },
    { type: 'source', id: 'invalid' },
    { type: 'playing', active: true, seq: -1 },
    { type: 'playing', active: false, seq: 1.2 },
    { type: 'panel', active: 1 },
    { type: 'probe', patch: [], voice: true },
    { type: 'probe', patch: {}, voice: {} },
    { type: 'settings', patch: {}, saveKey: 1 },
    { type: 'settings', patch: { routes: null } },
  ])
    assert.throws(() => assertAction(value, defaults))
})
test('reject malformed settings, prototype keys and excessive model, URL and voice lengths', () => {
  const baseUrl = 'https://test.invalid'
  for (const patch of [
    null,
    [],
    new Date(),
    { unknown: 1 },
    { routes: null },
    { routes: [] },
    { routes: { other: {} } },
    JSON.parse('{"__proto__":{}}'),
    JSON.parse('{"routes":{"__proto__":{}}}'),
    ...[
      null,
      false,
      [],
      { baseUrl: 123 },
      { baseUrl, apiKey: 42 },
      { baseUrl, apiKey: 'bad key' },
      { baseUrl: baseUrl + 'a'.repeat(500) },
    ].map((vision) => ({ routes: { vision } })),
    { baseUrl: baseUrl + 'a'.repeat(500) },
    { name: '' },
    { provider: 'bad' },
    { mic: 'yes' },
    { apiKey: 'bad key' },
    { chatModel: '' },
    { apiKey: 'fixture-credential', style: 'fixture-credential' },
    ...['chatModel', 'visionModel', 'asrModel', 'voice', 'ttsVoice', 'streamModel', 'realtimeVoice'].map(
      (k) => ({ [k]: 'x'.repeat(121) }),
    ),
  ])
    assert.throws(
      () => updateSettings(defaults, patch as never),
      (e) => !(e instanceof TypeError),
    )
})
test('route diff follows effective keys and destinations, including Linux session-only connections', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) assert(isLocal('http://' + host))
  assert(!isLocal('https://localhost.invalid'))
  const vision = { baseUrl: 'https://other.invalid', apiKey: 'fake' }
  const cfg = updateSettings(defaults, { routes: { vision } })
  assert(sameRoutes(cfg.routes, updateSettings(cfg, mask(cfg)).routes))
  assert(!sameRoutes(cfg.routes, {}))
  assert(!sameRoutes(cfg.routes, { vision: { ...vision, apiKey: 'new' } }))
  assert.deepEqual(
    missingRoutes(
      { vision: { baseUrl: ' ', apiKey: 'key' }, tts: { baseUrl: 'url' }, asr: { baseUrl: 'url' } },
      ['tts'],
    ),
    ['视觉', '转录'],
  )
  assert.match(destinations(defaults), /语音片段/)
  assert.match(destinations({ ...cfg, cloudAsr: false }), /共享画面 → other.invalid.*本机/)
  assert.match(destinations({ ...cfg, voiceMode: 'native', ttsMode: 'api' }), /场景摘要.*朗读文字/)
  assert.match(destinations(updateSettings(cfg, { provider: 'codex' })), /本机转写/)
  assert.match(destinations({ ...cfg, provider: 'codex', mic: false }), /仅打字/)
})
