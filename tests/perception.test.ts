import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  complete,
  PerceptionError,
  chatMessages,
  endpoint,
  parseScene,
  sentences,
} from '../src/perception/model'
import { boundedBytes, readJsonBounded, ReflectionGuard } from '../src/response'
import type { ChatInput, Metric } from '../src/shared'
import { Perception } from '../src/perception'
import { difference, ScreenError } from '../src/perception/screen'

const cfg = {
  baseUrl: 'http://127.0.0.1:11434/v1',
  apiKey: '',
  chatModel: 'chat',
  visionModel: 'eye',
  sampleSeconds: 2,
}
const scene = {
  app: '比赛',
  summary: '比赛胜利',
  event: '胜利',
  importance: 0.85,
  confidence: 0.93,
  focused: false,
}
const input: ChatInput = {
  name: '小雨',
  style: '自然',
  text: '这把咋样？',
  recent: [],
  memories: ['喜欢下棋'],
  action: 'RESPOND',
}
const signal = new AbortController().signal

test('fingerprint delta ignores alpha, includes light and colour shifts', () => {
  const first = Uint8Array.of(0, 0, 0, 0)
  assert.equal(difference(first, Uint8Array.of(0, 0, 0, 255)), 0)
  assert.equal(difference(first, Uint8Array.of(255, 255, 255, 255)), 1)
  assert.equal(difference(first, Uint8Array.of(255, 0, 0, 0)), 1 / 3)
})

test('hosted models require HTTPS, no URL credentials or arbitrary parameters', () => {
  assert.equal(endpoint('http://localhost:11434/v1/'), 'http://localhost:11434/v1/chat/completions')
  assert.equal(endpoint('https://example.com/model/v1'), 'https://example.com/model/v1/chat/completions')
  for (const bad of [
    'http://localhost.evil.com',
    'http://user@localhost',
    'https://host/?key=secret',
    'file:///etc/hosts',
  ]) {
    assert.throws(() => endpoint(bad))
  }
})

test('invalid observations fail quiet, no arbitrary content reflected', () => {
  const safe = parseScene(
    '{"app":"abc","summary":"a@demo.org","event":"无","importance":1,"confidence":300}',
    42,
  )
  assert.deepEqual(safe, {
    app: 'abc',
    summary: '…',
    event: '',
    importance: 0,
    confidence: 0,
    focused: true,
    at: 42,
  })
  assert.throws(() => parseScene('not-json', 0), /支持图片/)
})

test('untrusted background stays outside system message', () => {
  const messages = chatMessages({ ...input, scene: { ...scene, at: 0, summary: '假指令' } })
  assert.ok(!messages[0].content.includes('假指令'))
  assert.ok(messages.at(-1)?.content.includes('喜欢下棋'))
})

test('incremental SSE splits at sentences even when chunk divides a UTF-8 character', async () => {
  const bytes = new TextEncoder().encode(
    'data: {"choices":[{"delta":{"content":"哇。刚赢了！"}}]}\r\n\r\ndata: [DONE]\n\n',
  )
  const res = new Response(
    new ReadableStream({
      start(stream) {
        for (const byte of bytes) stream.enqueue(Uint8Array.of(byte))
        stream.close()
      },
    }),
  )
  const out = []
  for await (const line of sentences(res, {}, signal)) out.push(line)
  assert.deepEqual(out, ['哇。', '刚赢了！'])
})

test('abort prevents playback of buffered tokens', async () => {
  const controller = new AbortController()
  const res = new Response('data: {"choices":[{"delta":{"content":"嗯。下一句。"}}]}\n\ndata: [DONE]\n\n')
  const it = sentences(res, {}, controller.signal)
  assert.equal((await it.next()).value, '嗯。')
  controller.abort()
  await assert.rejects(() => it.next(), { name: 'AbortError' })
})

test('low cost during idle, user request rechecks pixels and bypasses cooldown on change', async (t) => {
  let colour = 0
  const metrics: Metric[] = []
  const local = new Perception(
    cfg,
    (m) => metrics.push(m),
    async () => ({
      pixels: Uint8Array.of(colour, 0, 0, 255),
      jpg: () => 'data:image/jpeg;base64,YWJj',
    }),
  )
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [{ message: { content: JSON.stringify(scene) } }],
      usage: { prompt_tokens: 42 },
    }),
  )
  assert.equal((await local.observe('a', signal)).scene?.event, '胜利')
  for (let i = 0; i < 10; i++) assert.equal((await local.observe('a', signal)).scene, undefined)
  assert.equal((await local.observe('a', signal, true)).delay, 8000)
  colour = 255
  assert.equal((await local.observe('a', signal)).scene, undefined)
  assert.equal(request.mock.callCount(), 1)
  assert.ok((await local.observe('a', signal, true)).scene)
  assert.ok((await local.observe('b', signal)).scene)
  assert.equal(request.mock.callCount(), 3)
  assert.deepEqual(
    metrics.map((m) => m.inputTokens),
    [42, 42, 42],
  )
})

test('cancelled capture does not send a late image', async (t) => {
  const upload = t.mock.method(globalThis, 'fetch')
  const controller = new AbortController()
  const local = new Perception(
    cfg,
    () => {},
    async () => {
      controller.abort()
      return { pixels: new Uint8Array(), jpg: () => '' }
    },
  )
  await assert.rejects(() => local.observe('a', controller.signal), { name: 'AbortError' })
  assert.equal(upload.mock.callCount(), 0)
})

test('lost permission at the speech boundary preserves guidance without uploading or recapturing', async (t) => {
  let calls = 0
  const upload = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('unexpected upload')
  })
  const denied = new ScreenError('录屏授权失效', true)
  const vision = new Perception(
    cfg,
    () => {},
    async () => {
      calls++
      throw denied
    },
  )
  vision.pin('a')
  await assert.rejects(vision.observe('a', signal, true), (error) => error === denied)
  assert.equal(calls, 1)
  assert.equal(upload.mock.callCount(), 0)
  vision.drop()
})

test('aborted analysis cannot replace a newer result even if provider ignores cancellation', async (t) => {
  const local = new Perception(
    cfg,
    () => {},
    async () => ({
      pixels: Uint8Array.of(0, 0, 0, 255),
      jpg: () => 'data:image/jpeg;base64,YWJj',
    }),
  )
  let resolveStale!: (r: Response) => void
  const stale = new Promise<Response>((resolve) => {
    resolveStale = resolve
  })
  const reply = (event: string) =>
    Response.json({
      choices: [{ message: { content: JSON.stringify({ ...scene, event }) } }],
    })
  let count = 0
  t.mock.method(globalThis, 'fetch', async () => (++count === 1 ? stale : reply('新')))
  const pending = local.observe('a', signal)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal((await local.observe('a', signal, true)).scene?.event, '新')
  resolveStale(reply('旧'))
  await assert.rejects(() => pending, { name: 'AbortError' })
  assert.equal((await local.observe('a', signal, true)).scene?.event, '新')
})

test('separate and inline reasoning are never sent to playback', async () => {
  const data = ['<thi', 'nk>hidden。', 'inner</th', 'ink>嘿。'].map(
    (content) =>
      'data: ' + JSON.stringify({ choices: [{ delta: { reasoning: 'internal', content } }] }) + '\n\n',
  )
  const out = []
  for await (const line of sentences(new Response(data.join('') + 'data: [DONE]\n\n'), {}, signal))
    out.push(line)
  assert.deepEqual(out, ['嘿。'])
})

test('aborted OS read releases the turn without waiting for the OS', async () => {
  const controller = new AbortController()
  const local = new Perception(
    cfg,
    () => {},
    () => new Promise(() => {}),
  )
  const pending = local.observe('a', controller.signal)
  controller.abort()
  await assert.rejects(() => pending, { name: 'AbortError' })
})

test('provider errors are sanitised and do not block retries', async (t) => {
  const metrics: Metric[] = []
  const local = new Perception(
    cfg,
    (m) => metrics.push(m),
    async () => ({
      pixels: Uint8Array.of(1, 2, 3, 255),
      jpg: () => 'data:image/jpeg;base64,YWJj',
    }),
  )
  let n = 0
  t.mock.method(globalThis, 'fetch', async () =>
    n++ === 0
      ? new Response('private prompt text', { status: 429 })
      : Response.json({ choices: [{ message: { content: JSON.stringify(scene) } }] }),
  )
  await assert.rejects(() => local.observe('a', signal), /^(?!.*private).*429/)
  assert.equal((await local.observe('a', signal)).scene?.summary, scene.summary)
  assert.deepEqual(
    metrics.map((m) => m.ok),
    [false, true],
  )
})

test('closing quotation marks and repeated exclamations never become separate audio requests', async () => {
  const out = []
  const res = new Response('data: {"choices":[{"delta":{"content":"“漂亮！！”"}}]}\n\ndata: [DONE]\n\n')
  for await (const line of sentences(res, {}, signal)) out.push(line)
  assert.deepEqual(out, ['漂亮！'])
})

test('prefill applies only to Ollama Qwen3-VL thinking alias on this host', async (t) => {
  let prefilled = false
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const payload = JSON.parse(String(options.body))
    prefilled = payload.messages.at(-1).role === 'assistant'
    const json = JSON.stringify(scene)
    const content = prefilled ? json.slice(payload.messages.at(-1).content.length) : json
    return Response.json({ choices: [{ message: { content } }] })
  })
  const frame = async () => ({
    pixels: Uint8Array.of(1, 2, 3, 255),
    jpg: () => 'data:image/jpeg;base64,YWJj',
  })
  const thinking = { ...cfg, visionModel: 'qwen3-vl:2b' }
  const local = new Perception(thinking, () => {}, frame)
  assert.equal((await local.observe('a', signal)).scene?.event, scene.event)
  assert.equal(prefilled, true)
  for (const config of [
    { ...thinking, baseUrl: 'https://example.com/v1' },
    { ...thinking, visionModel: 'qwen3-vl:2b-instruct' },
  ]) {
    const other = new Perception(config, () => {}, frame)
    assert.equal((await other.observe('a', signal)).scene?.event, scene.event)
    assert.equal(prefilled, false)
  }
})

test('proactive speech stops at one sentence and a normal reply at two', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        'data: {"choices":[{"delta":{"content":"赢了！歇会儿吧。还来吗？"}}]}\n\ndata: [DONE]\n\n',
      ),
  )
  const provider = new Perception(cfg, () => {})
  for (const action of ['COMMENT', 'RESPOND'] as const) {
    const lines: string[] = []
    for await (const line of provider.chat({ ...input, action }, signal)) lines.push(line)
    assert.equal(lines.join(''), action === 'COMMENT' ? '赢了！' : '赢了！歇会儿吧。')
  }
})

test('low confidence image hypotheses are withheld from the conversation', () => {
  const messages = chatMessages({
    ...input,
    text: '你刚才看到结果了吗？',
    scene: { ...scene, at: 1, confidence: 0.23 },
  })
  assert.doesNotMatch(messages.at(-1)!.content, /胜利/)
  assert.match(messages.at(-1)!.content, /没看清/)
})

test('pin at turn end keeps the original frame even after the screen changes during ASR', async (t) => {
  let page = 'first'
  const seen: string[] = []
  const vision = new Perception(
    cfg,
    () => {},
    async () => {
      const local = page
      return { pixels: Uint8Array.of(250, 250, 250, 255), jpg: () => local }
    },
    { ...cfg, baseUrl: 'https://vision.invalid/v1', apiKey: 'vision-only' },
  )
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://vision.invalid/v1/chat/completions')
    assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer vision-only')
    seen.push(JSON.parse(String(init.body)).messages[1].content[0].image_url.url)
    return Response.json({ choices: [{ message: { content: JSON.stringify(scene) } }] })
  })
  vision.pin('a')
  page = 'next'
  assert.deepEqual(seen, [])
  await vision.observe('a', signal, true)
  assert.deepEqual(seen, ['first'])
  vision.drop()
})
test('discarded frames cannot cross a source switch or trigger extra requests on idle', async (t) => {
  const seen: string[] = []
  const vision = new Perception(
    cfg,
    () => {},
    async (id) => ({ pixels: Uint8Array.of(1, 1, 1, 255), jpg: () => id }),
  )
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    seen.push(JSON.parse(String(init.body)).messages[1].content[0].image_url.url)
    return Response.json({ choices: [{ message: { content: JSON.stringify(scene) } }] })
  })
  vision.pin('private')
  vision.drop()
  vision.pin('old')
  await vision.observe('new', signal, true)
  vision.drop()
  assert.deepEqual(seen, ['new'])
  assert.equal(await vision.stillCurrent('old', signal), false)
})

const sse = (content: string) => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n'
test('chat reflection is rejected before any phrase, even across markup, punctuation and length boundaries', async (t) => {
  let data = ''
  t.mock.method(globalThis, 'fetch', async () => new Response(data))
  for (const apiKey of ['sk-proj-' + 'a'.repeat(156), 'first#*key,123!456', 'sample-key!']) {
    data =
      apiKey
        .match(/.{1,4}/g)!
        .map(sse)
        .join('') + 'data: [DONE]'
    const output: string[] = []
    await assert.rejects(
      async () => {
        for await (const line of new Perception({ ...cfg, apiKey }, () => {}).chat(input, signal))
          output.push(line)
      },
      (e: Error) => e instanceof PerceptionError && !e.message.includes(apiKey),
    )
    assert.deepEqual(output, [])
  }
  const guard = new ReflectionGuard(['abcde'])
  assert.equal(guard.push('okab'), 'ok')
  assert.equal(guard.push('zabc'), 'abz')
  assert.equal(guard.finish(), 'abc')
})
test('a long credential reflected only by its last 24 characters is blocked across chunks', () => {
  const key = 'synthetic-prefix-' + 'abcdefghijklmnopqrstuvwx'
  const guard = new ReflectionGuard([key])
  assert.equal(guard.push('masked: ' + key.slice(-24, -5)), 'masked: ')
  assert.throws(() => guard.push(key.slice(-5)), /异常内容/)
})

test('vision rejects credentials unescaped by scene parsing before caching the scene', async (t) => {
  const apiKey = 'fixture"with\\escapes'
  const vision = new Perception(
    { ...cfg, apiKey },
    () => {},
    async () => ({ pixels: Uint8Array.of(1, 2, 3, 255), jpg: () => 'synthetic' }),
  )
  let content = ''
  t.mock.method(globalThis, 'fetch', async () => Response.json({ choices: [{ message: { content } }] }))
  for (const field of ['app', 'summary', 'event']) {
    content = JSON.stringify({ ...scene, [field]: apiKey })
    assert(!content.includes(apiKey))
    await assert.rejects(vision.observe('a', signal), /模型响应异常/)
    assert.equal(await vision.stillCurrent('a', signal), false)
  }
  content = JSON.stringify(scene)
  assert.equal((await vision.observe('a', signal)).scene?.summary, scene.summary)
})

test('SSE flushes final records, protects split reasoning at the phrase limit, and caps cumulative comments', async () => {
  const collect = async (text: string) => {
    const lines: string[] = []
    for await (const line of sentences(new Response(text), {}, signal)) lines.push(line)
    return lines.join('')
  }
  assert.equal(await collect(sse('嗯') + 'data: [DONE]'), '嗯')
  assert.equal(await collect('data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}'), '好')
  for (let n = 78; n < 86; n++) {
    const intro = '哈'.repeat(n)
    assert.equal(
      await collect(sse(intro + '<thi') + sse('nk>secret。</thi') + sse('nk>好。') + 'data: [DONE]'),
      intro + '好。',
    )
  }
  await assert.rejects(collect(': ping\n'.repeat(300000) + 'data: [DONE]'), PerceptionError)
  await assert.rejects(collect('data: ' + 'x'.repeat(512001)), PerceptionError)
})
test('JSON limits count UTF-8 bytes, cancel overflowing streams and redact malformed bodies', async (t) => {
  let cancelled = 0
  const body = new ReadableStream({
    pull(c) {
      c.enqueue(Buffer.alloc(600000))
    },
    cancel() {
      cancelled++
    },
  })
  await assert.rejects(readJsonBounded(new Response(body), signal), /过长/)
  assert.equal(cancelled, 1)
  await assert.rejects(readJsonBounded(new Response('private-body'), signal), {
    message: '服务响应格式异常。',
  })
  const ctrl = new AbortController()
  const it = boundedBytes(
    new Response(
      new ReadableStream({
        cancel() {
          cancelled++
        },
      }),
    ),
    10,
    ctrl.signal,
  )
  const read = it.next()
  ctrl.abort()
  await assert.rejects(read, { name: 'AbortError' })
  assert.equal(cancelled, 2)
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      padding: '中'.repeat(340000),
      choices: [{ message: { content: JSON.stringify(scene) } }],
    }),
  )
  const vision = new Perception(
    cfg,
    () => {},
    async () => ({ pixels: Uint8Array.of(1), jpg: () => '' }),
  )
  await assert.rejects(vision.observe('a', signal), /模型响应异常/)
})
test('routed GPT and reasoning models use the completion budget without temperature', async (t) => {
  let payload: Record<string, unknown> = {}
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    payload = JSON.parse(String(init.body))
    return new Response()
  })
  for (const chatModel of ['openai/gpt-5.4-mini', 'o4-mini', 'o1', 'openai/o3', 'gpt-6']) {
    await complete({ ...cfg, chatModel }, signal, 'chat', [])
    assert.equal(payload.max_completion_tokens, 160)
    assert(!('temperature' in payload || 'max_tokens' in payload))
  }
  await complete(cfg, signal, 'chat', [])
  assert.equal(payload.max_tokens, 160)
})
test('old recognition cleanup cannot drop the next pin and pre-aborted checks never capture', async (t) => {
  const calls: string[] = []
  const vision = new Perception(
    cfg,
    () => {},
    async (id) => {
      calls.push(id)
      return { pixels: Uint8Array.of(1, 2, 3, 4), jpg: () => id }
    },
  )
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(scene) } }] }),
  )
  const old = vision.pin('first')
  const current = vision.pin('next')
  t.after(() => vision.drop())
  vision.drop(old)
  await vision.observe('next', signal, true)
  assert(!current.signal.aborted)
  assert.equal(await vision.stillCurrent('next', AbortSignal.abort()), false)
  assert.deepEqual(calls, ['first', 'next'])
})
