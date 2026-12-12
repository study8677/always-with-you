import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

// Bind the packaged bundle ID to the locally built Mac app. This is an ad hoc
// signature for testing on the build machine, not notarization for distribution.
if (process.platform === 'darwin') {
  const path = join('release', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'AWY.app')
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', path], { stdio: 'inherit' })
  execFileSync('codesign', ['--verify', '--deep', '--strict', path], { stdio: 'inherit' })
}
