import type { DesktopCapturerSource, NativeImage } from 'electron'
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

async function sources(types: ('window' | 'screen')[], width: number): Promise<DesktopCapturerSource[]> {
  const { desktopCapturer, systemPreferences } = await import('electron')
  const images = await desktopCapturer
    .getSources({
      types,
      thumbnailSize: { width, height: Math.ceil(width * 0.75) },
    })
    .catch(() => {
      throw new PerceptionError('无法访问屏幕，请检查系统录屏权限后重试。')
    })
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
    throw new PerceptionError('请在系统设置的「隐私与安全性 → 屏幕与系统音频录制」中允许录屏，然后重启应用。')
  }
  return images
}

/** Only call in response to the user's explicit "choose a screen" gesture. */
export async function listSources(): Promise<Source[]> {
  const images = await sources(['screen', 'window'], 288)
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

export async function capture(sourceId: string): Promise<Frame> {
  if (!/^(window|screen):/.test(sourceId)) throw new PerceptionError('请重新选择共享画面。')
  const kind = sourceId.startsWith('screen:') ? 'screen' : 'window'
  const image = (await sources([kind], 896)).find((s) => s.id === sourceId)?.thumbnail
  // Never fall back to the first window / entire display if a chosen window disappears.
  if (!image || image.isEmpty()) throw new PerceptionError('共享画面不可用，请恢复原窗口或重新选择。')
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
