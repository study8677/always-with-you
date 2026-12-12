import type { Prefs, Scene } from '../shared'

export const eventTTL = 30_000
const repetitionWindow = 4 * 60_000
const levels = {
  balanced: { minImportance: 0.75, minConfidence: 0.75, cooldown: 120_000 },
  lively: { minImportance: 0.6, minConfidence: 0.7, cooldown: 45_000 },
}

// One instance per session. A skipped moment is never queued for later.
export class InteractionPolicy {
  private lastInteraction = -Infinity
  private lastComment = -Infinity
  private seen = new Map<string, number>()

  interacted(at: number) {
    this.lastInteraction = at
  }
  commented(at: number) {
    this.lastComment = at
  }

  decide(scene: Scene, frequency: Prefs['frequency'], busy: boolean, now: number) {
    const silent = (reason: string) => ({ action: 'SILENCE' as const, reason })
    if (!Number.isFinite(scene.at) || now < scene.at || now - scene.at >= eventTTL) return silent('expired')
    if (scene.focused) return silent('focused')
    const event = scene.event.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '')
    if (!event || /^(无|无事件|无变化|无明显变化|没有|没有变化|none|null|false|idle)$/.test(event))
      return silent('ordinary')
    if (frequency === 'quiet') return silent('quiet')
    const level = levels[frequency]
    if (!(scene.importance >= level.minImportance && scene.confidence >= level.minConfidence))
      return silent('uncertain')

    const key = scene.app + '\n' + event
    for (const [id, lastSeen] of this.seen) {
      if (now - lastSeen > repetitionWindow) this.seen.delete(id)
    }
    const repeated = this.seen.has(key)
    this.seen.set(key, now)
    if (busy) return silent('busy')
    if (repeated) return silent('repeated')
    if (now - this.lastInteraction < 12_000 || now - this.lastComment < level.cooldown)
      return silent('cooldown')
    return { action: 'COMMENT' as const, reason: 'significant', expiresAt: scene.at + eventTTL }
  }
}
