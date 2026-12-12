const { app, BrowserWindow, session } = require('electron')
const { join } = require('node:path')
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
const dir = process.argv.at(-1)
const { transcribe } = require(join(dir, 'asr.cjs'))

app.setPath('userData', dir)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app
  .whenReady()
  .then(async () => {
    setTimeout(() => {
      console.error('Voice smoke timeout')
      app.exit(1)
    }, 45_000)
    session.defaultSession.setPermissionRequestHandler((_, __, reply) => reply(false))
    const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } })
    await window.loadFile(join(dir, 'index.html'))
    const run = (code) => window.webContents.executeJavaScript(code, true)
    const data = readFileSync(join(dir, 'input.wav')).toString('base64')
    const clip = await run(`(async () => {
    const context = new AudioContext()
    const input = context.createBufferSource()
    input.buffer = await context.decodeAudioData(Uint8Array.from(atob('${data}'), c => c.charCodeAt(0)).buffer)
    const virtualMic = context.createMediaStreamDestination()
    input.connect(virtualMic)
    navigator.mediaDevices.getUserMedia = async () => virtualMic.stream
    const speak = speechSynthesis.speak.bind(speechSynthesis)
    speechSynthesis.speak = line => { line.volume = 0.001; speak(line) }
    let start, cancelledAfterMs
    return new Promise((resolve, reject) => {
      const speaker = new Voice.Speaker({
        onStart() {
          start = context.currentTime + 0.2
          input.start(start)
        },
        onEnd() { reject('premature TTS completion') },
        onError: reject
      })
      const mic = new Voice.Microphone({
        onStart() {
          if (!speaker.speaking || !speechSynthesis.speaking) return reject('no concurrent TTS')
          speaker.stop()
          cancelledAfterMs = Math.round((context.currentTime - start) * 1000)
        },
        onEnd(wav) {
          mic.stop()
          context.close()
          resolve({ wav: Array.from(wav), cancelledAfterMs, playing: speechSynthesis.speaking })
        },
        onError: reject
      })
      mic.start().then(() => {
        speaker.push('这一轮应该很快就会被打断。')
        speaker.push('不应该播放的旧语音。')
      }).catch(reject)
    })
  })()`)
    assert.equal(clip.playing, false)
    assert(Number.isFinite(clip.cancelledAfterMs))
    const started = Date.now()
    const text = await transcribe(Uint8Array.from(clip.wav))
    console.log({
      seconds: (clip.wav.length - 44) / 32000,
      text,
      asrMs: Date.now() - started,
      inputToCancelMs: clip.cancelledAfterMs,
    })
    assert.match(text, /比[赛賽]/u)
    // Negative control: without Silero the same Whisper model invented subtitles
    // for a simple tone. Preserve the WAV header and replace only the waveform.
    const tone = Buffer.from(clip.wav)
    tone.fill(0, 44)
    for (let i = 0; i < 6400; i++)
      tone.writeInt16LE(3200 * Math.sin((2 * Math.PI * i * 440) / 16000), 44 + i * 2)
    assert.equal(await transcribe(tone), '')
    console.log('440 Hz tone → no transcription OK')
    await run(`new Promise((resolve, reject) => {
    const speaker = new Voice.Speaker({ onEnd: resolve, onError: reject })
    speaker.push('我听着呢。')
  })`)
    console.log('SpeechSynthesis start → VAD cancel → restart → end OK')
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
