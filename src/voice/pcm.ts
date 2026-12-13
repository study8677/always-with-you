// Browser audio clock, independent of main-thread callbacks and HTTP chunk boundaries.
export class PcmPlayer {
  private context?: AudioContext
  private end = 0
  private sources = new Set<AudioBufferSourceNode>()
  private final = false
  private seq = 0
  private started = false
  constructor(private state: (active: boolean, seq: number) => void) {}
  push(seq: number, chunk: Uint8Array, done: boolean) {
    this.seq = seq
    this.final = done
    if (chunk.length) {
      const ctx = (this.context ??= new AudioContext())
      if (ctx.state === 'suspended') void ctx.resume()
      const buffer = ctx.createBuffer(1, chunk.length / 2, 24000)
      const out = buffer.getChannelData(0)
      const data = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      for (let i = 0; i < out.length; i++) out[i] = data.getInt16(i * 2, true) / 32768
      const node = ctx.createBufferSource()
      node.buffer = buffer
      node.connect(ctx.destination)
      const at = Math.max(this.end, ctx.currentTime + 0.015)
      this.end = at + buffer.duration
      this.sources.add(node)
      node.onended = () => {
        if (this.sources.delete(node)) this.check()
      }
      node.start(at)
      if (!this.started) {
        this.started = true
        this.state(true, seq)
      }
    }
    this.check()
  }
  private check() {
    if (this.final && !this.sources.size) {
      this.final = this.started = false
      this.state(false, this.seq)
    }
  }
  stop() {
    this.final = this.started = false
    this.end = 0
    for (const node of this.sources) {
      node.onended = null
      node.stop()
      node.disconnect()
    }
    this.sources.clear()
    if (this.context?.state === 'running') void this.context.suspend()
  }
}
