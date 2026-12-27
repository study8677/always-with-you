// Release builds have no Node inspector. Attach only to Chromium in a
// disposable profile. No test-only switches or handlers in the application.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chromium } from 'playwright'
import { executablePath, verifyFuses } from './fuses.mjs'

// Wait for the whole loopback URL, including a delimiter after the browser ID.
// The announcement can cross pipe reads anywhere, even inside the ID.
export function waitForEndpoint(stream, exited) {
  const { promise, resolve, reject } = Promise.withResolvers()
  let stderr = ''
  const onData = (chunk) => {
    stderr = (stderr + String(chunk)).slice(-4096)
    const url = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-f0-9-]+)\s/.exec(
      stderr,
    )?.[1]
    if (url) resolve(url)
  }
  const timer = setTimeout(() => reject(Error('Packaged renderer did not start')), 12000)
  stream.on('data', onData)
  exited.then(() => reject(Error('Packaged AWY exited during startup')), reject)
  return promise.finally(() => {
    clearTimeout(timer)
    stream.off('data', onData)
  })
}

export async function launchPackaged(dir, args) {
  await verifyFuses()
  const flags = ['--user-data-dir=' + dir, ...args, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])]
  const child = spawn(executablePath, [...flags, '--remote-debugging-port=0'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  const exited = once(child, 'close')
  let browser
  const close = async () => {
    await browser?.close()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited
  }
  try {
    const endpoint = await waitForEndpoint(child.stderr, exited)
    browser = await chromium.connectOverCDP(endpoint, { timeout: 12000 })
    const context = browser.contexts()[0]
    const page = context.pages()[0] ?? (await context.waitForEvent('page', { timeout: 12000 }))
    const session = await context.newCDPSession(page)
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: false })
    await page.waitForURL('**/app.asar/dist/index.html', { timeout: 12000 })
    return {
      process: () => child,
      firstWindow: async () => page,
      close,
      show: async () => {
        const second = spawn(executablePath, flags, { stdio: 'ignore' })
        await once(second, 'close')
        await page.waitForFunction(() => document.hasFocus())
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
