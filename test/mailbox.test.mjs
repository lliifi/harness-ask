import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Mailbox} from '../src/mailbox.mjs'
const agents = ['codex/review','antigravity/design','dsh/dev']
const [from,to] = agents
const task = {project:'alpha',id:'CR-1',from,to,body:'review'}
test('uncertain retains the native turn for reconciliation',()=>{
  const box = new Mailbox()
  box.ask(task)
  const live = box.advance(box.claim('alpha',to),'running','turn-1')
  const lost = box.advance(live,'uncertain','timeout')
  assert.deepEqual(JSON.parse(lost.receipt),{previous:'turn-1',reason:'timeout'})
  assert.equal(box.claim('alpha',to),undefined)
  box.close()
})
for (const a of agents) for (const b of agents) if (a !== b)
  test(a+' -> '+b+' (mock)',()=>{
    const box = new Mailbox()
    box.ask({...task,from:a,to:b})
    let j = box.claim('alpha',b)
    j = box.advance(j,'received','ack')
    assert.equal(box.inbox('alpha',a).length,0)
    assert.throws(()=>box.advance(j,'done','premature'))
    j = box.advance(j,'running','turn')
    box.advance(j,'done','ok')
    assert.equal(box.inbox('alpha',a)[0].result,'ok')
    assert.equal(box.inbox('alpha',b).length,0)
    box.close()
  })
test('projects, duplicates and stale writes',()=>{
  const box = new Mailbox()
  box.ask(task)
  box.ask(task)
  assert.throws(()=>box.ask({...task,body:'different'}))
  assert.throws(()=>box.ask({...task,to:'codex/author'}))
  box.ask({...task,project:'beta'})
  const j = box.claim('alpha',to,0)
  assert.ok(box.claim('beta',to,0))
  box.advance(j,'queued',100)
  assert.equal(box.claim('alpha',to,99),undefined)
  assert.ok(box.claim('alpha',to,100))
  assert.throws(()=>box.advance(j,'running','late'))
  box.close()
})
test('restart, concurrent connections and uncertain wake',()=>{
  const dir = mkdtempSync(join(tmpdir(),'ask-test-'))
  const path = join(dir,'test.sqlite')
  let box = new Mailbox(path)
  box.ask(task)
  box.ask({...task,id:'CR-2'})
  const j = box.claim('alpha',to)
  const other = new Mailbox(path)
  assert.equal(other.claim('alpha',to),undefined)
  other.close()
  box.close()
  box = new Mailbox(path)
  const unknown = box.advance(box.get('alpha',j.id),'uncertain','connection lost')
  assert.equal(box.claim('alpha',to),undefined)
  const live = box.advance(unknown,'running','recovered-turn')
  box.advance(live,'done','ok')
  assert.equal(box.claim('alpha',to).id,'CR-2')
  box.close()
  rmSync(dir,{recursive:true})
})
