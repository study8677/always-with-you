// Exercise the production permission gate with Chromium's synthetic audio
// device. Replace display enumeration and model requests with local fixtures.
import { _electron as electron } from 'playwright'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'awy-privacy-')))
let app
try {
  app = await electron.launch({ args: ['--user-data-dir=' + dir, '--use-fake-device-for-media-stream', '.'] })
  const w = await app.firstWindow()
  w.setDefaultTimeout(5000)
  const click = (name, role = 'button') => w.getByRole(role, { name, exact: true }).click()
  await w.getByText('开始陪伴').waitFor()
  assert.equal(
    await app.evaluate(({ app }) => app.commandLine.hasSwitch('use-fake-device-for-media-stream')),
    true,
  )
  await app.evaluate(({ desktopCapturer, nativeImage, systemPreferences }) => {
    const img = nativeImage.createFromBuffer(Buffer.alloc(100 * 100 * 4, 255), { width: 100, height: 100 })
    const status = systemPreferences.getMediaAccessStatus?.bind(systemPreferences)
    globalThis.screenStatus = process.platform === 'darwin' ? 'denied' : 'granted'
    globalThis.failPicker = true
    systemPreferences.getMediaAccessStatus = (type) =>
      type === 'screen' ? globalThis.screenStatus : status?.(type)
    globalThis.grabs = 0
    desktopCapturer.getSources = async (options) => {
      if (globalThis.failPicker) throw Error('private fixture detail')
      if (options.types.length === 1) globalThis.grabs++
      return [{ id: 'screen:99:0', name: '仅供测试的屏幕', thumbnail: img }]
    }
    globalThis.fetch = async (url, init) => {
      if (url.endsWith('/models'))
        return Response.json({ data: [{ id: 'qwen3-vl:2b' }, { id: 'qwen2.5:1.5b' }] })
      if (JSON.parse(init.body).stream)
        return new Response('data: {"choices":[{"delta":{"content":"陪你。"}}]}\n\ndata: [DONE]\n\n')
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                app: '测试',
                summary: '安静阅读',
                event: '',
                focused: true,
                confidence: 1,
              }),
            },
          },
        ],
      })
    }
  })
  const grabs = () => app.evaluate(() => globalThis.grabs)
  await w.evaluate(() => {
    const g = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (params) => {
      const stream = await g(params)
      window.currentTrack = stream.getAudioTracks()[0]
      return stream
    }
  })
  await w.evaluate(() =>
    window.awy.action({
      type: 'settings',
      patch: { apiKey: 'test-fixture', baseUrl: 'http://127.0.0.1:1/v1' },
    }),
  )
  await click('关闭朗读')
  await click('共享画面')
  const alert = w.getByRole('dialog').getByRole('alert')
  const settings = w.getByRole('button', { name: '打开系统录屏设置' })
  if (process.platform === 'darwin') {
    await settings.waitFor()
    assert.match(await alert.innerText(), /未允许 Electron 录屏.*重开无效/)
    await app.evaluate(() => (globalThis.screenStatus = 'granted'))
    await click('刷新')
  }
  await w.getByText(/暂时无法读取共享画面/).waitFor()
  assert.equal(await settings.count(), 0)
  assert(!(await alert.innerText()).includes('private fixture detail'))
  assert.equal(await grabs(), 0)
  await app.evaluate(() => (globalThis.failPicker = false))
  await click('刷新')
  await w.getByText('仅供测试的屏幕').click()
  await click('开始陪伴')
  await w.getByText('正在聆听').waitFor()
  await w.getByText('安静阅读').waitFor()
  for (const constraints of [{ video: true }, { audio: true, video: true }, { audio: false, video: false }]) {
    assert(
      await w.evaluate(async (constraints) => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia(constraints)
          stream.getTracks().forEach((t) => t.stop())
          return false
        } catch {
          return true
        }
      }, constraints),
    )
  }
  await click('麦克风', 'switch')
  await w.waitForFunction(() => window.currentTrack.readyState === 'ended')
  await click('记忆')
  await w.getByText('为保护隐私，弹窗打开时暂停整屏采集。').waitFor()
  const before = await grabs()
  assert(before >= 1)
  await w.waitForTimeout(2600)
  assert.equal(await grabs(), before)
  await click('关闭')
  await w.waitForTimeout(800)
  assert((await grabs()) > before)
  await click('暂停陪伴')
  const paused = await grabs()
  await w.waitForTimeout(2300)
  assert.equal(await grabs(), paused)
  await click('结束陪伴')
  console.log('Synthetic Chromium mic permission → release, full display guard → resume, pause OK')
} catch (e) {
  if (app)
    console.error(
      await app
        .firstWindow()
        .then((w) => w.locator('body').ariaSnapshot())
        .catch(() => ''),
    )
  throw e
} finally {
  await app?.close()
  rmSync(dir, { recursive: true, force: true })
}
