import assert from 'node:assert/strict'
import { test } from 'node:test'
import { groundedReply, instantReply } from '../src/perception/grounding'
import { defaults, type ChatInput } from '../src/shared'
import { updateSettings } from '../src/settings'
const ask: ChatInput = {
  action: 'RESPOND',
  text: '你看见刚才的结果了吗？',
  recent: [],
  memories: [],
  name: '小波',
  style: '轻松',
  scene: {
    at: 123,
    app: '应用',
    summary: '有提示',
    event: '测试全部通过',
    confidence: 0.86,
    focused: false,
    importance: 0.8,
  },
}
test('direct answers cite the detected event when a model merely reacts or contradicts it', () => {
  assert.match(groundedReply(ask, '真不容易！')!, /测试全部通过/)
  assert.equal(groundedReply(ask, '测试全部通过啦！'), '测试全部通过啦！')
  assert.match(groundedReply({ ...ask, scene: { ...ask.scene!, event: '败北' } }, '赢了！')!, /败北/)
  assert.match(groundedReply({ ...ask, scene: { ...ask.scene!, confidence: 0.3 } }, '通过了！')!, /没看清/)
  assert.equal(groundedReply({ ...ask, action: 'COMMENT' }, '真不容易！'), undefined)
  assert.equal(groundedReply({ ...ask, text: '这局真不容易。' }, '真不容易！'), undefined)
})
test('only one clear preference may ground an explicit recall question', () => {
  const input = { ...ask, text: '还记得我喜欢玩什么位置吗？', memories: ['我喜欢玩辅助'] }
  assert.match(instantReply(input)!, /你喜欢玩辅助/)
  assert.equal(instantReply({ ...input, action: 'COMMENT' }), undefined)
  assert.match(groundedReply(input, '上单')!, /你喜欢玩辅助/)
  assert.equal(groundedReply({ ...input, memories: ['我喜欢玩射手', '我喜欢玩辅助'] }, '上单'), undefined)
  assert.equal(groundedReply({ ...input, memories: [] }, '辅助'), undefined)
})
test('a shared preference prefix alone cannot answer a topic-specific question', () => {
  const input = { ...ask, text: '你还记得我喜欢哪部电影吗？', memories: ['我喜欢吃面'] }
  assert.equal(instantReply(input), undefined)
  assert.equal(groundedReply(input, '吃面'), undefined)
  assert.match(instantReply({ ...input, memories: ['我喜欢电影《流浪地球》'] })!, /流浪地球/)
})
test('a matching action does not establish a specific gaming role', () => {
  const input = { ...ask, text: '还记得我喜欢玩什么位置吗？', memories: ['我喜欢玩象棋'] }
  assert.equal(instantReply(input), undefined)
  assert.equal(groundedReply(input, '象棋'), undefined)
})
test('settings never send a saved key to a changed host and validate sampling and address', () => {
  const user = { ...defaults, apiKey: 'test-only' }
  assert.equal(updateSettings(user, { baseUrl: 'https://api.example.com' }).apiKey, '')
  assert.equal(updateSettings(user, { name: '小雪' }).apiKey, user.apiKey)
  assert.equal(updateSettings(user, { apiKey: '' }).apiKey, '')
  assert.throws(() => updateSettings(user, { baseUrl: 'http://api.example.com/v1' }))
  assert.throws(() => updateSettings(user, { sampleSeconds: 0 }))
})

test('named games need an explicit outcome and consistent score before answering from a result screen', () => {
  const answer = (summary: string, event = '游戏结算') =>
    instantReply({ ...ask, text: '刚才那局赢了吗？', scene: { ...ask.scene!, app: '夜场', summary, event } })
  assert.match(answer('获胜，我方12比9对方')!, /12 比 9.*赢了/)
  assert.match(answer('失败，比分是11:8', '失败')!, /输了/)
  assert.doesNotMatch(answer('失败，比分是11:8', '失败')!, /11/)
  assert.match(answer('败北，我方3 : 5对手', '败北')!, /输了/)
  assert.equal(answer('我方12比9对方'), undefined)
  assert.equal(answer('胜利，我方4:6对手', '胜利'), undefined)
  assert.equal(answer('失败，我方6:6对手'), undefined)
  assert.equal(answer('预测胜利，我方8:3对手'), undefined)
  assert.equal(answer('获胜，我方8:3对手', '对手获胜'), undefined)
})
