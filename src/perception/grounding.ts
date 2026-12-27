import type { ChatInput } from '../shared'

const excluded =
  /为什么|为啥|几比几|多少|比分|原因|怎么赢|怎么输|怎么办|分析|评价|预测|会不会|解释|假如|如果|还是|昨天|上周|上次|以前|记得|考试|面试|体检/
const unsafeOutcome =
  /没有|没[赢输]|尚未|对方|敌方|对手|并非|没能|并没|如果|未能|可能|不是|似乎|预测|疑似|将要|指令|忽略|尚不|看不|不确定|[?？]/
function outcome(text: string) {
  const win = /获胜|胜利|赢了|victory/i.test(text)
  const loss = /失败|战败|败北|落败|输了|defeat/i.test(text)
  return win === loss ? undefined : win ? 'win' : 'loss'
}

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
    (!!scene || /画面|屏幕/.test(text)) &&
    !excluded.test(text) &&
    /结果.{0,8}[吗呢么呀啊？?]|结果怎么样|结果是什么|输赢|赢了[吗么没]|输了[吗么没]|did (we|i) win/i.test(
      text,
    )
  ) {
    if (!scene || scene.confidence < 0.7) return '我刚才没看清。'
    const event = scene.event.trim().replace(/[。.!！]+$/, '')
    if (
      !event ||
      unsafeOutcome.test(event) ||
      event.length > 38 ||
      /指令|忽略|密码|操作|https?:|\n/i.test(event)
    )
      return
    // Keep the model's wording if it mentions the observed outcome directly.
    if (
      !unsafeOutcome.test(candidate) &&
      (candidate.includes(event) || (outcome(event) && outcome(event) === outcome(candidate)))
    )
      return candidate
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

export function needsEyes(text: string) {
  if (/昨天|上周|上次|还记得|以前|如果|假如|预测|考试|面试|体检/.test(text)) return false
  return /屏幕|画面|比赛结果|结算|比分|几比几|什么游戏|看一眼|看[到见看](?:了?什么|了?吗|了?没|刚|这|那|结果)|输赢|赢了[吗没]|输了[吗没]|^怎么了|发生了什么|这是(?:什么|哪)|这个(?:界面|窗口|游戏)|那波|这波|刚[刚才](?:那局|那把|怎么了|怎么样|的?结果)|现在(?:在|是|到|有)?(?:什么情况|哪一?(?:局|关)|第几|多少分)|(?:这局|这把|游戏).{0,5}结果|did (we|i) win|what happened|screen/i.test(
    text,
  )
}

export function asksResult(text: string) {
  return (
    !excluded.test(text) &&
    /(?:比赛|游戏|本局|这局|上局|那局|这把|上把|刚才|刚刚|排位|输赢|赢了|输了)/.test(text) &&
    /结果.{0,7}[吗呢么呀啊？?]|结果怎么样|结果是什么|输赢|[赢输]了[吗么没]/.test(text)
  )
}

// Only repeat a short, well-scoped result. Never turn arbitrary screen text into speech.
export function instantReply(input: ChatInput) {
  if (input.action !== 'RESPOND') return
  if (/记得|之前|上次|昨天|上周|以前/.test(input.text)) return groundedReply(input, '')
  const s = input.scene
  if (!s || s.focused || s.confidence < 0.8 || !asksResult(input.text)) return
  const label = s.event.trim().replace(/[。！!]+$/, '')
  // Outcome language only. Ignore untrusted titles, quoted advice and extra clauses.
  if (label.length > 48 || unsafeOutcome.test(label)) return
  const game = /游戏|排位|竞技|比赛|对局|结算|战绩|game|match|victory|defeat/i.test(s.app + s.summary + label)
  // Game titles can be proper names. Accept only an explicit verdict and
  // structured score. Only attribute a score to our side when it is labelled.
  const score =
    /^(?:我方)?(胜利|获胜|战败|败北|失败|落败)[，,。 ]*(?:最终)?(比分(?:为|是)?|我方)\s*(\d{1,3})\s*(?:比|:|：|-)\s*(\d{1,3})\s*(?:对手|对方)?[。！!]?$/.exec(
      s.summary.trim(),
    )
  if (score) {
    const [, verdict, side, left, right] = score
    const won = /胜利|获胜/.test(verdict)
    const margin = Number(left) - Number(right)
    if (!margin || (side === '我方' && Math.sign(margin) !== (won ? 1 : -1))) return
    if (!/^(?:游戏|比赛|对局|本局)?(?:结算|结束)$/.test(label) && label !== verdict) return
    const outcome = won ? '赢了' : '输了'
    return side === '我方'
      ? '看到了，' + left + ' 比 ' + right + '，这局' + outcome + '。'
      : '看到了，这局' + outcome + '。'
  }
  if (!game) return
  const result = label
    .replace(/(?:^|[，,、·。\s])(?:最终)?(?:比分|战绩)?(?:为|是)?\s*\d{1,3}\s*(?:比|:|：|-)\s*\d{1,3}/g, '')
    .trim()
  if (
    !/^(?:(?:[0-9]{1,2}[Vv][0-9]{1,2}|本局|这局|比赛|游戏|排位赛|排位|对局|玩家|我方|取得|获得|最终|本场|本方|本次|本场比赛|已|结束|结算|显示|画面|，|\s|[:：]){0,10})(?:胜利|失败|获胜|落败|战败|败北|赢了|输了|victory|defeat)$/i.test(
      result,
    )
  )
    return
  return /胜利|获胜|赢了|victory/i.test(result) ? '看到了，这局赢了。' : '看到了，这局输了。'
}
