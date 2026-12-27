// A local interruption can precede the first IPC chunk of an old sentence.
// Reject even unseen sequence numbers while waiting for the main process.
export class PlaybackGate {
  private blocked = 0
  private latest = 0
  private waiting = 0
  interrupt() {
    this.waiting++
    this.blocked = Math.max(this.latest, this.blocked)
    return () => {
      this.waiting--
    }
  }
  stopped(seq: number) {
    this.blocked = Math.max(this.blocked, seq)
  }
  accepts(seq: number) {
    if (this.waiting || seq <= this.blocked || seq < this.latest) return false
    this.latest = seq
    return true
  }
}

// Browser audio clock, independent of main-thread callbacks and HTTP chunk boundaries.
export class PcmPlayer {
  private context?: AudioContext
  private end = 0
  private sources = new Set<AudioBufferSourceNode>()
  private final = false
  private seq = 0
  private blocked = 0
  private started = false
  constructor(private state: (active: boolean, seq: number) => void) {}
  push(seq: number, chunk: Uint8Array, done: boolean) {
    if (seq <= this.blocked || seq < this.seq || chunk.length % 2 || (!chunk.length && !done)) return
    const changed = seq !== this.seq
    this.seq = seq
    this.final = done
    if (chunk.length) {
      const ctx = (this.context ??= new AudioContext())
      if (ctx.state === 'suspended')
        void ctx
          .resume()
          .then(() => {
            if (!this.started && ctx.state === 'running') return ctx.suspend()
          })
          .catch(() => {})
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
      if (!this.started || changed) {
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
    this.blocked = this.seq
    this.final = this.started = false
    this.end = 0
    for (const node of this.sources) {
      node.onended = null
      node.stop()
      node.disconnect()
    }
    this.sources.clear()
    if (this.context?.state === 'running') void this.context.suspend().catch(() => {})
  }
}
