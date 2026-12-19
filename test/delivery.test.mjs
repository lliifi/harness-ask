import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Mailbox} from '../src/mailbox.mjs'
import {audit,deliver,envelope} from '../src/delivery.mjs'

const request={project:'alpha',id:'test1',from:'codex/manager',to:'dsh/manager',body:'ping:1234'}
const {project,id,to}=request
function fixture(t){
  const box=new Mailbox()
  t.after(()=>box.close())
  const job=box.ask(request)
  let calls=0
  const adapter={
    inspect:async()=>({ready:true}),
    async send(prompt,key){
      const claimed=box.get(project,id)
      assert.equal(claimed.status,'dispatching')
      assert.equal(claimed.token,key)
      assert.equal(prompt,envelope(claimed).prompt)
      calls++
    },
    async collect(){
      return {turn:7,output:77,text:envelope(box.get(project,id)).prefix+' 4321'}
    }
  }
  return {box,job,adapter,count:()=>calls}
}
test('binding rejects changes and native aliases',t=>{
  const {box}=fixture(t)
  box.bind(project,to,'native1')
  box.bind(project,to,'native1')
  assert.throws(()=>box.bind(project,to,'native2'),/changed/)
  assert.throws(()=>box.bind('other',to,'native1'),/UNIQUE/)
})
test('simultaneous callers and completed replay issue just one send',async t=>{
  const {box,job,adapter,count}=fixture(t)
  await Promise.all([deliver(box,job,adapter),deliver(box,job,adapter)])
  const replay=await deliver(box,job,{})
  assert.equal(replay.result,'4321')
  assert.equal(JSON.parse(replay.receipt).turn,7)
  assert.equal(count(),1)
})
test('busy, failed preflight, and later ticket never dispatch the wrong job',async t=>{
  const {box,job,adapter,count}=fixture(t)
  assert.equal((await deliver(box,job,{inspect:async()=>({ready:false})})).status,'queued')
  await assert.rejects(deliver(box,job,{inspect:async()=>{throw Error('401')}}),/401/)
  const later=box.ask({...request,id:'later'})
  assert.equal((await deliver(box,later,adapter)).status,'queued')
  assert.equal(count(),0)
})
test('crash after remote accept before received: reopen and reconcile without another send',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ask-recovery-'))
  t.after(()=>rmSync(dir,{force:true,recursive:true}))
  const path=join(dir,'box.sqlite')
  let box=new Mailbox(path)
  box.ask(request)
  const job=box.claim(project,to)
  const {prompt,prefix}=envelope(job)
  box.close()
  box=new Mailbox(path)
  try{
    const result=await deliver(box,box.get(project,id),{
      inspect:async()=>({ready:false}),
      send:async()=>assert.fail('unexpected replay'),
      collect:async p=>{assert.equal(p,prompt);return {turn:5,output:55,text:prefix+' 4321'}}
    })
    assert.equal(result.status,'done')
    assert.equal(result.token,job.token)
  } finally {box.close()}
})
test('timeout persists until matching answer arrives and blocks next job',async t=>{
  const {box,job,adapter,count}=fixture(t)
  const lost=await deliver(box,job,{...adapter,collect:async()=>({text:'[old] 4321'})},{timeout:0})
  assert.equal(lost.status,'uncertain')
  box.ask({...request,id:'next'})
  assert.equal(box.claim(project,to),undefined)
  assert.equal((await deliver(box,lost,adapter,{observe:true})).status,'done')
  assert.equal(count(),1)
})
test('send error cannot silently requeue',async t=>{
  const {box,job,adapter}=fixture(t)
  await assert.rejects(deliver(box,job,{...adapter,send:async()=>{throw Error('lost')}}),/lost/)
  assert.equal(box.get(project,id).status,'uncertain')
})
test('audit verifies the saved native record without dispatching again',async t=>{
  const {box,job,adapter,count}=fixture(t)
  const done=await deliver(box,job,adapter)
  assert.deepEqual(await audit(done,adapter),{id,verified:true})
  await assert.rejects(audit({...done,receipt:'{}'},adapter),/mismatched/)
  assert.equal(count(),1)
})
test('late collector cannot overwrite a new attempt',async t=>{
  const {box,job,adapter}=fixture(t)
  const first=box.claim(project,to)
  const result=await deliver(box,job,{...adapter,collect:async()=>{
    box.advance(box.advance(first,'uncertain','timeout'),'queued',0)
    box.claim(project,to)
    return {output:55,text:envelope(first).prefix+' 4321'}
  }})
  assert.notEqual(result.token,first.token)
  assert.equal(result.status,'dispatching')
})
