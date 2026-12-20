import {readFileSync, mkdirSync, writeFileSync, renameSync} from 'node:fs'
import {hostname, homedir} from 'node:os'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {Mailbox,feedbackAddress,homeProject} from './mailbox.mjs'
import {audit,deliver} from './delivery.mjs'
import {route,validNative} from './routes.mjs'
import {codexWorkspace,antigravityWorkspace,findAntigravity,antigravity, codex, dsh, offlineDsh, workspace, launchToken} from './adapters.mjs'
import {protocol,availability,invite,processInvites,processQueue,arm,queueInfo} from './agy-worker.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const local=join(root,'.local')
const file=join(local,'manager-discovery.json')
const heartbeat=join(local,'sidecar-status.json')
function health(){
  try {
    const state=JSON.parse(readFileSync(heartbeat))
    const age=Date.now()-state.at
    if(age>=0 && age<100000) return state
  } catch {}
}
const usage='node src/ask.mjs join | whoami | invite antigravity <title> | doctor [target] | ping <target> <id> | review <target> <id> (stdin) | feedback <id> (stdin) | status <id> | hold <id> | audit <id> | run <id> | reconcile <id> | tasks | inbox | stage-sidecar'
const validId=value=>typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(value)
const address=name=>name+'/manager'

export async function main(argv,options={}){
  const feedback=argv[0]==='feedback'
  const [cmd,target,id,...extra]=feedback?['feedback',undefined,...argv.slice(1)]:argv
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
    const summary=j=>({id:j.id,status:j.status,recipient:j.recipient,result:j.result,...queueInfo(box,j,health())})
    const find=(title,dir)=>findAntigravity(title,dir,gemini)
    for(const [key,value] of Object.entries(base.ids)) box.bind(homeProject,address(key),value)
    const identity=options.identity??{codex:process.env.CODEX_THREAD_ID,
      antigravity:process.env.ANTIGRAVITY_CONVERSATION_ID,dsh:process.env.DSH_SESSION_ID}
    if(['join','whoami'].includes(cmd) && target!==undefined) throw Error(usage)
    const admin=!options.mcp && ['doctor','status','run','audit','reconcile'].includes(cmd)
      && !Object.values(identity).some(v=>v!=null)
    const {project,cwd,ids,from,dshCwd=cwd}=cmd==='sidecar'||admin ? base :
      await route(box,base,identity,lookup,cmd==='join')
    if(cmd==='invite'){
      if(target!=='antigravity'||!id||extra.length) throw Error('invalid arguments')
      return out(invite(box,{project,cwd,ids,from},id,find,health()))
    }
    if(['join','whoami'].includes(cmd)){
      const name=from.split('/')[0]
      return out({cwd,caller:name,registered:ids[name]===identity[name],targets:Object.keys(ids).filter(k=>k!==name),
        antigravitySidecar:availability(health())??'online'})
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
          if(name==='antigravity') state.ready=!availability(sidecar) && state.idle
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
        writeFileSync(tmp,JSON.stringify({at:Date.now(),status,protocol}))
        renameSync(tmp,heartbeat)
      }
      if(!process.env.ANTIGRAVITY_LS_ADDRESS || !process.env.ANTIGRAVITY_CSRF_TOKEN){
        beat('missing host environment')
        throw Error('sidecar preflight failed')
      }
      const make=(native,dir)=>antigravity(native,dir,gemini,config.agentApiExe)
      for(;;){
        beat('online')
        await processInvites(box,find,make)
        await processQueue(box,homeProject,root,make)
        await delay(3000)
      }
    }
    let j
    if(cmd==='ping' || cmd==='review' || feedback){
      if(!validId(id) || extra.length) throw Error(usage)
      if(feedback){
        if(project===homeProject) throw Error('business workspace required')
      }else{
        if(!Object.hasOwn(factories,target)) throw Error(usage)
        if(!ids[target]) throw Error('recipient not registered')
      }
      const old=box.get(project,id)
      let body
      if(cmd==='ping'){
        if(old && !old.body.startsWith('ping:')) throw Error('id conflict')
        body=old?.body ?? 'ping:'+randomBytes(4).toString('hex')
      }else{
        body=(options.body??readFileSync(0,'utf8')).trim()
        if(!body || body.startsWith('ping:') || body.length>6000 || body.includes('\0')) throw Error('invalid review material')
      }
      j=box.ask({project,id,from,to:feedback?feedbackAddress:address(target),body})
      if(!old) arm(box,j)
    }else{
      if(!['status','hold','run','reconcile','audit'].includes(cmd) || !validId(target) || id!==undefined) throw Error(usage)
      j=box.get(project,target)
      if(!j || ((options.mcp || project!==homeProject) && j.sender!==from)) throw Error('unknown request')
      if(cmd==='status') return out(summary(j))
      if(cmd==='hold'){
        if(j.sender!==from || j.recipient!==address('antigravity')) throw Error('unknown request')
        return out(summary(box.hold(j)))
      }
    }
    const name=j.recipient.split('/')[0]
    if(j.recipient===feedbackAddress){
      if(project===homeProject || j.sender!==from) throw Error('unknown request')
      factories.codex=()=>codex(base.ids.codex,base.cwd,config.codexExe)
    }else if(!Object.hasOwn(factories,name) || j.recipient!==address(name)) throw Error('unbound recipient')
    if(name==='dsh' && ['audit','reconcile'].includes(cmd) && process.env.ASK_DSH_ARCHIVE==='1'){
      if(!config.dshSessionFolder || !config.dshDecoder) throw Error('missing DSH archive settings')
      if(project!==homeProject) throw Error('archive unavailable for this workspace')
      factories.dsh=()=>offlineDsh(ids.dsh,dshCwd,config.dshSessionFolder,config.dshDecoder)
    }
    if(cmd==='audit') return out(await audit(j,factories[name]()))
    if(['done','held'].includes(j.status)) return out(summary(j))
    if(name==='antigravity' && cmd!=='reconcile' && j.status!=='done'){
      // Only the managed sidecar sends. This process never inherits its credentials.
      const until=Date.now()+(options.timeout??60000)
      if(cmd==='run' && !availability(health())) arm(box,j)
      if(queueInfo(box,j,health()).reason==='legacy') return out(summary(j))
      while(!availability(health()) && Date.now()<until && !['done','held','uncertain'].includes(j.status)){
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
