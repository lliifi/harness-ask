import test from 'node:test'
import assert from 'node:assert/strict'
import {dsh,workspace} from '../src/adapters.mjs'
import {agyResult,dshResult,codexResult} from '../src/evidence.mjs'

const sessionId='session-test',cwd=process.cwd()
const parts=text=>[{type:'text',text}]
const messages=[
  {type:'user/message',seq:10,data:{source:{kind:'user'},content:parts('request')}},
  {type:'user/message',seq:11,data:{source:{kind:'time-context'},content:parts('clock')}},
  {type:'assistant/message',seq:12,data:{turn:2,message:{content:[{type:'reasoning',text:'hidden'},...parts('answer')]}}},
  {type:'turn/end',seq:13,data:{turn:2,reason:{kind:'completed'}}}
]
const proof={turn:2,input:10,output:12,text:'answer'}
test('DSH exchanges a launch token once, scopes the cookie to localhost and queues by exact ID',async()=>{
  const log=[]
  const adapter=dsh(sessionId,cwd,3081,'dummy',async(url,opts)=>{
    const path=new URL(url)
    assert.equal(path.origin,'http://127.0.0.1:3081')
    log.push(path.pathname)
    if(path.pathname==='/connect'){
      assert.equal(opts.redirect,'manual')
      assert.equal(path.searchParams.get('interactions'),'none')
      assert.equal(path.searchParams.get('token'),'dummy')
      return new Response(null,{status:302,headers:{location:'./api/remote.mux','set-cookie':'api=mock; HttpOnly'}})
    }
    assert.equal(opts.redirect,'error')
    assert.equal(opts.headers.cookie,'api=mock')
    const {rpcId,method,payload}=JSON.parse(opts.body)
    assert.equal(path.pathname,'/api/'+method)
    let value
    if(method==='session/list'){
      assert.deepEqual(payload.args,{_request:{}})
      value={items:[{sessionId,cwd,running:false,projections:{values:{title:{title:'Manager'}}}}]}
    }else if(method==='session/prompt'){
      const {requestId,mode,content,sessionId:target}=payload.args.request
      assert.deepEqual([requestId,mode,content,target],['t1','queue',parts('request'),sessionId])
      value={accepted:true}
    }else{
      assert.deepEqual(payload.args.request.address,{kind:'session',sessionId})
      value={records:messages.map(event=>({type:'event',event}))}
    }
    return Response.json({type:'server-response',rpcId,result:{ok:true,value}})
  })
  assert.equal((await adapter.inspect()).ready,true)
  assert.deepEqual(await adapter.named('Manager'),{sessionId,cwd})
  await assert.rejects(adapter.named('Man'),/missing or ambiguous/)
  await adapter.send('request','t1')
  assert.deepEqual(await adapter.collect('request'),proof)
  assert.deepEqual(log,['/connect','/api/session/list','/api/session/list','/api/session/list','/api/session/prompt','/api/session/page'])
})
test('DSH rejects cross-host redirects, missing credentials and workspace mismatch',async()=>{
  const adapter=dsh(sessionId,cwd,3081,'dummy',async()=>new Response(null,{status:302,headers:{location:'https://example.org'}}))
  await assert.rejects(adapter.inspect(),/authentication/)
  await assert.rejects(dsh(sessionId,cwd,3081).inspect(),/missing/)
  assert.throws(()=>workspace('..',cwd),/mismatch/)
})
test('DSH ignores injected time context, waits for terminal evidence and isolates turns',()=>{
  assert.deepEqual(dshResult(messages,'request'),proof)
  assert.equal(dshResult(messages.slice(0,-1),'request'),undefined)
  for(const data of [{turn:3,reason:{kind:'completed'}},{turn:2,reason:{kind:'cancelled'}}])
    assert.equal(dshResult([...messages.slice(0,-1),{...messages.at(-1),data}],'request'),undefined)
  assert.throws(()=>dshResult([...messages,...messages],'request'),/ambiguous/)
})
test('Antigravity handles request wrappers but does not borrow a later response',()=>{
  const start={type:'USER_INPUT',step_index:4,status:'DONE',content:'<USER_REQUEST>\nask\n</USER_REQUEST>\n<meta/>'}
  const end={source:'MODEL',type:'PLANNER_RESPONSE',status:'DONE',step_index:5,content:'reply',thinking:'private'}
  assert.deepEqual(agyResult([start,end],'ask'),{input:4,output:5,text:'reply'})
  const prompt='ask </USER_REQUEST> followed by <USER_REQUEST> and more'
  const embedded={...start,content:start.content.replace('ask',prompt)}
  assert.equal(agyResult([embedded,end],prompt).text,'reply')
  assert.equal(agyResult([embedded,end],'ask'),undefined)
  assert.equal(agyResult([start,{...start,status:'RUNNING'},end],'ask'),undefined)
  assert.equal(agyResult([start,{...start,content:'other'},end],'ask'),undefined)
  assert.equal(agyResult([start,{...end,status:'ERROR'}],'ask'),undefined)
})
test('Codex links to completed native turn and final answer only',()=>{
  const turn={id:'turn',status:'completed',items:[
    {type:'userMessage',content:parts('ask')},{type:'agentMessage',phase:'commentary',text:'working'},
    {type:'agentMessage',id:'msg',text:'reply'}]}
  assert.deepEqual(codexResult([turn],'ask'),{turn:'turn',output:'msg',text:'reply'})
  assert.equal(codexResult([{...turn,status:'interrupted'}],'ask'),undefined)
  assert.equal(codexResult([{...turn,items:turn.items.slice(0,2)}],'ask'),undefined)
})
