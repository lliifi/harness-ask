import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,cpSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir,hostname} from 'node:os'
import {randomUUID} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {registerRecipient,route} from '../src/routes.mjs'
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
    tool('ask_review',{id:'new',target:'codex',body:'test'}),tool('ask_inbox'),
    tool('ask_whoami'),tool('ask_join',{threadId}),tool('ask_whoami',{},{threadId,conversationId:randomUUID()}),
    tool('ask_review',{id:'original',target:'codex',body:'hidden material'},{}),
    tool('ask_feedback',{id:'issue',body:'private report'},{}),
    tool('ask_feedback',{id:'issue',body:'report',target:'codex'})]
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
  assert.ok(results[1].tools.some(t=>t.name==='ask_invite'))
  assert.deepEqual(results[1].tools.find(t=>t.name==='ask_feedback').inputSchema.required,['id','body'])
  assert.match(results[13].content[0].text,/feedback issue.*UTF-8/)
  assert.doesNotMatch(results[13].content[0].text,/private report/)
  assert.match(results[14].content[0].text,/invalid arguments/)
  const value=i=>JSON.parse(results[i].content[0].text)
  assert.deepEqual(value(2).map(j=>j.id),['saved'])
  for(const i of [3,5,6,7]) assert.equal(results[i].isError,true)
  assert.match(results[5].content[0].text,/ping dsh new/)
  assert.equal(value(4).result,'ba')
  assert.equal(value(8)[0].result,'ba')
  assert.equal(value(9).registered,true)
  assert.equal(value(9).antigravitySidecar,'offline')
  assert.equal(results[10].isError,true)
  assert.match(results[11].content[0].text,/冲突/)
  assert.match(results[12].content[0].text,/whoami.*review codex original/)
  assert.doesNotMatch(results[12].content[0].text,/hidden material|原主管理/)
  const check=new Mailbox(join(local,'managers.sqlite'))
  assert.equal(check.get(project,'original'),undefined)
  const retry=check.ask({project,id:'paused',from:'codex/manager',to:'antigravity/manager',body:'test'})
  check.pause(retry,JSON.stringify({digest:'a'.repeat(64)}))
  check.close()
  writeFileSync(join(local,'sidecar-status.json'),JSON.stringify({at:Date.now(),status:'online',protocol:4}))
  const cli=(...args)=>spawnSync(process.execPath,['src/ask.mjs',...args],
    {env:{...env,CODEX_THREAD_ID:threadId},cwd:dir,encoding:'utf8',timeout:5000})
  assert.equal(cli('resume','paused','b'.repeat(64)).status,1)
  assert.equal(cli('resume','paused','a'.repeat(64)).status,0)
  assert.equal(cli('hold','paused').status,0)
  assert.equal(cli('hold','paused').status,1)
})

test('shared MCP resolves a business Antigravity sender and replays only its own review',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ask-business-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const local=join(dir,'.local'),cwd=join(dir,'repo'),agy=join(dir,'.gemini','antigravity')
  for(const d of [local,cwd,agy]) mkdirSync(d,{recursive:true})
  cpSync(new URL('../src/',import.meta.url),join(dir,'src'),{recursive:true})
  const managers={codex:{threadId:randomUUID()},dsh:{sessionId:'session-'+randomUUID()},
    antigravity:{conversationId:randomUUID()}}
  writeFileSync(join(local,'manager-discovery.json'),JSON.stringify({project:'ai-harness_ask',cwd:dir,host:hostname(),managers}))
  const db=new DatabaseSync(join(agy,'conversation_summaries.db'))
  db.exec('CREATE TABLE conversation_summaries(conversation_id,workspace_uris,status,not_fully_idle,killed,parent_conversation_id)')
  const conversationId=randomUUID(),other=randomUUID()
  for(const id of [conversationId,other]) db.prepare('INSERT INTO conversation_summaries VALUES(?,?,NULL,1,0,NULL)')
    .run(id,JSON.stringify([pathToFileURL(cwd).href]))
  db.close()
  const box=new Mailbox(join(local,'managers.sqlite'))
  const base={cwd:dir,ids:managers}
  const {project}=await registerRecipient(box,base,'codex',randomUUID(),()=>cwd,cwd)
  const {from}=await route(box,base,{antigravity:conversationId},()=>cwd)
  box.ask({project,from,id:'original',to:'codex/manager',body:'review'})
  box.advance(box.advance(box.claim(project,'codex/manager'),'running','proof'),'done','saved')
  box.ask({project,from,id:'issue',to:'codex/feedback',body:'report'})
  box.advance(box.advance(box.claim(project,'codex/feedback'),'running','proof'),'done','diagnosis')
  box.close()
  const env={...process.env,HOME:dir,USERPROFILE:dir}
  for(const k of ['CODEX_THREAD_ID','DSH_SESSION_ID','ANTIGRAVITY_CONVERSATION_ID']) delete env[k]
  const call=(name,args={},id=conversationId)=>({method:'tools/call',params:{name,arguments:args,_meta:{conversationId:id}}})
  const input=[{method:'initialize'},call('ask_whoami'),call('ask_review',{target:'codex',id:'original',body:'review'}),
    call('ask_status',{id:'original'},other),call('ask_review',{target:'dsh',id:'absent',body:'review'})]
  const child=spawnSync(process.execPath,['src/mcp.mjs'],{env,cwd:dir,encoding:'utf8',timeout:10000,
    input:input.map((m,id)=>JSON.stringify({jsonrpc:'2.0',id,...m})).join('\n')+'\n'})
  assert.equal(child.status,0,child.stderr)
  const replies=Object.fromEntries(child.stdout.trim().split('\n').map(line=>{
    const {id,result}=JSON.parse(line)
    return [id,result.content?.[0].text]
  }))
  assert.deepEqual(JSON.parse(replies[1]).targets,['codex'])
  assert.equal(JSON.parse(replies[2]).result,'saved')
  assert.equal(replies[3],'unknown request')
  assert.match(replies[4],/ask_join/)
  const issue=(toolCall,rootConversationId=conversationId)=>{
    const child=spawnSync(process.execPath,['src/agy-hook.mjs'],{env,cwd:dir,encoding:'utf8',
      input:JSON.stringify({hookEventName:'PreToolUse',conversationId,rootConversationId,workspacePaths:[cwd],toolCall})})
    return JSON.parse(child.stdout)
  }
  const lazy={name:'call_mcp_tool',args:{ServerName:'harness-ask',ToolName:'ask_status',Arguments:{id:'original'}}}
  assert.deepEqual(issue({...lazy,args:{ServerName:'other'}}),{})
  assert.equal(issue(lazy,other).decision,'deny')
  const args=issue(lazy).overwrite.Arguments
  const eager=issue({name:'mcp_harness-ask_ask_whoami',args:{}}).overwrite
  assert.ok(issue({name:'mcp_harness-ask_ask_invite',args:{target:'antigravity',title:'Manager'}}).overwrite.askTicket)
  const report={id:'issue',body:'report'}
  const ticket=issue({name:'mcp_harness-ask_ask_feedback',args:report}).overwrite
  const callWith=(name,args)=>({method:'tools/call',params:{name,arguments:args}})
  const checks=[{method:'initialize'},callWith('ask_status',args),callWith('ask_status',args),
    callWith('ask_whoami',eager),callWith('ask_status',{...issue(lazy).overwrite.Arguments,id:'different'}),
    callWith('ask_feedback',{...report,...ticket}),call('ask_status',{id:'issue'},other),
    call('ask_whoami',issue({name:'mcp_harness-ask_ask_whoami',args:{}}).overwrite,other)]
  const proc=spawnSync(process.execPath,['src/mcp.mjs'],{env:{...env,ANTIGRAVITY_CONVERSATION_ID:other},cwd:dir,encoding:'utf8',timeout:10000,
    input:checks.map((m,id)=>JSON.stringify({jsonrpc:'2.0',id,...m})).join('\n')+'\n'})
  const results=Object.fromEntries(proc.stdout.trim().split('\n').map(line=>{
    const {id,result}=JSON.parse(line)
    return [id,result]
  }))
  assert.equal(JSON.parse(results[1].content[0].text).result,'saved')
  assert.equal(results[2].isError,true)
  assert.equal(JSON.parse(results[3].content[0].text).caller,'antigravity')
  assert.equal(results[4].isError,true)
  assert.equal(JSON.parse(results[5].content[0].text).result,'diagnosis')
  assert.equal(results[6].content[0].text,'unknown request')
  assert.match(results[7].content[0].text,/冲突/)
})
