import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Mailbox} from '../src/mailbox.mjs'
import {route,registerRecipient,registerDshBridge} from '../src/routes.mjs'

function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'ask-routes-'))
  const box=new Mailbox()
  t.after(()=>{box.close();rmSync(dir,{recursive:true,force:true})})
  const base={project:'home',cwd:dir,ids:{codex:randomUUID(),antigravity:randomUUID(),dsh:'session-'+randomUUID()}}
  const [a,b]=['a','b'].map(k=>{
    const cwd=join(dir,k,'repo')
    mkdirSync(cwd,{recursive:true})
    return cwd
  })
  return {box,base,a,b}
}

test('receivers register once, senders are isolated even when later registered',async t=>{
  const {box,base,a,b}=setup(t)
  const receiver={codex:randomUUID()}, sender={antigravity:randomUUID()}
  const resolve=(identity,cwd=a,register=false)=>route(box,base,identity,()=>cwd,register)
  assert.deepEqual((await resolve(sender)).ids,{})
  const first=await resolve(receiver,a,true)
  assert.deepEqual(await resolve(receiver,a,true),first)
  await assert.rejects(resolve({codex:randomUUID()},a,true),/occupied/)
  const r=await resolve(sender)
  assert.deepEqual(r.ids,receiver)
  assert.deepEqual((await resolve({antigravity:randomUUID()},b)).ids,{})
  const request={project:r.project,id:'same',from:r.from,to:'codex/manager',body:'review'}
  box.ask(request)
  const other=await resolve({antigravity:randomUUID()})
  assert.throws(()=>box.ask({...request,from:other.from}),/conflict/)
  assert.equal((await resolve(sender,a,true)).from,r.from)
  assert.notEqual((await resolve({codex:randomUUID()},b,true)).project,r.project)
})

test('no workspace guessing or cross-directory registration',async t=>{
  const {box,base,a,b}=setup(t)
  const id=randomUUID()
  for(const identity of [{},{codex:id,dsh:'session-'+id},{codex:'bad'}])
    await assert.rejects(route(box,base,identity,()=>a),/identity/)
  await assert.rejects(route(box,base,{codex:id},()=>base.cwd,true),/reserved/)
  await assert.rejects(route(box,base,{codex:id},()=>'.',true),/verify/)
  await assert.rejects(registerRecipient(box,base,'codex',id,()=>a,b),/mismatch/)
  assert.equal(box.db.prepare('SELECT count(*) n FROM bindings').get().n,0)
})

test('a DSH bridge belongs to one exact session and verifies both directories',async t=>{
  const {box,base,a,b}=setup(t)
  const dsh='session-'+randomUUID()
  const receiver=await route(box,base,{codex:randomUUID()},()=>a,true)
  await registerDshBridge(box,base,dsh,()=>b,b,a)
  const mapped=await route(box,base,{dsh},()=>b)
  assert.equal(mapped.project,receiver.project)
  assert.equal(mapped.ids.codex,receiver.ids.codex)
  const sender=await route(box,base,{antigravity:randomUUID()},()=>a)
  assert.equal(sender.ids.dsh,dsh)
  assert.equal(sender.dshCwd,mapped.dshCwd)
  assert.notEqual(sender.cwd,sender.dshCwd)
  const other=await route(box,base,{dsh:'session-'+randomUUID()},()=>b)
  assert.notEqual(mapped.project,other.project)
  assert.deepEqual(other.ids,{})
  await assert.rejects(route(box,base,{dsh},()=>a),/workspace mismatch/)
  await assert.rejects(registerDshBridge(box,base,'session-'+randomUUID(),()=>b,b,a),/occupied/)
})
