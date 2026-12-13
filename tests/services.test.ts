import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaults } from '../src/shared'
import { destination, mask, updateSettings } from '../src/settings'
import { serialize } from '../src/credentials'
import { realtimePcm } from '../src/voice/vad'
import { instantReply } from '../src/perception/grounding'
import { LiveVoice } from '../src/voice/live'
import { WebSocketServer } from 'ws'
import { once } from 'node:events'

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
