import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setImmediate as drain } from 'node:timers/promises'
import { defaults, type Bridge, type Push, type View } from '../src/shared'
import { unlock, type SavedKeys } from '../src/credentials'
import { encodeWav } from '../src/voice/vad'

// Exercise the real IPC registrations and preload against a disposable profile.
// No Electron executable, display, model, credential store or devices required.
async function desktop(t: TestContext, saved: SavedKeys = {}) {
  const root = mkdtempSync(join(tmpdir(), 'awy-main-'))
  const settings = join(root, 'settings.json')
  const routes = saved.encryptedRoutes ? { vision: { baseUrl: defaults.baseUrl } } : {}
  writeFileSync(settings, JSON.stringify({ ...defaults, routes, ...saved }))
  const handlers = new Map<string, (event: unknown, data?: unknown) => unknown>()
  const renderer = new EventEmitter()
  let bridge!: Bridge
  let permit!: (
    sender: unknown,
    permission: string,
    callback: (allowed: boolean) => void,
    details: unknown,
  ) => void
  const web = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => false,
    setWindowOpenHandler() {},
    send: (name: string, data: Push) => renderer.emit(name, {}, data),
    session: {
      setPermissionCheckHandler() {},
      setPermissionRequestHandler(fn: typeof permit) {
        permit = fn
      },
    },
  })
  const app = Object.assign(new EventEmitter(), {
    getPath: () => root,
    requestSingleInstanceLock: () => true,
    whenReady: async () => {},
    quit: () => assert.fail('unexpected exit'),
  })
  const powerMonitor = new EventEmitter()
  const electron = {
    app,
    powerMonitor,
    dialog: { showErrorBox: () => assert.fail('unexpected startup error') },
    BrowserWindow: class extends EventEmitter {
      webContents = web
      getMediaSourceId() {
        return 'window:0'
      }
      isDestroyed() {
        return false
      }
      async loadFile() {
        web.emit('did-start-loading')
        this.emit('ready-to-show')
      }
      show() {}
      focus() {}
      hide() {}
    },
    nativeImage: { createFromPath: () => ({ resize() {} }) },
    Menu: { buildFromTemplate() {} },
    Tray: class extends EventEmitter {
      setTitle() {}
      setContextMenu() {}
      setToolTip() {}
      destroy() {}
    },
    ipcMain: { handle: (name: string, fn: () => unknown) => handlers.set(name, fn) },
    ipcRenderer: Object.assign(renderer, {
      invoke: async (name: string, data?: unknown) =>
        handlers.get(name)!({ sender: web, senderFrame: web.mainFrame }, data),
    }),
    contextBridge: {
      exposeInMainWorld: (name: string, value: Bridge) => {
        assert.equal(name, 'awy')
        bridge = value
      },
    },
  }
  const screenId = require.resolve('../src/perception/screen.ts')
  const screen = require(screenId)
  const original = require.cache[screenId]!
  const screenState = { captures: 0, lost: false }
  const source = { id: 'screen:9', name: 'fixture' }
  require.cache[screenId] = {
    ...original,
    exports: {
      ...screen,
      listSources: async () => [source],
      capture: async () => {
        screenState.captures++
        if (screenState.lost) throw new screen.ScreenError('共享画面不可用')
        return { pixels: Uint8Array.of(screenState.captures, 0, 0, 255), jpg: () => 'synthetic' }
      },
    },
  } as NodeModule
  const id = require.resolve('electron')
  const prior = require.cache[id]
  require.cache[id] = { exports: electron } as NodeModule
  t.after(() => {
    app.emit('before-quit')
    for (const file of ['../src/main.ts', '../src/preload.ts', '../src/perception/index.ts'])
      delete require.cache[require.resolve(file)]
    require.cache[screenId] = original
    if (prior) require.cache[id] = prior
    else delete require.cache[id]
    rmSync(root, { recursive: true, force: true })
  })
  require('../src/main.ts')
  require('../src/preload.ts')
  await drain()
  const audio = (mediaTypes: unknown, isMainFrame = true) => {
    let allowed
    permit(web, 'media', (value) => (allowed = value), { mediaTypes, isMainFrame })
    return allowed
  }
  return { settings, handlers, web, bridge, audio, powerMonitor, renderer, screenState, source }
}

test('switching to Codex clears the API unlock warning without dropping locked keys', async (t) => {
  const encryptedRoutes = { vision: 'invalid-fixture' }
  const { bridge, settings } = await desktop(t, { encryptedRoutes })
  let view!: View
  bridge.listen((msg) => {
    if (msg.kind === 'view') view = msg.data
  })
  await bridge.action({ type: 'refresh' })
  assert(view.modelIssue)
  await bridge.action({ type: 'settings', patch: { provider: 'codex', cloudAsr: false } })
  assert.equal(view.settings.provider, 'codex')
  assert.equal(view.modelIssue, undefined)
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')).encryptedRoutes, encryptedRoutes)
})

test('boot commits rotated credentials without persisting an apiKey field', async (t) => {
  const id = require.resolve('../src/credentials.ts')
  const original = require.cache[id]!
  const rotate: typeof unlock = (config, saved, commit) =>
    unlock(config, saved, commit, async (_cipher, _endpoint, replace) => {
      replace?.('rotated-fixture')
      return 'synthetic-only'
    })
  require.cache[id] = { ...original, exports: { ...original.exports, unlock: rotate } } as NodeModule
  t.after(() => {
    require.cache[id] = original
  })
  const { settings } = await desktop(t, { encryptedKey: 'old-fixture' })
  const saved = JSON.parse(readFileSync(settings, 'utf8'))
  assert.equal(saved.encryptedKey, 'rotated-fixture')
  assert(!Object.hasOwn(saved, 'apiKey'))
})

test('queued sentences share playback until the last finish and reject starts from before stop', async (t) => {
  const { bridge } = await desktop(t)
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('data: {"choices":[{"delta":{"content":"好呀。慢慢来。"}}]}\ndata: [DONE]'),
  )
  const seqs: number[] = []
  let view!: View
  bridge.listen((msg) => {
    if (msg.kind === 'view') view = msg.data
    if (msg.kind === 'say') seqs.push(msg.seq)
  })
  const { action } = bridge
  await action({ type: 'settings', patch: { apiKey: 'synthetic-only', mic: false } })
  await action({ type: 'start' })
  await action({ type: 'submit', text: '陪我聊聊' })
  await drain()
  assert.equal(seqs.length, 2)
  const [first, last] = seqs
  assert(first < last)
  await action({ type: 'playing', seq: first, active: true })
  assert(view.session.speaking)
  await action({ type: 'playing', seq: first, active: false })
  assert(view.session.speaking)
  await action({ type: 'playing', seq: last, active: false })
  assert(!view.session.speaking)

  // Leave new audio pending so Runtime itself cannot mask a stale start.
  await action({ type: 'interrupt' })
  await action({ type: 'submit', text: '再聊一会儿' })
  await drain()
  assert.equal(seqs.length, 4)
  await action({ type: 'playing', seq: last, active: true })
  assert(!view.session.speaking)
  await action({ type: 'playing', seq: seqs[2], active: true })
  assert(view.session.speaking)
})

test('main and preload enforce frame identity, mic lifecycle and audio turn ownership', async (t) => {
  const encryptedRoutes = { vision: 'invalid-fixture' }
  const { settings, handlers, web, bridge, audio, powerMonitor, renderer, screenState, source } =
    await desktop(t, { encryptedRoutes })
  let transcript = '我叫什么'
  t.mock.method(globalThis, 'fetch', async (url: URL | string, init: RequestInit) => {
    if (String(url).endsWith('transcriptions')) return Response.json({ text: transcript })
    if (String(url).endsWith('speech'))
      return new Response(Uint8Array.of(1, 2), { headers: { 'content-type': 'audio/pcm' } })
    if (!JSON.parse(String(init.body)).stream)
      return Response.json({
        choices: [
          { message: { content: JSON.stringify({ summary: '安静阅读', focused: true, confidence: 1 }) } },
        ],
      })
    return new Response('data: {"choices":[{"delta":{"content":"收到。"}}]}\ndata: [DONE]')
  })
  assert.equal(handlers.size, 3)
  for (const handler of handlers.values())
    await assert.rejects(async () => handler({ sender: web, senderFrame: {} }, { type: 'refresh' }), /来源/)
  let prevented = 0
  for (const name of ['will-navigate', 'will-attach-webview'])
    web.emit(name, {
      preventDefault() {
        prevented++
      },
    })
  assert.equal(prevented, 2)
  let view!: View
  let seq = 0
  const pcm: boolean[] = []
  const off = bridge.listen((msg) => {
    if (msg.kind === 'view') view = msg.data
    if (msg.kind === 'pcm') pcm.push(msg.done)
    if (msg.kind === 'say') seq = msg.seq
  })
  const action = bridge.action
  await action({ type: 'refresh' })
  assert(view.keySaved && view.modelIssue)
  await action({ type: 'settings', patch: { frequency: 'quiet' } })
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')).encryptedRoutes, encryptedRoutes)
  await assert.rejects(action({ type: 'submit', text: 123 } as never), /格式/)
  await assert.rejects(bridge.sources(), /密钥|Key/)
  const patch = { apiKey: 'synthetic-only', routes: {} }
  await action({ type: 'probe', patch })
  await action({ type: 'settings', patch, saveKey: false })
  assert(!view.keySaved && !view.modelIssue)
  assert.equal(audio(['audio']), false)
  await action({ type: 'start' })
  assert.equal(audio(['audio']), true)
  assert.equal(audio(['audio'], false), false)
  for (const types of [undefined, [], ['video'], ['audio', 'video']]) assert.equal(audio(types), false)
  await action({ type: 'submit', text: '以后叫我小橘' })
  await drain()
  const old = seq
  assert(old > 0)
  await action({ type: 'speech' })
  await action({ type: 'wav', wav: encodeWav([]) })
  await drain()
  assert(seq > old)
  await action({ type: 'playing', seq: old, active: true })
  assert(!view.session.speaking)
  await action({ type: 'playing', seq, active: true })
  assert(view.session.speaking)
  await action({ type: 'playing', seq: old, active: false })
  assert(view.session.speaking)
  await action({ type: 'interrupt' })
  assert(!view.session.speaking)
  powerMonitor.emit('lock-screen')
  assert.equal(audio(['audio']), false)
  await action({ type: 'resume' })
  await action({ type: 'panel', active: true })
  await action({ type: 'panel', active: false })
  web.emit('did-start-loading')
  assert.equal(view.session.status, 'idle')
  const [item] = await bridge.memories()
  await action({ type: 'forget', text: item.id })
  assert.deepEqual(await bridge.memories(), [])
  // A no-op connection save retains the selected screen. A private panel
  // suppresses capture until its close delay expires.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await action({ type: 'settings', patch: { ttsMode: 'api' } })
  assert.deepEqual(await bridge.sources(), [source])
  await action({ type: 'source', id: source.id })
  await action({ type: 'settings', patch: { routes: {} } })
  assert.equal(view.source?.id, source.id)
  await action({ type: 'start' })
  await action({ type: 'panel', active: true })
  t.mock.timers.tick(1000)
  assert.equal(screenState.captures, 0)
  await action({ type: 'panel', active: false })
  t.mock.timers.tick(350)
  t.mock.timers.tick(1)
  await drain()
  assert.equal(screenState.captures, 1)
  assert.equal(view.session.scene?.summary, '安静阅读')
  transcript = '这是什么？'
  await action({ type: 'speech' })
  await action({ type: 'wav', wav: encodeWav([]) })
  await drain()
  assert.equal(screenState.captures, 2)
  assert.deepEqual(pcm, [false, true])
  screenState.lost = true
  await action({ type: 'submit', text: '现在屏幕上是什么？' })
  await drain()
  assert.equal(view.source, undefined)
  assert.equal(view.session.scene, undefined)
  t.mock.timers.tick(60000)
  await drain()
  assert.equal(screenState.captures, 3)
  await action({ type: 'micFailed' })
  assert(!view.settings.mic)
  await action({ type: 'settings', patch: { mic: false, sound: false } })
  await action({ type: 'source' })
  await action({ type: 'quiet' })
  await action({ type: 'restoreFrequency' })
  await action({ type: 'end' })
  await action({ type: 'panel', active: false })
  off()
  assert.equal(renderer.listenerCount('awy'), 0)
})

test('packaging checks the actual fuse states and fails on unsafe defaults', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'awy-fuses-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'wire')
  const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX')
  const { verifyFuses, electronFuses } = require('../scripts/fuses.mjs')
  assert.deepEqual(electronFuses, {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    onlyLoadAppFromAsar: true,
    ...(process.platform === 'linux' ? {} : { enableEmbeddedAsarIntegrityValidation: true }),
  })
  const wire = (flags: string, version = 1) =>
    Buffer.concat([sentinel, Buffer.from([version, 8]), Buffer.from(flags)])
  writeFileSync(path, 'no wire')
  await assert.rejects(verifyFuses(path), /sentinel/)
  writeFileSync(path, wire('01001101', 2))
  await assert.rejects(verifyFuses(path), /version/)
  writeFileSync(path, wire('010011'))
  await assert.rejects(verifyFuses(path), /Truncated/)
  writeFileSync(path, Buffer.concat([wire('01001101'), wire('10110001')]))
  await assert.rejects(verifyFuses(path), /RunAsNode/)
  writeFileSync(path, wire('01001001'))
  await assert.rejects(verifyFuses(path), /OnlyLoadAppFromAsar/)
  writeFileSync(path, wire('01001101'))
  await verifyFuses(path)
})

test('packaged startup waits for a complete loopback URL and releases stderr on every outcome', async (t) => {
  const { waitForEndpoint } = require('../scripts/packaged.mjs')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stream = new EventEmitter()
  const running = new Promise(() => {})
  const endpoint = waitForEndpoint(stream, running)
  const url = 'ws://127.0.0.1:8100/devtools/browser/1234-abcd'
  stream.emit('data', 'x'.repeat(5000) + 'DevTools listening on ws://example.com:2/devtools/browser/abc\nDev')
  stream.emit('data', 'Tools listening on ' + url.slice(0, -4))
  await drain()
  assert.equal(stream.listenerCount('data'), 1)
  stream.emit('data', url.slice(-4) + '\r\n')
  assert.equal(await endpoint, url)
  assert.equal(stream.listenerCount('data'), 0)
  await assert.rejects(waitForEndpoint(stream, Promise.resolve()), /exited/)
  assert.equal(stream.listenerCount('data'), 0)
  const timeout = waitForEndpoint(stream, running)
  t.mock.timers.tick(12000)
  await assert.rejects(timeout, /did not start/)
  assert.equal(stream.listenerCount('data'), 0)
})
