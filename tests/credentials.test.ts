import assert from 'node:assert/strict'
import test from 'node:test'
import {
  hasSavedKeys,
  savePreferences,
  serialize,
  unlock,
  type SavedKeys,
  credentialStore,
} from '../src/credentials'
import { defaults } from '../src/shared'
import { mask } from '../src/settings'

const url = 'https://service.example/v1'
const sample = 'synthetic-fixture-only'

// Opaque handles in RAM stand in for safeStorage. No Electron boot, profile
// files, OS keys, external requests or user credentials participate here.
function fixture(platform: NodeJS.Platform = 'darwin') {
  const rows = new Map<string, string>()
  const count = { load: 0, seal: 0, open: 0 }
  const provider = {
    async isAsyncEncryptionAvailable() {
      return true
    },
    async encryptStringAsync(text: string) {
      const handle = Buffer.from('opaque-' + ++count.seal)
      rows.set(handle.toString(), text)
      return handle
    },
    async decryptStringAsync(data: Buffer) {
      count.open++
      const result = rows.get(data.toString())
      if (!result) throw new Error(sample)
      return { result, shouldReEncrypt: false }
    },
  }
  return {
    count,
    provider,
    rows,
    ...credentialStore(platform, async () => {
      count.load++
      return provider
    }),
  }
}

test('记住密钥须显式触发，返回可序列化的密文，仅对完全相同的服务地址可用', async () => {
  for (const platform of ['darwin', 'win32'] as const) {
    const { sealKey, openKey, count } = fixture(platform)
    assert.equal(count.load, 0)
    const encryptedKey = await sealKey(sample, url)
    const file = JSON.stringify({ encryptedKey })
    assert.equal(file.includes(sample), false)
    assert.equal(file.includes(Buffer.from(sample).toString('base64')), false)
    assert.equal(await openKey(JSON.parse(file).encryptedKey, url), sample)
    for (const other of [
      'https://another.example/v1',
      url + '/',
      url + '/tenant',
      'https://service.example:9443/v1',
      'https://service.example/V1',
      'http://localhost:11434/v1',
    ]) {
      await assert.rejects(openKey(encryptedKey, other), /当前服务/)
    }
  }
})

test('无可信系统存储、未就绪、能力不可用时不允许保存或解密，不退回明文', async () => {
  const normal = fixture()
  const cipher = await normal.sealKey(sample, url)
  const unsupported = fixture('linux')
  await assert.rejects(unsupported.sealKey(sample, url))
  await assert.rejects(unsupported.openKey(cipher, url))
  assert.equal(unsupported.count.load, 0)
  normal.provider.isAsyncEncryptionAvailable = async () => false
  await assert.rejects(normal.sealKey(sample, url))
  await assert.rejects(normal.openKey(cipher, url))
  assert.deepEqual(normal.count, { load: 3, seal: 1, open: 0 })
  const unavailable = credentialStore('darwin', async () => {
    throw new Error(sample)
  })
  await assert.rejects(unavailable.sealKey(sample, url), /系统加密/)
  await assert.rejects(unavailable.openKey(cipher, url), /当前服务/)
  normal.provider.isAsyncEncryptionAvailable = async () => true
  normal.provider.encryptStringAsync = async (text) => Buffer.from(text)
  await assert.rejects(normal.sealKey(sample, url))
})

test('非法输入和损坏的密文在请求系统解密前被拒绝', async () => {
  const { sealKey, openKey, count } = fixture()
  for (const raw of ['', '  ', 'line\nbreak', 'null\0byte']) await assert.rejects(sealKey(raw, url))
  for (const endpoint of [
    'http://outside.example/v1',
    'not-a-url',
    url + '?secret=' + sample,
    url + '#test',
  ]) {
    await assert.rejects(sealKey(sample, endpoint))
  }
  for (const data of [
    sample,
    '',
    'awy.safe.v1:',
    'awy.safe.v1:%%%%',
    'awy.safe.v2:YWJj',
    'awy.safe.v1:YWJj\n',
  ]) {
    await assert.rejects(openKey(data, url))
  }
  assert.deepEqual(count, { load: 0, seal: 0, open: 0 })
})

test('不能把其他用途、损坏、错误类型或空白的解密结果当成模型密钥', async () => {
  const { sealKey, openKey, rows } = fixture()
  const cipher = await sealKey(sample, url)
  const [handle, payload] = Array.from(rows.entries())[0]
  const [purpose] = JSON.parse(payload)
  for (const bad of [
    '{bad data',
    JSON.stringify(['other', url, sample]),
    JSON.stringify([purpose, url]),
    JSON.stringify([purpose, url, 42]),
    JSON.stringify([purpose, url, ' ']),
  ]) {
    rows.set(handle, bad)
    await assert.rejects(openKey(cipher, url))
  }
})

test('轮换提示会重新解密，原生错误和私密字段不会出现在抛出的异常里', async () => {
  const { sealKey, openKey, provider, count } = fixture()
  const cipher = await sealKey(sample, url)
  const decrypt = provider.decryptStringAsync
  provider.decryptStringAsync = async (data) => ({
    ...(await decrypt(data)),
    shouldReEncrypt: count.open === 1,
  })
  assert.equal(await openKey(cipher, url), sample)
  assert.equal(count.open, 2)
  const fail = async () => {
    throw new Error([url, sample, cipher].join(' '))
  }
  provider.encryptStringAsync = provider.decryptStringAsync = fail
  const redacted = (error: Error) =>
    [sample, url, cipher].every((secret) => !String(error).includes(secret)) && !error.cause
  await assert.rejects(sealKey(sample, url), redacted)
  await assert.rejects(openKey(cipher, url), redacted)
})

test('rotate and verify each credential before committing one endpoint-bound update', async () => {
  const store = fixture()
  const config = {
    ...defaults,
    apiKey: sample,
    routes: { vision: { baseUrl: url, apiKey: 'synthetic-route' } },
  }
  const saved = await serialize(config, true, store.sealKey)
  assert(!JSON.stringify(saved).includes('synthetic'))
  assert(hasSavedKeys(saved))
  const decrypt = store.provider.decryptStringAsync
  store.provider.decryptStringAsync = async (b) => ({ ...(await decrypt(b)), shouldReEncrypt: true })
  const updates: SavedKeys[] = []
  assert.deepEqual(await unlock(mask(config), saved, (k) => updates.push(k), store.openKey), config)
  assert.equal(updates.length, 1)
  assert.notEqual(updates[0].encryptedKey, saved.encryptedKey)
  assert.notEqual(updates[0].encryptedRoutes?.vision, saved.encryptedRoutes.vision)
  assert.equal(store.count.seal, 4)
  store.provider.decryptStringAsync = decrypt
  assert.deepEqual(await unlock(mask(config), updates[0], undefined, store.openKey), config)
  const routeOnly = { encryptedRoutes: saved.encryptedRoutes }
  assert(hasSavedKeys(routeOnly))
  assert.deepEqual(await unlock(mask(config), routeOnly, undefined, store.openKey), { ...config, apiKey: '' })
})
test('locked preferences preserve all encrypted handles until explicit removal', async () => {
  const store = fixture()
  const saved = await serialize(
    { ...defaults, apiKey: sample, routes: { tts: { baseUrl: url, apiKey: sample } } },
    true,
    store.sealKey,
  )
  store.provider.isAsyncEncryptionAvailable = async () => false
  const locked = { ...defaults, sound: false, routes: saved.routes }
  await assert.rejects(unlock(locked, saved, undefined, store.openKey))
  const next = await savePreferences(locked, saved)
  assert.equal(next.encryptedKey, saved.encryptedKey)
  assert.deepEqual(next.encryptedRoutes, saved.encryptedRoutes)
  assert(!next.sound)
  assert(!hasSavedKeys(await savePreferences(locked, next, false)))
  assert(!hasSavedKeys(await savePreferences(locked, next, undefined, true)))
})
