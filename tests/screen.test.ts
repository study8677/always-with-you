import type { DesktopCapturerSource } from 'electron'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { capture, listSources, difference, readSources, ScreenError } from '../src/perception/screen'

const failure = async () => {
  throw Error('private native error')
}

test('screen picker reports the actual application and a conditional stale-entry remedy', async () => {
  for (const packaged of [true, false]) {
    const mac = { packaged, status: () => 'denied' as const }
    for (const enumerate of [failure, async () => []]) {
      await assert.rejects(readSources(enumerate, 'picker', mac), (error) => {
        assert(error instanceof ScreenError && error.canOpenSettings)
        assert.match(
          error.message,
          packaged ? /AWY.*重开无效.*AWY\.app/ : /Electron.*npm start.*Electron\.app/,
        )
        assert.doesNotMatch(error.message, /private native error/)
        return true
      })
    }
  }
})

test('pending, restricted and unavailable macOS status do not claim success or a stale signature', async () => {
  for (const [status, expected, canOpenSettings] of [
    ['not-determined', /系统提示/, true],
    ['restricted', /设备管理员/, false],
    ['unknown', /无法确认/, false],
  ] as const) {
    await assert.rejects(
      readSources(async () => [], 'picker', { packaged: true, status: () => status }),
      {
        message: expected,
        canOpenSettings,
      },
    )
  }
  await assert.rejects(
    readSources(async () => [], 'picker', {
      packaged: true,
      status: () => {
        throw Error('native failure')
      },
    }),
    /无法确认/,
  )
})

test('picker allows first-time approval while automatic captures stop when access is lost', async () => {
  let granted = false
  let calls = 0
  const mac = { packaged: true, status: () => (granted ? ('granted' as const) : ('not-determined' as const)) }
  const enumerate = async () => {
    calls++
    granted = !granted
    return []
  }
  await assert.rejects(readSources(enumerate, 'capture', mac), /系统提示/)
  assert.equal(calls, 0)
  assert.deepEqual(await readSources(enumerate, 'picker', mac), [])
  await assert.rejects(readSources(enumerate, 'capture', mac), /系统提示/)
  assert.equal(calls, 2)
})

test('a native enumeration failure with granted access offers retry without sending users to settings', async () => {
  const mac = { packaged: true, status: () => 'granted' as const }
  await assert.rejects(readSources(failure, 'picker', mac), {
    message: /已允许录屏.*重新选择/,
    canOpenSettings: false,
  })
  await assert.rejects(readSources(failure, 'picker'), (error) => {
    assert(error instanceof ScreenError && !error.canOpenSettings)
    assert.doesNotMatch(error.message, /macOS|录屏|private native error/)
    return true
  })
})

test('synthetic preview reads only the chosen source, sizes JPEG lazily and never falls back', async () => {
  const sizes: unknown[] = []
  const image = (width: number, height: number, empty = false) => ({
    isEmpty: () => empty,
    getSize: () => ({ width, height }),
    resize(size: unknown) {
      sizes.push(size)
      return this
    },
    toJPEG: (q: number) => Buffer.from([q]),
    toBitmap: () => Buffer.alloc(32 * 18 * 4),
  })
  const items = [
    { id: 'screen:1', name: 'fixture', thumbnail: image(100, 100) },
    { id: 'window:2', name: 'fixture', thumbnail: image(910, 1024) },
    { id: 'window:3', name: 'fixture', thumbnail: image(1000, 200, true) },
    { id: 'window:4', name: ' ', thumbnail: image(1, 1) },
  ] as unknown as DesktopCapturerSource[]
  const calls: string[] = []
  const enumerate = async (k: string, width: number) => {
    calls.push(k + width)
    return items
  }
  assert.equal((await listSources(enumerate)).length, 2)
  const frame = await capture('window:2', enumerate)
  assert.equal(frame.pixels.length, 32 * 18 * 4)
  assert.deepEqual(sizes, [{ height: 288 }, { width: 32, height: 18 }])
  assert.equal(frame.jpg(), 'data:image/jpeg;base64,TA==')
  assert.deepEqual(sizes.at(-1), { height: 896 })
  await capture('screen:1', enumerate)
  for (const id of ['invalid', 'window:3', 'window:5'])
    await assert.rejects(capture(id, enumerate), ScreenError)
  assert.deepEqual(calls, ['picker288', 'window896', 'screen896', 'window896', 'window896'])
  assert.equal(difference(new Uint8Array(), new Uint8Array()), 1)
})
