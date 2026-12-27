import { destinations } from '../settings'
import { PcmPlayer, PlaybackGate } from '../voice/pcm'
import { realtimePcm } from '../voice/vad'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowUp,
  AudioLines,
  BookHeart,
  Check,
  ChevronRight,
  ChevronDown,
  CircleAlert,
  Headphones,
  Keyboard,
  MessageCircle,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  Moon,
  Pause,
  Play,
  RefreshCw,
  Settings2,
  Settings as Gear,
  ShieldCheck,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
  PanelTopClose,
  Feather,
  Radio,
} from 'lucide-react'
import { Microphone, Speaker, listVoices } from '../voice/renderer'
import {
  type Bridge,
  type View,
  type Action,
  type Memory,
  type Settings,
  type Source,
  type SourceIssue,
} from '../shared'
import { ConnectionPanel } from './connection'
import './style.css'

declare global {
  interface Window {
    awy: Bridge
  }
}
const api = window.awy
let showError = (s: string) => {}
function niceError(e: unknown) {
  return (e instanceof Error ? e.message : '操作失败，请重试。').replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    '',
  )
}
async function send(action: Action) {
  try {
    await api.action(action)
    return true
  } catch (e) {
    showError(niceError(e))
    return false
  }
}
const save = (patch: Partial<Settings>) => send({ type: 'settings', patch })
const frequencies = {
  quiet: ['只听你说', '只在你开口时回应', Moon],
  balanced: ['偶尔搭话', '有意思的时刻，偶尔聊一句', Feather],
  lively: ['多聊一点', '有新鲜事时，更愿意主动聊', MessageCircle],
} as const

const gate = new PlaybackGate()
let seq = 0
let streamInput = false
const pcm = new PcmPlayer((active, id) => void send({ type: 'playing', active, seq: id }))
const audio = new Speaker({
  onStart: () => void send({ type: 'playing', seq, active: true }),
  onEnd: () => void send({ type: 'playing', seq, active: false }),
  onError: (text) => {
    showError(text)
    void send({ type: 'playing', seq, active: false })
  },
})
const mic = new Microphone({
  onFrame(frame) {
    if (streamInput) void send({ type: 'samples', bytes: realtimePcm(frame) })
  },
  onStart() {
    const acknowledge = gate.interrupt()
    pcm.stop()
    audio.stop()
    void send({ type: 'speech' }).finally(acknowledge)
  },
  onEnd: (wav) => void send({ type: 'wav', wav }),
  onError: (text) => {
    showError(text)
    void send({ type: 'micFailed' })
  },
  onLevel: (level) => document.documentElement.style.setProperty('--level', String(level)),
})
function Dialog({
  title,
  children,
  close,
  wide = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={close}
      className={wide ? 'wide' : ''}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="inner">
        <header>
          <h2>{title}</h2>
          <button aria-label="关闭" className="round" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}
function Switch({ active }: { active: boolean }) {
  return (
    <span className={'switch ' + (active ? 'on' : '')}>
      <i />
    </span>
  )
}
function MemoryPanel({ v }: { v: View }) {
  const [list, setList] = useState<Memory[]>([])
  const [pending, ask] = useState('')
  const reload = () =>
    void api
      .memories()
      .then(setList)
      .catch((e) => showError(niceError(e)))
  useEffect(reload, [v.session.lines.at(-1)?.at])
  return (
    <>
      <button
        className="listitem"
        role="switch"
        aria-checked={v.settings.remember}
        onClick={() => save({ remember: !v.settings.remember })}
      >
        <BookHeart />
        <span>
          <b>记住我们聊过的事</b>
          <small>关闭后暂停保存和回忆，已有记忆仍保留。</small>
        </span>
        <Switch active={v.settings.remember} />
      </button>
      <p className="hint">
        只在这台电脑上保存你的偏好、约定和重要经历。 对话时会把相关记忆发给你配置的模型。
      </p>
      {!list.length ? (
        <div className="empty">
          <Feather />
          <h3>还没有记下什么</h3>
          <p>试着说「记住，我最喜欢玩辅助」。</p>
        </div>
      ) : (
        list.map((m) => (
          <section key={m.id} className="memory">
            <span>
              <small>
                {m.kind} · {new Date(m.at).toLocaleDateString('zh-CN')}
              </small>
              <p>{m.text}</p>
            </span>
            {pending === m.id ? (
              <>
                <button className="text" onClick={() => ask('')}>
                  取消
                </button>
                <button
                  className="danger"
                  onClick={async () => {
                    await send({ type: 'forget', text: m.id })
                    reload()
                    ask('')
                  }}
                >
                  确认忘记
                </button>
              </>
            ) : (
              <button aria-label="忘记这条" className="round" onClick={() => ask(m.id)}>
                <Trash2 />
              </button>
            )}
          </section>
        ))
      )}
      {!!list.length && <p className="hint">忘记后不再从记忆中调取。本次对话的上下文会在陪伴结束时清空。</p>}
    </>
  )
}

function SettingsPanel({ v, close, connection }: { v: View; close: () => void; connection: boolean }) {
  const [tab, select] = useState(connection ? 1 : 0)
  const [form, set] = useState(v.settings)
  const [voices, setVoices] = useState(listVoices)
  const [msg, error] = useState('')
  const [preview] = useState(() => new Speaker({ onError: error }))
  useEffect(() => {
    const refresh = () => setVoices(listVoices())
    speechSynthesis.addEventListener('voiceschanged', refresh)
    return () => {
      speechSynthesis.removeEventListener('voiceschanged', refresh)
      if (preview.speaking) preview.stop()
    }
  }, [])
  const change = (val: Partial<Settings>) => set((f) => ({ ...f, ...val }))
  async function apply() {
    const { name, style, voice, sampleSeconds } = form
    try {
      await api.action({ type: 'settings', patch: { name, style, voice, sampleSeconds } })
      close()
    } catch (e) {
      error(niceError(e))
    }
  }
  const field = (label: string, key: 'name' | 'style', max = 100, ph = '') => (
    <label>
      {label}
      <input
        autoComplete="off"
        type="text"
        maxLength={max}
        value={form[key]}
        placeholder={ph}
        onChange={(e) => change({ [key]: e.target.value })}
      />
    </label>
  )
  return (
    <>
      <nav>
        {['陪伴风格', '模型连接', '运行记录'].map((t, i) => (
          <button
            key={t}
            aria-pressed={i === tab}
            onClick={() => {
              select(i)
              error('')
            }}
          >
            {t}
          </button>
        ))}
      </nav>
      {tab === 0 && (
        <>
          {field('伙伴的名字', 'name', 12)}
          {field('说话的方式', 'style', 80)}
          <div className="flex">
            <label>
              声音
              <select value={form.voice} onChange={(e) => change({ voice: e.target.value })}>
                <option value="">系统中文声音</option>
                {voices.map((x) => (
                  <option key={x.voiceURI} value={x.voiceURI}>
                    {x.name} · {x.lang}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="secondary"
              disabled={!voices.length || v.session.status === 'running'}
              onClick={() => {
                preview.stop()
                preview.push('嗨，我是' + form.name + '，今天也一起吧。', form.voice)
              }}
            >
              <Volume2 />
              试听
            </button>
          </div>
          <p className="hint">
            {v.session.status === 'running'
              ? '暂停陪伴后可以试听。'
              : voices.length
                ? '使用电脑上的中文声音。建议戴耳机，减少回声。'
                : '未找到中文声音，请在系统中安装普通话语音。'}
          </p>
          <label>
            画面采样间隔（秒）
            <input
              type="number"
              min={1}
              max={60}
              value={form.sampleSeconds || ''}
              onChange={(e) => change({ sampleSeconds: Number(e.target.value) })}
            />
          </label>
          <p className="hint">静止画面会自动降频。你开口提问时，{form.name}会再看一眼。</p>
        </>
      )}
      {tab === 1 && <ConnectionPanel v={v} api={api} close={close} />}
      {tab === 2 && (
        <>
          <p className="hint">
            本次启动最近 100 次调用，耗时包括模型加载。费用 按服务商实际账单或 Codex 使用额度计算。
          </p>
          {!v.metrics.length && (
            <div className="empty">
              <Radio />
              <h3>还没有模型调用</h3>
            </div>
          )}
          {v.metrics.map((m, i) => (
            <div className="metric" key={i}>
              <b>
                {
                  { chat: '聊天', vision: '看画面', asr: '转写', realtime: '实时对话', tts: '合成声音' }[
                    m.kind
                  ]
                }
              </b>
              <span>{m.model}</span>
              <small>
                {m.ok ? '完成' : '中止或失败'} · {m.ms} ms{' '}
                {m.inputTokens != null && m.outputTokens != null
                  ? ' · ' + (m.inputTokens + m.outputTokens) + ' tokens'
                  : ''}
              </small>
            </div>
          ))}
        </>
      )}
      {msg && (
        <p role="alert" className="accent">
          {msg}
        </p>
      )}
      {tab === 0 && (
        <footer>
          <button className="primary" onClick={apply}>
            保存设置
          </button>
        </footer>
      )}
    </>
  )
}

function Choose({ v, close, start }: { v: View; close: () => void; start: boolean }) {
  const [items, set] = useState<Source[]>()
  const [issue, setIssue] = useState<SourceIssue>()
  const [loading, wait] = useState(false)
  async function load() {
    wait(true)
    set(undefined)
    setIssue(undefined)
    try {
      const result = await api.sources()
      if (Array.isArray(result)) set(result)
      else setIssue(result)
    } catch (e) {
      setIssue({ message: niceError(e), canOpenSettings: false })
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    if (!start) void load()
  }, [])
  async function choose(id?: string) {
    if (!(await send({ type: 'source', id }))) return
    if (start) await send({ type: 'start' })
    close()
  }
  return (
    <>
      <p className="hint">{destinations(v.settings)}。 可随时停止共享，暂停时也会停止采集。</p>
      {!items && !loading && !issue && (
        <button className="listitem choose" onClick={load}>
          <Monitor />
          <span>
            <b>选择窗口或屏幕</b>
            <small>看着同一幅画面，边玩边聊</small>
          </span>
          <ChevronRight />
        </button>
      )}
      {loading ? (
        <div className="empty">正在读取可共享的窗口…</div>
      ) : issue ? (
        <div>
          <p className="accent" role="alert">
            {issue.message}
          </p>
          {issue.canOpenSettings && api.platform === 'darwin' && (
            <button className="text" onClick={() => send({ type: 'privacy' })}>
              打开系统录屏设置
            </button>
          )}
        </div>
      ) : (
        items && (
          <div className="sources">
            {items.length === 0 && <p>没有可用窗口</p>}
            {items.map((s) => (
              <button key={s.id} onClick={() => choose(s.id)} title={s.name}>
                <img src={s.thumbnail} alt="" />
                <b>{s.name}</b>
              </button>
            ))}
          </div>
        )
      )}
      <footer>
        {(items || issue) && (
          <button className="text" onClick={load}>
            <RefreshCw />
            刷新
          </button>
        )}
        <button className="secondary" onClick={() => (start || v.source ? choose() : close())}>
          {start ? (
            <>
              <Headphones />
              只聊天，不看画面
            </>
          ) : v.source ? (
            <>
              <MonitorOff />
              停止共享
            </>
          ) : (
            '取消'
          )}
        </button>
      </footer>
    </>
  )
}
function Transcript({ v }: { v: View }) {
  const [text, set] = useState('')
  const bottom = useRef<HTMLDivElement>(null)
  const { lines, status } = v.session
  useEffect(() => {
    bottom.current?.scrollIntoView()
  }, [lines.length, lines.at(-1)?.text])
  return (
    <>
      <p className="hint">仅显示本次陪伴最近 20 条，结束后清空。</p>
      <div className="transcript">
        {!lines.length && (
          <div className="empty">
            <AudioLines />
            <h3>我在这儿</h3>
            <p>直接说话，或者打字聊聊。</p>
          </div>
        )}
        {lines.map((line, i) => (
          <div className="entry" key={line.at + '-' + i}>
            <small>
              {line.role === 'user' ? '你' : v.settings.name} ·{' '}
              {new Date(line.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
            </small>
            <p>{line.text}</p>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (text.trim() && status === 'running') {
            void send({ type: 'submit', text })
            set('')
          }
        }}
      >
        <input
          autoFocus
          maxLength={2000}
          placeholder={status === 'running' ? '想说点什么…' : '继续陪伴后可以聊天'}
          aria-label="输入消息"
          value={text}
          disabled={status !== 'running'}
          onChange={(e) => set(e.target.value)}
        />
        <button className="round" aria-label="发送" disabled={status !== 'running' || !text.trim()}>
          <ArrowUp />
        </button>
      </form>
    </>
  )
}
function Time({ start, active }: { start: number; active: boolean }) {
  const [elapsed, tick] = useState(0)
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => tick((t) => t + 1), 1000)
    return () => clearInterval(timer)
  }, [active, start])
  return (
    <time>
      {[Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60]
        .map((n) => String(n).padStart(2, '0'))
        .join(':')}
    </time>
  )
}
type Sheet = 'connect' | 'memory' | 'settings' | 'source' | 'start' | 'frequency' | 'lines' | 'info'
function App() {
  const [view, update] = useState<View>()
  const [sheet, setSheet] = useState<Sheet>()
  async function open(name: Sheet) {
    if (await send({ type: 'panel', active: true }))
      setSheet(name === 'source' && view?.session.status === 'idle' && !ready ? 'connect' : name)
  }
  const [notice, warn] = useState('')
  const [micLive, setLive] = useState(false)
  const voice = useRef('')
  const close = () => {
    setSheet(undefined)
    void send({ type: 'panel', active: false })
  }
  useEffect(() => {
    showError = warn
    const off = api.listen((message) => {
      if (message.kind === 'view') {
        update(message.data)
        voice.current = message.data.settings.voice
        const cfg = message.data.settings
        streamInput = cfg.provider === 'api' && cfg.voiceMode !== 'file'
      } else if (message.kind === 'stop') {
        gate.stopped(message.seq)
        audio.stop()
        pcm.stop()
      } else if (message.kind === 'error') warn(message.text)
      else if (!gate.accepts(message.seq)) return
      else if (message.kind === 'pcm') pcm.push(message.seq, message.chunk, message.done)
      else if (message.kind === 'say') {
        seq = message.seq
        audio.push(message.text, voice.current)
      }
    })
    void send({ type: 'refresh' })
    return () => {
      off()
      pcm.stop()
      audio.stop()
    }
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => warn(''), 9000)
    return () => clearTimeout(timer)
  }, [notice])
  const run = view?.session.status === 'running'
  const listen = !!(run && view?.settings.mic && (view?.localVoice || view?.settings.cloudAsr))
  useEffect(() => {
    if (!listen) return
    let cancelled = false
    void mic
      .start()
      .then(() => {
        if (!cancelled) setLive(true)
      })
      .catch(() => {})
    return () => {
      cancelled = true
      mic.stop()
      setLive(false)
    }
  }, [listen])
  useEffect(() => {
    if (view?.session.status === 'idle' && sheet === 'lines') close()
  }, [view?.session.status])
  if (!view) return null
  const { session: s, settings: c, source, localVoice, modelIssue } = view
  const idle = s.status === 'idle'
  const couldListen = localVoice || c.cloudAsr
  const paused = s.status === 'paused'
  const codex = c.provider === 'codex'
  const ready = codex ? view.codexFound : view.hasKey
  const activeFrequency = s.frequencyOverride ?? c.frequency
  const until = s.quietUntil
    ? new Date(s.quietUntil).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : ''
  const textOnly = !c.mic || !couldListen
  const err = modelIssue || (c.mic && !couldListen ? '未安装本机语音识别，仍可打字聊天。' : '')
  const label = paused
    ? '已暂停'
    : s.speaking
      ? '正在说话'
      : view.transcribing
        ? '正在转写'
        : s.listening
          ? '在听你说'
          : s.thinking
            ? '想一想…'
            : micLive
              ? '在听呢'
              : '陪伴中'
  const last = s.lines.at(-1)
  const title = idle
    ? '嗨，我是' + c.name
    : paused
      ? '等你回来'
      : s.speaking
        ? c.name + '说'
        : view.transcribing
          ? '正在听清这句话'
          : s.thinking
            ? '让我想想'
            : s.listening
              ? '你说，我听着'
              : c.name + '在这里'
  const line = idle
    ? '打游戏、看视频，或者一起发会儿呆。'
    : paused
      ? '画面和麦克风都已暂停。'
      : last
        ? last.role === 'user'
          ? '你说「' + last.text + '」'
          : last.text
        : textOnly
          ? '随时可以打字和我聊聊。'
          : micLive
            ? '直接跟我说话就好，随时可以打断我。'
            : '正在连接麦克风…'
  const frequency = frequencies[activeFrequency]
  const sound = () => save({ sound: !c.sound })
  const toggle = () => {
    warn('')
    if (idle && !ready) {
      void open('connect')
      return
    }
    if (idle && !source) {
      open('start')
      return
    }
    void send({ type: idle ? 'start' : paused ? 'resume' : 'pause' })
  }
  const privacy = !ready
    ? '配置 API Key'
    : codex
      ? 'Codex · 临时'
      : (c.voiceMode === 'native' ? '实时语音' : c.voiceMode === 'stream' ? '流式转写' : 'API') +
        ' · ' +
        new URL(c.baseUrl).host
  const dialogTitle = {
    memory: '我们的记忆',
    settings: '设置',
    connect: '模型连接',
    source: '共享画面',
    start: '想一起看点什么？',
    frequency: '主动搭话',
    lines: '最近对话',
    info: '画面与隐私',
  }
  return (
    <main>
      <div className="scene">
        <div className="sky" aria-hidden="true">
          {[1, 2, 3, 4, 5, 6, 7].map((i) => (
            <i key={i} />
          ))}
        </div>
        <header className={'top ' + api.platform}>
          <div className="brand">
            <AudioLines />
            AWY
          </div>
          <div className="tools">
            <button onClick={() => open('memory')}>
              <BookHeart />
              记忆
            </button>
            <button onClick={() => open('settings')} aria-label="设置" title="设置">
              <Gear />
            </button>
            {run && (
              <button
                onClick={() => send({ type: 'hide' })}
                title="收起到托盘，继续陪伴"
                aria-label="收起到托盘"
              >
                <PanelTopClose />
              </button>
            )}
          </div>
        </header>
        <div className="greeting">
          {!idle && (
            <div className="activity">
              <i className={paused ? '' : 'live'} />
              {label}
              <Time start={s.startedAt!} active={run} />
            </div>
          )}
          <h1 className={title.length > 8 ? 'long' : ''}>
            {title}
            {idle && (
              <svg className="stars" viewBox="0 0 44 42" aria-hidden="true">
                <path d="M15 8 Q17 24 30 25 Q17 27 15 42 Q12 27 0 25 Q13 23 15 8M32 0 Q33 10 42 11 Q33 13 32 22 Q30 13 23 11 Q31 10 32 0" />
              </svg>
            )}
          </h1>
          <p className="sub" aria-live="polite">
            {view.partial || (view.transcribing ? '语音识别中，随时可以打断。' : line)}
          </p>
          <div className="actions">
            <button className="primary" onClick={toggle}>
              {run ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
              {idle ? '开始陪伴' : run ? '暂停陪伴' : '继续陪伴'}
            </button>
            {!idle && (
              <button
                className="glass"
                aria-label="结束陪伴"
                title="结束陪伴"
                onClick={() => send({ type: 'end' })}
              >
                <Square size={15} fill="currentColor" />
              </button>
            )}
            <button
              className="glass"
              aria-label={c.sound ? '关闭朗读' : '开启朗读'}
              title={c.sound ? '关闭朗读' : '开启朗读'}
              onClick={sound}
            >
              {c.sound ? <Volume2 /> : <VolumeX />}
            </button>
            {(s.speaking || s.thinking || view.transcribing) && (
              <button
                className="glass"
                aria-label="打断"
                title="打断"
                onClick={() => send({ type: 'interrupt' })}
              >
                <MicOff />
              </button>
            )}
          </div>
        </div>
        {!idle && (
          <button className="caption" onClick={() => open('lines')}>
            <Keyboard />
            最近对话
            <ChevronRight />
          </button>
        )}
      </div>
      <div className="deck">
        <div className="section-title">
          <h2 title={s.scene?.summary}>
            {idle
              ? '陪伴偏好'
              : paused
                ? '陪伴已暂停'
                : source
                  ? s.scene?.summary || '等待画面识别…'
                  : '语音与画面'}
          </h2>
          <button
            className={ready ? 'provider-status' : 'provider-status setup'}
            onClick={() => open(idle ? 'connect' : 'info')}
          >
            <ShieldCheck />
            {privacy}
          </button>
        </div>
        <div className="cards">
          <button className="card screen" aria-label="共享画面" onClick={() => open('source')}>
            <span className="tile">
              <Monitor />
            </span>
            <span className="copy">
              <b>共享画面</b>
              <small title={source?.name}>{source?.name || (idle ? '选择窗口或屏幕' : '未共享')}</small>
            </span>
            <ChevronRight />
          </button>
          <button
            className="card mic"
            role="switch"
            aria-label="麦克风"
            aria-checked={c.mic}
            onClick={() => save({ mic: !c.mic })}
          >
            <span className={'tile ' + (micLive ? 'active' : '')}>{c.mic ? <Mic /> : <MicOff />}</span>
            <span className="copy">
              <b>麦克风</b>
              <small>
                {!c.mic
                  ? '已关闭'
                  : !couldListen
                    ? '识别未就绪'
                    : paused
                      ? '已暂停'
                      : idle
                        ? '开始后开启'
                        : micLive
                          ? '正在聆听'
                          : '连接中…'}
              </small>
            </span>
            <Switch active={c.mic} />
          </button>
          <button className="card frequency" aria-label="主动搭话" onClick={() => open('frequency')}>
            <span className="tile">
              <MessageCircle />
            </span>
            <span className="copy">
              <b>主动搭话</b>
              <small>
                {until ? '安静至 ' + until : (s.frequencyOverride ? '本次 · ' : '') + frequency[0]}
              </small>
            </span>
            <ChevronDown />
          </button>
        </div>
      </div>
      {(err || notice) && (
        <aside role="alert">
          <CircleAlert />
          <span>{notice || err}</span>
          {!notice && (
            <>
              <button onClick={() => send({ type: 'refresh' })}>重试</button>
              <button onClick={() => open('connect')}>查看设置</button>
            </>
          )}{' '}
          {notice && (
            <button aria-label="知道了" onClick={() => warn('')}>
              <X />
            </button>
          )}
        </aside>
      )}
      {sheet && (
        <Dialog
          title={dialogTitle[sheet]}
          close={close}
          wide={sheet === 'source' || sheet === 'settings' || sheet === 'connect'}
        >
          {run && source?.id.startsWith('screen:') && (
            <p className="hint accent">为保护隐私，弹窗打开时暂停整屏采集。</p>
          )}
          {(sheet === 'settings' || sheet === 'connect') && (
            <SettingsPanel v={view} close={close} connection={sheet === 'connect'} />
          )}
          {sheet === 'memory' && <MemoryPanel v={view} />}
          {sheet === 'lines' && <Transcript v={view} />}
          {(sheet === 'source' || sheet === 'start') && (
            <Choose v={view} close={close} start={sheet === 'start'} />
          )}
          {sheet === 'frequency' && run && (
            <div className="quietControl">
              {s.frequencyOverride ? (
                <button
                  className="text"
                  onClick={async () => {
                    if (await send({ type: 'restoreFrequency' })) close()
                  }}
                >
                  <RefreshCw />
                  恢复原偏好 · {frequencies[c.frequency][0]}
                </button>
              ) : (
                activeFrequency !== 'quiet' && (
                  <button
                    className="text"
                    onClick={async () => {
                      if (await send({ type: 'quiet' })) close()
                    }}
                  >
                    <Moon />
                    安静 10 分钟
                  </button>
                )
              )}
              <p className="hint">
                {until ? '安静至 ' + until + '。' : ''}也可以说「安静一会儿」或「可以主动聊了」。
              </p>
            </div>
          )}
          {sheet === 'frequency' &&
            (Object.keys(frequencies) as Settings['frequency'][]).map((key) => {
              const [name, note, Icon] = frequencies[key]
              return (
                <button
                  className="listitem"
                  key={key}
                  aria-pressed={activeFrequency === key}
                  onClick={async () => {
                    if (await save({ frequency: key })) close()
                  }}
                >
                  <Icon />
                  <span>
                    <b>{name}</b>
                    <small>{note}</small>
                  </span>
                  {activeFrequency === key && <Check />}
                </button>
              )
            })}
          {sheet === 'info' && (
            <>
              <p>{destinations(c)}。可能消耗额度。</p>
              <p>语音由 AI 合成。AWY 不保存原始音频和截图。启用记忆后，偏好和重要经历会保存在本机。</p>
              <p>
                暂停会停止采集和播放。陪伴时关掉窗口，AWY 会在{api.platform === 'darwin' ? '菜单栏' : '托盘'}
                继续运行。结束陪伴后清空最近对话。
              </p>
              <button className="text" onClick={() => open('settings')}>
                <Settings2 />
                查看设置
              </button>
            </>
          )}
        </Dialog>
      )}
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
