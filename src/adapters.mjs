// Windows adaptation of Harlink's Codex and Antigravity delivery paths.
// See third_party/harlink/LICENSE. No Unix socket or credential forwarding.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID, createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { appServer } from './codex-rpc.mjs'
import { agyResult, codexResult, dshResult, dshArchive, lines } from './evidence.mjs'

export function workspace(actual, expected) {
  if (!actual || realpathSync.native(actual) !== realpathSync.native(expected)) throw Error('workspace mismatch')
}

async function run(file, args) {
  try {
    await promisify(execFile)(file,args,{timeout:30000,windowsHide:true})
  } catch {
    // execFile errors may contain the entire message or process output.
    throw Error('native command failed or timed out')
  }
}

export async function codexWorkspace(threadId,exe='codex'){
  const server=appServer(30000,exe)
  try {
    await server.initialize()
    const {thread}=await server.rpc('thread/read',{threadId,includeTurns:false})
    if(thread.id!==threadId || thread.parentThreadId || thread.ephemeral || thread.source?.subAgent)
      throw Error('wrong Codex thread')
    return thread.cwd
  } finally {server.close()}
}

export function codexReady(thread,dedicated=false){
  if(['active','systemError'].includes(thread.status?.type)) return false
  return thread.turns.at(-1)?.status==='completed' ||
    (dedicated && thread.turns.length===0 && thread.status?.type==='idle')
}
export function codex(threadId,cwd,exe='codex',dedicated=false) {
  let server
  const read = async () => {
    const {thread} = await server.rpc('thread/read',{threadId,includeTurns:true})
    if (thread.id !== threadId || thread.parentThreadId || thread.ephemeral) throw Error('wrong Codex thread')
    workspace(thread.cwd,cwd)
    return thread
  }
  return {
    close:()=>server?.close(),
    async inspect(){
      server=appServer(120000,exe)
      await server.initialize()
      const thread = await read()
      // notLoaded in an independent server is not proof of desktop idleness.
      return {ready: threadId !== process.env.CODEX_THREAD_ID && codexReady(thread,dedicated),
        last:thread.turns.at(-1)?.status ?? 'empty'}
    },
    async send(prompt){
      if (threadId === process.env.CODEX_THREAD_ID) throw Error('self delivery')
      await run(exe,['queue','--thread',threadId,'--message',prompt])
    },
    async collect(prompt){ return codexResult((await read()).turns,prompt) }
  }
}

export function launchToken(path,port) {
  if(!path) return
  try {
    const url=new URL(readFileSync(path,'utf8').trim())
    if(!['127.0.0.1','localhost'].includes(url.hostname) || url.protocol!=='http:' ||
       url.port!==String(port) || url.username || url.password || url.pathname!=='/' ||
       url.searchParams.getAll('token').length!==1) throw Error()
    return url.searchParams.get('token')
  } catch {throw Error('invalid DSH launch URL or host')}
}

export function dsh(sessionId,cwd,port,token,request=fetch) {
  if (!Number.isInteger(port) || port<1 || port>65535) throw Error('invalid DSH port')
  const base='http://127.0.0.1:'+port
  let cookie
  async function connect(){
    if (cookie) return
    if (!token) throw Error('DSH launch token missing (ASK_DSH_TOKEN)')
    const url=new URL('/connect',base)
    url.searchParams.set('interactions','none')
    url.searchParams.set('token',token)
    const response=await request(url,{redirect:'manual',signal:AbortSignal.timeout(8000)})
    const location=response.headers.get('location')
    if(response.status!==302 || !location || new URL(location,base).origin!==base)
      throw Error('DSH authentication failed')
    cookie=response.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ')
    if(!cookie) throw Error('DSH API cookie missing')
  }
  async function rpc(name,args){
    await connect()
    const method='session/'+name, rpcId=randomUUID()
    const response=await request(base+'/api/'+method,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{cookie,'content-type':'application/json'},
      body:JSON.stringify({type:'client-request',rpcId,method,payload:{args}})
    })
    if(!response.ok) throw Error('DSH HTTP '+response.status)
    const m=await response.json()
    if(m.type!=='server-response' || m.rpcId!==rpcId || m.result?.ok!==true)
      throw Error('DSH rejected '+method+' or mismatched response')
    return m.result.value
  }
  async function sessions(){
    const {items}=await rpc('list',{_request:{}})
    return items.filter(s=>!s.parentSessionId)
  }
  async function session(){
    const hits=(await sessions()).filter(s=>s.sessionId===sessionId)
    if(hits.length!==1) throw Error('DSH session missing or ambiguous')
    return hits[0]
  }
  return {
    async named(title){
      if(!title?.trim()) throw Error('missing DSH title')
      const hits=(await sessions()).filter(s=>{
        const value=s.projections?.values?.title
        return (value?.title??value??s.title)===title
      })
      if(hits.length!==1) throw Error('DSH title missing or ambiguous')
      const {sessionId,cwd}=hits[0]
      return {sessionId,cwd}
    },
    async workspace(){return (await session()).cwd},
    async inspect(){
      const hit=await session()
      workspace(hit.cwd,cwd)
      return {ready:hit.running===false}
    },
    async send(prompt,requestId){
      const result=await rpc('prompt',{request:{requestId,sessionId,mode:'queue',
        content:[{type:'text',text:prompt}],clientTimeZone:Intl.DateTimeFormat().resolvedOptions().timeZone}})
      if(result.accepted!==true) throw Error('DSH did not acknowledge')
    },
    async collect(prompt){
      const {records}=await rpc('page',{request:{address:{kind:'session',sessionId},maxMessages:32}})
      return dshResult(records.filter(r=>r.type==='event').map(r=>r.event),prompt)
    }
  }
}

export function offlineDsh(sessionId,cwd,folder,decoder) {
  let events
  return {
    async inspect(){
      const path=resolve(folder,sessionId,'session.v4.jsonl.zstd')
      events=await dshArchive(path,decoder)
      if(events[0]?.id!==sessionId) throw Error('DSH history mismatch')
      workspace(events[0].cwd,cwd)
      return {ready:false}
    },
    async collect(prompt){ return dshResult(events,prompt) }
  }
}

function conversation(id,dir){
    const db=new DatabaseSync(resolve(dir,'conversation_summaries.db'),{readOnly:true})
    try {
      const row=db.prepare('SELECT workspace_uris, status, not_fully_idle, killed, parent_conversation_id FROM conversation_summaries WHERE conversation_id=?').get(id)
      if(!row || row.parent_conversation_id || row.killed) throw Error('invalid Antigravity target')
      const uris=JSON.parse(row.workspace_uris)
      if(uris.length!==1) throw Error('ambiguous Antigravity workspace')
      return {cwd:fileURLToPath(uris[0]),idle:row.status==='CASCADE_RUN_STATUS_IDLE' && row.not_fully_idle===0,
        hosted:Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN)}
    } finally { db.close() }
}
export function findAntigravity(title,cwd,home){
  if(typeof title!=='string'||!title.trim()||title.length>160||/[\x00-\x1f]/.test(title))
    throw Error('invalid arguments')
  const dir=resolve(home,'antigravity')
  const db=new DatabaseSync(resolve(dir,'conversation_summaries.db'),{readOnly:true})
  try{
    const matches=db.prepare('SELECT conversation_id FROM conversation_summaries WHERE title=?').all(title)
      .filter(({conversation_id:id})=>{
        try {workspace(conversation(id,dir).cwd,cwd);return true}
        catch {return false}
      })
    if(matches.length!==1) throw Error('no unique project conversation')
    return matches[0].conversation_id
  }finally{db.close()}
}

export function antigravityWorkspace(id,home){
  return conversation(id,resolve(home,'antigravity')).cwd
}
export function antigravity(id,cwd,home,exe) {
  const dir=resolve(home,'antigravity')
  function inspect(){
    const {cwd:actual,...state}=conversation(id,dir)
    workspace(actual,cwd)
    return state
  }
  return {
    priorInput(requestId){
      inspect()
      const path=resolve(dir,'brain',id,'.system_generated/logs/transcript.jsonl')
      const pattern=new RegExp('(?:^|[^a-zA-Z0-9_-])(?:ASK-)?'+requestId+'(?:-[a-f0-9-]{36})?(?![a-zA-Z0-9_-])')
      const hits=lines(readFileSync(path,'utf8')).filter(e=>e.type==='USER_INPUT' && pattern.test(e.content??''))
      if(!hits.length) return
      const digest=createHash('sha256').update(JSON.stringify(hits.map(e=>[e.step_index,e.content]))).digest('hex')
      return JSON.stringify({count:hits.length,lastStep:hits.at(-1).step_index,digest})
    },
    async inspect(){
      const state=inspect()
      if(state.hosted) await run(exe,['agentapi','get-conversation-metadata',id])
      return {...state,ready:state.idle && state.hosted}
    },
    async send(prompt){
      const state=inspect()
      if(!state.idle || !state.hosted) throw Error('Antigravity sidecar unavailable or busy')
      // agentapi.bat delegates to this exe. Pass untrusted text as one argv, never via cmd.exe.
      await run(exe,['agentapi','send-message','--as-user','--',id,prompt])
    },
    async collect(prompt){
      if(!inspect().idle) return
      const path=resolve(dir,'brain',id,'.system_generated/logs/transcript.jsonl')
      return agyResult(lines(readFileSync(path,'utf8')),prompt)
    }
  }
}
