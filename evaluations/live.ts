// Opt-in local provider check. Synthetic events only. No user settings, files or devices.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Perception } from '../src/perception'
import { Runtime, type RuntimeHooks } from '../src/runtime'
import { defaults } from '../src/shared'
import type { Metric, Scene } from '../src/shared'

async function run() {
  const dir = mkdtempSync(join(tmpdir(), 'awy-live-'))
  const db = join(dir, 'memory.sqlite')
  const metrics: Metric[] = []
  const errors: string[] = []
  let interruptedDone!: () => void
  const interruption = new Promise<void>((resolve) => {
    interruptedDone = resolve
  })
  const provider = new Perception(
    {
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      visionModel: '',
      chatModel: process.argv[2] || 'qwen2.5:1.5b',
      sampleSeconds: 2,
    },
    (metric) => {
      metrics.push(metric)
      if (metrics.length === 4) interruptedDone()
    },
  )

  const scene: Scene = {
    app: '游戏',
    summary: '比赛结算，赢了最后一局',
    event: '胜利',
    at: 0,
    confidence: 0.95,
    importance: 0.9,
    focused: false,
  }
  let screen: Scene | undefined
  let interrupt = false
  let bargeTimer: NodeJS.Timeout | undefined
  let signal: AbortSignal | undefined
  const hooks: RuntimeHooks = {
    chat(input, abort) {
      if (interrupt) {
        signal = abort
        // A one-line answer may be entirely buffered by the first TTS chunk.
        // Interrupt the real request while it is still awaiting its first token.
        bargeTimer = setTimeout(() => current?.speechStart(), 35)
      }
      if (input.text.includes('位置')) assert.ok(input.memories.includes('我喜欢玩辅助'))
      return provider.chat(input, abort)
    },
    freshScene: async () => screen,
    speak(sentence) {
      console.log('生成短句', sentence)
      return false
    },
    changed() {},
    stopAudio() {},
    error(message) {
      console.error(message)
      errors.push(message)
    },
    log(type, detail) {
      if (type === 'INTERACTION_DECIDED' || type === 'FIRST_SENTENCE') console.log(type, detail)
    },
  }
  const prefs = { ...defaults, remember: true, frequency: 'balanced' as const }
  let current: Runtime | undefined
  try {
    current = new Runtime(db, hooks)
    current.start(prefs)
    await current.onScene({ ...scene, at: Date.now(), focused: true })
    assert.equal(metrics.length, 0)
    screen = { ...scene, at: Date.now() }
    await current.onScene(screen)
    await current.onScene({ ...screen, at: Date.now() })
    assert.equal(metrics.length, 1)
    await current.message('记住，以后叫我小橘。')
    assert.equal(current.memories()[0]?.text, '以后叫我小橘')
    assert.equal(metrics.length, 1)
    await current.message('我喜欢玩辅助。')
    current.close()

    screen = undefined
    current = new Runtime(db, hooks)
    current.start(prefs)
    await current.message('上次我让你怎么叫我来着？')
    assert.match(current.snapshot().lines.at(-1)?.text ?? '', /小橘/)
    assert.equal(metrics.length, 2)
    await current.message('还记得我喜欢玩什么位置吗？')
    assert.equal(metrics.length, 2)
    assert.match(current.snapshot().lines.at(-1)!.text, /你喜欢玩辅助/)
    await current.message('聊聊辅助这个位置吧')
    assert.equal(metrics.length, 3)
    assert.ok(metrics.every((m) => m.ok))
    console.log('请人工检查是否说对偏好和人称', current.snapshot().lines.at(-1)?.text)
    interrupt = true
    await current.message('听我说一句。')
    assert.ok(signal?.aborted)
    assert.equal(current.snapshot().listening, true)
    assert.deepEqual(errors, [])
    let timeout: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        interruption,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('取消后流式请求未关闭')), 3000)
        }),
      ])
    } finally {
      clearTimeout(timeout)
    }
    assert.equal(metrics.at(-1)?.ok, false)
    console.log('已确认本机模型生成、跨实例记忆注入和等待首句期间中止。')
    console.table(metrics)
  } finally {
    clearTimeout(bargeTimer)
    current?.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
