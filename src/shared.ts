export interface Source {
  id: string
  name: string
  thumbnail?: string
}
export interface ModelConfig {
  baseUrl: string
  apiKey: string
  visionModel: string
  chatModel: string
  sampleSeconds: number
}
export interface Metric {
  kind: 'vision' | 'chat' | 'asr'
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
}
export interface Memory {
  id: string
  text: string
  at: number
  kind: string
}
export interface Settings extends Prefs, ModelConfig {
  voice: string
  cloudAsr: boolean
  asrModel: string
  mic: boolean
  sound: boolean
}
export const defaults: Settings = {
  name: '阿雾',
  style: '温柔放松，偶尔开个小玩笑',
  frequency: 'balanced',
  remember: true,
  voice: '',
  mic: true,
  sound: true,
  baseUrl: 'http://127.0.0.1:11434/v1',
  apiKey: '',
  visionModel: 'qwen3-vl:2b',
  chatModel: 'qwen2.5:1.5b',
  sampleSeconds: 2,
  cloudAsr: false,
  asrModel: 'whisper-1',
}
export interface View {
  session: Snapshot
  settings: Settings
  hasKey: boolean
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
  | { kind: 'stop' }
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
    }
  | { type: 'submit' | 'forget'; text: string }
  | { type: 'playing'; active: boolean; seq: number }
  | { type: 'panel'; active: boolean }
  | { type: 'wav'; wav: Uint8Array }
  | { type: 'source'; id?: string }
  | { type: 'settings'; patch: Partial<Settings> }
export interface Bridge {
  platform: string
  action: (command: Action) => Promise<void>
  sources: () => Promise<Source[]>
  memories: () => Promise<Memory[]>
  listen: (fn: (push: Push) => void) => () => void
}
