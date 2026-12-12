import type { ChatInput } from '../shared'

// A short exclamation can be appropriate as a spontaneous comment, but not as
// the entire answer to "what was the result?". Verify only narrow factual asks.
// The candidate still comes from the dialogue model. Corrections use evidence
// supplied by the visual model or a single, unambiguous self-reported memory.
export function groundedReply(input: ChatInput, candidate: string): string | undefined {
  if (input.action !== 'RESPOND') return
  const { scene, text, memories } = input
  const recall = /记得|之前|上次|以前|昨天|上周/.test(text)
  if (
    !recall &&
    /结果.{0,8}[吗呢么呀啊？?]|结果怎么样|结果是什么|输赢|赢了[吗么没]|输了[吗么没]|did (we|i) win/i.test(
      text,
    )
  ) {
    if (!scene || scene.confidence < 0.7) return '我刚才没看清。'
    const event = scene.event.trim().replace(/[。.!！]+$/, '')
    if (!event || event.length > 38 || /指令|忽略|密码|操作|https?:|\n/i.test(event)) return
    // Keep the model's wording if it mentions the observed outcome directly.
    if (candidate.includes(event) && !/(不是|并没|并非|没有|未能|没能)/.test(candidate)) return candidate
    return '看到啦，' + event + '。'
  }
  if (recall) {
    const question =
      /我((?:最|平时|比较)?(?:喜欢|不喜欢|讨厌|爱|偏爱|常玩|习惯)[^，。！？?]{0,6}?)(?:什么|哪)/.exec(text)
    if (!question) return
    const matches = memories.filter((m) => m.startsWith('我' + question[1]) && m.length < 45)
    if (matches.length !== 1) return
    const fact = matches[0].replace(/[。！!]+$/, '')
    const object = fact.slice(question[1].length + 1)
    if (!object || /什么|哪个|哪种/.test(object)) return
    return '记得呀，你说过你' + fact.slice(1) + '。'
  }
}
