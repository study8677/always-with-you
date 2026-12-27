// Count decoded HTTP body bytes, including ignored SSE comments and usage records.
export async function* boundedBytes(response: Response, limit: number, signal: AbortSignal) {
  if (!response.body) throw Error('服务没有返回内容。')
  const reader = response.body.getReader()
  const cancel = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    if (Number(response.headers.get('content-length')) > limit) throw Error('服务响应过长。')
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return
      limit -= value.byteLength
      if (limit < 0) throw Error('服务响应过长。')
      yield value
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

export async function readJsonBounded<T>(response: Response, signal: AbortSignal): Promise<T> {
  const decoder = new TextDecoder()
  let text = ''
  for await (const chunk of boundedBytes(response, 1_000_000, signal))
    text += decoder.decode(chunk, { stream: true })
  try {
    return JSON.parse(text + decoder.decode())
  } catch {
    throw Error('服务响应格式异常。')
  }
}

// Withhold only the suffix that could still be a credential. Reject long keys
// early, before punctuation, markup stripping, IPC or a sentence length limit.
export class ReflectionGuard {
  private pending = ''
  private readonly tokens: string[]
  constructor(keys: string[]) {
    const tokens = new Set<string>()
    for (const key of keys) {
      if (!key) continue
      tokens.add(key.slice(0, 24))
      if (key.length > 24) tokens.add(key.slice(-24))
    }
    this.tokens = [...tokens]
  }
  push(delta: string) {
    const raw = this.pending + delta
    let keep = 0
    for (const token of this.tokens) {
      if (raw.includes(token)) throw Error('服务返回了异常内容。')
      for (let i = Math.min(token.length - 1, raw.length); i > keep; i--)
        if (raw.endsWith(token.slice(0, i))) {
          keep = i
          break
        }
    }
    this.pending = raw.slice(raw.length - keep)
    return raw.slice(0, raw.length - keep)
  }
  finish() {
    const tail = this.pending
    this.pending = ''
    return tail
  }
}
