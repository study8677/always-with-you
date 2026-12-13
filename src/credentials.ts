import type { SafeStorage } from 'electron'
import { endpoint as validateEndpoint } from './perception/model'

type Storage = Pick<SafeStorage, 'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'>
const prefix = 'awy.safe.v1:'
const purpose = 'AWY/model-api-key/v1'

function validKey(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !/[\r\n\0]/.test(value)
}

// Resolve the OS provider lazily. Launching in one-session mode must not
// initialize Keychain. Linux can silently use a fallback provider for async
// encryption, so only opt into platforms with a known OS-protected backend.
export function credentialStore(platform: NodeJS.Platform, load: () => Promise<Storage>) {
  async function storage() {
    if (platform !== 'darwin' && platform !== 'win32') throw new Error()
    const provider = await load()
    if (!(await provider.isAsyncEncryptionAvailable())) throw new Error()
    return provider
  }

  async function sealKey(value: string, endpoint: string): Promise<string> {
    try {
      validateEndpoint(endpoint)
      if (!validKey(value)) throw new Error()
      const provider = await storage()
      // The service address is INSIDE the protected payload. Editing settings
      // cannot cause the same credential to be sent to a different API path.
      const payload = JSON.stringify([purpose, endpoint, value])
      const encrypted = await provider.encryptStringAsync(payload)
      if (!encrypted.length || encrypted.equals(Buffer.from(payload))) throw new Error()
      return prefix + encrypted.toString('base64')
    } catch {
      // Native errors can contain private data. Do not forward them to IPC.
      throw new Error('无法使用系统加密保存密钥。请取消「记住密钥」，仅本次使用。')
    }
  }

  async function openKey(cipher: string, endpoint: string): Promise<string> {
    try {
      validateEndpoint(endpoint)
      if (!cipher.startsWith(prefix)) throw new Error()
      const data = cipher.slice(prefix.length)
      const encrypted = Buffer.from(data, 'base64')
      if (!encrypted.length || encrypted.toString('base64') !== data) throw new Error()
      const provider = await storage()
      let decoded = await provider.decryptStringAsync(encrypted)
      if (decoded.shouldReEncrypt) decoded = await provider.decryptStringAsync(encrypted)
      const payload: unknown = JSON.parse(decoded.result)
      if (!Array.isArray(payload) || payload.length !== 3) throw new Error()
      const [tag, address, key] = payload
      if (tag !== purpose || address !== endpoint || !validKey(key)) throw new Error()
      return key
    } catch {
      throw new Error('无法为当前服务读取已保存的密钥。请检查服务地址和系统权限，或重新输入密钥。')
    }
  }

  return { sealKey, openKey }
}

export const { sealKey, openKey } = credentialStore(process.platform, async () => {
  const { app, safeStorage } = await import('electron')
  if (!app.isReady()) throw new Error()
  return safeStorage
})

import { services, type Settings, type ServiceKeys } from './shared'
import { mask } from './settings'

// Each credential is sealed for exactly one endpoint, never inherited by a custom address.
export async function serialize(c: Settings, remember: boolean) {
  const { apiKey: _, ...publicFields } = mask(c)
  const encryptedRoutes: ServiceKeys = {}
  if (remember)
    for (const name of services) {
      const route = c.routes[name]
      if (route?.apiKey) encryptedRoutes[name] = await sealKey(route.apiKey, route.baseUrl)
    }
  return {
    ...publicFields,
    encryptedRoutes,
    encryptedKey: remember && c.apiKey ? await sealKey(c.apiKey, c.baseUrl) : '',
  }
}
export async function unlock(c: Settings, saved: { encryptedKey?: string; encryptedRoutes?: ServiceKeys }) {
  const clean = mask(c)
  if (saved.encryptedKey) clean.apiKey = await openKey(saved.encryptedKey, clean.baseUrl)
  for (const name of services) {
    const key = saved.encryptedRoutes?.[name]
    const route = clean.routes[name]
    if (key && route) route.apiKey = await openKey(key, route.baseUrl)
  }
  return clean
}
