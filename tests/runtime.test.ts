import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { ChatInput, Prefs, Scene } from '../src/shared'
import { Runtime, type RuntimeHooks } from '../src/runtime'
import { MemoryStore } from '../src/runtime/memory'
import { eventTTL } from '../src/runtime/policy'

const prefs: Prefs = { name: '小雨', style: '松弛', remember: true, frequency: 'balanced' }

function fixture(hooks: Partial<RuntimeHooks> = {}, file = ':memory:') {
  let ms = 0
  const calls: ChatInput[] = []
  const audio: string[] = []
  const errors: string[] = []
  const logs: { event: string; detail?: Record<string, unknown> }[] = []
  const clock = () => 1_800_000_000_000 + ms
  const runtime = new Runtime(
    file,
    {
      chat: async function* (input) {
        calls.push(input)
        yield '第一句。'
        yield '第二句。'
      },
      freshScene: async () => undefined,
      speak: (sentence) => {
        audio.push(sentence)
      },
      stopAudio: () => {
        audio.length = 0
      },
      changed: () => {},
      log: (event, detail) => logs.push({ event, detail }),
      error: (message) => {
        errors.push(message)
      },
      ...hooks,
    },
    clock,
  )
  runtime.start(prefs)
  const frame = (override: Partial<Scene> = {}): Scene => ({
    app: '游戏',
    summary: '正在结算',
    event: '胜利',
    confidence: 0.95,
    importance: 0.9,
    focused: false,
    at: clock(),
    ...override,
  })
  return {
    runtime,
    calls,
    audio,
    logs,
    errors,
    frame,
    at(time: number) {
      ms = time
    },
  }
}

test('晚间场景回放 • 平静、激战、庆祝、重复、切应用和回忆', async (t) => {
  const { runtime, frame, calls, at, logs } = fixture()
  t.after(() => runtime.close())
  const events: (Partial<Scene> & { ms: number; expect: string; text?: string })[] = JSON.parse(
    readFileSync('evaluations/scenarios/evening.json', 'utf8'),
  )
  let app = ''
  for (const { ms, text, expect, ...scene } of events) {
    at(ms)
    const before = calls.length
    app = scene.app ?? app
    if (text) await runtime.message(text)
    else await runtime.onScene(frame({ event: '', ...scene, app }))
    assert.equal(
      logs.filter((log) => log.event === 'INTERACTION_DECIDED').at(-1)?.detail?.action,
      expect,
      String(ms),
    )
    assert.equal(calls.length - before, expect === 'SILENCE' ? 0 : 1, String(ms))
    if (expect !== 'SILENCE') {
      assert.equal(calls.at(-1)?.action, expect)
      assert.equal(calls.at(-1)?.scene?.app, app)
      runtime.playing(true)
      runtime.playing(false)
    }
  }
  assert.equal(calls.length, 5)
  assert.ok(calls[3].memories.includes('我喜欢玩辅助'))
  assert.ok(calls[3].recent.some((line) => line.text.includes('辅助')))
  assert.doesNotMatch(JSON.stringify(logs), /辅助|取得胜利|编辑器|第一句/)
})

test('安静模式只回应，改活跃模式后按独立冷却发言，过期事件不覆盖新场景', async (t) => {
  const { runtime, frame, calls, at } = fixture()
  t.after(() => runtime.close())
  runtime.configure({ ...prefs, frequency: 'quiet' })
  await runtime.onScene(frame())
  assert.equal(calls.length, 0)
  await runtime.message('怎么样？')
  runtime.playing(false)
  runtime.configure({ ...prefs, frequency: 'lively' })
  at(3000)
  await runtime.onScene(frame({ event: '刚说完还在冷却' }))
  assert.equal(calls.length, 1)
  at(15000)
  await runtime.onScene(frame({ event: '通过新关卡', importance: 0.69 }))
  at(16000)
  runtime.playing(false)
  at(54000)
  await runtime.onScene(frame({ event: '通过下一关' }))
  assert.equal(calls.length, 2)
  at(65000)
  const newer = frame({ event: '获得奖励' })
  await runtime.onScene(newer)
  await runtime.onScene(frame({ at: newer.at - 100, event: '迟到结果' }))
  assert.deepEqual(runtime.snapshot().scene, newer)
  at(140000)
  await runtime.onScene(frame({ at: newer.at + 1000, event: '过期结果' }))
  assert.deepEqual(runtime.snapshot().scene, newer)
  assert.equal(calls.length, 3)
})

function gate() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { wait, release }
}

test('用户插话立即停止音频、取消未结束生成并忽略迟到短句', async (t) => {
  const emitted = gate(),
    pending = gate()
  let firstSignal: AbortSignal | undefined
  const { runtime, audio, frame } = fixture({
    async *chat(input, signal) {
      if (input.action === 'COMMENT') {
        firstSignal = signal
        yield '旧句一'
        emitted.release()
        await pending.wait
        yield '旧句二'
      } else yield '新回复'
    },
  })
  t.after(() => runtime.close())
  const firstTurn = runtime.onScene(frame())
  await emitted.wait
  runtime.playing(true)
  assert.deepEqual(audio, ['旧句一'])
  runtime.speechStart()
  assert.ok(firstSignal?.aborted)
  assert.deepEqual(audio, [])
  assert.equal(runtime.snapshot().listening, true)
  assert.equal(runtime.snapshot().speaking, false)
  await firstTurn
  await runtime.message('先听我说')
  pending.release()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(audio, ['新回复'])
  assert.deepEqual(
    runtime.snapshot().lines.map((line) => line.text),
    ['旧句一', '先听我说', '新回复'],
  )
})

test('转写中遇到有意义画面也保持沉默，按需获取最新画面；语音失败可解除倾听', async (t) => {
  const { runtime, frame, calls, at } = fixture({
    freshScene: async (): Promise<Scene> => frame({ app: '浏览器', summary: '在读网页', event: '' }),
  })
  t.after(() => runtime.close())
  runtime.speechStart()
  await runtime.onScene(frame())
  assert.equal(calls.length, 0)
  runtime.speechCancel()
  assert.equal(runtime.snapshot().listening, false)
  runtime.speechStart()
  at(3000)
  await runtime.message('这是哪里？')
  assert.equal(calls[0].scene?.app, '浏览器')
  assert.equal(calls[0].recent.length, 0)
  assert.equal(calls[0].name, prefs.name)
  assert.equal(calls[0].style, prefs.style)
  assert.equal(runtime.snapshot().listening, false)
})

test('用户优先 • 暂停中止取帧，恢复后丢弃迟到画面，结束不接收新消息', async (t) => {
  const pending = gate()
  let aborted = false
  const { runtime, frame, calls, at } = fixture({
    freshScene: async (signal) => {
      signal.addEventListener('abort', () => {
        aborted = true
      })
      await pending.wait
      return frame({ app: '过期' })
    },
  })
  t.after(() => runtime.close())
  const stale = frame()
  const first = runtime.message('看一眼')
  runtime.pause()
  assert.equal(aborted, true)
  assert.equal(runtime.snapshot().thinking, false)
  assert.equal(runtime.snapshot().status, 'paused')
  await first
  await runtime.message('暂停期间')
  await runtime.onScene(frame())
  assert.equal(runtime.snapshot().lines.length, 1)
  at(2000)
  runtime.resume()
  pending.release()
  await runtime.onScene(stale)
  assert.equal(runtime.snapshot().scene, undefined)
  runtime.end()
  await runtime.message('已结束')
  assert.equal(calls.length, 0)
  assert.equal(runtime.snapshot().lines.length, 0)
})

test('模型过慢、画面过期或用户进入激战时不再播报', async (t) => {
  for (const reason of ['expired', 'focused', 'switched']) {
    const pending = gate()
    const { runtime, frame, audio, at } = fixture({
      async *chat() {
        await pending.wait
        yield '过时的点评'
      },
    })
    t.after(() => runtime.close())
    const turn = runtime.onScene(frame())
    at(reason === 'expired' ? eventTTL + 1 : 100)
    if (reason === 'focused') await runtime.onScene(frame({ focused: true }))
    if (reason === 'switched') await runtime.onScene(frame({ app: '编辑器' }))
    pending.release()
    await turn
    assert.deepEqual(audio, [])
    assert.equal(runtime.snapshot().thinking, false)
    assert.equal(runtime.snapshot().lines.length, 0)
  }
})

test('无画面也能聊天，模型错误不会阻断后续交流', async (t) => {
  let n = 0
  const { runtime, errors, audio } = fixture({
    freshScene: async () => {
      throw new Error('没有画面')
    },
    async *chat(input) {
      assert.equal(input.scene, undefined)
      if (++n === 1) throw new Error('无法连接')
      yield '在呢。'
    },
  })
  t.after(() => runtime.close())
  await runtime.message('还在吗')
  assert.equal(errors.length, 1)
  assert.equal(runtime.snapshot().thinking, false)
  await runtime.message('再来一次')
  assert.deepEqual(audio, ['在呢。'])
})

test('SQLite 真实文件重启保留、关闭记忆不写入不召回、删除后重启不再出现', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'awy-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = join(dir, 'test.sqlite')
  const first = fixture({}, db)
  await first.runtime.message('我喜欢玩辅助')
  await first.runtime.message('我喜欢玩辅助！')
  await first.runtime.message('请记住，下次一起看流星')
  await first.runtime.message('今天终于通关了')
  await first.runtime.message('先聊会儿吧')
  await first.runtime.onScene(first.frame({ event: '这是画面绝不能存' }))
  const memories = first.runtime.memories()
  assert.deepEqual(
    memories.map((m) => m.kind),
    ['经历', '约定', '偏好'],
  )
  first.runtime.close()
  const second = fixture({}, db)
  assert.deepEqual(second.runtime.memories(), memories)
  await second.runtime.message('还记得我喜欢玩什么吗')
  assert.ok(second.calls.at(-1)?.memories.includes('我喜欢玩辅助'))
  second.runtime.configure({ ...prefs, remember: false })
  await second.runtime.message('我喜欢玩打野')
  assert.deepEqual(second.calls.at(-1)?.memories, [])
  assert.deepEqual(second.runtime.memories(), memories)
  second.runtime.forget(memories[2].id)
  second.runtime.close()
  const third = fixture({}, db)
  await third.runtime.message('还记得我喜欢玩什么吗')
  assert.ok(!third.calls.at(-1)?.memories.includes('我喜欢玩辅助'))
  assert.deepEqual(third.runtime.memories(), memories.slice(0, 2))
  third.runtime.close()
})

test('只提取有限的用户自述，拒绝敏感项、问句和明确不授权内容，并允许更正称呼与偏好', (t) => {
  const store = new MemoryStore(':memory:')
  t.after(() => store.close())
  for (const line of [
    '不是',
    '你还记得我吗？',
    '别记住这句话',
    '请记住我的密码',
    '我的手机号是 12345678901',
    '我喜欢这首歌，别保存',
    '我喜欢小狗吗',
    '请记住 a@some.org',
    '我喜欢这本书？',
    '记住我的 API Key',
  ]) {
    assert.equal(store.remember(line, 10), false, line)
  }
  for (const line of ['我喜欢下雨', '我现在不喜欢下雨了', '叫我小乔', '以后叫我小雪'])
    store.remember(line, 100)
  assert.deepEqual(
    store.list().map((m) => m.text),
    ['以后叫我小雪', '我现在不喜欢下雨了'],
  )
  assert.deepEqual(store.recall('', '游戏', 200), ['用户的称呼是「小雪」'])
})

test('结束共享即清除画面并中止旧轮，不影响麦克风和下一次无屏幕对话', async (t) => {
  let signal: AbortSignal | undefined
  const { runtime, frame, at, audio } = fixture({
    async *chat(input, abort) {
      if (input.scene) {
        signal = abort
        await new Promise<void>((resolve) => abort.addEventListener('abort', () => resolve()))
        yield '旧画面'
      } else yield '没共享画面也能聊'
    },
  })
  t.after(() => runtime.close())
  const stale = frame()
  const turn = runtime.onScene(stale)
  at(100)
  runtime.clearScene()
  await turn
  assert.ok(signal?.aborted)
  await runtime.onScene(stale)
  assert.equal(runtime.snapshot().scene, undefined)
  runtime.speechStart()
  runtime.clearScene()
  assert.equal(runtime.snapshot().listening, true)
  await runtime.message('继续聊吧')
  assert.deepEqual(audio, ['没共享画面也能聊'])
})

test('即将过期的评论真的超时后，卡住的提供方不妨碍下一轮', { timeout: 2000 }, async (t) => {
  const { runtime, frame, at, audio, logs } = fixture({
    async *chat(input) {
      if (input.action === 'COMMENT') await new Promise(() => {})
      yield '还是可以聊'
    },
  })
  t.after(() => runtime.close())
  const staleSoon = frame()
  at(eventTTL - 10)
  await runtime.onScene(staleSoon)
  assert.equal(runtime.snapshot().thinking, false)
  assert.ok(logs.some((log) => log.event === 'INTERRUPTED' && log.detail?.reason === 'timeout'))
  assert.deepEqual(audio, [])
  await runtime.message('还在吗？')
  assert.deepEqual(audio, ['还是可以聊'])
})

test('合成八小时回放 • 普通画面和持续的同一事件不会定时触发聊天', async (t) => {
  const { runtime, calls, frame, at } = fixture({ speak: () => false })
  t.after(() => runtime.close())
  for (let elapsed = 0; elapsed < 8 * 3_600_000; elapsed += 2000) {
    at(elapsed)
    await runtime.onScene(frame({ event: elapsed < 3_600_000 ? '' : '获得成就' }))
  }
  assert.equal(calls.length, 1)
  for (let i = 0; i < 25; i++) await runtime.message('聊聊天')
  assert.equal(runtime.snapshot().lines.length, 20)
  assert.equal(calls.at(-1)?.recent.length, 8)
  assert.deepEqual(runtime.memories(), [])
})

test('同一共享源的短期事件在切应用后仍可关联，暂停后不再注入', async (t) => {
  const { runtime, calls, frame, at } = fixture()
  t.after(() => runtime.close())
  runtime.configure({ ...prefs, frequency: 'quiet', remember: false })
  await runtime.onScene(frame({ event: '拿到新成就' }))
  at(1000)
  await runtime.onScene(frame({ app: '浏览器', summary: '打开新网页', event: '' }))
  await runtime.message('刚才发生了什么？')
  assert.match(calls[0].scene?.summary ?? '', /打开新网页.*拿到新成就/)
  assert.equal(runtime.snapshot().scene?.summary, '打开新网页')
  assert.deepEqual(calls[0].memories, [])
  runtime.pause()
  runtime.resume()
  at(2000)
  await runtime.onScene(frame({ app: '浏览器', summary: '打开新网页', event: '' }))
  await runtime.message('看到了什么？')
  assert.equal(calls[1].scene?.summary, '打开新网页')
  assert.deepEqual(runtime.memories(), [])
})

test('主动发言只播一句完整的话，逗号分块保留，用户发问可正常多句回复', async (t) => {
  const { runtime, frame, audio } = fixture({
    async *chat() {
      yield '这局，'
      yield '终于拿下了！'
      yield '多说一句。'
    },
  })
  t.after(() => runtime.close())
  await runtime.onScene(frame())
  assert.deepEqual(audio, ['这局，', '终于拿下了！'])
  assert.equal(runtime.snapshot().lines[0].text, '这局，终于拿下了！')
  await runtime.message('多说一点')
  assert.deepEqual(audio, ['这局，', '终于拿下了！', '多说一句。'])
})

test('按需读屏失效时清除上一幕并继续回答同一条用户消息', async (t) => {
  const { runtime, calls, frame } = fixture({
    freshScene: async () => {
      runtime.clearScene(true)
      return undefined
    },
  })
  t.after(() => runtime.close())
  await runtime.onScene(frame({ event: '' }))
  await runtime.message('怎么了？')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].scene, undefined)
  assert.equal(runtime.snapshot().scene, undefined)
})

test('本地称呼确认与查询不调模型，不把问句存成新名字，关闭记忆后走普通对话', async (t) => {
  const { runtime, calls } = fixture()
  t.after(() => runtime.close())
  const answer = () => runtime.snapshot().lines.at(-1)?.text
  await runtime.message('记住，以后叫我小橘。')
  assert.match(answer()!, /叫你小橘/)
  await runtime.message('我叫什么')
  assert.equal(answer(), '小橘呀。')
  await runtime.message('叫我阿明')
  await runtime.message('上次我让你怎么叫我来着？')
  assert.equal(answer(), '阿明呀。')
  assert.equal(calls.length, 0)
  assert.equal(runtime.memories().length, 1)
  runtime.forget(runtime.memories()[0].id)
  await runtime.message('你还记得我叫什么吗')
  assert.equal(answer(), '我还没记下你的称呼。')
  runtime.configure({ ...prefs, remember: false })
  await runtime.message('以后叫我明明')
  assert.equal(calls.length, 1)
  assert.equal(runtime.memories().length, 0)
})
