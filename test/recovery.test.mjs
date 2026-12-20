import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {Mailbox,decisionKey,feedbackAddress} from '../src/mailbox.mjs'
import {deliver,envelope} from '../src/delivery.mjs'
import {codexReady} from '../src/adapters.mjs'

const req={project:'test',id:'crash',from:'dsh/manager',to:'antigravity/manager',body:'test'}
for(const stage of ['prepared','sent']){
  test('hard kill real sender at '+stage+' and reopen WAL',async t=>{
    const dir=mkdtempSync(join(tmpdir(),'ask-kill-'))
    let box
    t.after(()=>{box?.close();rmSync(dir,{recursive:true,force:true})})
    const file=join(dir,'db'),native=join(dir,'native')
    const child=spawnSync(process.execPath,['--input-type=module','-e',`
      import {Mailbox} from '${new URL('../src/mailbox.mjs',import.meta.url)}'
      import {deliver} from '${new URL('../src/delivery.mjs',import.meta.url)}'
      import {writeFileSync} from 'node:fs'
      const box=new Mailbox(${JSON.stringify(file)})
      const stop=()=>process.kill(process.pid,'SIGKILL')
      if('${stage}'==='prepared') box.beginSend=stop
      await deliver(box,box.ask(${JSON.stringify(req)}),{
        inspect:async()=>({ready:true}),
        send:async p=>{writeFileSync(${JSON.stringify(native)},p);stop()}
      })
    `],{timeout:5000,windowsHide:true})
    assert.notEqual(child.status,0)
    assert.equal(child.error,undefined)
    box=new Mailbox(file)
    const job=box.get(req.project,req.id)
    assert.equal(job.status,'dispatching')
    assert.equal(existsSync(native),stage==='sent')
    if(stage==='prepared'){
      assert.throws(()=>box.resolveAttempt({...job,sender:'other'},'recover',decisionKey(job)),/stale/)
      const restored=box.resolveAttempt(job,'recover',decisionKey(job))
      assert.equal(restored.status,'queued')
      assert.equal(box.beginSend(job),undefined)
      assert.throws(()=>box.resolveAttempt(job,'recover',decisionKey(job)),/stale/)
      assert.notEqual(box.claim(req.project,req.to).token,job.token)
    }else{
      assert.throws(()=>box.resolveAttempt(job,'recover',decisionKey(job)),/invalid/)
      const done=await deliver(box,job,{inspect:async()=>({ready:true}),collect:async p=>{
        assert.equal(p,readFileSync(native,'utf8'))
        return {text:envelope(job).prefix+' verified',output:7}
      }},{observe:true})
      assert.equal(done.result,'verified')
    }
  })
}

test('explicit abandonment isolates late reply and releases shared support',async t=>{
  const box=new Mailbox()
  t.after(()=>box.close())
  const from='dsh/s-'+'f'.repeat(64),a='ws-'+'a'.repeat(64),b='ws-'+'b'.repeat(64)
  for(const project of [a,b]) box.ask({...req,project,from,to:feedbackAddress})
  const lost=box.advance(box.claim(a,feedbackAddress),'uncertain','network')
  assert.throws(()=>box.resolveAttempt(lost,'recover',decisionKey(lost)),/invalid/)
  assert.equal(box.claim(b,feedbackAddress),undefined)
  const held=box.resolveAttempt(lost,'abandon',decisionKey(lost))
  assert.equal(held.status,'held')
  const next=box.claim(b,feedbackAddress)
  assert.ok(next)
  await deliver(box,held,{inspect:async()=>({}),collect:async()=>({text:envelope(lost).prefix+' late',output:4})},{observe:true})
  assert.equal(box.lateResult(held),'late')
  assert.deepEqual(box.inbox(a,from),[])
  assert.equal(box.get(b,req.id).status,'dispatching')
  assert.equal(box.get(b,req.id).result,null)
  assert.deepEqual(box.history(held).slice(-2).map(e=>e.state),['held','abandon'])
})

test('only explicitly idle blank support thread can receive first request',()=>{
  const empty=type=>({turns:[],status:{type}})
  assert.equal(codexReady(empty('idle'),true),true)
  assert.equal(codexReady(empty('idle')),false)
  for(const kind of ['notLoaded','active','systemError']) assert.equal(codexReady(empty(kind),true),false)
})

test('pre-upgrade dispatching row has no positive proof of non-delivery',async t=>{
  const {DatabaseSync}=await import('node:sqlite')
  const dir=mkdtempSync(join(tmpdir(),'ask-migrate-'))
  const file=join(dir,'db')
  const db=new DatabaseSync(file)
  db.exec("CREATE TABLE jobs(project TEXT,id TEXT,sender TEXT,recipient TEXT,body TEXT,status TEXT,due INTEGER,token TEXT,receipt TEXT,result TEXT,PRIMARY KEY(project,id))")
  db.prepare("INSERT INTO jobs VALUES(?,?,?,?,?,'dispatching',0,'old-attempt',NULL,NULL)").run(req.project,req.id,req.from,req.to,req.body)
  db.close()
  const box=new Mailbox(file)
  t.after(()=>{box.close();rmSync(dir,{recursive:true,force:true})})
  const job=box.get(req.project,req.id)
  assert.equal(box.beginSend(job),undefined)
  assert.throws(()=>box.resolveAttempt(job,'recover',decisionKey(job)),/invalid/)
  assert.equal(box.get(req.project,req.id).token,'old-attempt')
  assert.equal(box.get(req.project,req.id).status,'dispatching')
})
