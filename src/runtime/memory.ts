import { DatabaseSync } from 'node:sqlite'
import type { Memory } from '../shared'

const compact = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '')
// The subject is already NFKC-normalized. Keep suffixes in names like C++ and F#
// without changing how we strip punctuation from notes, queries and nicknames.
const preferenceKey = (subject: string) =>
  subject
    .toLowerCase()
    .replace(/([a-z0-9](?:\+\+|#))|[\s\p{P}\p{S}]/gu, '$1')
    .replace(/了$/, '')
const sensitive =
  /密码|验证码|密钥|令牌|身份证|银行卡|手机号|邮箱|passw(or)?d|api[ _-]?key|token|secret|https?:\/\/|@|[0-9]{7}|(?:sk-|ghp_|Bearer\s+)\w+/i
const nickname =
  /^(?:以后|平时)?(?:叫我|你可以叫我|你就叫我|你叫我|喊我|我叫(?!你)|我的名字是)([\p{L}\p{N}·_-]{1,18})$/u
const asksName =
  /^(?:你|你还|还)?(?:记得|知道)?(?:我叫什么(?:名字)?|我的名字是什么|你(?:该|应该)?怎么叫我|(?:上次)?我让你怎么叫我|你叫我什么)(?:来着|吗|呀|啊|呢)?$/
const request = /^(请|麻烦你)?(帮我|给我|替我)?(记住|记下|记一下)(了|来)?[,:，：\s]*/

// A deliberately narrow, user-speech-only allowlist. Never persist window titles,
// model output, raw transcripts or inferred "facts" from screenshots.
function extract(raw: string) {
  const value = raw
    .normalize('NFKC')
    .trim()
    .replace(/[。.!！]+$/, '')
  if (
    !value ||
    value.length > 120 ||
    sensitive.test(value) ||
    asksName.test(compact(value)) ||
    /喜欢.{0,6}(?:什么|哪)|不要记|别记|不用记|不要保存|别保存|不用保存|不必记|不许记|[?？]|[吗嘛呢]$/.test(
      value,
    )
  )
    return

  const explicit = request.test(value)
  const text = value.replace(request, '').trim()
  const key = compact(text)
  if (key.length < 2) return

  if (nickname.test(text) && !/什么|怎么|谁|哪位/.test(text)) return { text, kind: '约定', key: 'nickname' }
  const pref =
    /^我(?:平时|一直|其实|现在|最|比较|很|特别|已经)?(?:喜[欢愛爱]|爱|偏爱|讨厌|不喜欢|不爱|不再喜欢|常玩|习惯|不习惯)(.+)$/.exec(
      text,
    )
  if (pref) return { text, kind: '偏好', key: 'pref:' + preferenceKey(pref[1]) }
  if (explicit || /^我希望你/.test(text)) return { text, kind: '约定', key: 'note:' + key }
  if (
    /^(?:(?:今天|昨天|刚刚|上周|最近|这周|这次|这局|今晚|我|我们|总算|终于|第一次|已经|刚|又)){1,4}(?:赢了|输了|连赢|连输|拿到|通关|打通|跑通|上线|发布|完成|做完|考过|通过了|学会|开始学|在做|在开发)/.test(
      text,
    )
  ) {
    return { text, kind: '经历', key: 'event:' + key }
  }
}

function terms(text: string) {
  const clean = compact(text)
  const result = new Set<string>()
  for (let i = 1; i < clean.length; i++) result.add(clean.slice(i - 1, i + 1))
  return result
}

export class MemoryStore {
  private readonly db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint TEXT UNIQUE NOT NULL,
        text TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL
      );
    `)
  }

  private atomic<T>(change: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = change()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  remember(raw: string, at: number, onSaved?: (undo: () => boolean) => void) {
    const entry = extract(raw)
    if (!entry) return false
    const { previous, saved, pruned } = this.atomic(() => {
      // Older versions saved C, C++ and C# under the same key. Move the
      // surviving row before an upsert can overwrite it or create a duplicate.
      if (entry.kind === '偏好') {
        const oldKey = entry.key.replace(/[+#]/g, '')
        const old = this.db.prepare('SELECT text FROM memories WHERE fingerprint=?').get(oldKey)
        if (old) {
          const key = extract(String(old.text))?.key
          if (key && key !== oldKey && key.replace(/[+#]/g, '') === oldKey)
            this.db
              .prepare('UPDATE OR IGNORE memories SET fingerprint=? WHERE fingerprint=?')
              .run(key, oldKey)
        }
      }
      const previous = this.db.prepare('SELECT * FROM memories WHERE fingerprint=?').get(entry.key)
      const saved = this.db
        .prepare(
          `
        INSERT INTO memories (fingerprint, text, kind, at) VALUES (?, ?, ?, ?)
        ON CONFLICT(fingerprint) DO UPDATE SET text=excluded.text, kind=excluded.kind, at=excluded.at
        RETURNING id
      `,
        )
        .get(entry.key, entry.text, entry.kind, at)!
      const pruned = this.db
        .prepare(
          `
        DELETE FROM memories WHERE id IN (SELECT id FROM memories ORDER BY at DESC,id DESC LIMIT -1 OFFSET 250)
        RETURNING *
      `,
        )
        .get()
      return { previous, saved, pruned }
    })
    if (pruned?.id === saved.id) return false
    // In-memory receipt for this exact write. A replacement or duplicate restores
    // its old value and timestamp. Never delete whichever row happens to be newest.
    if (request.test(raw.trim()))
      onSaved?.(() =>
        this.atomic(() => {
          const guard = [saved.id, entry.key, entry.text, at]
          const result = previous
            ? this.db
                .prepare(
                  'UPDATE memories SET text=?, kind=?, at=? WHERE id=? AND fingerprint=? AND text=? AND at=?',
                )
                .run(previous.text, previous.kind, previous.at, ...guard)
            : this.db
                .prepare('DELETE FROM memories WHERE id=? AND fingerprint=? AND text=? AND at=?')
                .run(...guard)
          if (!result.changes) return false
          if (pruned)
            this.db
              .prepare('INSERT INTO memories (id, fingerprint, text, kind, at) VALUES (?, ?, ?, ?, ?)')
              .run(pruned.id, pruned.fingerprint, pruned.text, pruned.kind, pruned.at)
          return true
        }),
      )
    return true
  }

  // Confirm only the nickname that was actually saved. A small model can
  // confuse its own name with the user's even when given the right memory.
  nameReply(raw: string, saved: boolean) {
    const updating = saved && extract(raw)?.key === 'nickname'
    if (!updating && !asksName.test(compact(raw))) return
    const row = this.db.prepare("SELECT text FROM memories WHERE fingerprint='nickname'").get()
    const name = row && nickname.exec(String(row.text))?.[1]
    if (!name) return '我还没记下你的称呼。'
    return updating ? `好，以后就叫你${name}。` : `${name}呀。`
  }

  list(): Memory[] {
    return this.db
      .prepare('SELECT CAST(id AS TEXT) id, text, kind, at FROM memories ORDER BY at DESC, memories.id DESC')
      .all()
      .map((row) => ({
        id: String(row.id),
        text: String(row.text),
        at: Number(row.at),
        kind: String(row.kind),
      }))
  }

  recall(query: string, context: string, now: number): string[] {
    const topic = terms(query + ' ' + context)
    const wantsRecall = /记得|记住了|还记|上次|之前|昨天|以前|上回/.test(query)
    return this.list()
      .map((memory) => {
        const words = terms(memory.text)
        let matches = 0
        for (const word of words) if (topic.has(word)) matches++
        const ageDays = Math.max(0, now - memory.at) / 86_400_000
        const relevance = matches / Math.sqrt(words.size || 1)
        const general = nickname.test(memory.text) || memory.text.startsWith('我希望你')
        const score = (relevance + (general ? 0.2 : 0) + (wantsRecall ? 0.1 : 0)) / (1 + ageDays / 90)
        return { memory, score }
      })
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map(({ memory }) => memory.text.replace(nickname, '用户的称呼是「$1」'))
  }

  forget(id: string) {
    this.db.prepare('DELETE FROM memories WHERE id=?').run(id)
  }

  close() {
    this.db.close()
  }
}
