import type { DesktopCapturerSource, NativeImage, SystemPreferences } from 'electron'
import type { Source } from '../shared'
import { PerceptionError } from './model'

export interface Frame {
  // A 32×18 fingerprint is all we retain following inference.
  pixels: Uint8Array
  jpg: () => string
}

function preview(image: NativeImage, max: number, quality: number): string {
  const { width, height } = image.getSize()
  const resized =
    Math.max(width, height) <= max ? image : image.resize(width >= height ? { width: max } : { height: max })
  return 'data:image/jpeg;base64,' + resized.toJPEG(quality).toString('base64')
}

export class ScreenError extends PerceptionError {
  constructor(
    message: string,
    readonly canOpenSettings = false,
  ) {
    super(message)
  }
}

type MacAccess = {
  packaged: boolean
  status: () => ReturnType<SystemPreferences['getMediaAccessStatus']>
}

function checkAccess(mac: MacAccess) {
  const name = mac.packaged ? 'AWY' : 'Electron'
  const restart = mac.packaged ? '完全退出并重开 AWY' : '完全退出开发版，再运行 npm start'
  // The system status cannot tell us whether a prior build's signature is stale.
  let status
  try {
    status = mac.status()
  } catch {
    status = 'unknown'
  }
  switch (status) {
    case 'granted':
      return
    case 'denied':
      throw new ScreenError(
        `macOS 未允许 ${name} 录屏。请在系统录屏设置中开启 ${name}，然后${restart}。若开关已打开且重开无效，请移除旧条目，再添加当前的 ${name}.app。`,
        true,
      )
    case 'not-determined':
      throw new ScreenError(
        `请在系统提示中允许 ${name} 录屏，再刷新窗口列表。若系统要求重启，请${restart}。`,
        true,
      )
    case 'restricted':
      throw new ScreenError('此 Mac 限制了录屏。请联系设备管理员，或只聊天、不共享画面。')
    default:
      throw new ScreenError(`无法确认 ${name} 的录屏权限。请${restart}后重试。`)
  }
}

export async function readSources(
  enumerate: () => Promise<DesktopCapturerSource[]>,
  mode: 'picker' | 'capture',
  mac?: MacAccess,
) {
  // Only the explicit picker gesture may trigger a first-time macOS prompt.
  if (mac && mode === 'capture') checkAccess(mac)
  let images
  try {
    images = await enumerate()
  } catch {
    if (mac) checkAccess(mac)
    throw new ScreenError(
      (mac ? 'macOS 已允许录屏。' : '') + '暂时无法读取共享画面，请恢复目标窗口并重新选择。',
    )
  }
  if (mac) checkAccess(mac)
  return images
}

async function sources(kind: 'picker' | 'window' | 'screen', width: number) {
  const { app, desktopCapturer, systemPreferences } = await import('electron')
  return readSources(
    () =>
      desktopCapturer.getSources({
        types: kind === 'picker' ? ['screen', 'window'] : [kind],
        thumbnailSize: { width, height: Math.ceil(width * 0.75) },
      }),
    kind === 'picker' ? 'picker' : 'capture',
    process.platform === 'darwin'
      ? { packaged: app.isPackaged, status: () => systemPreferences.getMediaAccessStatus('screen') }
      : undefined,
  )
}

/** Only call in response to the user's explicit "choose a screen" gesture. */
export async function listSources(enumerate = sources): Promise<Source[]> {
  const images = await enumerate('picker', 288)
  return images
    .filter((s) => s.name.trim() && !s.thumbnail.isEmpty())
    .map((s) => ({
      id: s.id,
      name: s.name,
      thumbnail: preview(s.thumbnail, 288, 65),
    }))
}

export function fromImage(image: NativeImage): Frame {
  return {
    pixels: image.resize({ width: 32, height: 18 }).toBitmap(),
    jpg: () => preview(image, 896, 76),
  }
}

export async function capture(sourceId: string, enumerate = sources): Promise<Frame> {
  if (!/^(window|screen):/.test(sourceId)) throw new ScreenError('请重新选择共享画面。')
  const kind = sourceId.startsWith('screen:') ? 'screen' : 'window'
  const image = (await enumerate(kind, 896)).find((s) => s.id === sourceId)?.thumbnail
  // Never fall back to the first window / entire display if a chosen window disappears.
  if (!image || image.isEmpty()) throw new ScreenError('共享画面不可用，请恢复原窗口或重新选择。')
  return fromImage(image)
}

export function difference(a: Uint8Array, b: Uint8Array): number {
  if (!a.length || a.length !== b.length) return 1
  let delta = 0
  for (let i = 0; i < a.length; i++) {
    if ((i & 3) !== 3) delta += Math.abs(a[i] - b[i]) // ignore alpha
  }
  return delta / (255 * a.length * 0.75)
}
