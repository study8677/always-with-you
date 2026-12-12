import { defaults, type Settings } from './shared'
import { endpoint } from './perception/model'

export function updateSettings(current: Settings, changes: Partial<Settings>): Settings {
  const next = { ...current }
  for (const name of Object.keys(defaults) as (keyof Settings)[]) {
    if (!Object.hasOwn(changes, name)) continue
    const v = changes[name]
    if (typeof v !== typeof defaults[name]) throw new Error('设置格式有误。')
    Object.assign(next, { [name]: typeof v === 'string' ? v.trim() : v })
  }
  next.baseUrl = next.baseUrl.replace(/\/+$/, '')
  endpoint(next.baseUrl)
  if (new URL(next.baseUrl).pathname === '/') next.baseUrl += '/v1'
  if (next.baseUrl !== current.baseUrl && !changes.apiKey) next.apiKey = ''
  if (
    !['balanced', 'lively', 'quiet'].includes(next.frequency) ||
    !Number.isInteger(next.sampleSeconds) ||
    next.sampleSeconds < 1 ||
    next.sampleSeconds > 60
  )
    throw new Error('请选择正确的频率，画面采样间隔为 1 至 60 秒。')
  if (!next.name || next.name.length > 12 || !next.style || next.style.length > 80)
    throw new Error('请填写伙伴名字和聊天风格。')
  if (!next.chatModel || !next.visionModel || (next.cloudAsr && !next.asrModel))
    throw new Error('请填好模型名称。')
  return next
}

export function isLocal(url: string) {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)
}
