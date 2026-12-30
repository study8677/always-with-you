import assert from 'node:assert/strict'
import test from 'node:test'
import { sessionControl } from '../src/runtime/controls'

test('direct quiet requests in both scripts last ten minutes', () => {
  for (const text of ['別打擾我一下', '別打擾我一會兒', '别打扰我一下', '别打扰我一会儿']) {
    assert.deepEqual(sessionControl(text, '小明'), { kind: 'quiet', minutes: 10 })
  }
})

test('mentioning a quiet request does not change the session', () => {
  for (const text of ['「別打擾我一下」', '別打擾我一下？', '我不是說別打擾我一會兒']) {
    assert.equal(sessionControl(text, '小明'), undefined)
  }
})
