import { asksResult, needsEyes, instantReply } from '../perception/grounding'
import type { ChatInput, Line, Prefs, Scene, Snapshot } from '../shared'
import { MemoryStore } from './memory'
import { InteractionPolicy, eventTTL } from './policy'
import { sessionControl, type Control } from './controls'

export interface RuntimeHooks {
  chat(input: ChatInput, signal: AbortSignal): AsyncIterable<string>
  canComment?(signal: AbortSignal): Promise<boolean>
  freshScene(signal: AbortSignal, text: string): Promise<Scene | undefined>
  speak(sentence: string): void | boolean
  stopAudio(): void
  changed(snapshot: Snapshot): void
  log(event: string, detail?: Record<string, unknown>): void
  error(message: string): void
}

type Turn = {
  id: number
  action: ChatInput['action']
  controller: AbortController
  started: number
  expiresAt?: number
  emitted: boolean
  reading?: boolean
}

const idle = (): Snapshot => ({
  status: 'idle',
  listening: false,
  thinking: false,
  speaking: false,
  lines: [],
})

export class Runtime {
  private state = idle()
  private prefs!: Prefs
  private store: MemoryStore
  private policy = new InteractionPolicy()
  private sessionId = ''
  private sequence = 0
  private turn?: Turn
  private pendingAudio = false
  private acceptingScenesSince = 0
  private events: { key: string; at: number; scene: Scene }[] = []
  private quietTimer?: NodeJS.Timeout
  private retractable?: { line: Line; reply?: Line; undo: () => boolean }
  private readonly localLines = new WeakSet<Line>()

  constructor(
    dbPath: string,
    private hooks: RuntimeHooks,
    private now: () => number = Date.now,
  ) {
    this.store = new MemoryStore(dbPath)
  }

  snapshot(): Snapshot {
    this.expireQuiet()
    return structuredClone(this.state)
  }
  memories() {
    return this.store.list()
  }
  forget(id: string) {
    this.store.forget(id)
    this.retractable = undefined
  }

  private clearFrequency() {
    clearTimeout(this.quietTimer)
    delete this.state.frequencyOverride
    delete this.state.quietUntil
  }
  private expireQuiet() {
    if (this.state.quietUntil !== undefined && this.now() >= this.state.quietUntil) this.clearFrequency()
  }
  restoreFrequency() {
    this.clearFrequency()
    if (this.prefs?.frequency === 'quiet' && this.turn?.action === 'COMMENT') this.cancel('settings')
    this.emit()
  }
  quietForTenMinutes() {
    if (this.state.status !== 'running') return
    if (this.turn || this.pendingAudio) this.cancel('settings')
    this.controlReply({ kind: 'quiet', minutes: 10 }, undefined)
    this.log('SESSION_CONTROL', { kind: 'quiet', source: 'ui' })
    this.emit()
  }
  clearScene(failedFreshRead = false) {
    this.acceptingScenesSince = this.now()
    if (this.pendingAudio || (this.turn && !(failedFreshRead && this.turn.reading))) this.cancel('screen')
    this.state.scene = undefined
    this.events = []
    this.log('SCENE_CLEARED')
    this.emit()
  }

  private emit() {
    this.hooks.changed(this.snapshot())
  }
  private log(event: string, detail: Record<string, unknown> = {}) {
    this.hooks.log(event, {
      sessionId: this.sessionId,
      eventId: ++this.sequence,
      at: this.now(),
      ...detail,
    })
  }

  start(prefs: Prefs) {
    if (this.state.status !== 'idle') this.end()
    this.prefs = { ...prefs }
    this.policy = new InteractionPolicy()
    this.acceptingScenesSince = this.now()
    this.sessionId = crypto.randomUUID()
    this.state = { ...idle(), status: 'running', startedAt: this.now() }
    this.log('SESSION_STARTED')
    this.emit()
  }

  configure(prefs: Prefs) {
    const forget = this.prefs?.remember && !prefs.remember
    if (forget) this.retractable = undefined
    if (this.prefs?.frequency !== prefs.frequency) this.clearFrequency()
    this.prefs = { ...prefs }
    if (
      (forget && this.turn) ||
      ((this.state.frequencyOverride ?? prefs.frequency) === 'quiet' && this.turn?.action === 'COMMENT')
    ) {
      this.cancel('settings')
    }
    this.emit()
  }

  pause() {
    if (this.state.status !== 'running') return
    this.state.status = 'paused'
    this.cancel('pause')
    this.state.scene = undefined
    this.events = []
    this.log('SESSION_PAUSED')
    this.emit()
  }

  resume() {
    if (this.state.status !== 'paused') return
    this.acceptingScenesSince = this.now()
    this.state.status = 'running'
    this.log('SESSION_RESUMED')
    this.emit()
  }

  end() {
    if (this.state.status === 'idle') return
    this.state.status = 'idle'
    this.cancel('end')
    this.clearFrequency()
    this.retractable = undefined
    this.state = idle()
    this.events = []
    this.log('SESSION_ENDED')
    this.emit()
  }

  close() {
    this.end()
    this.store.close()
  }

  // Invalidate first, then stop playback and abort. A provider can still deliver
  // a buffered chunk after cancellation. Only the current turn can emit audio.
  private cancel(reason: string) {
    const previous = this.turn
    const hadAudio = this.pendingAudio || this.state.speaking
    this.turn = undefined
    this.pendingAudio = this.state.listening = this.state.thinking = this.state.speaking = false
    this.hooks.stopAudio()
    previous?.controller.abort()
    if (previous || hadAudio) this.log('INTERRUPTED', { reason, turn: previous?.id, hadAudio })
  }

  interrupt() {
    if (this.state.status !== 'running') return
    this.cancel('manual')
    this.policy.interacted(this.now())
    this.emit()
  }

  speechStart() {
    if (this.state.status !== 'running') return
    this.cancel('user')
    this.state.listening = true
    this.policy.interacted(this.now())
    this.log('USER_SPEECH_STARTED')
    this.emit()
  }

  speechCancel() {
    if (!this.state.listening) return
    this.state.listening = false
    this.log('USER_SPEECH_CANCELLED')
    this.emit()
  }

  streaming() {
    if (!this.turn) return
    this.pendingAudio = true
    this.state.thinking = false
  }

  playing(active: boolean) {
    if (this.state.status !== 'running' || !this.pendingAudio) return
    this.state.speaking = this.pendingAudio = active
    if (!active) this.policy.interacted(this.now())
    this.log(active ? 'AI_SPEECH_STARTED' : 'AI_SPEECH_COMPLETED')
    this.emit()
  }

  private accept(scene: Scene) {
    const now = this.now()
    if (
      !Number.isFinite(scene.at) ||
      scene.at > now ||
      now - scene.at >= eventTTL ||
      scene.at < this.acceptingScenesSince ||
      scene.at < (this.state.scene?.at ?? 0)
    )
      return false
    this.state.scene = { ...scene }
    if (scene.event && !scene.focused && scene.confidence >= 0.75 && scene.importance >= 0.6) {
      const key = scene.app + ' · ' + scene.event
      this.events = [
        ...this.events.filter((e) => e.key !== key),
        { key, at: scene.at, scene: { ...scene } },
      ].slice(-4)
    }
    return true
  }

  // Keep a few salient moments in RAM. Distinguish them from the latest frame
  // when the user asks about what just happened, even after an app switch.
  private currentScene(action: Turn['action']) {
    const scene = this.state.scene
    const now = this.now()
    if (!scene || now - scene.at >= eventTTL) return
    if (action === 'COMMENT') return scene
    const prior = this.events.filter(
      (e) => now - e.at < 5 * 60_000 && e.key !== scene.app + ' · ' + scene.event,
    )
    if (!prior.length) return scene
    const earlier = prior
      .slice(-3)
      .map((e) => e.key)
      .join('、')
    return { ...scene, summary: scene.summary + '（此前五分钟的画面曾出现：' + earlier + '）' }
  }

  async onScene(scene: Scene) {
    if (this.state.status !== 'running') return
    const previous = this.state.scene
    if (!this.accept(scene)) {
      this.log('INTERACTION_DECIDED', { action: 'SILENCE', reason: 'stale' })
      return
    }
    const busy = !!this.turn || this.state.listening || this.pendingAudio
    if (this.turn?.action === 'COMMENT' && (scene.focused || previous?.app !== scene.app)) {
      this.cancel('stale')
    }
    this.emit()
    const frequency = this.state.frequencyOverride ?? this.prefs.frequency
    const decision = this.policy.decide(scene, frequency, busy, this.now())
    this.log('INTERACTION_DECIDED', decision)
    if (decision.action === 'COMMENT') await this.generate('COMMENT', '', decision.expiresAt)
  }

  async message(raw: string) {
    if (this.state.status !== 'running') return
    const text = raw.trim().slice(0, 2000)
    if (!text) {
      this.speechCancel()
      return
    }
    this.cancel('message')
    this.policy.interacted(this.now())
    const control = sessionControl(text, this.prefs.name)
    const receipt = this.retractable
    this.retractable = undefined
    if (control) {
      const reply = this.controlReply(control, receipt)
      // A request for silence deserves immediate, visible feedback without TTS.
      // Keep local controls out of future model context and memory extraction.
      const at = this.now()
      const lines: Line[] = [
        { role: 'user', text, at },
        { role: 'assistant', text: reply, at },
      ]
      for (const line of lines) {
        this.localLines.add(line)
        this.append(line)
      }
      this.log('SESSION_CONTROL', { kind: control.kind })
      if (control.kind !== 'quiet') {
        this.pendingAudio = true
        if (this.hooks.speak(reply) === false) this.pendingAudio = false
      }
      this.emit()
      return
    }
    this.log('INTERACTION_DECIDED', { action: 'RESPOND', reason: 'user' })
    await this.generate('RESPOND', text)
  }

  private controlReply(control: Control, receipt: Runtime['retractable']) {
    if (control.kind === 'undo') {
      if (!receipt) return '刚才没有可以撤回的明确记忆请求。你可以在记忆里查看。'
      const age = this.now() - receipt.line.at
      if (age < 0 || age >= 120_000) return '已经过了两分钟，请到记忆里确认要忘掉哪一条。'
      try {
        if (receipt.undo()) {
          this.state.lines = this.state.lines.filter(
            (line) => line !== receipt.line && line !== receipt.reply,
          )
          this.log('MEMORY_RETRACTED')
          return '刚才那次记录已撤回。'
        }
      } catch {
        this.log('MEMORY_RETRACT_FAILED')
      }
      return '没能撤回，请到记忆里确认一下。'
    }
    this.clearFrequency()
    if (control.kind === 'resume') {
      if (this.prefs.frequency === 'quiet') this.state.frequencyOverride = 'balanced'
      return '好，有意思的时候我再搭话。'
    }
    this.state.frequencyOverride = 'quiet'
    if (!control.minutes) return '这次陪伴我先不主动搭话，你随时可以问我。'
    const duration = control.minutes * 60_000
    this.state.quietUntil = this.now() + duration
    this.quietTimer = setTimeout(() => this.emit(), duration)
    this.quietTimer.unref()
    return `我先安静 ${control.minutes} 分钟，你随时可以问我。`
  }

  private append(line: Line) {
    this.state.lines = [...this.state.lines.slice(-19), line]
  }

  private async generate(action: Turn['action'], text: string, expiresAt?: number) {
    const started = this.now()
    const turn: Turn = {
      id: ++this.sequence,
      action,
      controller: new AbortController(),
      started,
      expiresAt,
      emitted: false,
    }
    this.turn = turn
    this.state.thinking = true
    const recent = this.state.lines.filter((line) => !this.localLines.has(line)).slice(-8)
    let localReply: string | undefined
    if (text) {
      const line: Line = { role: 'user', text, at: started }
      this.append(line)
      if (this.prefs.remember) {
        try {
          const saved = this.store.remember(text, started, (undo) => {
            this.retractable = { line, undo }
          })
          if (saved) this.log('MEMORY_SAVED')
          localReply = this.store.nameReply(text, saved)
        } catch {
          this.hooks.error('这条记忆没能存到本机。')
        }
      }
    }
    this.emit()

    // Bound even a non-cooperative provider. Aborting must release the caller,
    // independently of when a remote model or stalled iterator finally exits.
    const cancelled = new Promise<void>((resolve) => {
      turn.controller.signal.addEventListener('abort', () => resolve(), { once: true })
    })
    const timeoutMs = expiresAt ? expiresAt - started : 60_000
    const timer = setTimeout(
      () => {
        if (this.turn !== turn) return
        this.cancel('timeout')
        if (action === 'RESPOND') this.hooks.error('等了太久还没收到回复，可以再说一次。')
        this.emit()
      },
      Math.max(1, timeoutMs),
    )

    try {
      await Promise.race([this.stream(turn, text, recent, localReply), cancelled])
    } catch (error) {
      if (this.turn === turn) {
        this.log('GENERATION_FAILED', { turn: turn.id })
        // The provider exposes actionable, redacted errors. Never log a response body.
        this.hooks.error(
          error instanceof Error && /^[\u4e00-\u9fa5]/.test(error.message)
            ? error.message
            : '暂时没能接上对话，请检查模型连接。',
        )
      }
    } finally {
      clearTimeout(timer)
      if (this.turn === turn) {
        this.turn = undefined
        this.state.thinking = false
        this.log('GENERATION_ENDED', { turn: turn.id, emitted: turn.emitted, ms: this.now() - started })
        this.emit()
      }
    }
  }

  private async stream(turn: Turn, text: string, recent: Line[], localReply?: string) {
    const { signal } = turn.controller
    // A question about the previous moment must not turn into a claim about the current scene.
    const past = asksResult(text) && /刚才|刚刚|上一局|上局|刚那|那把/.test(text) && !/现在|当前/.test(text)
    const recentEvents = this.events.filter((e) => this.now() - e.at < eventTTL)
    let evidence =
      past &&
      recentEvents.length === 1 &&
      !this.state.scene?.focused &&
      this.state.scene?.app === recentEvents[0]?.scene.app &&
      (!this.state.scene?.event || this.state.scene.event === recentEvents[0]?.scene.event)
        ? recentEvents[0].scene
        : undefined
    if (
      evidence &&
      !instantReply({
        action: 'RESPOND',
        text,
        scene: evidence,
        recent: [],
        memories: [],
        name: '',
        style: '',
      })
    )
      evidence = undefined
    if (turn.action === 'RESPOND' && !localReply && !evidence && needsEyes(text)) {
      turn.reading = true
      try {
        const frame = await this.hooks.freshScene(signal, text)
        if (this.turn !== turn) return
        if (frame && this.accept(frame)) this.emit()
      } catch {
        if (this.turn !== turn) return
        this.log('SCENE_UNAVAILABLE')
      } finally {
        turn.reading = false
      }
    }
    const { name, style, remember } = this.prefs
    const scene = evidence ?? this.currentScene(turn.action)
    const context = scene ? [scene.app, scene.summary, scene.event].join(' ') : ''
    let memories: string[] = []
    if (remember && !localReply) {
      try {
        memories = this.store.recall(text, context, this.now())
      } catch {
        this.log('MEMORY_UNAVAILABLE')
      }
    }
    const input: ChatInput = { action: turn.action, text, name, style, recent, memories, scene }
    if (!localReply) {
      const conflicts =
        past &&
        this.events.filter((e) => this.now() - e.at < eventTTL && instantReply({ ...input, scene: e.scene }))
          .length > 1
      localReply = conflicts ? '你说的是刚结束的那局，还是前一局？' : instantReply(input)
      if (localReply)
        this.log('EVIDENCE_REPLY', {
          turn: turn.id,
          source: evidence ? 'recent' : scene && asksResult(text) ? 'frame' : 'memory',
        })
    }
    this.log(localReply ? 'LOCAL_RECALL' : 'GENERATION_STARTED', {
      turn: turn.id,
      action: turn.action,
      memoryCount: memories.length,
    })
    let line: Line | undefined
    for await (const chunk of localReply ? [localReply] : this.hooks.chat(input, signal)) {
      if (this.turn !== turn) return
      // A comment gets one sentence. Commas can split TTS chunks mid-sentence,
      // so wait for final punctuation and drain the remaining usage metadata.
      if (turn.action === 'COMMENT' && line && /[。！？!?]$/.test(line.text)) continue
      const sentence = chunk.trim()
      if (!sentence) continue
      if (!line && turn.action === 'COMMENT' && this.hooks.canComment) {
        const current = await this.hooks.canComment(signal)
        if (this.turn !== turn) return
        if (!current) {
          this.cancel('changed-before-play')
          this.emit()
          return
        }
      }
      const now = this.now()
      if (
        turn.expiresAt &&
        (now >= turn.expiresAt || this.state.scene?.focused || this.state.scene?.app !== scene?.app)
      ) {
        this.cancel('stale')
        this.emit()
        return
      }
      if (!line) {
        line = { role: 'assistant', text: '', at: now }
        if (turn.action === 'RESPOND' && this.retractable) this.retractable.reply = line
        this.append(line)
        this.state.thinking = false
        turn.emitted = true
        this.log('FIRST_SENTENCE', { turn: turn.id, ms: now - turn.started })
        if (turn.action === 'COMMENT') this.policy.commented(now)
        else this.policy.interacted(now)
      }
      line.text += sentence
      this.pendingAudio = true
      if (this.hooks.speak(sentence) === false) this.pendingAudio = false
      this.emit()
    }
  }
}
