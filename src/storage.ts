import { appendFileSync, chmodSync, existsSync, renameSync, statSync, writeFileSync } from 'node:fs'

export function privateFile(path: string) {
  if (process.platform !== 'win32' && existsSync(path)) chmodSync(path, 0o600)
}

export function appendLog(path: string, event: string, detail?: Record<string, unknown>) {
  try {
    privateFile(path)
    if (existsSync(path) && statSync(path).size > 1_000_000) renameSync(path, path + '.previous')
    appendFileSync(path, JSON.stringify({ time: Date.now(), event, ...detail }) + '\n', { mode: 0o600 })
  } catch {
    // Diagnostics must not interrupt conversations.
  }
}

export function writePrivateJson(path: string, data: unknown) {
  privateFile(path + '.tmp')
  writeFileSync(path + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 })
  renameSync(path + '.tmp', path)
}

// Only SQLITE_CORRUPT and SQLITE_NOTADB justify moving the user's data.
// Lock contention, I/O and permission failures must leave it in place.
export function openWithRecovery<T>(path: string, open: (file: string) => T, notify: () => void): T {
  try {
    return open(path)
  } catch (error) {
    const code = (error as { errcode?: number })?.errcode
    if (!code || ![11, 26].includes(code & 255)) throw error
    const backup = path + '.corrupt-' + Date.now()
    for (const suffix of ['-wal', '-shm', '-journal', '']) {
      if (!existsSync(path + suffix)) continue
      privateFile(path + suffix)
      renameSync(path + suffix, backup + suffix)
    }
    const result = open(path)
    notify()
    return result
  }
}
