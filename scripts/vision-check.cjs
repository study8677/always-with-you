// Synthetic pixels from a hidden Electron window only. No desktop capture or API keys.
require('tsx/cjs')
const { app, BrowserWindow } = require('electron')
const { Perception } = require('../src/perception/index.ts')
const { fromImage } = require('../src/perception/screen.ts')
const { InteractionPolicy } = require('../src/runtime/policy.ts')
const assert = require('node:assert/strict')

app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      width: 896,
      height: 560,
      show: false,
      useContentSize: true,
      webPreferences: { backgroundThrottling: false },
    })
    const model = 'qwen3-vl:2b'
    const config = {
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      visionModel: model,
      chatModel: 'qwen2.5:1.5b',
      sampleSeconds: 2,
    }
    const check = new Perception(config, console.log, async () =>
      fromImage(await win.webContents.capturePage()),
    )
    const signal = AbortSignal.timeout(75000)
    const policy = new InteractionPolicy()
    const show = async (body) => {
      await win.loadURL(
        'data:text/html;charset=utf-8,' +
          encodeURIComponent(`<html lang="zh"><meta charset="utf-8"><body style="font:32px system-ui;background:#081836;color:#fcc977;text-align:center;padding:40px">
    ${body}</body></html>`),
      )
      await win.webContents.executeJavaScript(
        'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
      )
    }
    await show('<p>随笔</p><h1>初秋</h1><p>早晨的阳光落在窗前，楼下的叶子渐渐黄了。</p><p>1 / 17</p>')
    const idle = await check.observe('fixture', signal)
    const quiet = policy.decide(idle.scene, 'balanced', false, Date.now())
    console.log(idle.scene, quiet)
    assert.equal(quiet.action, 'SILENCE')
    await show('<p>5v5 · 排位赛</p><h1>胜利 VICTORY</h1><h2>17 : 13</h2><p>本局结束</p>')
    const { scene } = await check.observe('fixture', signal, true)
    const decision = policy.decide(scene, 'balanced', false, Date.now())
    console.log(scene, decision)
    assert.match(scene.summary + scene.event, /胜|赢|victory/i, 'Expected the win to be recognised')
    assert.equal((await check.observe('fixture', signal)).scene, undefined)
    assert.equal(decision.action, 'COMMENT')
    for (const action of [decision.action, 'RESPOND']) {
      const input = {
        scene,
        name: '小雨',
        style: '轻松自然',
        action,
        text: action === 'COMMENT' ? '' : '这局结果怎么样？',
        recent: [],
        memories: [],
      }
      const start = Date.now()
      let text = ''
      for await (const line of check.chat(input, signal)) {
        console.log(action, Date.now() - start, 'ms', line)
        text += line
      }
      assert.ok(text.trim())
    }
    win.destroy()
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
