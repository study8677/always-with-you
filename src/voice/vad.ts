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
  onFrame?: (data: Float32Array) => void
  onEnd: (wav: Uint8Array) => void
  onLevel?: (level: number) => void
}

// For a single sinusoid, x[n-d] + x[n+d] is proportional to x[n].
// Fit that coefficient at two lags to avoid locking onto any one frequency.
// A low residual at both lags is a poor reason to interrupt a conversation.
function isTone(frame: Float32Array) {
  for (const lag of [7, 17]) {
    let power = 0,
      cross = 0,
      sidePower = 0
    for (let i = lag; i < frame.length - lag; i++) {
      const sample = frame[i]
      const sides = frame[i - lag] + frame[i + lag]
      power += sample * sample
      cross += sample * sides
      sidePower += sides * sides
    }
    if (power && sidePower - (cross * cross) / power > 0.01 * power) return false
  }
  return true
}

/** Input frames are owned by the detector. */
export class SpeechGate {
  private frames: Float32Array[] = []
  private state: 'idle' | 'recording' | 'awaiting-pause' = 'idle'
  private floor = 0.003
  private consecutive = 0
  private onsetPeak = 0
  private ticks = 0
  private readonly events: SpeechEvents

  constructor(events: SpeechEvents) {
    this.events = events
  }

  accept(frame: Float32Array) {
    if (!frame.length) return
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
        return
      }
      let correlation = 0
      for (let i = 1; i < frame.length; i++) correlation += frame[i] * frame[i - 1]
      // Uncorrelated bursts and rapidly decaying impacts can exceed the
      // volume threshold. Only screen the onset, never clip a quiet syllable.
      if (
        Math.abs(correlation) < 0.22 * energy ||
        isTone(frame) ||
        (this.consecutive && rms < 0.5 * this.onsetPeak)
      ) {
        this.consecutive = 0
        return
      }
      this.onsetPeak = this.consecutive ? Math.max(rms, this.onsetPeak) : rms
      if (++this.consecutive >= 3) {
        this.state = 'recording'
        this.consecutive = 0
        this.events.onStart()
        if (this.events.onFrame) for (const f of this.frames) this.events.onFrame(f)
      }
      return
    }
    if (this.state === 'recording') this.events.onFrame?.(frame)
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

// 20 ms at 16 kHz -> 20 ms signed little-endian 24 kHz PCM.
export function realtimePcm(frame: Float32Array) {
  const bytes = new Uint8Array(Math.floor((frame.length * 3) / 2) * 2)
  const out = new DataView(bytes.buffer)
  for (let i = 0; i < bytes.length / 2; i++) {
    const x = (i * 2) / 3,
      j = Math.floor(x)
    const s = frame[j] + (x - j) * ((frame[j + 1] ?? frame[j]) - frame[j])
    out.setInt16(2 * i, Math.max(-32768, Math.min(32767, Math.round(s * 32768))), true)
  }
  return bytes
}
