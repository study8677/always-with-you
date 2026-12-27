import { services, defaults, type Routes, type Service, type Settings } from './shared'
import { endpoint } from './perception/model'

export function plain(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    !Object.hasOwn(value, '__proto__')
  )
}

export function updateSettings(current: Settings, changes: Partial<Settings>): Settings {
  if (!plain(changes) || Object.keys(changes).some((k) => !Object.hasOwn(defaults, k)))
    throw Error('设置格式有误。')
  const next = { ...current }
  for (const name of Object.keys(defaults) as (keyof Settings)[]) {
    if (name === 'routes' || !Object.hasOwn(changes, name)) continue
    const v = changes[name]
    if (typeof v !== typeof defaults[name]) throw new Error('设置格式有误。')
    if (typeof v === 'string' && v.length > (name === 'baseUrl' ? 500 : name === 'apiKey' ? 2048 : 120))
      throw Error('设置内容过长。')
    Object.assign(next, { [name]: typeof v === 'string' ? v.trim() : v })
  }
  if (
    !['file', 'stream', 'native'].includes(next.voiceMode) ||
    !['api', 'system'].includes(next.ttsMode) ||
    ![next.streamModel, next.ttsModel, next.ttsVoice, next.realtimeModel, next.realtimeVoice].every(
      (v) => v.length && v.length <= 120,
    ) ||
    !(next.ttsSpeed >= 0.5 && next.ttsSpeed <= 2)
  )
    throw Error('请检查声音、语速和模型配置。')
  if (Object.hasOwn(changes, 'routes')) {
    if (!plain(changes.routes) || Object.keys(changes.routes).some((k) => !services.includes(k as Service)))
      throw Error('服务设置格式有误。')
    const routes: Routes = {}
    for (const service of services) {
      const route = changes.routes[service]
      if (!Object.hasOwn(changes.routes, service)) continue
      if (
        !plain(route) ||
        Object.keys(route).some((k) => !['baseUrl', 'apiKey'].includes(k)) ||
        typeof route.baseUrl !== 'string' ||
        route.baseUrl.length > 500 ||
        (route.apiKey !== undefined && (typeof route.apiKey !== 'string' || route.apiKey.length > 2048))
      )
        throw Error('服务设置格式有误。')
      const baseUrl = route.baseUrl.trim().replace(/\/+$/, '')
      endpoint(baseUrl)
      if (/[\\\s]/.test(baseUrl)) throw Error('请检查服务地址。')
      const old = current.routes[service]
      const apiKey =
        route.apiKey === undefined && old?.baseUrl === baseUrl ? old.apiKey : route.apiKey?.trim()
      if (apiKey && !/^[!-~]{1,2048}$/.test(apiKey)) throw Error('独立密钥格式错误。')
      routes[service] = { baseUrl, apiKey }
    }
    next.routes = routes
  }
  if (!['api', 'codex'].includes(next.provider)) throw new Error('请选择连接方式。')
  if (next.provider === 'codex') next.cloudAsr = false
  if (next.apiKey && !/^[!-~]{1,2048}$/.test(next.apiKey))
    throw new Error('API Key 格式不正确，请检查空格或换行。')
  next.baseUrl = next.baseUrl.replace(/\/+$/, '')
  endpoint(next.baseUrl)
  if (/\\/i.test(next.baseUrl) || /\s/.test(next.baseUrl)) throw new Error('请检查 API 服务地址。')
  if (new URL(next.baseUrl).pathname === '/') next.baseUrl += '/v1'
  if (next.baseUrl.length > 500) throw Error('请检查 API 服务地址。')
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
  const publicSettings = JSON.stringify(mask(next))
  for (const key of [next.apiKey, ...Object.values(next.routes).map((r) => r.apiKey)])
    if (key && key.length > 8 && publicSettings.includes(key)) throw Error('请只在密钥栏填写 API Key。')
  return next
}

export { isLocal } from './url'

export function sameRoutes(a: Routes, b: Routes) {
  return services.every((k) => a[k]?.baseUrl === b[k]?.baseUrl && a[k]?.apiKey === b[k]?.apiKey)
}

export function missingRoutes(routes: Routes, saved: Service[]) {
  return services
    .filter((k) => {
      const r = routes[k]
      return r && (!r.baseUrl.trim() || (!r.apiKey?.trim() && !(r.apiKey === undefined && saved.includes(k))))
    })
    .map((k) => ({ asr: '转录', vision: '视觉', realtime: '实时语音', tts: '朗读' })[k])
}

export function mask(c: Settings): Settings {
  const routes: Routes = {}
  for (const name of services) if (c.routes[name]) routes[name] = { baseUrl: c.routes[name]!.baseUrl }
  return { ...c, routes, apiKey: '' }
}
export function destination(c: Settings, service: Service) {
  const route = c.routes[service]
  return route
    ? { baseUrl: route.baseUrl, apiKey: route.apiKey || '' }
    : { baseUrl: c.baseUrl, apiKey: c.apiKey }
}
export function destinations(c: Settings) {
  if (c.provider === 'codex') return '图像、文字与相关记忆 → Codex · ' + (c.mic ? '语音在本机转写' : '仅打字')
  const host = (k: Service) => new URL(destination(c, k).baseUrl).host
  const primary = new URL(c.baseUrl).host
  const voice = host(c.voiceMode === 'native' ? 'realtime' : 'asr')
  if (
    c.cloudAsr &&
    primary === host('vision') &&
    primary === voice &&
    (c.ttsMode !== 'api' || host('tts') === primary)
  ) {
    return '对话、相关记忆、共享画面和开启麦克风后的语音片段发送至 ' + primary
  }
  const list = ['对话与相关记忆 → ' + primary, '共享画面 → ' + host('vision')]
  if (c.voiceMode === 'native') list.push('语音、场景摘要和对话上下文 → ' + host('realtime'))
  else list.push('语音 → ' + (c.cloudAsr ? host('asr') : '本机'))
  if (c.ttsMode === 'api') list.push('朗读文字 → ' + host('tts'))
  return list.join(' · ')
}
