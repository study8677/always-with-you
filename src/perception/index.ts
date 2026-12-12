import { groundedReply } from './grounding'
import type { ChatInput, Metric, ModelConfig, Scene } from '../shared'
import { capture, difference } from './screen'
import {
  PerceptionError,
  asksAboutScene,
  chatMessages,
  complete,
  readScene,
  sentences,
  visionMessages,
  type Usage,
} from './model'

export { listSources } from './screen'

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

export class Perception {
  private latest?: Analysis
  private still = 0
  private generation = 0
  private pending?: AbortController

  constructor(
    private readonly config: ModelConfig,
    private readonly onMetric: (m: Metric) => void,
    private readonly grab: typeof capture = capture,
  ) {}

  async observe(sourceId: string, signal: AbortSignal, force = false): Promise<Observation> {
    signal.throwIfAborted()
    const period = Math.round(Math.min(60, Math.max(1, this.config.sampleSeconds || 2)) * 1000)
    if (this.pending && !force) return { delay: period }
    this.pending?.abort()
    const controller = (this.pending = new AbortController())
    const id = ++this.generation
    const request = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(30_000)])
    try {
      const frame = await waitForFrame(this.grab, sourceId, request)
      request.throwIfAborted()
      const at = Date.now()
      const prior = this.latest?.sourceId === sourceId ? this.latest : undefined
      const delta = prior ? difference(prior.pixels, frame.pixels) : 1
      this.still = delta < 0.02 ? this.still + 1 : 0
      const delay = period * (this.still >= 8 ? 4 : this.still >= 3 ? 2 : 1)
      if (prior) {
        if (force && delta === 0) return { scene: { ...prior.scene, at }, delay }
        // Compare to the last analysed image, so small changes accumulate.
        const minInterval = delta >= 0.12 ? 8_000 : 18_000
        if (!force && (this.still || at - prior.scene.at < minInterval)) return { delay }
      }

      const metric: Metric = { kind: 'vision', model: this.config.visionModel, ms: 0, images: 1, ok: false }
      try {
        const response = await complete(this.config, request, 'vision', visionMessages(frame.jpg()))
        const body = await response.json()
        request.throwIfAborted()
        if (Number.isSafeInteger(body.usage?.prompt_tokens)) metric.inputTokens = body.usage.prompt_tokens
        if (Number.isSafeInteger(body.usage?.completion_tokens))
          metric.outputTokens = body.usage.completion_tokens
        const scene = readScene(this.config, body.choices?.[0]?.message?.content, at)
        this.latest = { sourceId, pixels: frame.pixels, scene }
        metric.ok = true
        return { scene, delay }
      } finally {
        metric.ms = Date.now() - at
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
    const metric: Metric = { kind: 'chat', model: this.config.chatModel, ms: 0, ok: false }
    try {
      const response = await complete(this.config, request, 'chat', chatMessages(input))
      const maxSentences = input.action === 'COMMENT' || asksAboutScene(input) ? 1 : 2
      let chars = 0,
        count = 0
      for await (const line of sentences(response, usage, request)) {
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
