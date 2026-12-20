import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,cpSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {join,sep} from 'node:path'
import {tmpdir,hostname} from 'node:os'
import {randomUUID} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {Mailbox,homeProject,feedbackAddress} from '../src/mailbox.mjs'

test('uncertain feedback blocks only its dedicated thread across projects',t=>{
  const box=new Mailbox()
  t.after(()=>box.close())
  const a='ws-'+'a'.repeat(64),b='ws-'+'b'.repeat(64)
  const from='codex/s-'+'c'.repeat(64)
  for(const project of [a,b]) box.ask({project,from,id:'same',to:feedbackAddress,body:'issue'})
  for(const project of [homeProject,a]) box.ask({project,from:'dsh/manager',id:'review',to:'codex/manager',body:'review'})
  const pending=box.advance(box.claim(a,feedbackAddress),'uncertain','timeout')
  assert.equal(box.claim(b,feedbackAddress),undefined)
  assert.ok(box.claim(homeProject,'codex/manager'))
  assert.ok(box.claim(a,'codex/manager'))
  box.advance(box.advance(pending,'running','proof'),'done','answer')
  assert.ok(box.claim(b,feedbackAddress))
})

test('business feedback targets only dedicated Codex, preserves origin and reconciles once',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ask-feedback-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const cwd=join(dir,'business'),local=join(dir,'.local'),src=join(dir,'src')
  for(const path of [cwd,local]) mkdirSync(path)
  cpSync(new URL('../src/',import.meta.url),src,{recursive:true})
  const threadId=randomUUID(),manager=randomUUID()
  writeFileSync(join(local,'manager-discovery.json'),JSON.stringify({host:hostname(),cwd:dir,project:homeProject,
    feedback:{threadId},managers:{codex:{threadId:manager},dsh:{sessionId:'session-'+randomUUID()},antigravity:{conversationId:randomUUID()}}}))
  writeFileSync(join(src,'adapters.mjs'),`
    export const workspace=()=>{},codexWorkspace=()=>${JSON.stringify(cwd)}
    export const antigravityWorkspace=codexWorkspace,findAntigravity=null,antigravity=null,offlineDsh=null,launchToken=()=>null
    export const dsh=()=>({workspace:codexWorkspace})
    export const state={sent:[],ready:false}
    export function codex(id,path){
      if(id!==${JSON.stringify(threadId)} || path!==${JSON.stringify(dir+sep)}) throw Error('wrong destination')
      return {
        inspect:async()=>({ready:state.ready}),
        send:async prompt=>state.sent.push(prompt),
        collect:async prompt=>state.answer && state.sent.includes(prompt)
          ? {text:'['+prompt.match(/ASK-[a-z0-9-]+/)[0]+'] confirmed',output:'proof'} : null
      }
    }
  `)
  const {main}=await import(pathToFileURL(join(src,'ask.mjs')))
  const {state}=await import(pathToFileURL(join(src,'adapters.mjs')))
  const sender={dsh:'session-'+randomUUID()},other={codex:randomUUID()}
  async function call(argv,identity=sender,body='issue'){
    let result
    await main(argv,{identity,body,mcp:true,timeout:0,out:x=>result=x})
    return result
  }
  const request=['feedback','bug-1']
  assert.deepEqual((await call(['whoami'])).targets,[])
  await assert.rejects(call(request,{}),/missing session identity/)
  await assert.rejects(call(request,{codex:manager}),/business workspace required/)
  await assert.rejects(call([...request,'codex']))
  await assert.rejects(call(request,sender,'ping:123'),/invalid review/)
  assert.equal((await call(request)).status,'queued')
  await assert.rejects(call(request,sender,'different'),/id conflict/)
  await assert.rejects(call(['run','bug-1'],other),/unknown request/)
  await assert.rejects(call(['review','codex','normal']),/recipient not registered/)
  state.ready=true
  assert.equal((await call(['run','bug-1'])).status,'uncertain')
  assert.equal(state.sent.length,1)
  assert.doesNotMatch(state.sent[0],/session-|s-[a-f0-9]{64}/)
  state.answer=true
  assert.equal((await call(['reconcile','bug-1'])).result,'confirmed')
  assert.equal((await call(request)).status,'done')
  assert.equal((await call(['audit','bug-1'])).verified,true)
  assert.equal((await call(['inbox']))[0].reviewer,feedbackAddress)
  assert.deepEqual((await call(['whoami'])).notices,['bug-1'])
  await assert.rejects(call(['ack','bug-1'],other),/unknown request/)
  await call(['ack','bug-1'])
  await call(['ack','bug-1'])
  assert.deepEqual((await call(['whoami'])).notices,[])
  assert.deepEqual((await call(['status','bug-1'])).events.map(e=>e.state),
    ['queued','dispatching','received','uncertain','running','done','acknowledged'])
  assert.deepEqual(await call(['inbox'],other),[])
  assert.equal(state.sent.length,1)
  assert.equal((await call(['feedback','bug-2'],other)).status,'done')
})

test('DSH and Antigravity exchange and recover without Codex installed or configured',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ask-pair-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const local=join(dir,'.local'),src=join(dir,'src')
  cpSync(new URL('../src/',import.meta.url),src,{recursive:true})
  mkdirSync(local)
  const dsh={dsh:'session-'+randomUUID()},agy={antigravity:randomUUID()}
  writeFileSync(join(local,'manager-discovery.json'),JSON.stringify({host:hostname(),cwd:dir,project:homeProject,
    managers:{dsh:{sessionId:dsh.dsh},antigravity:{conversationId:agy.antigravity}}}))
  writeFileSync(join(src,'adapters.mjs'),`
    export const workspace=()=>{},launchToken=()=>null,codex=()=>{throw Error('disabled')},codexWorkspace=codex
    export const antigravityWorkspace=codex,findAntigravity=codex,offlineDsh=codex
    export const state={sent:[],finished:false}
    export const dsh=()=>({inspect:async()=>({ready:true}),send:async p=>state.sent.push(p),
      collect:async p=>state.finished && state.sent.includes(p)?{text:'['+p.match(/ASK-[a-z0-9-]+/)[0]+'] ok',output:1}:null})
    export const antigravity=dsh
  `)
  const load=file=>import(pathToFileURL(join(src,file+'.mjs')))
  const {main}=await load('ask'),{state,antigravity}=await load('adapters'),{processQueue}=await load('agy-worker')
  const call=async(identity,...args)=>{
    let result
    await main(args,{identity,body:'sample',timeout:0,mcp:true,out:v=>result=v})
    return result
  }
  assert.deepEqual((await call(dsh,'whoami')).targets,['antigravity'])
  assert.deepEqual((await call(agy,'whoami')).targets,['dsh'])
  await assert.rejects(call({codex:randomUUID()},'whoami'),/host disabled/)
  await assert.rejects(call(dsh,'feedback','off'),/business workspace required/)
  assert.equal((await call(agy,'review','dsh','first')).status,'uncertain')
  state.finished=true
  assert.equal((await call(agy,'watch','first')).status,'done')
  assert.equal((await call(agy,'reconcile','first')).result,'ok')
  state.finished=false
  assert.equal((await call(dsh,'review','antigravity','second')).status,'queued')
  const tick=async()=>{
    const box=new Mailbox(join(local,'managers.sqlite'))
    try{await processQueue(box,homeProject,dir,antigravity)}finally{box.close()}
  }
  await tick()
  state.finished=true
  await tick()
  assert.equal((await call(dsh,'status','second')).result,'ok')
  assert.equal(state.sent.length,2)
})
