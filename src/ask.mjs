import {readFileSync, mkdirSync, writeFileSync, renameSync} from 'node:fs'
import {hostname, homedir} from 'node:os'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {Mailbox} from './mailbox.mjs'
import {audit,deliver} from './delivery.mjs'
import {route,validNative} from './routes.mjs'
import {codexWorkspace,antigravityWorkspace,antigravity, codex, dsh, offlineDsh, workspace, launchToken} from './adapters.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const local=join(root,'.local')
const homeProject='ai-harness_ask'
const file=join(local,'manager-discovery.json')
const heartbeat=join(local,'sidecar-status.json')
function health(){
  try {
    const state=JSON.parse(readFileSync(heartbeat))
    if(Date.now()-state.at<100000) return state
  } catch {}
}
const usage='node src/ask.mjs join | whoami | doctor [target] | ping <target> <id> | review <target> <id> (stdin) | status <id> | audit <id> | run <id> | reconcile <id> | tasks | inbox | stage-sidecar'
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
  if(config.host!==hostname() || config.project!==homeProject) throw Error('host or project mismatch')
  workspace(config.cwd,root)
  const base={project:homeProject,cwd:root,ids:{codex:managers.codex.threadId,
    dsh:managers.dsh.sessionId,antigravity:managers.antigravity.conversationId}}
  if(Object.entries(base.ids).some(([k,v])=>!validNative(k,v))) throw Error('invalid manager binding')
  const gemini=join(homedir(),'.gemini')
  const makeDsh=(id,cwd)=>{
    const port=config.dshPort??3081
    const source=config.dshLaunchFiles?.[id]
    return dsh(id,cwd,port,process.env.ASK_DSH_TOKEN ??
      launchToken(process.env.ASK_DSH_URL_FILE??source,port))
  }
  const lookup=(name,id)=>({
    codex:()=>codexWorkspace(id,config.codexExe),
    antigravity:()=>antigravityWorkspace(id,gemini),
    dsh:()=>makeDsh(id).workspace()
  })[name]()
  if(cmd==='stage-sidecar'){
    const dir=join(local,'sidecars','harness-ask')
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'sidecar.json'),JSON.stringify({
      display_name:'Harness Ask',description:'Process this workspace’s Antigravity mailbox only',
      command:process.execPath,args:[fileURLToPath(import.meta.url),'sidecar'],restart_policy:'always'
    },null,2))
    return out({staged:dir,enabled:false})
  }
  const box=new Mailbox(join(local,'managers.sqlite'))
  try {
    for(const [key,value] of Object.entries(base.ids)) box.bind(homeProject,address(key),value)
    const identity=options.identity??{codex:process.env.CODEX_THREAD_ID,
      antigravity:process.env.ANTIGRAVITY_CONVERSATION_ID,dsh:process.env.DSH_SESSION_ID}
    if(['join','whoami'].includes(cmd) && target!==undefined) throw Error(usage)
    const admin=!options.mcp && ['doctor','status','run','audit','reconcile'].includes(cmd)
      && !Object.values(identity).some(v=>v!=null)
    const {project,cwd,ids,from,dshCwd=cwd}=cmd==='sidecar'||admin ? base :
      await route(box,base,identity,lookup,cmd==='join')
    if(['join','whoami'].includes(cmd)){
      const name=from.split('/')[0]
      return out({cwd,caller:name,registered:ids[name]===identity[name],targets:Object.keys(ids).filter(k=>k!==name)})
    }
    const factories={
      codex:()=>codex(ids.codex,cwd,config.codexExe),
      dsh:()=>makeDsh(ids.dsh,dshCwd),
      antigravity:()=>antigravity(ids.antigravity,cwd,gemini,config.agentApiExe)
    }
    if(cmd==='doctor'){
      if(id!==undefined || (target!==undefined && !Object.hasOwn(factories,target))) throw Error(usage)
      for(const [name,make] of Object.entries(factories)){
        if(target!==undefined && name!==target) continue
        if(!ids[name]){out({name,ready:false,error:'recipient not registered'});continue}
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

    if(cmd==='tasks') return out(box.db.prepare('SELECT id,recipient,status FROM jobs WHERE project=? AND sender=? ORDER BY rowid DESC LIMIT 50').all(project,from))
    if(cmd==='inbox') return out(box.inbox(project,from))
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
      const next=box.db.prepare(`SELECT j.*,b.native,w.cwd FROM jobs j
        JOIN bindings b ON b.project=j.project AND b.address=j.recipient
        LEFT JOIN workspaces w ON w.project=j.project
        WHERE j.recipient=? AND j.status!='done' AND j.rowid=(
          SELECT min(rowid) FROM jobs WHERE project=j.project AND recipient=j.recipient AND status!='done')
        ORDER BY j.rowid`)
      for(;;){
        beat('online')
        for(const j of next.all(address('antigravity'))){
          try {
            const dir=j.project===homeProject?root:j.cwd
            await deliver(box,j,antigravity(j.native,dir,gemini,config.agentApiExe),{timeout:j.status==='queued'?60000:0})
          } catch {console.error('Antigravity delivery pending verification')}
        }
        await delay(3000)
      }
    }
    let j
    if(cmd==='ping' || cmd==='review'){
      if(!Object.hasOwn(factories,target) || !validId(id) || extra.length) throw Error(usage)
      if(!ids[target]) throw Error('recipient not registered')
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
      if(!j || ((options.mcp || project!==homeProject) && j.sender!==from)) throw Error('unknown request')
      if(cmd==='status') return out(summary(j))
    }
    const name=j.recipient.split('/')[0]
    if(!Object.hasOwn(factories,name) || j.recipient!==address(name)) throw Error('unbound recipient')
    if(name==='dsh' && ['audit','reconcile'].includes(cmd) && process.env.ASK_DSH_ARCHIVE==='1'){
      if(!config.dshSessionFolder || !config.dshDecoder) throw Error('missing DSH archive settings')
      if(project!==homeProject) throw Error('archive unavailable for this workspace')
      factories.dsh=()=>offlineDsh(ids.dsh,dshCwd,config.dshSessionFolder,config.dshDecoder)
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
