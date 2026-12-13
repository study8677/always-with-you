// macOS. Run directly against the current dist, e.g.
// node scripts/dynamic-smoke.mjs --runs=2 [--loss]
// Input and output timings are renderer events, not acoustic measurements.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export function summarize({ result, events, lines, decisions, changedAt, loss }) {
  const { input, inputEnd, ended, response, scene, speech } = result
  assert(input < changedAt && changedAt < ended, 'Scene must switch during synthetic speech')
  // The local diagnostic log records completed model calls. Relative start
  // and end offsets use the same clock as the audio source's ended event.
  const calls = events.filter((e) => e.event === 'MODEL')
  const byKind = (kind) => calls.filter((e) => e.kind === kind)
  const timing = (kind) =>
    byKind(kind).map((e) => ({ ms: e.ms, start: e.time - e.ms - ended, end: e.time - ended, ok: e.ok }))
  // This is a conservative sample check. Review the transcript for tone.
  const before = /随笔|初秋|阳光|窗前|树叶|叶子|阅读|等待/
  const win = /胜利|赢|贏|获胜|拿下|victory|win/i
  const lost = /失[败敗]|输|輸|落败|败北|没[有能]?(?:赢|贏|拿下)|defeat|lost|loss/i
  const matches = (value) => {
    const normalized = value.replace(/没[有能]?(?:赢|贏|拿下)|未能(?:赢|贏|拿下)/g, '落败')
    return loss
      ? lost.test(normalized) && !win.test(normalized)
      : win.test(normalized) && !lost.test(normalized)
  }
  const answer = lines.at(-1)
  const fresh = scene && scene.at >= changedAt && matches(scene.event + scene.summary)
  const onlyReply =
    decisions.filter((d) => d === 'RESPOND').length === 1 &&
    !decisions.includes('COMMENT') &&
    speech.every((t) => t > ended) &&
    lines.length === 2
  return {
    correct: !!fresh && onlyReply && matches(answer) && !before.test(answer),
    expected: loss ? 'loss' : 'win',
    observed: scene?.event,
    answer,
    onlyReply,
    switchIntoSpeechMs: changedAt - input,
    inputDurationMs: ended - input,
    fileEndToTtsMs: response - inputEnd,
    clipEndedToTtsMs: response - ended,
    calls: calls.length,
    failedCalls: calls.filter((c) => !c.ok).length,
    vision: timing('vision'),
    asr: timing('asr'),
    chat: timing('chat'),
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runs = Number(process.argv.find((arg) => arg.startsWith('--runs='))?.split('=')[1] ?? 1)
  assert(Number.isInteger(runs) && runs >= 1 && runs <= 10)
  const samples = []
  const digest = () => createHash('sha256').update(readFileSync('dist/main.js')).digest('hex')
  const baseline = digest()
  console.log('dist/main.js SHA256', baseline)
  for (let i = 0; i < runs; i++) {
    assert.equal(digest(), baseline, 'Build changed mid-benchmark')
    const run = spawnSync(
      process.execPath,
      [
        'scripts/companion-smoke.mjs',
        '--dynamic',
        ...(process.argv.includes('--codex') ? ['--codex'] : []),
        ...(process.argv.includes('--loss') ? ['--loss'] : []),
      ],
      { encoding: 'utf8' },
    )
    console.log(run.stdout)
    if (run.stderr) console.error(run.stderr)
    assert.equal(run.status, 0, 'Dynamic acquisition failed')
    const row = run.stdout.split('\n').find((l) => l.startsWith('AWY_DYNAMIC '))
    assert(row)
    samples.push(JSON.parse(row.slice('AWY_DYNAMIC '.length)))
  }
  const correct = samples.filter((s) => s.correct).length
  console.log({
    runs,
    correct,
    accuracy: correct / runs,
    meanClipEndedToTtsMs: Math.round(samples.reduce((n, s) => n + s.clipEndedToTtsMs, 0) / runs),
  })
  assert.equal(correct, runs, 'Review dynamic-scene grounding')
}
