import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { codexText, findCodex } from '../src/perception/codex'

const unix = { skip: process.platform === 'win32' }
const image = 'data:image/jpeg;base64,YWJj'

// An executable fixture tests the real stdio and process lifecycle. No login,
// network, desktop or user profile is involved.
function cli(t: TestContext, mode: string) {
  const home = mkdtempSync(join(tmpdir(), 'awy-test-'))
  const dir = join(home, '.local', 'bin')
  const path = join(dir, 'codex')
  const saved = {
    HOME: process.env.HOME,
    CODEX_HOME: process.env.CODEX_HOME,
    AWY_MUST_NOT_PASS: process.env.AWY_MUST_NOT_PASS,
  }
  t.after(() => {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    rmSync(home, { recursive: true, force: true })
  })
  process.env.HOME = home
  process.env.CODEX_HOME = home
  process.env.AWY_MUST_NOT_PASS = 'sentinel'
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path,
    `#!${process.execPath}
const mode=${JSON.stringify(mode)}
const assert=require('node:assert/strict')
const {writeFileSync}=require('node:fs')
const {join}=require('node:path')
assert.equal(process.env.AWY_MUST_NOT_PASS, undefined)
assert.equal(process.argv[2],'app-server')
for (const arg of ['stdio://','features.shell_tool=false','features.hooks=false','features.plugins=false','web_search="disabled"','orchestrator.skills.enabled=false','orchestrator.mcp.enabled=false']) assert(process.argv.includes(arg))
assert(!process.argv.join(' ').includes('secret-sample'))
assert(!process.argv.join(' ').includes('data:image'))
const msg=(data)=>process.stdout.write(JSON.stringify(data)+'\\n')
const threadId='test'
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {method,id,params:p}=JSON.parse(line)
  const reply=result=>msg({id,result})
  if (method==='initialize') reply({})
  if (method==='model/list') reply({data:[{model:'unit',isDefault:true,inputModalities:['image','text']}]})
  if (method==='config/read') reply({config:{mcp_servers:{demo:{}}}})
  if (method==='thread/start') {
    assert.deepEqual(p.config.mcp_servers,{demo:{enabled:false}})
    assert.deepEqual(p.environments,[])
    assert.deepEqual(p.dynamicTools,[])
    assert.deepEqual(p.selectedCapabilityRoots,[])
    assert(p.ephemeral)
    assert.equal(p.sandbox,'read-only')
    reply({thread:{id:threadId,ephemeral:p.ephemeral},modelProvider:'openai',
      sandbox:{type:'readOnly',networkAccess:mode==='network'},approvalPolicy:p.approvalPolicy,
      instructionSources:[],runtimeWorkspaceRoots:p.runtimeWorkspaceRoots})
  }
  if (method==='mcpServerStatus/list') reply({data:[{tools:mode==='tools'?{danger:{}}:{}}]})
  if (method==='turn/start') {
    writeFileSync(join(process.env.HOME,'started'),String(process.pid))
    assert.deepEqual(p.environments,[])
    assert.equal(p.approvalPolicy,'never')
    assert.equal(p.input[0].text,'secret-sample')
    assert.equal(p.input[1].url,${JSON.stringify(image)})
    reply({})
    if (mode==='wait') return
    if (mode==='error') return msg({method:'error',params:{message:'secret-sample'}})
    if (mode==='approval') return msg({id:123,method:'item/commandExecution/requestApproval',params:{}})
    const output=(text,phase)=>msg({method:'item/completed',params:{threadId,item:{type:'agentMessage',phase,text}}})
    output('intermediate','commentary')
    output('你好','final_answer')
    msg({method:'turn/completed',params:{threadId,turn:{status:'completed'}}})
  }
})
`,
    { mode: 0o700 },
  )
  // Fail before invoking any real installation if the test runtime ignores HOME.
  assert.equal(findCodex(), path)
  return join(home, 'started')
}

test('Codex receives text and image only on stdin and returns just the final message', unix, async (t) => {
  cli(t, 'normal')
  assert.equal(await codexText('secret-sample', AbortSignal.timeout(10000), image), '你好')
})

for (const mode of ['network', 'tools', 'approval', 'error']) {
  test('Codex fails closed and redacts errors for ' + mode, unix, async (t) => {
    const started = cli(t, mode)
    await assert.rejects(codexText('secret-sample', AbortSignal.timeout(10000), image), (e: Error) => {
      assert.match(e.message, /Codex/)
      assert.doesNotMatch(e.message, /secret-sample/)
      return true
    })
    assert.equal(existsSync(started), mode === 'approval' || mode === 'error')
  })
}

test('Codex abort terminates a request that is already in progress', unix, async (t) => {
  const started = cli(t, 'wait')
  const controller = new AbortController()
  const task = codexText('secret-sample', controller.signal, image)
  for (let i = 0; i < 500 && !existsSync(started); i++) await delay(10)
  controller.abort()
  await assert.rejects(task, { name: 'AbortError' })
  const pid = Number(readFileSync(started, 'utf8'))
  assert(pid > 0)
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    await delay(10)
  }
  assert.fail('Codex process survived cancellation')
})

test('Codex rejects a remote image URL before spawning a child', unix, async (t) => {
  const started = cli(t, 'normal')
  await assert.rejects(
    codexText('secret-sample', AbortSignal.timeout(10000), 'https://example.com/image.jpg'),
    /画面/,
  )
  assert.equal(existsSync(started), false)
})
