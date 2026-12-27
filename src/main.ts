import { app, dialog, BrowserWindow, ipcMain, Menu, nativeImage, powerMonitor, shell, Tray } from 'electron'
import { join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import {
  defaults,
  services,
  type ChatInput,
  type Action,
  type Metric,
  type Push,
  type Settings,
  type Source,
  type View,
} from './shared'
import { findCodex } from './perception/codex'
import { appendLog, openWithRecovery, writePrivateJson, privateFile } from './storage'
import { assertSender, assertAction, audioOnly } from './ipc'
import { hasSavedKeys, savePreferences, unlock, type SavedKeys } from './credentials'
import { LiveVoice, synthesize, probeVoice } from './voice/live'
import { destination, mask, sameRoutes, updateSettings } from './settings'
import { Runtime } from './runtime'
import { Perception, listSources, ScreenError } from './perception'
import { localVoiceReady, transcribe } from './voice/main'

let win: BrowserWindow
let tray: Tray
let runtime: Runtime
let provider: Perception
let config = { ...defaults }
let source: Source | undefined
let choices: Source[] = []
let modelIssue: string | undefined
let terminating = false
let audioSeq = 0
let audioFloor = 0
let panelOpen = false
let panelTimer: NodeJS.Timeout | undefined
let requested: AbortController | undefined
// A whole-display source can contain the AWY window and private dialogs.
function shielding() {
  return panelOpen && source?.id.startsWith('screen:')
}
function protectPanel(active: boolean) {
  clearTimeout(panelTimer)
  if (active) {
    panelOpen = true
    if (shielding()) {
      stopSampling()
      requested?.abort()
      provider.drop()
    }
  } else {
    // Allow the compositor to discard the previous modal before capturing.
    panelTimer = setTimeout(() => {
      const resume = shielding()
      panelOpen = false
      if (resume) schedule()
    }, 350)
  }
}
let savedKeys: SavedKeys = {}
let turnGeneration = 0
let partial = ''
let live: LiveVoice | undefined
let responding: LiveVoice | undefined
let alreadySpoken = false
let speechQueue = Promise.resolve()
let speechCtl = new AbortController()
function models() {
  return new Perception(config, record, undefined, { ...config, ...destination(config, 'vision') })
}
function stopAudio() {
  audioFloor = ++audioSeq
  speechCtl.abort()
  speechCtl = new AbortController()
  speechQueue = Promise.resolve()
  alreadySpoken = false
  push({ kind: 'stop', seq: audioFloor })
}
function speak(text: string) {
  if (!config.sound) return false
  if (alreadySpoken) return true
  const seq = ++audioSeq
  if (config.provider === 'codex' || config.ttsMode === 'system') {
    push({ kind: 'say', text, seq })
    return true
  }
  const { signal } = speechCtl
  speechQueue = speechQueue.then(async () => {
    if (signal.aborted) return
    const start = Date.now()
    let ok = false
    try {
      await synthesize(config, text, signal, (chunk) => {
        if (!signal.aborted) push({ kind: 'pcm', seq, chunk, done: false })
      })
      ok = true
    } catch {
      if (!signal.aborted) notify('朗读失败，请检查声音和服务配置。')
    } finally {
      if (!signal.aborted && seq === audioSeq) push({ kind: 'pcm', seq, chunk: new Uint8Array(), done: true })
      record({ kind: 'tts', model: config.ttsModel, ok, ms: Date.now() - start })
    }
  })
  return true
}
async function* converse(input: ChatInput, signal: AbortSignal) {
  const turn = input.action === 'RESPOND' ? responding : undefined
  if (!turn) {
    yield* provider.chat(input, signal)
    return
  }
  const seq = ++audioSeq
  const start = Date.now()
  let ok = false
  try {
    const reply = await turn.respond(input, signal, (chunk) => {
      if (signal.aborted || seq !== audioSeq || !config.sound) return
      runtime.streaming()
      push({ kind: 'pcm', seq, chunk, done: false })
    })
    signal.throwIfAborted()
    ok = true
    alreadySpoken = true
    yield reply
  } finally {
    alreadySpoken = false
    if (!signal.aborted && seq === audioSeq) {
      if (ok) push({ kind: 'pcm', seq, chunk: new Uint8Array(), done: true })
      else {
        stopAudio()
        runtime.playing(false)
      }
    }
    record({ kind: 'realtime', ms: Date.now() - start, ok, model: config.realtimeModel })
  }
}
let saving = false
let probe: AbortController | undefined
const codexFound = !!findCodex()
let background: AbortController | undefined
let nextFrame: NodeJS.Timeout | undefined
let asr: AbortController | undefined
const metrics: Metric[] = []
const root = app.getPath('userData')
const settingsPath = join(root, 'settings.json')
const logPath = join(root, 'events.log')

function log(event: string, detail?: Record<string, unknown>) {
  // Never log raw text, screenshots, audio, provider bodies, or selected window names.
  appendLog(logPath, event, detail)
}
function push(message: Push) {
  if (!terminating && win && !win.isDestroyed() && !win.webContents.isDestroyed())
    win.webContents.send('awy', message)
}
function notify(text: string) {
  push({ kind: 'error', text })
}
function record(metric: Metric) {
  metrics.unshift(metric)
  if (metrics.length > 100) metrics.pop()
  log('MODEL', { ...metric })
  sync()
}
function running() {
  return runtime.snapshot().status === 'running'
}
let lastMenu = ''
function sync() {
  if (!runtime || terminating) return
  const session = runtime.snapshot()
  const data: View = {
    session,
    settings: mask(config),
    transcribing: !!asr,
    partial,
    routeKeys: services.filter((k) => !!config.routes[k]?.apiKey),
    hasKey: !!config.apiKey,
    keySaved: hasSavedKeys(savedKeys),
    codexFound,
    source,
    metrics,
    modelIssue,
    localVoice: localVoiceReady(),
    analyzing: !!background,
  }
  push({ kind: 'view', data })
  const key = [
    session.status,
    config.mic,
    config.sound,
    session.frequencyOverride,
    config.frequency,
    session.quietUntil,
    source?.id,
  ].join('/')
  if (tray && key !== lastMenu) {
    lastMenu = key
    const active = session.status === 'running'
    const status = active
      ? '陪伴中' +
        (config.mic && (config.cloudAsr || data.localVoice) ? ' · 语音已启用' : '') +
        (source ? ' · 正在共享' : '')
      : session.status === 'idle'
        ? '未开始'
        : '已暂停'
    tray.setToolTip('AWY · ' + status)
    if (process.platform === 'darwin') tray.setTitle(active ? ' •' : '')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开 AWY · ' + status, click: show },
        ...(session.status === 'idle'
          ? []
          : [
              {
                label: active ? '暂停陪伴' : '继续陪伴',
                click: () => handle({ type: active ? 'pause' : 'resume' }),
              },
              ...(active
                ? [
                    {
                      label: config.mic ? '关闭麦克风' : '打开麦克风',
                      enabled: config.cloudAsr || data.localVoice,
                      click: () => {
                        void settings({ mic: !config.mic }).catch(() => notify('麦克风设置未能保存。'))
                      },
                    },
                    {
                      label: config.sound ? '关闭朗读' : '开启朗读',
                      click: () => {
                        void settings({ sound: !config.sound }).catch(() => notify('朗读设置未能保存。'))
                      },
                    },
                    ...(session.frequencyOverride
                      ? [{ label: '恢复搭话偏好', click: () => runtime.restoreFrequency() }]
                      : config.frequency !== 'quiet'
                        ? [{ label: '安静 10 分钟', click: () => runtime.quietForTenMinutes() }]
                        : []),
                    ...(source ? [{ label: '停止共享画面', click: () => handle({ type: 'source' }) }] : []),
                  ]
                : []),
              { label: '结束陪伴', click: () => handle({ type: 'end' }) },
            ]),
        { type: 'separator' },
        { label: '退出 AWY', click: () => app.quit() },
      ]),
    )
  }
}
function requireConnection(next: Settings) {
  if (next.provider === 'api' && !next.apiKey) throw Error('请先填写 API Key，或选择临时使用 Codex。')
  if (next.provider === 'api' && services.some((k) => next.routes[k] && !next.routes[k]?.apiKey))
    throw Error('独立地址需填写独立密钥，未填写时不会使用主密钥。')
  if (next.provider === 'codex' && !codexFound) throw Error('未找到 Codex CLI，请改用 API Key。')
}

async function testConnection(patch: Partial<Settings>, voice = false) {
  if (runtime.snapshot().status !== 'idle') throw Error('请先结束陪伴再测试。')
  const next = updateSettings(config, patch)
  requireConnection(next)
  probe?.abort()
  const ctl = (probe = new AbortController())
  try {
    if (voice && next.provider === 'api' && next.voiceMode !== 'file') {
      const channel = new LiveVoice(next, () => {})
      await probeVoice(channel, ctl.signal)
      return
    }
    const test = new Perception(next, () => {})
    let valid = false
    for await (const line of test.chat(
      {
        action: 'RESPOND',
        text: '这是连接测试，请只回答收到。',
        recent: [],
        memories: [],
        name: 'AWY',
        style: '简短',
      },
      ctl.signal,
    )) {
      if (line.trim()) valid = true
    }
    if (!valid) throw Error('没有收到测试回复。')
  } catch (e) {
    if (ctl.signal.aborted) return
    throw Error(e instanceof Error && /^[\u4e00-\u9fa5]/.test(e.message) ? e.message : '对话连接测试失败。')
  } finally {
    if (ctl === probe) probe = undefined
  }
}

function stopAsr() {
  turnGeneration++
  asr?.abort()
  asr = undefined
  live?.close()
  live = undefined
  responding?.close()
  responding = undefined
  partial = ''
  provider?.drop()
}
function stopSampling() {
  clearTimeout(nextFrame)
  background?.abort()
  background = undefined
}
function schedule(delay = 0) {
  clearTimeout(nextFrame)
  if (source && running() && !shielding()) nextFrame = setTimeout(sample, delay)
}
function sampleFailure(error: unknown, fresh = false) {
  const message = error instanceof Error ? error.message : '暂时无法读取画面。'
  if (error instanceof ScreenError) {
    source = undefined
    provider.drop()
    runtime.clearScene(fresh)
  }
  notify(message)
}
async function sample() {
  if (!source || !running() || shielding()) return
  const { listening, thinking } = runtime.snapshot()
  if (listening || thinking) {
    schedule(1000)
    return
  }
  const ctl = (background = new AbortController())
  let delay = 15000
  try {
    const result = await provider.observe(source.id, ctl.signal)
    if (ctl.signal.aborted) return
    delay = result.delay
    if (result.scene) void runtime.onScene(result.scene)
  } catch (e) {
    if (!ctl.signal.aborted) sampleFailure(e)
  } finally {
    if (ctl === background) {
      background = undefined
      sync()
      schedule(delay)
    }
  }
}
async function freshScene(signal: AbortSignal) {
  stopSampling()
  if (!source || shielding()) return
  const generation = turnGeneration
  const ctl = (requested = new AbortController())
  try {
    const { scene } = await provider.observe(source.id, AbortSignal.any([signal, ctl.signal]), true)
    if (ctl.signal.aborted) return
    return scene
  } catch (e) {
    if (!signal.aborted && !ctl.signal.aborted) {
      runtime.clearScene(true)
      sampleFailure(e, true)
    }
    return undefined
  } finally {
    if (requested === ctl) {
      requested = undefined
      if (generation === turnGeneration) schedule(config.sampleSeconds * 1000)
    }
  }
}
async function recognize(wav: Uint8Array) {
  if (!config.mic || !running() || !runtime.snapshot().listening) return
  if (asr) return
  const ctl = (asr = new AbortController())
  const stream = live
  const start = Date.now()
  const model = stream ? config.streamModel : config.cloudAsr ? config.asrModel : 'whisper.cpp'
  const pinned = provider
  const generation = ++turnGeneration
  const pin = source && !shielding() ? pinned.pin(source.id) : undefined
  sync()
  try {
    const text = stream
      ? await stream.finish()
      : await transcribe(
          wav,
          config.cloudAsr
            ? {
                mode: 'cloud',
                model,
                ...destination(config, 'asr'),
              }
            : { mode: 'local' },
          ctl.signal,
        )
    if (asr !== ctl) return
    asr = undefined
    partial = ''
    live = undefined
    record({ kind: 'asr', model, ms: Date.now() - start, ok: true })
    if (!text) {
      runtime.speechCancel()
      return
    }
    if (stream?.native) responding = stream
    else stream?.close()
    await runtime.message(text)
  } catch (e) {
    if (asr !== ctl) return
    asr = undefined
    partial = ''
    live = undefined
    record({ kind: 'asr', model, ms: Date.now() - start, ok: false })
    runtime.speechCancel()
    notify(e instanceof Error ? e.message : '没有听清，请再说一遍。')
  } finally {
    stream?.close()
    if (responding === stream) responding = undefined
    if (generation === turnGeneration && !ctl.signal.aborted && !runtime.snapshot().listening) {
      if (pin) pinned.drop(pin)
      schedule(config.sampleSeconds * 1000)
    }
  }
}
async function settings(patch: Partial<Settings>, saveKey?: boolean) {
  if (saving) throw Error('正在保存，请稍等。')
  saving = true
  try {
    await writeSettings(patch, saveKey)
  } finally {
    saving = false
  }
}
async function writeSettings(patch: Partial<Settings>, saveKey?: boolean) {
  const next = updateSettings(config, patch)
  const resample = next.sampleSeconds !== config.sampleSeconds
  const connection =
    (
      [
        'provider',
        'baseUrl',
        'apiKey',
        'chatModel',
        'visionModel',
        'cloudAsr',
        'asrModel',
        'voiceMode',
        'ttsMode',
        'ttsModel',
        'ttsVoice',
        'ttsSpeed',
        'realtimeModel',
        'realtimeVoice',
        'streamModel',
      ] as const
    ).some((k) => config[k] !== next[k]) || !sameRoutes(config.routes, next.routes)
  if (connection && runtime.snapshot().status !== 'idle') throw Error('更换模型前，请先结束本次陪伴。')
  const replaced =
    config.apiKey !== next.apiKey ||
    config.baseUrl !== next.baseUrl ||
    !sameRoutes(config.routes, next.routes)
  const saved = await savePreferences(next, savedKeys, saveKey, replaced)
  writePrivateJson(settingsPath, saved)
  if (config.mic && !next.mic) {
    stopAsr()
    runtime.speechCancel()
    schedule()
  }
  if (config.sound && !next.sound) {
    stopAudio()
    runtime.playing(false)
  }
  config = next
  savedKeys = { encryptedKey: saved.encryptedKey, encryptedRoutes: saved.encryptedRoutes }
  if (patch.frequency !== undefined) runtime.restoreFrequency()
  if (replaced || saveKey === false || next.provider === 'codex') modelIssue = undefined
  if (connection) {
    source = undefined
    choices = []
  }
  if (connection || resample) {
    stopSampling()
    provider = models()
    schedule()
  }
  runtime.configure(config)
}
function handle(a: Action) {
  switch (a.type) {
    case 'cancelProbe':
      probe?.abort()
      break
    case 'probe':
      return testConnection(a.patch, a.voice)
    case 'quiet':
      runtime.quietForTenMinutes()
      break
    case 'restoreFrequency':
      runtime.restoreFrequency()
      break
    case 'refresh':
      sync()
      break
    case 'hide':
      win.hide()
      break
    case 'privacy':
      if (process.platform === 'darwin')
        void shell.openExternal(
          'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
        )
      break
    case 'start':
      if (runtime.snapshot().status !== 'idle') return
      if (saving) throw Error('请先完成保存。')
      requireConnection(config)
      probe?.abort()
      provider = models()
      runtime.start(config)
      schedule()
      modelIssue = undefined
      break
    case 'pause':
      stopAsr()
      stopSampling()
      runtime.pause()
      provider = models()
      break
    case 'resume':
      runtime.resume()
      schedule()
      break
    case 'end':
      stopAsr()
      stopSampling()
      source = undefined
      choices = []
      runtime.end()
      provider = models()
      sync()
      break
    case 'interrupt':
      stopAsr()
      runtime.interrupt()
      schedule(2000)
      break
    case 'speech':
      if (config.mic && running()) {
        stopAsr()
        stopSampling()
        runtime.speechStart()
        if (config.provider === 'api' && config.voiceMode !== 'file') {
          try {
            const channel: LiveVoice = new LiveVoice(
              config,
              (delta) => {
                if (live === channel) {
                  partial = (partial + delta).slice(-220)
                  sync()
                }
              },
              (reason) => {
                if (live !== channel) return
                stopAsr()
                runtime.speechCancel()
                notify(reason)
                schedule()
              },
            )
            live = channel
          } catch {
            runtime.speechCancel()
            notify('无法连接实时语音，请检查配置。')
            schedule()
          }
        }
      }
      break
    case 'samples':
      if (running() && config.mic && !asr) live?.append(a.bytes)
      break
    case 'wav':
      void recognize(a.wav)
      break
    case 'micFailed':
      stopAsr()
      runtime.speechCancel()
      return settings({ mic: false })
    case 'panel':
      protectPanel(a.active)
      break
    case 'playing':
      // System speech reports a single start even if several sentences are already queued.
      if (a.active ? a.seq > audioFloor && a.seq <= audioSeq : a.seq === audioSeq) runtime.playing(a.active)
      break
    case 'submit': {
      stopAsr()
      const generation = turnGeneration
      void runtime
        .message(a.text)
        .catch(() => {
          if (generation === turnGeneration) notify('暂时没能接上对话。')
        })
        .finally(() => {
          if (generation === turnGeneration) schedule(config.sampleSeconds * 1000)
        })
      break
    }
    case 'settings':
      return settings(a.patch, a.saveKey)
    case 'forget':
      runtime.forget(a.text)
      break
    case 'source': {
      if (a.id) requireConnection(config)
      const pick = choices.find((c) => c.id === a.id)
      if (a.id && !pick) throw Error('画面已失效，请重新选择。')
      stopSampling()
      stopAsr()
      runtime.speechCancel()
      choices = []
      source = pick
      provider = models()
      runtime.clearScene()
      schedule()
      break
    }
  }
}
function show() {
  if (win) {
    win.show()
    win.focus()
  }
}
async function boot() {
  try {
    privateFile(logPath)
    privateFile(logPath + '.previous')
  } catch {
    /* Diagnostics are optional. */
  }
  if (existsSync(settingsPath)) {
    try {
      const { encryptedKey, encryptedRoutes, ...saved } = JSON.parse(readFileSync(settingsPath, 'utf8'))
      // Never switch an old local setup to a cloud service automatically.
      const { name, style, remember, mic, sound, frequency, voice, sampleSeconds } = saved
      const pref = { name, style, remember, mic, sound, frequency, voice, sampleSeconds }
      config = updateSettings(
        defaults,
        saved.provider
          ? { ...saved, apiKey: '' }
          : Object.fromEntries(Object.entries(pref).filter(([, v]) => v !== undefined)),
      )
      config = mask(config)
      if (saved.provider && hasSavedKeys({ encryptedKey, encryptedRoutes })) {
        savedKeys = { encryptedKey, encryptedRoutes }
        try {
          config = await unlock(config, savedKeys, (keys) => {
            const { apiKey: _, ...publicFields } = mask(config)
            writePrivateJson(settingsPath, { ...publicFields, ...keys })
            savedKeys = keys
          })
        } catch {
          modelIssue = '无法解锁密钥，请在模型连接中重新填写。'
        }
      }
    } catch {
      log('INVALID_SETTINGS')
    }
  }
  const icon = nativeImage.createFromPath(join(__dirname, 'assets', 'icon.png'))
  win = new BrowserWindow({
    width: 980,
    height: 676,
    minWidth: 740,
    minHeight: 570,
    show: false,
    icon,
    backgroundColor: '#101522',
    autoHideMenuBar: true,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 21, y: 25 } }
      : {}),
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())
  const webSession = win.webContents.session
  webSession.setPermissionCheckHandler(
    (web, permission) =>
      web === win.webContents && permission === 'media' && !!runtime && running() && config.mic,
  )
  webSession.setPermissionRequestHandler((web, permission, callback, details) => {
    callback(
      web === win.webContents &&
        permission === 'media' &&
        !!runtime &&
        running() &&
        config.mic &&
        details.isMainFrame &&
        'mediaTypes' in details &&
        audioOnly(details.mediaTypes),
    )
  })
  win.on('close', (e) => {
    if (!terminating && running()) {
      e.preventDefault()
      win.hide()
    }
  })
  win.on('closed', () => app.quit())
  win.webContents.on('render-process-gone', () => handle({ type: 'end' }))
  win.webContents.on('did-start-loading', () => {
    clearTimeout(panelTimer)
    panelOpen = false
    if (runtime) handle({ type: 'end' })
  })
  win.once('ready-to-show', show)
  tray = new Tray(icon.resize({ width: 20, height: 20 }))
  if (process.platform !== 'darwin') tray.on('click', show)
  provider = models()
  runtime = openWithRecovery(
    join(root, 'memory.sqlite'),
    (file) =>
      new Runtime(file, {
        freshScene,
        canComment: (signal) =>
          source && !shielding() ? provider.stillCurrent(source.id, signal) : Promise.resolve(false),
        chat: converse,
        log,
        speak,
        stopAudio,
        changed: sync,
        error: notify,
      }),
    () =>
      dialog.showErrorBox('本地记忆已重建', '原有记忆库已损坏，已在应用数据目录保留副本，新的记忆库为空。'),
  )
  ipcMain.handle('action', (event, command: unknown) => {
    assertSender(event, win.webContents)
    assertAction(command, config)
    return handle(command)
  })
  ipcMain.handle('sources', async (event) => {
    assertSender(event, win.webContents)
    choices = []
    requireConnection(config)
    try {
      const sources = (await listSources()).filter((s) => s.id !== win.getMediaSourceId())
      choices = sources.map(({ id, name }) => ({ id, name }))
      return sources
    } catch (error) {
      // Return only AWY's own guidance. Never forward native errors or window titles.
      return error instanceof ScreenError
        ? { message: error.message, canOpenSettings: error.canOpenSettings }
        : { message: '无法生成窗口预览，请刷新后重试。', canOpenSettings: false }
    }
  })
  ipcMain.handle('memories', (event) => {
    assertSender(event, win.webContents)
    return runtime.memories()
  })
  powerMonitor.on('lock-screen', () => handle({ type: 'pause' }))
  powerMonitor.on('suspend', () => handle({ type: 'pause' }))
  await win.loadFile(join(__dirname, 'index.html'))
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', show)
  app.on('activate', show)
  app.on('before-quit', () => {
    terminating = true
    clearTimeout(panelTimer)
    probe?.abort()
    stopSampling()
    stopAsr()
    runtime?.close()
    tray?.destroy()
  })
  app
    .whenReady()
    .then(boot)
    .catch(() => {
      dialog.showErrorBox('AWY 启动失败', '请检查本机存储空间和应用数据目录权限后重试。')
      app.quit()
    })
}
