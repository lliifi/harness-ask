import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Mailbox} from '../src/mailbox.mjs'
import {protocol,invite,processInvites,arm,queueInfo,processQueue} from '../src/agy-worker.mjs'
import {findAntigravity} from '../src/adapters.mjs'
import {route} from '../src/routes.mjs'
import {audit,deliver,envelope} from '../src/delivery.mjs'

const online={status:'online',protocol}
const to='antigravity/manager',title='Project Manager'
async function setup(t){
  const home=mkdtempSync(join(tmpdir(),'ask-first-'))
  const dir=join(home,'antigravity'),cwd=join(home,'work')
  mkdirSync(dir);mkdirSync(cwd)
  const db=new DatabaseSync(join(dir,'conversation_summaries.db'))
  const box=new Mailbox()
  t.after(()=>{box.close();db.close();rmSync(home,{recursive:true,force:true})})
  db.exec('CREATE TABLE conversation_summaries(conversation_id,title,workspace_uris,status,not_fully_idle,killed,parent_conversation_id)')
  const add=(path,id=randomUUID())=>db.prepare("INSERT INTO conversation_summaries VALUES(?,?,?,'CASCADE_RUN_STATUS_IDLE',0,0,'')")
    .run(id,title,JSON.stringify([pathToFileURL(path).href]))
  const native=randomUUID()
  add(home);add(cwd,native)
  const base={cwd:home,ids:{codex:randomUUID(),antigravity:randomUUID()}}
  const lookup=()=>cwd
  const sender={codex:randomUUID()}
  const who=()=>route(box,base,sender,lookup)
  const accept=(id=native)=>route(box,base,{antigravity:id},lookup,true)
  const source=await who()
  const {project,from}=source
  const find=(name,dir)=>findAntigravity(name,dir,home)
  const ask=(beat=online)=>invite(box,source,title,find,beat)
  const job=id=>box.ask({project,id,from,to,body:'sample'})
  const tick=adapter=>processQueue(box,'home',home,()=>adapter)
  return {box,project,cwd,native,find,ask,who,accept,add,job,tick}
}

test('no UI or pre-registration: exact title, one invitation, recipient joins, one verified result',async t=>{
  const {box,project,find,ask,who,accept,native,job,tick}=await setup(t)
  assert.deepEqual((await who()).ids,{})
  assert.equal(ask({status:'online'}).reason,'outdated')
  assert.equal(ask().status,'pending')
  let invites=0
  const make=id=>({inspect:async()=>({ready:true}),send:async prompt=>{
    assert.equal(id,native)
    assert.match(prompt,/ask_join/)
    assert.ok(!prompt.includes('sample'))
    invites++
  }})
  await Promise.all([processInvites(box,find,make),processInvites(box,find,make)])
  assert.equal(invites,1)
  assert.equal(ask().status,'sent')
  assert.deepEqual((await who()).ids,{})
  await assert.rejects(accept(randomUUID()),/occupied/)
  await accept()
  assert.equal(ask().status,'registered')
  assert.equal((await who()).ids.antigravity,native)
  const j=job('original')
  arm(box,j)
  let prompt,sends=0,reply
  const adapter={inspect:async()=>({ready:true}),priorInput:()=>false,
    send:async text=>{prompt=text;sends++},collect:async text=>text===prompt?reply:undefined}
  await Promise.all([tick(adapter),tick(adapter)])
  const received=box.get(project,j.id)
  assert.equal(received.status,'received')
  assert.equal(prompt,envelope(received).prompt)
  reply={input:1,output:2,text:'manual answer'}
  await tick(adapter)
  assert.equal(box.get(project,j.id).result,null)
  box.db.prepare('UPDATE agy_queue_v3 SET observed=0').run()
  await tick(adapter)
  assert.equal(box.get(project,j.id).status,'uncertain')
  reply={input:1,output:2,text:envelope(received).prefix+' checked'}
  await tick(adapter)
  await tick(adapter)
  assert.equal(sends,1)
  assert.equal(box.inbox(project,j.sender)[0].result,'checked')
  assert.equal((await audit(box.get(project,j.id),adapter)).verified,true)
})

test('same-project title collisions and changed bindings never send',async t=>{
  const {box,cwd,find,ask,add,accept}=await setup(t)
  ask()
  add(cwd)
  assert.throws(()=>find(title,cwd),/unique/)
  await accept()
  let calls=0
  await processInvites(box,find,()=>{calls++})
  assert.equal(calls,0)
})

test('invitation lookup is repeated before send, interrupted sends never automatically retry',async t=>{
  const {box,ask,find,cwd,add}=await setup(t)
  let calls=0
  const make=()=>({inspect:async()=>({ready:true}),send:async()=>{calls++;throw Error('unknown outcome')}})
  ask()
  add(cwd)
  await processInvites(box,find,make)
  assert.equal(calls,0)
  const other=await setup(t)
  other.ask()
  await processInvites(other.box,other.find,make)
  assert.equal(other.ask().status,'uncertain')
  await processInvites(other.box,other.find,make)
  assert.equal(calls,1)
})

test('legacy backlog is inert, manual collision isolated, busy and offline recover without resending',async t=>{
  const {box,project,job,tick,accept}=await setup(t)
  await accept()
  const j=job('old')
  let calls=0
  const adapter={inspect:async()=>{calls++;return {ready:true}},priorInput:()=>true,send:async()=>assert.fail('duplicate')}
  await tick(adapter)
  assert.equal(calls,0)
  assert.equal(queueInfo(box,j,online).reason,'legacy')
  await deliver(box,j,adapter,{observe:true})
  assert.equal(calls,0)
  arm(box,j)
  await tick(adapter)
  assert.equal(box.get(project,j.id).status,'paused')
  await tick(adapter)
  assert.equal(box.hold(j).status,'held')
  const other=job('next')
  arm(box,other)
  assert.equal(queueInfo(box,other).reason,'offline')
  assert.equal(queueInfo(box,other,{status:'online'}).reason,'outdated')
  await tick({inspect:async()=>({ready:false})})
  assert.equal(queueInfo(box,other,online).reason,'busy')
  await tick({inspect:async()=>{throw Error('unavailable')}})
  assert.equal(queueInfo(box,other,online).reason,'preflight')
  assert.equal(box.hold(other).status,'held')
  await tick(adapter)
  assert.equal(calls,1)
  const claimed=job('claimed')
  box.claim(project,to)
  assert.equal(box.hold(claimed).status,'dispatching')
})
test('new job, event and consumption permission commit together, legacy replay stays inert',t=>{
  const box=new Mailbox()
  t.after(()=>box.close())
  const req={project:'test',from:'dsh/manager',to,id:'atomic',body:'question'}
  assert.throws(()=>box.ask(req,(b,j)=>{arm(b,j);throw Error('interrupted')}),/interrupted/)
  assert.equal(box.get(req.project,req.id),undefined)
  assert.equal(box.history(req).length,0)
  box.ask(req)
  assert.equal(queueInfo(box,box.ask(req,arm),online).reason,'legacy')
  assert.equal(queueInfo(box,box.ask({...req,project:'other',id:'fresh'},arm),online).reason,'pending')
})

test('resume is bound to sender and snapshot, new same-id evidence pauses again',async t=>{
  const {box,project,job,tick,accept}=await setup(t)
  await accept()
  const j=job('possible')
  arm(box,j)
  let digest='a'.repeat(64),sends=0
  const adapter={inspect:async()=>({ready:true}),priorInput:()=>JSON.stringify({digest}),
    send:async()=>{sends++},collect:async()=>undefined}
  await tick(adapter)
  assert.equal(box.resume({...j,sender:'wrong'},digest).status,'paused')
  assert.equal(box.resume(j,'b'.repeat(64)).status,'paused')
  assert.equal(box.resume(j,digest).status,'queued')
  digest='b'.repeat(64)
  await tick(adapter)
  assert.equal(box.get(project,j.id).status,'paused')
  assert.equal(sends,0)
  box.resume(j,digest)
  await tick(adapter)
  await tick(adapter)
  assert.equal(sends,1)
})

test('invite cancellation is owner scoped, stale workers cannot send after renewal',async t=>{
  const {cancelInvite}=await import('../src/agy-worker.mjs')
  const {box,ask,find,who,accept,native}=await setup(t)
  const source=await who()
  ask()
  assert.throws(()=>cancelInvite(box,{...source,from:'other'},title),/stale/)
  let sends=0
  await processInvites(box,find,()=>({inspect:async()=>{
    assert.equal(cancelInvite(box,source,title).alreadySent,false)
    ask()
    return {ready:true}
  },send:async()=>{sends++}}))
  assert.equal(sends,0)
  await processInvites(box,find,()=>({inspect:async()=>({ready:true}),send:async()=>{sends++}}))
  assert.equal(sends,1)
  assert.equal(cancelInvite(box,source,title).alreadySent,true)
  const other=randomUUID()
  assert.equal(invite(box,source,'other',()=>other,online).status,'pending')
  await assert.rejects(accept(native),/occupied/)
  await accept(other)
  assert.throws(()=>cancelInvite(box,source,'other'),/stale/)
})

test('expired sent slot allows a different recipient without resending the original',async t=>{
  const {box,ask,find,who,accept,native}=await setup(t)
  ask()
  await processInvites(box,find,()=>({inspect:async()=>({ready:true}),send:async()=>{}}))
  box.db.exec('UPDATE invitations SET expires=0')
  assert.equal(ask().status,'sent')
  const other=randomUUID()
  assert.equal(invite(box,await who(),'new manager',()=>other,online).status,'pending')
  await assert.rejects(accept(native),/occupied/)
  await accept(other)
})
