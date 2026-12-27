import { electronFuses, verifyFuses } from './fuses.mjs'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { build, Platform } from 'electron-builder'

const mode = process.argv[2] ?? 'dir'
const isMac = process.platform === 'darwin'
const release = mode === 'release'
const dmg = mode !== 'dir'
const profile = process.env.APPLE_KEYCHAIN_PROFILE
if (!['dir', 'dmg', 'release'].includes(mode)) throw new Error('Expected dir, dmg or release.')
if (dmg && !isMac) throw new Error('Build AWY disk images on macOS.')

function macConfig() {
  // Pin the exact keychain certificate across builds. Never re-sign a finished bundle.
  const identity = (process.env.AWY_MAC_IDENTITY ?? process.env.CSC_NAME)?.trim().toUpperCase()
  if (identity !== undefined && !/^[A-F0-9]{40}$/.test(identity)) {
    throw new Error('AWY_MAC_IDENTITY must be a 40-character code signing certificate fingerprint.')
  }
  if (release && (!identity || !profile)) {
    throw new Error('A release requires AWY_MAC_IDENTITY and an Apple notarytool APPLE_KEYCHAIN_PROFILE.')
  }
  if (identity) {
    const valid = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' })
    const match = valid.split('\n').find((line) => line.includes(identity + ' "'))
    if (!match || (release && !match.includes('"Developer ID Application:'))) {
      throw new Error('No matching signing identity. Releases require Developer ID Application.')
    }
  } else {
    console.warn('AWY preview · ad hoc signature. Updates may need fresh screen access.')
  }
  const entitlements = identity ? 'scripts/mac.plist' : 'scripts/mac-adhoc.plist'
  return {
    forceCodeSigning: true,
    mac: {
      identity: identity ?? '-',
      type: release ? 'distribution' : 'development',
      notarize: release,
      entitlements,
      entitlementsInherit: entitlements,
    },
    dmg: {
      sign: release,
      writeUpdateInfo: false,
      artifactName: release ? 'AWY-${version}-${arch}.dmg' : 'AWY-${version}-${arch}-preview.dmg',
    },
  }
}

const artifacts = await build({
  targets: Platform.current().createTarget(dmg ? 'dmg' : 'dir'),
  publish: 'never',
  config: { ...(isMac ? macConfig() : {}), electronFuses },
})

await verifyFuses()
if (isMac) {
  const app = join('release', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'AWY.app')
  const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' })
  run('codesign', '--verify', '--strict', '--deep', app)
  if (release) {
    run('xcrun', 'stapler', 'validate', app)
    run('spctl', '--assess', '--type', 'execute', '--verbose', app)
  }
  if (dmg) {
    const file = artifacts.find((path) => path.endsWith('.dmg'))
    if (!file) throw new Error('No disk image produced.')
    if (release) {
      run('codesign', '--verify', '--strict', file)
      run('xcrun', 'notarytool', 'submit', file, '--keychain-profile', profile, '--wait')
      run('xcrun', 'stapler', 'staple', file)
      run('xcrun', 'stapler', 'validate', file)
    }
    run('hdiutil', 'verify', '-quiet', file)
    const hash = execFileSync('shasum', ['-a', '256', file], { encoding: 'utf8' }).split(' ')[0]
    writeFileSync(file + '.sha256', hash + '  ' + basename(file) + '\n')
    console.log(file, hash)
  }
}
