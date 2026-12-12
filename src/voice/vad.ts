export const rate = 16_000
export const samplesPerFrame = rate / 50 // 20 ms
const maxFrames = (30 * rate) / samplesPerFrame
const pauseFrames = 22 // 440 ms
export const maxWavBytes = 44 + 2 * maxFrames * samplesPerFrame

/** 16-bit mono PCM WAV; pad short interjections with silence for Whisper. */
export function encodeWav(frames: Float32Array[]): Uint8Array {
  const size =
    2 *
    Math.max(
      rate,
      frames.reduce((n, frame) => n + frame.length, 0),
    )
  const bytes = new Uint8Array(44 + size)
  const view = new DataView(bytes.buffer)
  const tag = (offset: number, value: string) => bytes.set(new TextEncoder().encode(value), offset)
  tag(0, 'RIFF')
  view.setUint32(4, size + 36, true)
  tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, size, true)
  let offset = 44
  for (const frame of frames) {
    for (const sample of frame) {
      view.setInt16(offset, Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), true)
      offset += 2
    }
  }
  return bytes
}

export type SpeechEvents = {
  onStart: () => void
  onEnd: (wav: Uint8Array) => void
  onLevel?: (level: number) => void
}

/** A lightweight energy gate. Input frames are owned by the detector. */
export class SpeechGate {
  private frames: Float32Array[] = []
  private state: 'idle' | 'recording' | 'awaiting-pause' = 'idle'
  private floor = 0.003
  private consecutive = 0
  private ticks = 0
  private readonly events: SpeechEvents

  constructor(events: SpeechEvents) {
    this.events = events
  }

  accept(frame: Float32Array) {
    let energy = 0
    for (const sample of frame) energy += sample * sample
    const rms = Math.sqrt(energy / frame.length)
    if (++this.ticks % 4 === 0) this.events.onLevel?.(Math.min(1, rms * 9))
    if (this.state !== 'awaiting-pause') this.frames.push(frame)
    const threshold = Math.max(0.008, this.floor * 3.2)
    if (this.state === 'idle') {
      if (this.frames.length > 15) this.frames.shift()
      if (rms < threshold) {
        this.consecutive = 0
        this.floor = Math.min(0.025, 0.96 * this.floor + 0.04 * rms)
      } else if (++this.consecutive >= 3) {
        this.state = 'recording'
        this.consecutive = 0
        this.events.onStart()
      }
      return
    }
    // Release at a lower threshold to preserve quiet syllables.
    this.consecutive = rms < threshold * 0.65 ? this.consecutive + 1 : 0
    const paused = this.consecutive >= pauseFrames
    // A second start would abort recognition of the clip we just submitted.
    // Drop the tail without buffering it until we hear a complete pause.
    if (this.state === 'awaiting-pause') {
      if (paused) {
        this.state = 'idle'
        this.consecutive = 0
      }
      return
    }
    if (paused || this.frames.length >= maxFrames) {
      const clip = encodeWav(this.frames)
      this.frames = []
      this.state = paused ? 'idle' : 'awaiting-pause'
      if (paused) this.consecutive = 0
      this.events.onEnd(clip)
    }
  }
}
