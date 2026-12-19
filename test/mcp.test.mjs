import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,cpSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir,hostname} from 'node:os'
import {randomUUID} from 'node:crypto'
import {Mailbox} from '../src/mailbox.mjs'

test('stdio MCP isolates caller, exposes tasks and never re-sends a completed ping',t=>{
  const dir=mkdtempSync(join(tmpdir(),'ask-mcp-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  cpSync(new URL('../src/',import.meta.url),join(dir,'src'),{recursive:true})
  const local=join(dir,'.local')
  mkdirSync(local)
  const project='ai-harness_ask',threadId=randomUUID()
  writeFileSync(join(local,'manager-discovery.json'),JSON.stringify({project,cwd:dir,host:hostname(),
    managers:{codex:{threadId},dsh:{sessionId:'session-'+randomUUID()},antigravity:{conversationId:randomUUID()}}}))
  const box=new Mailbox(join(local,'managers.sqlite'))
  const to='dsh/manager'
  box.ask({project,id:'saved',from:'codex/manager',to,body:'ping:ab'})
  box.advance(box.advance(box.claim(project,to),'running','proof'),'done','ba')
  box.ask({project,id:'private',from:'antigravity/manager',to,body:'private'})
  box.close()
  const tool=(name,args={},meta={threadId})=>({method:'tools/call',params:{name,arguments:args,_meta:meta}})
  const input=[{method:'initialize',params:{protocolVersion:'2025-06-18'}},{method:'tools/list'},
    tool('ask_tasks'),tool('ask_status',{id:'private'}),tool('ask_ping',{id:'saved',target:'dsh'}),
    tool('ask_ping',{id:'new',target:'dsh'},{}),tool('ask_status',{id:'saved',from:'codex'}),
    tool('ask_review',{id:'new',target:'codex',body:'test'}),tool('ask_inbox')]
  const env={...process.env}
  for(const k of ['CODEX_THREAD_ID','DSH_SESSION_ID','ANTIGRAVITY_CONVERSATION_ID','ASK_DSH_TOKEN','ASK_DSH_URL_FILE']) delete env[k]
  const child=spawnSync(process.execPath,['src/mcp.mjs'],{env,cwd:dir,encoding:'utf8',timeout:10000,
    input:input.map((m,id)=>JSON.stringify({jsonrpc:'2.0',id,...m})).join('\n')+'\n'})
  assert.equal(child.status,0,child.stderr)
  const results=Object.fromEntries(child.stdout.trim().split('\n').map(line=>{
    const {id,result}=JSON.parse(line)
    return [id,result]
  }))
  assert.equal(results[0].protocolVersion,'2025-06-18')
  assert.equal(results[1].tools.length,8)
  const value=i=>JSON.parse(results[i].content[0].text)
  assert.deepEqual(value(2).map(j=>j.id),['saved'])
  for(const i of [3,5,6,7]) assert.equal(results[i].isError,true)
  assert.match(results[5].content[0].text,/ping dsh new/)
  assert.equal(value(4).result,'ba')
  assert.equal(value(8)[0].result,'ba')
})
