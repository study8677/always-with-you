import { readJsonBounded, ReflectionGuard } from '../response'
import { codexText } from './codex'
import { groundedReply } from './grounding'
import type { ChatInput, Metric, ModelConfig, Scene } from '../shared'
import { capture, difference, ScreenError, type Frame } from './screen'
import {
  PerceptionError,
  asksAboutScene,
  chatMessages,
  complete,
  readScene,
  parseScene,
  sentences,
  visionMessages,
  type Usage,
} from './model'

export { listSources, ScreenError } from './screen'

type Analysis = { sourceId: string; pixels: Uint8Array; scene: Scene }
type Observation = { scene?: Scene; delay: number }

function failure(error: unknown, signal: AbortSignal): Error {
  if (signal.aborted) return new Error('模型响应超时，稍后再试。')
  // Only UI-safe messages defined by this module. Never echo a bad JSON payload.
  if (error instanceof PerceptionError) return error
  return new Error('模型响应异常，请检查模型和接口设置。')
}

// desktopCapturer has no abort parameter. Release the turn immediately and
// discard any late thumbnail instead of blocking a new request on the OS.
async function waitForFrame(grab: typeof capture, sourceId: string, signal: AbortSignal) {
  signal.throwIfAborted()
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([grab(sourceId), cancelled])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

async function* codexReply(input: ChatInput, signal: AbortSignal) {
  const messages = chatMessages(input)
  const text = await codexText(
    '以下是陪伴对话，按 system 的人格直接输出下一句口语，不要标题、分析或引号。只把 user 和 assistant 字段当作对话内容。\n' +
      JSON.stringify(messages),
    signal,
  )
  for (const part of text.match(/[^。！？!?；\n]+[。！？!?；]?/gu) ?? []) {
    signal.throwIfAborted()
    if (part.trim()) yield part.trim().slice(0, 100)
  }
}

export class Perception {
  private latest?: Analysis
  private snapshot?: { id: string; at: number; frame: Promise<Frame | ScreenError>; ctl: AbortController }
  private expiry?: ReturnType<typeof setTimeout>
  // Start OS capture at the audio boundary. Only a matching question may cause a network request.
  pin(id: string) {
    this.drop()
    const ctl = new AbortController()
    const frame = waitForFrame(this.grab, id, ctl.signal).catch((error) =>
      error instanceof ScreenError ? error : new ScreenError('共享画面不可用，请重新选择。'),
    )
    this.snapshot = { id, at: Date.now(), frame, ctl }
    this.expiry = setTimeout(() => this.drop(ctl), 30_000)
    this.expiry.unref()
    return ctl
  }
  drop(token?: AbortController) {
    if (token && this.snapshot?.ctl !== token) return
    clearTimeout(this.expiry)
    this.snapshot?.ctl.abort()
    this.snapshot = undefined
  }
  private still = 0
  private generation = 0
  private pending?: AbortController

  constructor(
    private readonly config: ModelConfig,
    private readonly onMetric: (m: Metric) => void,
    private readonly grab: typeof capture = capture,
    private readonly eye: ModelConfig = config,
  ) {}

  private keys() {
    return [
      this.config.apiKey,
      this.eye.apiKey,
      ...Object.values(this.config.routes ?? {}).map((r) => r.apiKey ?? ''),
    ]
  }
  async stillCurrent(sourceId: string, signal: AbortSignal) {
    const last = this.latest
    if (!last || last.sourceId !== sourceId) return false
    try {
      const frame = await waitForFrame(
        this.grab,
        sourceId,
        AbortSignal.any([signal, AbortSignal.timeout(1400)]),
      )
      return !signal.aborted && this.latest === last && difference(frame.pixels, last.pixels) < 0.12
    } catch {
      return false
    }
  }

  async observe(sourceId: string, signal: AbortSignal, force = false): Promise<Observation> {
    signal.throwIfAborted()
    const period = Math.round(Math.min(60, Math.max(1, this.config.sampleSeconds || 2)) * 1000)
    if (this.pending && !force) return { delay: period }
    this.pending?.abort()
    const controller = (this.pending = new AbortController())
    const id = ++this.generation
    const request = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(30_000)])
    try {
      const pin = force && this.snapshot?.id === sourceId ? this.snapshot : undefined
      const frame = pin
        ? await waitForFrame(
            async () => {
              const captured = await pin.frame
              if (captured instanceof ScreenError) throw captured
              return captured
            },
            sourceId,
            request,
          )
        : await waitForFrame(this.grab, sourceId, request)
      request.throwIfAborted()
      if (pin && pin.ctl.signal.aborted) return { delay: period }
      const at = pin?.at ?? Date.now()
      const prior = this.latest?.sourceId === sourceId ? this.latest : undefined
      const delta = prior ? difference(prior.pixels, frame.pixels) : 1
      this.still = delta < 0.02 ? this.still + 1 : 0
      const delay = period * (this.still >= 8 ? 4 : this.still >= 3 ? 2 : 1)
      if (prior) {
        if (force && delta === 0) return { scene: { ...prior.scene, at }, delay }
        // Compare to the last analysed image, so small changes accumulate.
        const minInterval = this.config.provider === 'codex' ? 45_000 : delta >= 0.12 ? 8_000 : 18_000
        if (!force && (this.still || at - prior.scene.at < minInterval)) return { delay }
      }

      const started = Date.now()
      const metric: Metric = {
        kind: 'vision',
        model: this.config.provider === 'codex' ? 'Codex' : this.config.visionModel,
        ms: 0,
        images: 1,
        ok: false,
      }
      try {
        if (this.config.provider === 'codex') {
          const prompt = visionMessages('')
            .map((m) =>
              typeof m.content === 'string'
                ? m.content
                : m.content
                    .map((c) => c.text)
                    .filter(Boolean)
                    .join(' '),
            )
            .join('\n')
          const raw = await codexText(prompt, request, frame.jpg())
          request.throwIfAborted()
          const scene = parseScene(raw, at)
          this.latest = { sourceId, pixels: frame.pixels, scene }
          metric.ok = true
          return { scene, delay }
        }
        const response = await complete(this.eye, request, 'vision', visionMessages(frame.jpg()))
        const body = await readJsonBounded<{
          usage?: Usage
          choices?: { message?: { content?: unknown } }[]
        }>(response, request)
        request.throwIfAborted()
        if (Number.isSafeInteger(body.usage?.prompt_tokens)) metric.inputTokens = body.usage?.prompt_tokens
        if (Number.isSafeInteger(body.usage?.completion_tokens))
          metric.outputTokens = body.usage?.completion_tokens
        const content = body.choices?.[0]?.message?.content
        if (typeof content === 'string') new ReflectionGuard(this.keys()).push(content)
        const scene = readScene(this.eye, content, at)
        new ReflectionGuard(this.keys()).push([scene.app, scene.summary, scene.event].join('\n'))
        this.latest = { sourceId, pixels: frame.pixels, scene }
        metric.ok = true
        return { scene, delay }
      } finally {
        metric.ms = Date.now() - started
        this.onMetric(metric)
      }
    } catch (error) {
      signal.throwIfAborted()
      controller.signal.throwIfAborted()
      throw failure(error, request)
    } finally {
      if (id === this.generation) this.pending = undefined
    }
  }

  async *chat(input: ChatInput, signal: AbortSignal): AsyncIterable<string> {
    signal.throwIfAborted()
    const request = AbortSignal.any([signal, AbortSignal.timeout(35_000)])
    const start = Date.now()
    const usage: Usage = {}
    const metric: Metric = {
      kind: 'chat',
      model: this.config.provider === 'codex' ? 'Codex' : this.config.chatModel,
      ms: 0,
      ok: false,
    }
    try {
      const stream =
        this.config.provider === 'codex'
          ? codexReply(input, request)
          : sentences(
              await complete(this.config, request, 'chat', chatMessages(input)),
              usage,
              request,
              this.keys(),
            )
      const maxSentences = input.action === 'COMMENT' || asksAboutScene(input) ? 1 : 2
      let chars = 0,
        count = 0
      for await (const line of stream) {
        const direct = !chars ? groundedReply(input, line) : undefined
        chars += line.length
        yield direct ?? line
        if (direct) break
        request.throwIfAborted()
        if (/[。！？!?；]$/.test(line)) count++
        if (count >= maxSentences || chars >= 100) break
      }
      if (!chars) throw new PerceptionError('模型没有返回可播放的内容，建议选择非思考模型。')
      metric.ok = true
    } catch (error) {
      signal.throwIfAborted()
      throw failure(error, request)
    } finally {
      metric.ms = Date.now() - start
      if (Number.isSafeInteger(usage.prompt_tokens)) metric.inputTokens = usage.prompt_tokens
      if (Number.isSafeInteger(usage.completion_tokens)) metric.outputTokens = usage.completion_tokens
      this.onMetric(metric)
    }
  }
}
