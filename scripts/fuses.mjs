import { join } from 'node:path'
import { readFile } from 'node:fs/promises'

export const electronFuses = {
  runAsNode: false,
  enableCookieEncryption: true,
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
  onlyLoadAppFromAsar: true,
  ...(process.platform === 'darwin' || process.platform === 'win32'
    ? { enableEmbeddedAsarIntegrityValidation: true }
    : {}),
}
const arch = process.arch === 'x64' ? '' : '-' + process.arch
export const executablePath = join(
  process.cwd(),
  'release',
  process.platform === 'darwin'
    ? 'mac' + arch + '/AWY.app/Contents/MacOS/AWY'
    : process.platform === 'win32'
      ? 'win' + arch + '-unpacked/AWY.exe'
      : 'linux' + arch + '-unpacked/awy',
)

// Electron V1 wire: sentinel, version byte, count byte, then ASCII states in this order.
const sentinel = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'
const v1 = [
  'runAsNode',
  'enableCookieEncryption',
  'enableNodeOptionsEnvironmentVariable',
  'enableNodeCliInspectArguments',
  'enableEmbeddedAsarIntegrityValidation',
  'onlyLoadAppFromAsar',
]
const fusePath =
  process.platform === 'darwin'
    ? join(executablePath, '../../Frameworks/Electron Framework.framework/Electron Framework')
    : executablePath

// Check every architecture in a universal binary without launching the app.
export async function verifyFuses(path = fusePath) {
  const binary = await readFile(path)
  let offset = binary.indexOf(sentinel)
  if (offset < 0) throw Error('Missing Electron fuse sentinel')
  while (offset >= 0) {
    const header = offset + sentinel.length
    if (binary[header] !== 1) throw Error('Unsupported Electron fuse version')
    const count = binary[header + 1] ?? 0
    if (count < v1.length || header + 2 + count > binary.length) throw Error('Truncated Electron fuse wire')
    for (const [key, enabled] of Object.entries(electronFuses)) {
      const index = v1.indexOf(key)
      if (index < 0 || binary[header + 2 + index] !== (enabled ? 49 : 48))
        throw Error('Incorrect Electron fuse ' + key[0].toUpperCase() + key.slice(1))
    }
    offset = binary.indexOf(sentinel, header + 2 + count)
  }
}
