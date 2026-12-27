export interface Source {
  id: string
  name: string
  thumbnail?: string
}
export interface SourceIssue {
  message: string
  canOpenSettings: boolean
}
export interface ModelConfig {
  routes?: Routes
  provider?: 'api' | 'codex'
  baseUrl: string
  apiKey: string
  visionModel: string
  chatModel: string
  sampleSeconds: number
}
export interface Metric {
  kind: 'vision' | 'chat' | 'asr' | 'tts' | 'realtime'
  model: string
  ms: number
  ok: boolean
  inputTokens?: number
  outputTokens?: number
  images?: number
}
export interface Scene {
  app: string
  summary: string
  event: string
  importance: number
  confidence: number
  focused: boolean
  at: number
}
export interface Line {
  role: 'user' | 'assistant'
  text: string
  at: number
}
export interface ChatInput {
  action: 'RESPOND' | 'COMMENT'
  text: string
  scene?: Scene
  recent: Line[]
  memories: string[]
  name: string
  style: string
}
export interface Prefs {
  name: string
  style: string
  frequency: 'quiet' | 'balanced' | 'lively'
  remember: boolean
}
export interface Snapshot {
  status: 'idle' | 'running' | 'paused'
  listening: boolean
  thinking: boolean
  speaking: boolean
  scene?: Scene
  lines: Line[]
  startedAt?: number
  frequencyOverride?: Prefs['frequency']
  quietUntil?: number
}
export interface Memory {
  id: string
  text: string
  at: number
  kind: string
}
export const services = ['vision', 'asr', 'tts', 'realtime'] as const
export type Service = (typeof services)[number]
export type ServiceKeys = Partial<Record<Service, string>>
export type Routes = Partial<Record<Service, { baseUrl: string; apiKey?: string }>>
export interface Settings extends Prefs, ModelConfig {
  routes: Routes
  voiceMode: 'file' | 'stream' | 'native'
  ttsMode: 'system' | 'api'
  ttsModel: string
  ttsVoice: string
  ttsSpeed: number
  realtimeModel: string
  realtimeVoice: string
  streamModel: string
  provider: 'api' | 'codex'
  voice: string
  cloudAsr: boolean
  asrModel: string
  mic: boolean
  sound: boolean
}
export const defaults: Settings = {
  routes: {},
  voiceMode: 'file',
  ttsMode: 'system',
  ttsModel: 'gpt-4o-mini-tts',
  ttsVoice: 'coral',
  ttsSpeed: 1,
  realtimeModel: 'gpt-realtime-2.1-mini',
  realtimeVoice: 'marin',
  streamModel: 'gpt-live-transcribe',
  name: '阿雾',
  style: '温柔放松，偶尔开个小玩笑',
  frequency: 'balanced',
  remember: true,
  voice: '',
  mic: true,
  sound: true,
  provider: 'api',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  visionModel: 'gpt-5.4-mini',
  chatModel: 'gpt-5.4-mini',
  sampleSeconds: 2,
  cloudAsr: true,
  asrModel: 'gpt-transcribe',
}
export interface View {
  session: Snapshot
  settings: Settings
  hasKey: boolean
  routeKeys: Service[]
  transcribing: boolean
  partial: string
  keySaved: boolean
  codexFound: boolean
  localVoice: boolean
  source?: Source
  metrics: Metric[]
  modelIssue?: string
  analyzing: boolean
}
export type Push =
  | { kind: 'view'; data: View }
  | { kind: 'error'; text: string }
  | { kind: 'say'; text: string; seq: number }
  | { kind: 'stop'; seq: number }
  | { kind: 'pcm'; seq: number; chunk: Uint8Array; done: boolean }
export type Action =
  | {
      type:
        | 'start'
        | 'pause'
        | 'resume'
        | 'end'
        | 'interrupt'
        | 'speech'
        | 'hide'
        | 'refresh'
        | 'micFailed'
        | 'privacy'
        | 'restoreFrequency'
        | 'quiet'
    }
  | { type: 'submit' | 'forget'; text: string }
  | { type: 'playing'; active: boolean; seq: number }
  | { type: 'panel'; active: boolean }
  | { type: 'samples'; bytes: Uint8Array }
  | { type: 'wav'; wav: Uint8Array }
  | { type: 'source'; id?: string }
  | { type: 'probe'; voice?: boolean; patch: Partial<Settings> }
  | { type: 'cancelProbe' }
  | { type: 'settings'; patch: Partial<Settings>; saveKey?: boolean }
export interface Bridge {
  platform: string
  action: (command: Action) => Promise<void>
  sources: () => Promise<Source[] | SourceIssue>
  memories: () => Promise<Memory[]>
  listen: (fn: (push: Push) => void) => () => void
}
