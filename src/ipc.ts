import type { Action, Settings } from './shared'
import { plain, updateSettings } from './settings'
import { validWav } from './voice/main'

export function assertSender(event: { sender: unknown; senderFrame: unknown }, web: { mainFrame: unknown }) {
  if (event.sender !== web || !event.senderFrame || event.senderFrame !== web.mainFrame)
    throw Error('请求来源无效。')
}

export function audioOnly(types: unknown) {
  return Array.isArray(types) && types.length === 1 && types[0] === 'audio'
}

export function assertAction(value: unknown, current: Settings): asserts value is Action {
  if (!plain(value)) throw Error('请求格式无效。')
  const only = (...fields: string[]) => Object.keys(value).every((k) => k === 'type' || fields.includes(k))
  const optionalBool = (v: unknown) => v === undefined || typeof v === 'boolean'
  switch (value.type) {
    case 'start':
    case 'pause':
    case 'resume':
    case 'end':
    case 'interrupt':
    case 'speech':
    case 'hide':
    case 'refresh':
    case 'micFailed':
    case 'privacy':
    case 'restoreFrequency':
    case 'quiet':
    case 'cancelProbe':
      if (only()) return
      break
    case 'submit':
    case 'forget':
      if (only('text') && typeof value.text === 'string' && value.text.length <= 2000 && value.text.trim())
        return
      break
    case 'panel':
      if (only('active') && typeof value.active === 'boolean') return
      break
    case 'playing':
      if (
        only('active', 'seq') &&
        typeof value.active === 'boolean' &&
        typeof value.seq === 'number' &&
        Number.isSafeInteger(value.seq) &&
        value.seq >= 0
      )
        return
      break
    case 'samples':
    case 'wav': {
      const samples = value.type === 'samples'
      const field = samples ? 'bytes' : 'wav'
      const data = value[field]
      if (
        only(field) &&
        data instanceof Uint8Array &&
        data.buffer instanceof ArrayBuffer &&
        (samples ? data.length >= 2 && data.length <= 48000 && data.length % 2 === 0 : validWav(data))
      )
        return
      break
    }
    case 'source':
      if (
        only('id') &&
        (value.id === undefined ||
          (typeof value.id === 'string' && value.id.length <= 500 && /^(window|screen):.+$/.test(value.id)))
      )
        return
      break
    case 'settings':
    case 'probe': {
      const flag = value.type === 'settings' ? 'saveKey' : 'voice'
      if (only('patch', flag) && optionalBool(value[flag]) && plain(value.patch)) {
        updateSettings(current, value.patch)
        return
      }
    }
  }
  throw Error('请求格式无效。')
}
