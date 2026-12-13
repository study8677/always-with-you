// macOS: after npm run build, run node scripts/companion-smoke.mjs.
// Uses explicitly configured loopback test models, or --codex with Codex login.
// Only synthetic inputs. --codex sends these fixtures to the real Codex service.
// Add --strict to also require basic grounding in the synthetic match result.
// Dynamic mode is launched by dynamic-smoke.mjs. Its hidden fixture always
// uses capturePage, so it never enumerates or captures system windows.
import { _electron as electron } from 'playwright'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const codex = process.argv.includes('--codex')
const dynamic = process.argv.includes('--dynamic')
const title = dynamic ? 'AWY Synthetic Scene' : 'AWY Synthetic Victory'
const profile = realpathSync(mkdtempSync(join(tmpdir(), 'awy-companion-')))
let app

async function prepareScreen() {
  return app.evaluate(
    async ({ BrowserWindow, desktopCapturer, systemPreferences }, { title, dynamic }) => {
      const main = BrowserWindow.getAllWindows()[0]
      main.webContents.session.setPermissionRequestHandler((_, __, reply) => reply(false))
      main.webContents.session.setPermissionCheckHandler(() => false)
      const win = new BrowserWindow({
        title,
        width: 896,
        height: 560,
        useContentSize: true,
        show: false,
        webPreferences: { backgroundThrottling: false, sandbox: true },
      })
      const content = dynamic
        ? '<p>随笔</p><h1>初秋</h1><p>早晨的阳光落在窗前，楼下的叶子渐渐黄了。</p><p>1 / 17</p>'
        : '<p>5v5 · 排位赛</p><h1>胜利 VICTORY</h1><h2>17 : 13</h2><p>本局结束</p>'
      const html = `<!doctype html><html lang="zh"><meta charset="utf-8"><title>${title}</title>
      <body style="font:32px system-ui;background:#081836;color:#fcc977;text-align:center;padding:40px">
      ${content}</body></html>`
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
      if (!dynamic) win.showInactive()
      await win.webContents.executeJavaScript(
        'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))',
      )
      const status = systemPreferences.getMediaAccessStatus.bind(systemPreferences)
      const permission = status('screen')
      const id = win.getMediaSourceId()
      const native = desktopCapturer.getSources.bind(desktopCapturer)
      // Never request a display. Only the fixture's source can reach the AWY UI.
      const readWindow = async (options) =>
        (await native({ ...options, types: ['window'] })).filter(
          (source) => source.id === id && source.name === title && !source.thumbnail.isEmpty(),
        )
      if (
        !dynamic &&
        permission === 'granted' &&
        (await readWindow({ thumbnailSize: { width: 100, height: 60 } }).catch(() => [])).length === 1
      ) {
        desktopCapturer.getSources = readWindow
        return { permission, pixels: 'native window, picker restricted to test ID' }
      }
      // No permission prompt. Inject only pixels painted by this isolated test
      // window. No native capture calls are made by this fallback.
      desktopCapturer.getSources = async () => [
        { id, name: title, thumbnail: await win.webContents.capturePage() },
      ]
      systemPreferences.getMediaAccessStatus = (type) => (type === 'screen' ? 'granted' : status(type))
      return { permission, pixels: 'capturePage fixture, native window acquisition NOT tested' }
    },
    { title, dynamic },
  )
}

async function prepareSound(page) {
  const input = join(profile, 'input.aiff')
  const wav = join(profile, 'input.wav')
  execFileSync('say', ['-v', 'Tingting', '-o', input, '这局打得有点难，你看见刚才的比赛结果了吗？'])
  execFileSync('afconvert', [input, wav, '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1'])
  await page.evaluate(
    async ({ data, dynamic }) => {
      const context = new AudioContext()
      const clip = context.createBufferSource()
      clip.buffer = await context.decodeAudioData(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer)
      const output = context.createMediaStreamDestination()
      clip.connect(output)
      const probe = (window.probe = { output, errors: [], speech: [] })
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => output.stream })
      clip.onended = () => {
        probe.ended = Date.now()
      }
      probe.ask = () => {
        if (probe.input) return
        probe.input = Date.now()
        probe.inputEnd = probe.input + Math.round(clip.buffer.duration * 1000)
        clip.start()
      }
      const cancel = speechSynthesis.cancel.bind(speechSynthesis)
      speechSynthesis.cancel = () => {
        if (probe.input && !probe.cancelled && speechSynthesis.speaking) probe.cancelled = Date.now()
        cancel()
      }
      const speak = speechSynthesis.speak.bind(speechSynthesis)
      speechSynthesis.speak = (line) => {
        line.volume = 0.001
        line.addEventListener('start', () => {
          probe.speech.push(Date.now())
          if (!dynamic && !probe.input) setTimeout(probe.ask, 220)
        })
        line.addEventListener('end', () => {
          if (Date.now() > probe.inputEnd) probe.completed = true
        })
        speak(line)
      }
      window.awy.listen((msg) => {
        if (msg.kind === 'view') {
          probe.view = msg.data
          if (probe.view.session.scene && !probe.seenAt) probe.seenAt = Date.now()
        }
        if (msg.kind === 'error') probe.errors.push(msg.text)
      })
      await window.awy.action({ type: 'refresh' })
    },
    { data: readFileSync(wav).toString('base64'), dynamic },
  )
}

async function run() {
  app = await electron.launch({
    args: [
      '--user-data-dir=' + profile,
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '.',
    ],
  })
  assert.equal(realpathSync(await app.evaluate(({ app }) => app.getPath('userData'))), profile)
  const page = await app.firstWindow()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const wait = (fn) => page.waitForFunction(fn, undefined, { timeout: 75_000 })
  await button('开始陪伴').waitFor()
  if (codex) {
    await button('配置 API Key').click()
    await button('Codex 临时体验').click()
    await page.getByRole('checkbox', { name: '用已安装的 Whisper 识别语音' }).check()
    await button('使用 Codex').click()
    await button('Codex · 临时').waitFor()
  } else {
    await page.evaluate(() =>
      window.awy.action({
        type: 'settings',
        patch: {
          provider: 'api',
          baseUrl: 'http://127.0.0.1:11434/v1',
          apiKey: 'fixture-only',
          visionModel: 'qwen3-vl:2b',
          chatModel: 'qwen2.5:1.5b',
          cloudAsr: false,
        },
      }),
    )
  }
  await prepareSound(page)
  await wait(() => window.probe.view)
  const ready = await page.evaluate(() => {
    const { localVoice, settings, session } = window.probe.view
    return {
      localVoice,
      idle: session.status === 'idle',
      provider: settings.provider,
      host: settings.baseUrl,
      cloudAsr: settings.cloudAsr,
      models: [settings.visionModel, settings.chatModel],
    }
  })
  assert.equal(ready.provider, codex ? 'codex' : 'api')
  assert(ready.localVoice && ready.idle && !ready.cloudAsr, 'Local Whisper/Silero and idle profile required')
  if (!codex) {
    assert.equal(ready.host, 'http://127.0.0.1:11434/v1')
    const { data } = await (await fetch(ready.host + '/models', { redirect: 'error' })).json()
    for (const name of ready.models)
      assert(
        data.some((model) => model.id === name),
        'Missing local model: ' + name,
      )
  }
  console.log('Synthetic-only acquisition:', await prepareScreen())
  await button('共享画面').click()
  await button(title).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.probe.view.source?.name), title)
  await button('开始陪伴').click()
  await page.getByText('正在聆听', { exact: true }).waitFor()
  await wait(() => window.probe.view.session.scene || window.probe.errors.length)
  const { scene, errors, metrics } = await page.evaluate(() => {
    const { view, errors } = window.probe
    return { scene: view.session.scene, metrics: view.metrics, errors }
  })
  assert(scene, 'No successful vision result ' + JSON.stringify({ errors, metrics }))
  console.log('Observed:', scene)
  let changedAt
  if (dynamic) {
    assert.match(scene.summary + scene.app, /随笔|初秋|阳光|树叶|阅读|叶子/)
    assert.equal(await page.evaluate(() => window.probe.speech.length), 0)
    await page.evaluate(() => window.probe.ask())
    await wait(() => {
      const { input, inputEnd, view } = window.probe
      return view.session.listening && Date.now() - input >= (inputEnd - input) * 0.4
    })
    changedAt = await app.evaluate(
      async ({ BrowserWindow }, { title, loss }) => {
        const win = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)
        const result = loss ? '<h1>失败 DEFEAT</h1><h2>13 : 17</h2>' : '<h1>胜利 VICTORY</h1><h2>17 : 13</h2>'
        const html = '<p>5v5 · 排位赛</p>' + result + '<p>本局结束</p>'
        await win.webContents.executeJavaScript('document.body.innerHTML=' + JSON.stringify(html))
        await win.webContents.executeJavaScript(
          'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))',
        )
        return Date.now()
      },
      { title, loss: process.argv.includes('--loss') },
    )
  } else {
    assert.match(scene.summary + scene.event, /胜|赢|victory/i)
    // If a spontaneous comment starts, ask during playback. Staying silent is
    // also allowed. In that case initiate the user turn once the scene is known.
    await wait(
      () =>
        window.probe.input ||
        (!window.probe.view.session.thinking &&
          !window.probe.view.session.speaking &&
          Date.now() - window.probe.seenAt > 3000),
    )
    await page.evaluate(() => window.probe.ask())
  }
  await wait(
    () =>
      window.probe.errors.length ||
      (window.probe.completed &&
        window.probe.view.session.lines.some((line) => line.role === 'user') &&
        !window.probe.view.session.thinking &&
        !window.probe.view.session.speaking),
  )
  const result = await page.evaluate(() => {
    const { speech, errors, input, inputEnd, cancelled, view, ended } = window.probe
    const response = speech.find((t) => t > inputEnd)
    return {
      errors,
      metrics: view.metrics,
      input,
      inputEnd,
      ended,
      response,
      speech,
      scene: view.session.scene,
      inputToCancelMs: cancelled ? cancelled - input : null,
      inputEndToSpeechStartMs: response ? response - inputEnd : null,
    }
  })
  console.log(result)
  assert.deepEqual(result.errors, [])
  for (const kind of ['vision', 'asr'])
    assert(
      result.metrics.some((m) => m.kind === kind && m.ok),
      kind,
    )
  assert(result.inputEndToSpeechStartMs > 0, 'No TTS start event for response')
  await button('最近对话').click()
  const entries = page.locator('.transcript .entry p')
  await entries.last().waitFor()
  const lines = await entries.allTextContents()
  console.log('Transcript (synthetic input):', lines)
  assert.match(lines.at(-2) || '', /比[赛賽]/)
  assert(lines.at(-1)?.length, 'Missing answer')
  await button('关闭').click()
  await button('暂停陪伴').click()
  await wait(() => window.probe.output.stream.getTracks().every((t) => t.readyState === 'ended'))
  await button('结束陪伴').click()
  await button('开始陪伴').waitFor()
  await delay(150)
  const log = readFileSync(join(profile, 'events.log'), 'utf8')
  for (const line of lines) assert(!log.includes(line), 'Transcript in diagnostic log')
  assert(!log.includes(title), 'Window title in diagnostic log')
  const events = log
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  const saw = (code) => events.some((e) => e.event === code)
  for (const code of [
    'SESSION_STARTED',
    'USER_SPEECH_STARTED',
    'AI_SPEECH_STARTED',
    'AI_SPEECH_COMPLETED',
    'SESSION_PAUSED',
    'SESSION_ENDED',
  ])
    assert(saw(code), code)
  const decisions = events.filter((e) => e.event === 'INTERACTION_DECIDED').map((e) => e.action)
  console.log({
    decisions,
    interrupted: events.some((e) => e.event === 'INTERRUPTED' && e.reason === 'user' && e.hadAudio),
  })
  assert(decisions.includes('RESPOND'))
  const direct = saw('EVIDENCE_REPLY')
  const chats = result.metrics.filter((m) => m.kind === 'chat' && m.ok).length
  assert(direct || chats > 0, 'Missing evidence or model response')
  if (direct)
    assert.equal(chats, decisions.includes('COMMENT') ? 1 : 0, 'Unnecessary model call on direct response')
  console.log({ direct, chats })
  if (!dynamic && decisions.includes('COMMENT'))
    assert(result.inputToCancelMs !== null, 'No playback interrupted')
  if (dynamic) {
    const { summarize } = await import('./dynamic-smoke.mjs')
    const sample = summarize({
      result,
      events,
      lines,
      decisions,
      changedAt,
      loss: process.argv.includes('--loss'),
    })
    console.log('AWY_DYNAMIC ' + JSON.stringify(sample))
    if (process.argv.includes('--strict')) assert(sample.correct, 'Answer did not match the new scene')
    return
  }
  // This heuristic only flags likely errors. Read the transcript for tone and
  // additional hallucinations such as invented actions or teammate behavior.
  const quality = {
    answerMentionsWin: /胜|贏|赢|拿下|victory|win/i.test(lines.at(-1)),
    possibleContradiction: lines.some((s) => /输|敗|失败|落败|defeat|loss/i.test(s)),
    claimsToSeeUser: lines.some((s) => /你.{0,4}(脸[上色]|表情|嘴角|神情)/.test(s)),
  }
  console.log('Quality indicators (review transcript):', quality)
  if (process.argv.includes('--strict')) {
    assert(
      quality.answerMentionsWin && !quality.possibleContradiction && !quality.claimsToSeeUser,
      'Check whether the response reflects the visible result',
    )
  }
}

try {
  await run()
} finally {
  try {
    await app?.close()
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
}
