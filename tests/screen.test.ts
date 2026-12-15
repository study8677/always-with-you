import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readSources, ScreenError } from '../src/perception/screen'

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
