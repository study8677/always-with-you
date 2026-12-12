import { app, BrowserWindow, ipcMain, Menu, nativeImage, powerMonitor, shell, Tray } from 'electron'
import { join } from 'node:path'
import { appendFile, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import {
  defaults,
  type Action,
  type Metric,
  type Push,
  type Settings,
  type Source,
  type View,
} from './shared'
import { updateSettings } from './settings'
import { Runtime } from './runtime'
import { Perception, listSources } from './perception'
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
let checking = 0
let background: AbortController | undefined
let nextFrame: NodeJS.Timeout | undefined
let asr: AbortController | undefined
const metrics: Metric[] = []
const root = app.getPath('userData')
const settingsPath = join(root, 'settings.json')
const logPath = join(root, 'events.log')

function log(event: string, detail?: Record<string, unknown>) {
  // Never log raw text, screenshots, audio, provider bodies, or selected window names.
  try {
    if (existsSync(logPath) && statSync(logPath).size > 1_000_000) renameSync(logPath, logPath + '.previous')
    appendFile(logPath, JSON.stringify({ time: Date.now(), event, ...detail }) + '\n', () => {})
  } catch {
    /* Diagnostics must not interrupt conversations. */
  }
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
    settings: { ...config, apiKey: '' },
    hasKey: !!config.apiKey,
    source,
    metrics,
    modelIssue,
    localVoice: localVoiceReady(),
    analyzing: !!background,
  }
  push({ kind: 'view', data })
  const key = [session.status, config.mic, source?.id].join('/')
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
              { label: '结束陪伴', click: () => handle({ type: 'end' }) },
            ]),
        { type: 'separator' },
        { label: '退出 AWY', click: () => app.quit() },
      ]),
    )
  }
}
async function checkLocal() {
  const id = ++checking
  modelIssue = undefined
  sync()
  if (config.baseUrl !== defaults.baseUrl) return
  try {
    const r = await fetch(config.baseUrl + '/models', {
      signal: AbortSignal.timeout(3500),
      redirect: 'error',
    })
    if (!r.ok) throw Error()
    const body = await r.json()
    if (id !== checking) return
    const ids = body.data.map((m: { id: string }) => m.id)
    const missing = [config.chatModel, config.visionModel].find(
      (name) => !ids.includes(name) && !ids.includes(name + ':latest'),
    )
    if (missing) modelIssue = '缺少本机模型 ' + missing + '，请先运行 ollama pull ' + missing
  } catch {
    if (id === checking) modelIssue = '未连接到本机 Ollama，请启动服务后重试。'
  }
  if (id === checking) sync()
}

function stopAsr() {
  asr?.abort()
  asr = undefined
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
  if (/共享画面|录屏|权限/.test(message)) {
    source = undefined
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
  const ctl = (requested = new AbortController())
  try {
    const { scene } = await provider.observe(source.id, AbortSignal.any([signal, ctl.signal]), true)
    if (ctl.signal.aborted) return
    return scene
  } catch (e) {
    if (!signal.aborted && !ctl.signal.aborted) sampleFailure(e, true)
    return undefined
  } finally {
    if (requested === ctl) requested = undefined
    schedule(config.sampleSeconds * 1000)
  }
}
async function recognize(wav: Uint8Array) {
  if (!config.mic || !running() || !runtime.snapshot().listening) return
  stopAsr()
  const ctl = (asr = new AbortController())
  const start = Date.now()
  const model = config.cloudAsr ? config.asrModel : 'whisper.cpp'
  try {
    const text = await transcribe(
      wav,
      config.cloudAsr
        ? {
            mode: 'cloud',
            model,
            apiKey: config.apiKey,
            baseUrl: config.baseUrl,
          }
        : { mode: 'local' },
      ctl.signal,
    )
    if (ctl !== asr) return
    record({ kind: 'asr', model, ms: Date.now() - start, ok: true })
    if (text) void runtime.message(text)
    else runtime.speechCancel()
  } catch (e) {
    if (ctl !== asr) return
    record({ kind: 'asr', model, ms: Date.now() - start, ok: false })
    runtime.speechCancel()
    notify(e instanceof Error ? e.message : '没有听清，请再说一遍。')
  } finally {
    if (ctl === asr) {
      asr = undefined
      schedule(config.sampleSeconds * 1000)
    }
  }
}
function settings(patch: Partial<Settings>) {
  const next = updateSettings(config, patch)
  const resample = next.sampleSeconds !== config.sampleSeconds
  const connection = (
    ['baseUrl', 'apiKey', 'chatModel', 'visionModel', 'cloudAsr', 'asrModel'] as const
  ).some((k) => config[k] !== next[k])
  if (connection && runtime.snapshot().status !== 'idle') throw Error('更换模型前，请先结束本次陪伴。')
  const { apiKey: _, ...saved } = next
  writeFileSync(settingsPath + '.tmp', JSON.stringify(saved, null, 2), { mode: 0o600 })
  renameSync(settingsPath + '.tmp', settingsPath)
  if (config.mic && !next.mic) {
    stopAsr()
    runtime.speechCancel()
    schedule()
  }
  if (config.sound && !next.sound) {
    push({ kind: 'stop' })
    runtime.playing(false)
  }
  config = next
  if (connection) {
    source = undefined
    choices = []
    void checkLocal()
  }
  if (connection || resample) {
    stopSampling()
    provider = new Perception(config, record)
    schedule()
  }
  runtime.configure(config)
}
function handle(a: Action) {
  switch (a.type) {
    case 'refresh':
      void checkLocal()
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
      provider = new Perception(config, record)
      runtime.start(config)
      schedule()
      void checkLocal()
      break
    case 'pause':
      stopAsr()
      stopSampling()
      runtime.pause()
      provider = new Perception(config, record)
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
      provider = new Perception(config, record)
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
      }
      break
    case 'wav':
      void recognize(a.wav)
      break
    case 'micFailed':
      stopAsr()
      runtime.speechCancel()
      settings({ mic: false })
      break
    case 'panel':
      protectPanel(a.active)
      break
    case 'playing':
      if (a.active || a.seq === audioSeq) runtime.playing(a.active)
      break
    case 'submit':
      stopAsr()
      void runtime.message(a.text).finally(() => schedule(config.sampleSeconds * 1000))
      break
    case 'settings':
      settings(a.patch)
      break
    case 'forget':
      runtime.forget(a.text)
      break
    case 'source': {
      const pick = choices.find((c) => c.id === a.id)
      if (a.id && !pick) throw Error('画面已失效，请重新选择。')
      stopSampling()
      choices = []
      source = pick
      provider = new Perception(config, record)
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
function boot() {
  if (existsSync(settingsPath)) {
    try {
      config = updateSettings(defaults, JSON.parse(readFileSync(settingsPath, 'utf8')))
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
        'mediaTypes' in details &&
        !details.mediaTypes?.includes('video'),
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
    panelOpen = false
    if (runtime) handle({ type: 'end' })
  })
  win.once('ready-to-show', show)
  tray = new Tray(icon.resize({ width: 20, height: 20 }))
  if (process.platform !== 'darwin') tray.on('click', show)
  provider = new Perception(config, record)
  runtime = new Runtime(join(root, 'memory.sqlite'), {
    freshScene,
    chat: (input, signal) => provider.chat(input, signal),
    log,
    speak: (text) => {
      if (!config.sound) return false
      push({ kind: 'say', text, seq: ++audioSeq })
    },
    stopAudio: () => {
      audioSeq++
      push({ kind: 'stop' })
    },
    changed: sync,
    error: notify,
  })
  ipcMain.handle('action', (_, command: Action) => handle(command))
  ipcMain.handle('sources', async () => {
    const sources = (await listSources()).filter((s) => s.id !== win.getMediaSourceId())
    choices = sources.map(({ id, name }) => ({ id, name }))
    return sources
  })
  ipcMain.handle('memories', () => runtime.memories())
  powerMonitor.on('lock-screen', () => handle({ type: 'pause' }))
  powerMonitor.on('suspend', () => handle({ type: 'pause' }))
  void win.loadFile(join(__dirname, 'index.html'))
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', show)
  app.on('activate', show)
  app.on('before-quit', () => {
    terminating = true
    stopSampling()
    stopAsr()
    runtime?.close()
    tray?.destroy()
  })
  app.whenReady().then(boot)
}
