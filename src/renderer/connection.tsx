import { destinations } from '../settings'
import { useEffect, useRef, useState } from 'react'
import { Check, KeyRound, LoaderCircle, Terminal, Trash2, ShieldCheck, Headphones } from 'lucide-react'
import { type Service, type Bridge, type Settings, type View } from '../shared'

export function ConnectionPanel({ v, api, close }: { v: View; api: Bridge; close: () => void }) {
  const [form, setForm] = useState(v.settings)
  const [remember, setRemember] = useState(v.keySaved)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [info, setInfo] = useState('')
  const [error, setError] = useState('')
  const [temporaryMic, setTemporaryMic] = useState(
    v.localVoice && v.settings.provider === 'codex' && v.settings.mic,
  )
  const [part, selectPart] = useState<'key' | 'models' | 'voice' | 'read'>('key')
  const describe = () => {
    try {
      return destinations({ ...form, provider: 'api', cloudAsr: true })
    } catch {
      return '请检查服务地址'
    }
  }
  const active = useRef(true)
  const codex = form.provider === 'codex'
  const same = v.hasKey && form.baseUrl.trim().replace(/\/+$/, '') === v.settings.baseUrl
  const testVoice = part === 'voice' && form.voiceMode !== 'file' && !codex
  const locked = v.session.status !== 'idle'
  const busy = checking || saving

  useEffect(
    () => () => {
      active.current = false
      void api.action({ type: 'cancelProbe' })
    },
    [api],
  )
  function change(patch: Partial<Settings>) {
    setInfo('')
    setError('')
    setForm((f) => ({ ...f, ...patch }))
  }
  function modelField(
    label: string,
    key:
      | 'chatModel'
      | 'visionModel'
      | 'asrModel'
      | 'baseUrl'
      | 'ttsModel'
      | 'ttsVoice'
      | 'streamModel'
      | 'realtimeModel'
      | 'realtimeVoice',
  ) {
    return (
      <label>
        {label}
        <input
          spellCheck={false}
          autoComplete="off"
          maxLength={key === 'baseUrl' ? 500 : 120}
          value={form[key]}
          onChange={(e) => change({ [key]: e.target.value, ...(key === 'baseUrl' ? { apiKey: '' } : {}) })}
        />
      </label>
    )
  }
  function override(k: Service, title: string) {
    const route = form.routes[k]
    const update = (baseUrl: string, apiKey?: string) =>
      change({ routes: { ...form.routes, [k]: { baseUrl, apiKey } } })
    return (
      <div className="override">
        <label className="checkline">
          <input
            type="checkbox"
            checked={!!route}
            onChange={(e) => {
              if (e.target.checked) update('', '')
              else {
                const routes = { ...form.routes }
                delete routes[k]
                change({ routes })
              }
            }}
          />
          {title}使用独立地址和密钥
        </label>
        {route && (
          <div className="flex">
            <label>
              {title}地址
              <input
                value={route.baseUrl}
                placeholder="https://…/v1"
                spellCheck={false}
                onChange={(e) => update(e.target.value, '')}
              />
            </label>
            <label>
              {title}密钥
              <input
                value={route.apiKey ?? ''}
                type="password"
                autoComplete="off"
                placeholder={
                  v.routeKeys.includes(k) && route.apiKey === undefined ? '已配置' : '填写独立 Key'
                }
                onChange={(e) => update(route.baseUrl, e.target.value)}
              />
            </label>
          </div>
        )}
      </div>
    )
  }
  async function connect(mode: 'save' | 'probe' | 'forget') {
    setInfo('')
    setError('')
    if (!codex && mode !== 'forget' && !form.apiKey.trim() && !same) {
      setError('请填写 API Key，或切换到 Codex 临时体验。')
      return
    }
    const enabledRoutes = { ...form.routes }
    // Preserve inactive overrides that have a credential, even while using a different mode.
    for (const k of ['asr', 'realtime', 'tts'] as const) {
      const inactive =
        k === 'asr'
          ? form.voiceMode === 'native'
          : k === 'realtime'
            ? form.voiceMode !== 'native'
            : form.ttsMode === 'system'
      if (inactive && !enabledRoutes[k]?.apiKey && !v.routeKeys.includes(k)) delete enabledRoutes[k]
    }
    const patch: Partial<Settings> =
      mode === 'forget'
        ? { apiKey: '', routes: {} }
        : codex
          ? { provider: 'codex', cloudAsr: false, mic: temporaryMic }
          : {
              provider: 'api',
              baseUrl: form.baseUrl,
              chatModel: form.chatModel,
              visionModel: form.visionModel,
              cloudAsr: true,
              asrModel: form.asrModel,
              voiceMode: form.voiceMode,
              streamModel: form.streamModel,
              realtimeModel: form.realtimeModel,
              realtimeVoice: form.realtimeVoice,
              ttsMode: form.ttsMode,
              ttsModel: form.ttsModel,
              ttsVoice: form.ttsVoice,
              ttsSpeed: form.ttsSpeed,
              routes: enabledRoutes,
              ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
            }
    if (
      !codex &&
      mode === 'save' &&
      Object.entries(enabledRoutes).some(
        ([k, r]) =>
          !r?.baseUrl.trim() ||
          (!r.apiKey?.trim() && !(r.apiKey === undefined && v.routeKeys.includes(k as Service))),
      )
    ) {
      const missing = Object.keys(enabledRoutes)
        .filter((k) => {
          const r = form.routes[k as Service]
          return !r?.apiKey?.trim() && (!v.routeKeys.includes(k as Service) || r?.apiKey !== undefined)
        })
        .map((k) => ({ asr: '转录', vision: '视觉', realtime: '实时语音', tts: '朗读' })[k])
      setError('请填写' + missing.join('、') + '的独立地址和密钥，或取消独立配置。')
      return
    }
    try {
      if (mode === 'probe') {
        setChecking(true)
        const started = performance.now()
        await api.action({
          type: 'probe',
          patch,
          voice: part === 'voice' && form.voiceMode !== 'file' && !codex,
        })
        if (active.current)
          setInfo(
            (testVoice ? '已建立语音会话' : '对话连接成功') +
              ' · ' +
              ((performance.now() - started) / 1000).toFixed(1) +
              ' 秒。' +
              (testVoice ? '未发送音频。' : '视觉和语音尚未测试。'),
          )
      } else {
        setSaving(true)
        await api.action({
          type: 'settings',
          patch,
          saveKey: mode === 'forget' ? false : codex ? undefined : remember,
        })
        if (active.current) close()
      }
    } catch (e) {
      if (active.current)
        setError(
          e instanceof Error
            ? e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
            : '连接失败，请检查设置。',
        )
    } finally {
      if (active.current) {
        setChecking(false)
        setSaving(false)
      }
    }
  }

  return (
    <section className="connection">
      <fieldset disabled={busy || locked}>
        <div className="providers">
          <button aria-pressed={!codex} onClick={() => change({ provider: 'api' })}>
            <KeyRound />
            API Key
          </button>
          <button aria-pressed={codex} onClick={() => change({ provider: 'codex', apiKey: '' })}>
            <Terminal />
            Codex 临时体验
          </button>
        </div>
        {codex ? (
          <div>
            <h3>{v.codexFound ? '已找到 Codex CLI' : '未找到 Codex CLI'}</h3>
            <p className="hint">
              使用这台电脑上的 Codex 登录，按账号额度计量。所选画面、对话和相关记忆会发往
              Codex。回复可能需要几秒。
            </p>
            <label className="checkline">
              <input
                type="checkbox"
                disabled={!v.localVoice}
                checked={temporaryMic}
                onChange={(e) => setTemporaryMic(e.target.checked)}
              />
              <Headphones /> {v.localVoice ? '用已安装的 Whisper 识别语音' : '未安装语音识别，可打字体验'}
            </label>
            <p className="hint">
              Codex 负责看图和对话。
              {temporaryMic
                ? '只有转写文字会发给 Codex，原始语音留在电脑上。'
                : '从「最近对话」打字，回复可用系统声音朗读。'}
            </p>
          </div>
        ) : (
          <>
            <div className="parts">
              {(['key', 'models', 'voice', 'read'] as const).map((name, i) => (
                <button
                  key={name}
                  aria-pressed={part === name}
                  onClick={() => {
                    selectPart(name)
                    setError('')
                    setInfo('')
                  }}
                >
                  {['基本连接', '对话与视觉', '语音方式', '朗读'][i]}
                </button>
              ))}
            </div>
            {part === 'key' && (
              <>
                <label>
                  API Key
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={2048}
                    value={form.apiKey}
                    placeholder={same ? '已配置，留空保留原密钥' : '粘贴你的 API Key'}
                    onChange={(e) => change({ apiKey: e.target.value })}
                  />
                </label>
                <div className="keep">
                  <label className="checkline">
                    <input
                      type="checkbox"
                      checked={remember}
                      onChange={(e) => setRemember(e.target.checked)}
                    />
                    用系统加密记住密钥
                  </label>
                  {(v.hasKey || v.keySaved) && (
                    <button className="text" onClick={() => connect('forget')}>
                      <Trash2 />
                      清除密钥
                    </button>
                  )}
                </div>
                {modelField('API 地址 · OpenAI 兼容', 'baseUrl')}
                <p className="hint">
                  <ShieldCheck />
                  默认共用一个 Key。可在对话与视觉、语音方式里单独配置。{!remember && '密钥仅本次有效。'}
                </p>
              </>
            )}
            {part === 'models' && (
              <>
                <div className="flex">
                  {modelField('对话模型', 'chatModel')}
                  {modelField('视觉模型', 'visionModel')}
                </div>
                {override('vision', '视觉')}
                <p className="hint">选窗后按画面变化分析。闲聊优先用已知场景，只有需要时才重新看图。</p>
              </>
            )}
            {part === 'voice' && (
              <>
                <label>
                  语音输入与回应
                  <select
                    value={form.voiceMode}
                    onChange={(e) => change({ voiceMode: e.target.value as Settings['voiceMode'] })}
                  >
                    <option value="file">分段转录 · 说完再识别</option>
                    <option value="stream">流式转录 · 边说边识别</option>
                    <option value="native">实时语音 · 直接听和说</option>
                  </select>
                </label>
                {form.voiceMode === 'file'
                  ? modelField('语音转录模型', 'asrModel')
                  : modelField('流式转录模型', 'streamModel')}
                {form.voiceMode === 'native' ? (
                  <>
                    <div className="flex">
                      {modelField('实时语音模型', 'realtimeModel')}
                      {modelField('实时音色', 'realtimeVoice')}
                    </div>
                    {override('realtime', '实时语音')}
                    <p className="hint">
                      实时模型接收说话片段及相关上下文。主动评论、文字对话和明确事实短答仍使用「朗读」的设置。
                    </p>
                  </>
                ) : (
                  override('asr', '转录')
                )}
              </>
            )}
            {part === 'read' && (
              <>
                <label>
                  朗读方式
                  <select
                    value={form.ttsMode}
                    onChange={(e) => change({ ttsMode: e.target.value as Settings['ttsMode'] })}
                  >
                    <option value="system">系统声音</option>
                    <option value="api">语音合成 API · PCM</option>
                  </select>
                </label>
                {form.ttsMode === 'api' && (
                  <>
                    <div className="flex">
                      {modelField('合成模型', 'ttsModel')}
                      {modelField('合成音色', 'ttsVoice')}
                    </div>
                    <label>
                      朗读语速 · {form.ttsSpeed}×
                      <input
                        type="range"
                        min="0.5"
                        max="2"
                        step="0.1"
                        value={form.ttsSpeed}
                        onChange={(e) => change({ ttsSpeed: Number(e.target.value) })}
                      />
                    </label>
                    {override('tts', '朗读')}
                  </>
                )}
              </>
            )}
            <p className="hint destinations">{describe()}。按服务商计费，声音由 AI 合成。</p>
          </>
        )}
      </fieldset>
      {locked ? (
        <p className="hint accent">结束陪伴后可以更换连接。</p>
      ) : (
        <>
          {error ? (
            <p className="accent" role="alert">
              {error}
            </p>
          ) : (
            <p className={'hint ' + (info ? 'success' : '')} role="status">
              {info ||
                (testVoice
                  ? '仅验证语音会话握手，不发送音频和画面。'
                  : '测试只发送一条简短文字，不打开麦克风或屏幕。')}
            </p>
          )}
          <footer>
            <button
              className="text"
              disabled={busy || (codex && !v.codexFound)}
              onClick={() => connect('probe')}
            >
              {checking ? (
                <>
                  <LoaderCircle className="spin" />
                  测试中…
                </>
              ) : info ? (
                <>
                  <Check />
                  重新测试
                </>
              ) : testVoice ? (
                '测试语音连接'
              ) : (
                '测试对话连接'
              )}
            </button>
            <button
              className="primary"
              disabled={busy || (codex && !v.codexFound)}
              onClick={() => connect('save')}
            >
              {codex ? '使用 Codex' : '保存连接'}
            </button>
          </footer>
        </>
      )}
    </section>
  )
}
