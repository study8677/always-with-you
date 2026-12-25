// Only a whole, direct utterance can change the session. Keep quote marks,
// questions and negations intact so discussing a command never executes it.
export type Control = { kind: 'quiet'; minutes?: number } | { kind: 'resume' } | { kind: 'undo' }

function compact(text: string): string {
  return text.normalize('NFKC').replace(/\s/g, '')
}

export function sessionControl(raw: string, name: string): Control | undefined {
  if (raw.length > 60) return
  let words = compact(raw).replace(/[。.!]+$/, '')
  const address = compact(name)
  if (address && words.startsWith(address + ',')) words = words.slice(address.length + 1)
  // Both local transcription variants occur for colloquial Mandarin.
  const simplified: Record<string, string> = {
    請: '请',
    別: '别',
    動: '动',
    說: '说',
    話: '话',
    靜: '静',
    會: '会',
    兒: '儿',
    記: '记',
    條: '条',
    剛: '刚',
    這: '这',
    鐘: '钟',
    續: '续',
    復: '复',
    現: '现',
    兩: '两',
  }
  words = words
    .replace(/[請別動說話靜會兒記條剛這鐘續復現兩]/g, (c) => simplified[c])
    .replace(/^请?(?:你)?/, '')

  if (/^(?:先)?(?:别|不要|不用)(?:再)?主动(?:说话|聊天|聊|搭话|开口|找我聊天)(?:了)?$/.test(words)) {
    return { kind: 'quiet' }
  }
  if (/^(?:先)?(?:安静|别说话|别打扰我)(?:一会儿?|一下)(?:吧)?$/.test(words))
    return { kind: 'quiet', minutes: 10 }
  const duration =
    /^(?:先)?安静([1-9]|[1-5]\d|60|一|两|二|三|四|五|六|七|八|九|十|十五|二十|三十)分钟(?:吧)?$/.exec(words)
  if (duration) {
    const minutes: Record<string, number> = {
      一: 1,
      两: 2,
      二: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      七: 7,
      八: 8,
      九: 9,
      十: 10,
      十五: 15,
      二十: 20,
      三十: 30,
    }
    return { kind: 'quiet', minutes: minutes[duration[1]] ?? Number(duration[1]) }
  }
  if (
    /^(?:(?:现在)?(?:你)?可以(?:继续|再)?主动(?:说话|聊天|聊|搭话|开口|找我聊天)了|恢复主动(?:聊天|搭话|说话))$/.test(
      words,
    )
  )
    return { kind: 'resume' }
  if (
    /^(?:(?:别|不要|不用)(?:记|记住|保存)(?:这条|这句|刚才那条|刚才那句)|(?:这条|这句|刚才那条|刚才那句)(?:别|不要|不用)(?:记|记住|保存))(?:了)?$/.test(
      words,
    )
  )
    return { kind: 'undo' }
}
