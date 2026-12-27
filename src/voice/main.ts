import { readJsonBounded, ReflectionGuard } from '../response'
import { isLocal } from '../url'
import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { devNull, homedir } from 'node:os'
import { delimiter, join, isAbsolute } from 'node:path'
import { maxWavBytes, rate } from './vad'

export interface TranscribeOptions {
  mode?: 'local' | 'cloud'
  baseUrl?: string
  apiKey?: string
  model?: string
}

function fileReady(file: string, mode: number) {
  if (!isAbsolute(file)) return false
  try {
    accessSync(file, mode)
    return statSync(file).isFile()
  } catch {
    return false
  }
}
function localTools() {
  const home = homedir()
  const data =
    process.platform === 'darwin'
      ? join(home, 'Library/Application Support')
      : process.platform === 'win32'
        ? process.env.APPDATA || join(home, 'AppData/Roaming')
        : process.env.XDG_DATA_HOME || join(home, '.local/share')
  const model = process.env.AWY_WHISPER_MODEL || join(data, 'AWY/models/ggml-small-q5_1.bin')
  const vad = process.env.AWY_WHISPER_VAD || join(data, 'AWY/models/ggml-silero-v6.2.0.bin')
  const cli = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli'
  // A Finder launch does not necessarily inherit the user's shell PATH.
  const paths = process.env.AWY_WHISPER_CLI
    ? [process.env.AWY_WHISPER_CLI]
    : [...(process.env.PATH || '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin']
        .filter(isAbsolute)
        .map((dir) => join(dir, cli))
  const bin = paths.find((path) => fileReady(path, constants.X_OK))
  return bin && fileReady(model, constants.R_OK) && fileReady(vad, constants.R_OK)
    ? { bin, model, vad }
    : null
}

export function localVoiceReady(): boolean {
  return !!localTools()
}

function local(wav: Uint8Array, signal: AbortSignal): Promise<string> {
  const tools = localTools()
  if (!tools) throw new Error('本地语音未就绪，请安装 whisper-cli 并运行 bash scripts/voice-setup.sh。')
  // Without an explicit output base, whisper.cpp 1.9 inherits "-" from stdin
  // and suppresses the console transcript. Never enable file output flags.
  const args = [
    '-m',
    tools.model,
    '-l',
    'zh',
    '--prompt',
    '简体中文。',
    '-nt',
    '-np',
    '--vad',
    '--vad-model',
    tools.vad,
    '-vspd',
    '150',
    '-vp',
    '120',
    '-bs',
    '1',
    '-bo',
    '1',
    '-nf',
    '-of',
    devNull,
    '-f',
    '-',
  ]
  return new Promise((resolve, reject) => {
    // Use stdin. No temp files, shell interpolation, or audio logs.
    const env: NodeJS.ProcessEnv = {}
    for (const key of [
      'SystemRoot',
      'HOME',
      'USERPROFILE',
      'LANG',
      'TMP',
      'TEMP',
      'TMPDIR',
      'LOCALAPPDATA',
      'APPDATA',
    ])
      if (process.env[key]) env[key] = process.env[key]
    const cli = spawn(tools.bin, args, {
      env,
      signal,
      killSignal: 'SIGKILL',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const failed = () => reject(signal.reason || new Error('本地语音识别失败，请检查 whisper-cli 和模型。'))
    cli.on('error', failed)
    cli.stdin.on('error', failed)
    cli.stdout.on('error', failed)
    const chunks: Buffer[] = []
    let size = 0
    cli.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 65536) {
        cli.kill('SIGKILL')
        return failed()
      }
      chunks.push(chunk)
    })
    cli.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks).toString()) : failed()))
    cli.stdin.end(wav)
  })
}

async function remote(wav: Uint8Array, options: TranscribeOptions, signal: AbortSignal): Promise<string> {
  const base = new URL(options.baseUrl || 'https://api.openai.com/v1')
  const localHost = isLocal(base)
  if (
    (base.protocol !== 'https:' && !(localHost && base.protocol === 'http:')) ||
    base.search ||
    base.hash ||
    base.username ||
    base.password
  ) {
    throw new Error('请使用 HTTPS 或本机语音服务地址。')
  }
  const apiKey = options.apiKey?.trim()
  if (!localHost && !apiKey) throw new Error('请先填写语音识别服务的 API 密钥。')
  base.pathname = (base.pathname.replace(/\/+$/, '') || '/v1') + '/audio/transcriptions'
  const model = options.model?.trim() || 'gpt-transcribe'
  const body = new FormData()
  body.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'speech.wav')
  body.append('model', model)
  // The current OpenAI model accepts an array. Legacy compatible services
  // typically use the singular field. OpenAI rejects sending both together.
  body.append(model === 'gpt-transcribe' ? 'languages[]' : 'language', 'zh')
  const response = await fetch(base, {
    method: 'POST',
    signal,
    redirect: 'error',
    body,
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`语音识别服务返回 ${response.status}，请检查服务地址、模型与密钥。`)
  }
  // JSON parser errors can contain excerpts of the response. Do not forward
  // those, or a credential echoed by a proxy, to the UI or conversation.
  const json = await readJsonBounded<{ text?: unknown }>(response, signal).catch(() => null)
  signal.throwIfAborted()
  try {
    if (typeof json?.text !== 'string') throw Error()
    new ReflectionGuard([apiKey ?? '']).push(json.text)
    return json.text
  } catch {
    throw new Error('语音识别服务未返回有效文字。')
  }
}

export function validWav(wav: Uint8Array) {
  if (!(wav instanceof Uint8Array) || wav.length <= 44 || wav.length > maxWavBytes || wav.length % 2)
    return false
  const b = Buffer.from(wav.buffer, wav.byteOffset, 44)
  return (
    b.toString('latin1', 0, 4) === 'RIFF' &&
    b.readUInt32LE(4) === wav.length - 8 &&
    b.toString('latin1', 8, 16) === 'WAVEfmt ' &&
    b.readUInt32LE(16) === 16 &&
    b.readUInt16LE(20) === 1 &&
    b.readUInt16LE(22) === 1 &&
    b.readUInt32LE(24) === rate &&
    b.readUInt32LE(28) === rate * 2 &&
    b.readUInt16LE(32) === 2 &&
    b.readUInt16LE(34) === 16 &&
    b.toString('latin1', 36, 40) === 'data' &&
    b.readUInt32LE(40) === wav.length - 44
  )
}

export async function transcribe(
  wav: Uint8Array,
  options: TranscribeOptions = {},
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted()
  if (!validWav(wav)) {
    throw new Error('录音格式或时长无效。')
  }
  const timeout = AbortSignal.timeout(options.mode === 'cloud' ? 20_000 : 30_000)
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const result = options.mode === 'cloud' ? await remote(wav, options, stop) : await local(wav, stop)
    stop.throwIfAborted()
    return result
      .replace(/\[BLANK_AUDIO\]/gi, '')
      .replace(/\s+/gu, ' ')
      .trim()
  } catch (error) {
    signal?.throwIfAborted()
    if (timeout.aborted) throw new Error('语音识别超时，请再试一次。')
    if (error instanceof TypeError) throw new Error('无法连接语音识别服务，请检查地址与网络。')
    throw error
  }
}
