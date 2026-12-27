import { rate, samplesPerFrame, SpeechGate, type SpeechEvents } from './vad'

// Keep the worklet in the renderer bundle. A zero-filled output prevents mic playback.
const processor = `
class Capture extends AudioWorkletProcessor {
  buffer = new Float32Array(${samplesPerFrame})
  offset = 0
  process(inputs) {
    const channel = inputs[0]?.[0]
    if (channel) for (let i = 0; i < channel.length; i++) {
      this.buffer[this.offset++] = channel[i]
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer, [this.buffer.buffer])
        this.buffer = new Float32Array(${samplesPerFrame})
        this.offset = 0
      }
    }
    return true
  }
}
registerProcessor('awy-capture', Capture)
`

type MicrophoneEvents = SpeechEvents & { onError: (message: string) => void }

export class Microphone {
  private readonly events: MicrophoneEvents
  private generation = 0
  private stream?: MediaStream
  private context?: AudioContext
  private node?: AudioWorkletNode

  constructor(events: MicrophoneEvents) {
    this.events = events
  }

  async start(): Promise<void> {
    this.stop()
    const generation = this.generation
    const lost = () => {
      if (generation !== this.generation) return
      this.stop()
      this.events.onError('麦克风连接中断，请检查设备后重新开启。')
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      if (generation !== this.generation) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      this.stream = stream
      stream.getAudioTracks().forEach((t) => {
        t.onended = lost
      })
      const context = (this.context = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' }))
      if (context.sampleRate !== rate) throw new DOMException('', 'NotSupportedError')
      const url = URL.createObjectURL(new Blob([processor], { type: 'text/javascript' }))
      try {
        await context.audioWorklet.addModule(url)
      } finally {
        URL.revokeObjectURL(url)
      }
      if (generation !== this.generation) return
      const node = (this.node = new AudioWorkletNode(context, 'awy-capture', {
        channelCount: 1,
        channelCountMode: 'explicit',
      }))
      node.onprocessorerror = lost
      const gate = new SpeechGate(this.events)
      node.port.onmessage = ({ data }) => {
        if (generation === this.generation) gate.accept(data)
      }
      context.createMediaStreamSource(stream).connect(node)
      node.connect(context.destination)
      await context.resume()
    } catch (error) {
      if (generation !== this.generation) return
      this.stop()
      const message =
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? '请在系统隐私设置中允许 AWY 使用麦克风。'
          : error instanceof DOMException && error.name === 'NotSupportedError'
            ? '麦克风不支持 16 kHz 采样率，请更换音频设备。'
            : '麦克风无法启动，请检查设备、权限和音频设置。'
      this.events.onError(message)
      throw new Error(message)
    }
  }

  stop() {
    this.generation++
    this.stream?.getTracks().forEach((t) => t.stop())
    this.node?.port.close()
    this.node?.disconnect()
    void this.context?.close().catch(() => {})
    this.stream = this.node = this.context = undefined
    this.events.onLevel?.(0)
  }
}

export function listVoices(): SpeechSynthesisVoice[] {
  return (globalThis.speechSynthesis?.getVoices() ?? [])
    .filter((v) => v.localService && /^(zh|cmn)([-_]|$)/i.test(v.lang))
    .sort((a, b) => voiceRank(b) - voiceRank(a))
}
function voiceRank(v: SpeechSynthesisVoice): number {
  if (/ting[- ]?ting|婷婷/i.test(v.name)) return 3
  if (/CN|Hans/i.test(v.lang)) return 2
  return 1
}

type SpeakerEvents = {
  onStart?: () => void
  onEnd?: () => void
  onError?: (message: string) => void
}

export class Speaker {
  private readonly events: SpeakerEvents
  private queue: Array<{ text: string; voice?: string }> = []
  private current?: SpeechSynthesisUtterance
  private watchdog?: ReturnType<typeof setTimeout>
  private waiting?: ReturnType<typeof setTimeout>

  constructor(events: SpeakerEvents = {}) {
    this.events = events
    listVoices() // Chromium populates the voice list asynchronously on first access.
  }

  get speaking() {
    return !!this.current || !!this.waiting
  }

  push(text: string, voice?: string) {
    if (!text.trim()) return
    this.queue.push({ text: text.trim(), voice })
    if (!this.speaking) this.play(true)
  }

  private play(first: boolean, attempts = 0) {
    clearTimeout(this.watchdog)
    this.current = undefined
    const item = this.queue[0]
    if (!item) {
      this.events.onEnd?.()
      return
    }
    const voices = listVoices()
    const chosen = voices.find((v) => v.voiceURI === item.voice || v.name === item.voice) || voices[0]
    if (!chosen || !globalThis.SpeechSynthesisUtterance) {
      if (attempts < 12) {
        this.waiting = setTimeout(() => {
          this.waiting = undefined
          this.play(first, attempts + 1)
        }, 100)
      } else {
        this.stop()
        this.events.onError?.('未找到本地中文声音，请在系统中安装普通话语音。')
      }
      return
    }
    this.queue.shift()
    const line = (this.current = new SpeechSynthesisUtterance(item.text))
    line.lang = chosen.lang
    line.voice = chosen
    line.onstart = () => {
      if (line === this.current && first) this.events.onStart?.()
    }
    line.onend = () => {
      if (line === this.current) this.play(false)
    }
    const failed = () => {
      if (line !== this.current) return
      this.stop()
      this.events.onError?.('语音播放失败，试试其他系统声音。')
    }
    line.onerror = failed
    this.watchdog = setTimeout(failed, 30000)
    try {
      if (!globalThis.speechSynthesis) return failed()
      globalThis.speechSynthesis.speak(line)
    } catch {
      failed()
    }
  }

  stop() {
    clearTimeout(this.watchdog)
    clearTimeout(this.waiting)
    this.waiting = undefined
    this.queue = []
    this.current = undefined
    globalThis.speechSynthesis?.cancel()
  }
}
