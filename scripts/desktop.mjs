// Desktop UI exercise with a temporary profile. No microphone or screen requests.
// The nickname roundtrip is deterministic and stays in SQLite.
import { _electron as electron } from 'playwright'
import { mkdtempSync, rmSync, mkdirSync, realpathSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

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
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'awy-ui-')))
const out = 'output/playwright/'
mkdirSync(out, { recursive: true })
let app, w
const errors = []
const snap = async (name) => {
  await w.waitForTimeout(230)
  await w.screenshot({ path: out + name + '.png', scale: 'css' })
}
const click = (name, role = 'button') => w.getByRole(role, { name, exact: true }).click({ timeout: 4000 })
const close = () => click('关闭')
async function launch() {
  app = await electron.launch({
    ...(packaged ? { executablePath } : {}),
    args: ['--user-data-dir=' + dir, '--use-fake-device-for-media-stream', ...(packaged ? [] : ['.'])],
  })
  app.process().stderr.on('data', (b) => {
    if (/exception|uncaught/i.test(b.toString())) console.error(b.toString())
  })
  w = await app.firstWindow({ timeout: 12000 })
  w.on('pageerror', (e) => errors.push(e.message))
  w.setDefaultTimeout(6000)
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), dir)
  await w.getByText('开始陪伴').waitFor()
}
try {
  await launch()
  console.log(await w.locator('body').ariaSnapshot())
  await snap('home')
  await click('开始陪伴')
  const key = w.getByLabel('API Key', { exact: true })
  await key.waitFor()
  assert.equal(await key.getAttribute('type'), 'password')
  await snap('api')
  await click('语音方式')
  await w.getByLabel('语音输入与回应').selectOption('native')
  await w.getByLabel('实时语音模型').waitFor()
  await snap('realtime')
  await w.getByLabel('实时语音使用独立地址和密钥').check()
  await w.getByLabel('实时语音地址').fill('http://127.0.0.1:1/rt')
  await w.getByLabel('实时语音密钥').fill('fixture-rt-credential')
  await w.getByLabel('实时语音使用独立地址和密钥').uncheck()
  await w.getByLabel('语音输入与回应').selectOption('file')
  await click('基本连接')
  await click('保存连接')
  await w.getByText('请填写 API Key，或切换到 Codex 临时体验。').waitFor()
  await click('Codex 临时体验')
  await snap('codex')
  await click('API Key')
  await w.getByLabel('API 地址 · OpenAI 兼容').fill('http://127.0.0.1:1/v1')
  await key.fill('fixture-ephemeral-only')
  await click('保存连接')
  await w.getByText('API · 127.0.0.1:1').waitFor()
  assert(!readFileSync(join(dir, 'settings.json'), 'utf8').includes('fixture-ephemeral-only'))
  await click('设置')
  await click('模型连接')
  await click('清除密钥')
  await w.getByText('配置 API Key').waitFor()
  await click('配置 API Key')
  await key.fill('fixture-second-only')
  await click('保存连接')
  await click('设置')
  await snap('settings')
  await click('模型连接')
  await snap('models')
  await close()
  await click('主动搭话')
  await snap('frequency')
  await w.getByText('只听你说').click()
  await click('关闭朗读')
  await click('麦克风', 'switch')
  await click('开始陪伴')
  await snap('choose')
  await click('只聊天，不看画面')
  await w.getByText('暂停陪伴').waitFor()
  await snap('run')
  await click('主动搭话')
  await w.getByText('偶尔搭话', { exact: true }).click()
  await click('主动搭话')
  await click('安静 10 分钟')
  await w.getByText(/^安静至 /).waitFor()
  await snap('quiet')
  await click('主动搭话')
  await click('恢复原偏好 · 偶尔搭话')
  await w.getByText('偶尔搭话', { exact: true }).waitFor()
  await click('主动搭话')
  await w.getByText('只听你说', { exact: true }).click()
  await click('最近对话')
  await w.getByLabel('输入消息').fill('记住，以后叫我小橘')
  await click('发送')
  await w.locator('.entry').nth(1).waitFor()
  await snap('lines')
  await close()
  await click('暂停陪伴')
  await snap('paused')
  await click('继续陪伴')
  await click('收起到托盘')
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  await click('结束陪伴')
  await app.close()
  assert.equal(readFileSync(join(dir, 'events.log'), 'utf8').includes('小橘'), false)
  await launch()
  await w.getByText('只听你说').waitFor()
  await w.getByText('配置 API Key').waitFor()
  await click('记忆')
  await w.locator('.memory').filter({ hasText: '小橘' }).waitFor()
  await snap('memory')
  await click('忘记这条')
  await click('确认忘记')
  await w.getByText('还没有记下什么').waitFor()
  await close()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(740, 570))
  await snap('narrow')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1220, 680))
  await snap('wide')
  assert.deepEqual(errors, [])
  console.log('Desktop controls, private storage, restart & deletion OK')
} finally {
  await app?.close()
  rmSync(dir, { recursive: true, force: true })
}
