import {readFileSync, mkdirSync, writeFileSync, renameSync} from 'node:fs'
import {hostname, homedir} from 'node:os'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {resolve, join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {Mailbox} from './mailbox.mjs'
import {audit,deliver} from './delivery.mjs'
import {antigravity, codex, dsh, offlineDsh, workspace, launchToken} from './adapters.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const local=join(root,'.local')
const project='ai-harness_ask'
const file=join(local,'manager-discovery.json')
const heartbeat=join(local,'sidecar-status.json')
function health(){
  try {
    const state=JSON.parse(readFileSync(heartbeat))
    if(Date.now()-state.at<100000) return state
  } catch {}
}
const usage='node src/ask.mjs doctor [target] | ping <target> <id> | review <target> <id> (stdin) | status <id> | audit <id> | run <id> | reconcile <id> | tasks | inbox | stage-sidecar'
const validId=value=>typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(value)
const summary=({id,status,recipient,result})=>({id,status,recipient,result})
const address=name=>name+'/manager'

export async function main(argv,options={}){
  const [cmd,target,id,...extra]=argv
  const out=options.out??(value=>console.log(JSON.stringify(value)))
  if(!cmd || ['help','--help','-h'].includes(cmd)){
    console.log(usage)
    return console.log(readFileSync(join(root,'AGENTS.md'),'utf8').replaceAll('\\|','|'))
  }
  const config=JSON.parse(readFileSync(file,'utf8'))
  const {managers}=config
  if(config.host!==hostname() || config.project!==project) throw Error('host or project mismatch')
  workspace(config.cwd,root)
  const ids={codex:managers.codex.threadId,dsh:managers.dsh.sessionId,antigravity:managers.antigravity.conversationId}
  const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
  if(!uuid.test(ids.codex) || !uuid.test(ids.antigravity) || !ids.dsh?.startsWith('session-') ||
     !uuid.test(ids.dsh.slice(8))) throw Error('invalid manager binding')
  const factories={
    codex:()=>codex(ids.codex,root,config.codexExe),
    dsh:()=>dsh(ids.dsh,root,config.dshPort??3081,process.env.ASK_DSH_TOKEN ??
      launchToken(process.env.ASK_DSH_URL_FILE,config.dshPort??3081)),
    antigravity:()=>antigravity(ids.antigravity,root,join(homedir(),'.gemini'),config.agentApiExe)
  }
  const sender=()=>{
    // Trusted local launcher only. Do not accept a sender from the review material.
    const env={codex:process.env.CODEX_THREAD_ID,antigravity:process.env.ANTIGRAVITY_CONVERSATION_ID,
      dsh:process.env.DSH_SESSION_ID}
    const identity=options.identity??env
    const names=Object.keys(ids).filter(k=>identity[k])
    if(names.length!==1 || identity[names[0]]!==ids[names[0]]) throw Error('unknown or ambiguous sender')
    return address(names[0])
  }
  if(cmd==='stage-sidecar'){
    const dir=join(local,'sidecars','harness-ask')
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'sidecar.json'),JSON.stringify({
      display_name:'Harness Ask',description:'Process this workspace’s Antigravity mailbox only',
      command:process.execPath,args:[fileURLToPath(import.meta.url),'sidecar'],restart_policy:'always'
    },null,2))
    return out({staged:dir,enabled:false})
  }
  if(cmd==='doctor'){
    if(id!==undefined || (target!==undefined && !Object.hasOwn(factories,target))) throw Error(usage)
    for(const [name,make] of Object.entries(factories)){
      if(target!==undefined && name!==target) continue
      let adapter
      try {
        adapter=make()
        const state=await adapter.inspect()
        const sidecar=name==='antigravity'?health():undefined
        if(sidecar?.status==='online') state.ready=state.idle
        out({name,...state,sidecar})
      }
      catch(e){out({name,ready:false,error:e.message})}
      finally{adapter?.close?.()}
    }
    return
  }

  const box=new Mailbox(join(local,'managers.sqlite'))
  try {
    for(const [key,value] of Object.entries(ids)) box.bind(project,address(key),value)
    if(options.mcp) sender()
    if(cmd==='tasks') return out(box.db.prepare('SELECT id,recipient,status FROM jobs WHERE project=? AND sender=? ORDER BY rowid DESC LIMIT 50').all(project,sender()))
    if(cmd==='inbox') return out(box.inbox(project,sender()))
    if(cmd==='sidecar'){
      function beat(status){
        const tmp=heartbeat+'.'+process.pid
        writeFileSync(tmp,JSON.stringify({at:Date.now(),status}))
        renameSync(tmp,heartbeat)
      }
      const state=await factories.antigravity().inspect().catch(()=>null)
      if(!state?.hosted){
        beat(state?'missing host environment':'metadata check failed')
        throw Error('sidecar preflight failed')
      }
      const next=box.db.prepare("SELECT * FROM jobs WHERE project=? AND recipient=? AND status!='done' ORDER BY rowid LIMIT 1")
      for(;;){
        beat('online')
        const j=next.get(project,address('antigravity'))
        if(j){
          try {
            await deliver(box,j,factories.antigravity(),{timeout:j.status==='queued'?60000:0})
          } catch {console.error('Antigravity delivery pending verification')}
        }
        await delay(3000)
      }
    }
    let j
    if(cmd==='ping' || cmd==='review'){
      if(!Object.hasOwn(ids,target) || !validId(id) || extra.length) throw Error(usage)
      const from=sender()
      const old=box.get(project,id)
      let body
      if(cmd==='ping'){
        if(old && !old.body.startsWith('ping:')) throw Error('id conflict')
        body=old?.body ?? 'ping:'+randomBytes(4).toString('hex')
      }else{
        body=(options.body??readFileSync(0,'utf8')).trim()
        if(!body || body.startsWith('ping:') || body.length>6000 || body.includes('\0')) throw Error('invalid review material')
      }
      j=box.ask({project,id,from,to:address(target),body})
    }else{
      if(!['status','run','reconcile','audit'].includes(cmd) || !validId(target) || id!==undefined) throw Error(usage)
      j=box.get(project,target)
      if(!j || (options.mcp && j.sender!==sender())) throw Error('unknown request')
      if(cmd==='status') return out(summary(j))
    }
    const name=j.recipient.split('/')[0]
    if(!Object.hasOwn(factories,name) || j.recipient!==address(name)) throw Error('unbound recipient')
    if(name==='dsh' && ['audit','reconcile'].includes(cmd) && process.env.ASK_DSH_ARCHIVE==='1'){
      if(!config.dshSessionFolder || !config.dshDecoder) throw Error('missing DSH archive settings')
      factories.dsh=()=>offlineDsh(ids.dsh,root,config.dshSessionFolder,config.dshDecoder)
    }
    if(cmd==='audit') return out(await audit(j,factories[name]()))
    if(j.status==='done') return out(summary(j))
    if(name==='antigravity' && cmd!=='reconcile' && j.status!=='done'){
      // Only the managed sidecar sends. This process never inherits its credentials.
      const until=Date.now()+(options.timeout??60000)
      if(health()?.status!=='online') console.error('waiting for managed sidecar')
      while(Date.now()<until && !['done','uncertain'].includes(j.status)){
        await delay(1000)
        j=box.get(project,j.id)
      }
    }else{
      j=await deliver(box,j,factories[name](),{observe:cmd==='reconcile',timeout:cmd==='reconcile'?0:options.timeout??60000})
    }
    out(summary(j))
    if(!options.mcp && j.status!=='done') process.exitCode=2
  } finally { box.close() }
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
  main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1})
