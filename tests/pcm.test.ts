import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { PcmPlayer, PlaybackGate } from '../src/voice/pcm'
import { Speaker, Microphone } from '../src/voice/renderer'

function replace(t: TestContext, object: object, key: string, value: unknown) {
  const before = Object.getOwnPropertyDescriptor(object, key)
  Object.defineProperty(object, key, { configurable: true, value })
  t.after(() => {
    if (before) Object.defineProperty(object, key, before)
    else Reflect.deleteProperty(object, key)
  })
}
test('local barge-in gates both system speech and PCM, including a still-unseen queued sentence', () => {
  const gate = new PlaybackGate()
  assert(gate.accepts(3))
  const ack = gate.interrupt()
  assert(!gate.accepts(3))
  assert(!gate.accepts(4))
  gate.stopped(4)
  assert(!gate.accepts(5))
  gate.stopped(5)
  ack()
  assert(!gate.accepts(4))
  assert(gate.accepts(6))
  assert(gate.accepts(6))
  assert(!gate.accepts(5))
})
test('PCM respects offsets and the audio clock, drains once and re-suspends if stopped during resume', async (t) => {
  const nodes: Array<{ onended: null | (() => void); start: (time: number) => void }> = []
  const states: unknown[] = []
  const values: Float32Array[] = []
  const times: number[] = []
  let resume!: () => void
  let stops = 0,
    suspends = 0
  class Context {
    state = 'suspended'
    currentTime = 1
    resume() {
      return new Promise<void>((done) => {
        resume = () => {
          this.state = 'running'
          done()
        }
      })
    }
    async suspend() {
      suspends++
      this.state = 'suspended'
    }
    createBuffer(channels: number, length: number, hz: number) {
      assert.equal(hz, 24000)
      assert.equal(channels, 1)
      const samples = new Float32Array(length)
      values.push(samples)
      return { getChannelData: () => samples, duration: length / hz }
    }
    createBufferSource() {
      const node = {
        onended: null,
        connect() {},
        start(at: number) {
          times.push(at)
        },
        stop() {
          stops++
        },
        disconnect() {},
      }
      nodes.push(node)
      return node
    }
  }
  replace(t, globalThis, 'AudioContext', Context)
  const pcm = new PcmPlayer((active, seq) => states.push([active, seq]))
  const data = Uint8Array.of(1, 0, 128, 0, 64).subarray(1)
  pcm.push(1, new Uint8Array(1), false)
  pcm.push(1, new Uint8Array(), false)
  assert.equal(nodes.length, 0)
  pcm.push(1, data, false)
  assert.deepEqual([...values[0]], [-1, 0.5])
  pcm.stop()
  resume()
  await Promise.resolve()
  assert.equal(suspends, 1)
  assert.equal(stops, 1)
  assert.equal(nodes[0].onended, null)
  pcm.push(1, data, false)
  assert.equal(nodes.length, 1)
  pcm.push(3, data, false)
  resume()
  await Promise.resolve()
  pcm.push(3, data, false)
  assert(times[2] > times[1])
  pcm.push(3, new Uint8Array(), true)
  nodes[1].onended?.()
  nodes[2].onended?.()
  nodes[2].onended?.()
  pcm.stop()
  assert.equal(suspends, 2)
  assert.deepEqual(states, [
    [true, 1],
    [true, 3],
    [false, 3],
  ])
})
test('hung, missing and throwing speech providers release playback and stale callbacks', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let errors = 0
  let mode = 'hang'
  const lines: SpeechSynthesisUtterance[] = []
  replace(t, globalThis, 'SpeechSynthesisUtterance', class {})
  replace(t, globalThis, 'speechSynthesis', {
    cancel() {},
    getVoices: () => [
      { lang: 'zh-CN', name: 'local', localService: true },
      { lang: 'zh-TW', name: 'other', localService: true },
    ],
    speak(line: SpeechSynthesisUtterance) {
      lines.push(line)
      if (mode === 'throw') throw Error()
    },
  })
  const speaker = new Speaker({ onError: () => errors++ })
  speaker.push('第一句')
  speaker.push('过期')
  t.mock.timers.tick(30000)
  assert(!speaker.speaking)
  assert.equal(lines.length, 1)
  lines[0].onend?.call(lines[0], {} as SpeechSynthesisEvent)
  mode = 'throw'
  speaker.push('下一句')
  assert(!speaker.speaking)
  replace(t, globalThis, 'speechSynthesis', undefined)
  speaker.push('无声音')
  for (let i = 0; i < 12; i++) t.mock.timers.tick(100)
  assert(!speaker.speaking)
  assert.equal(errors, 3)
})
test('microphone rejects driver rate mismatch and releases tracks on worklet failure', async (t) => {
  const errors: string[] = []
  let stops = 0,
    closed = 0
  let hz = 48000
  const track = {
    stop() {
      stops++
    },
    onended: null as null | (() => void),
  }
  replace(t, navigator, 'mediaDevices', {
    getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }),
  })
  replace(
    t,
    globalThis,
    'AudioContext',
    class {
      sampleRate = hz
      audioWorklet = { addModule: async () => {} }
      createMediaStreamSource() {
        return { connect() {} }
      }
      async resume() {}
      async close() {
        closed++
      }
    },
  )
  replace(
    t,
    globalThis,
    'AudioWorkletNode',
    class {
      port = { close() {} }
      connect() {}
      disconnect() {}
    },
  )
  const mic = new Microphone({ onStart() {}, onEnd() {}, onError: (e) => errors.push(e) })
  await assert.rejects(mic.start(), /16 kHz/)
  hz = 16000
  await mic.start()
  track.onended?.()
  track.onended?.()
  assert.equal(stops, 2)
  assert.equal(closed, 2)
  assert.equal(errors.length, 2)
})
