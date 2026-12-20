import {readFileSync, mkdirSync, writeFileSync, renameSync} from 'node:fs'
import {hostname, homedir} from 'node:os'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {Mailbox,feedbackAddress,legacyFeedback,homeProject,decisionKey} from './mailbox.mjs'
import {audit,deliver} from './delivery.mjs'
import {route,validNative} from './routes.mjs'
import {codexWorkspace,antigravityWorkspace,findAntigravity,antigravity, codex, dsh, offlineDsh, workspace, launchToken} from './adapters.mjs'
import {protocol,availability,invite,cancelInvite,processInvites,processQueue,arm,queueInfo} from './agy-worker.mjs'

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
const usage='node src/ask.mjs join | whoami | invite antigravity <title> | doctor [target] | ping <target> <id> | review <target> <id> (stdin) | feedback <id> (stdin) | status <id> | cancel <title> | recover <id> <digest> | abandon <id> <digest> | hold <id> | resume <id> <digest> | ack <id> | watch <id> | audit <id> | run <id> | reconcile <id> | tasks | inbox | stage-sidecar'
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
  const base={project:homeProject,cwd:root,ids:{}}
  for(const [name,field] of Object.entries({codex:'threadId',dsh:'sessionId',antigravity:'conversationId'})){
    if(Object.hasOwn(managers,name)) base.ids[name]=managers[name]?.[field]
  }
  if(!Object.keys(base.ids).length) throw Error('no enabled hosts')
  if(Object.entries(base.ids).some(([k,v])=>!validNative(k,v))) throw Error('invalid manager binding')
  const support=config.feedback?.threadId
  if(config.feedback && (!base.ids.codex || !validNative('codex',support) || support.toLowerCase()===base.ids.codex.toLowerCase()))
    throw Error('feedback requires a dedicated Codex thread')
  if(['sidecar','stage-sidecar','invite'].includes(cmd) && !base.ids.antigravity) throw Error('host disabled')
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
    const summary=j=>{
      const value={id:j.id,status:j.status,recipient:j.recipient,result:j.result,...queueInfo(box,j,health())}
      if(j.token && ['dispatching','received','uncertain'].includes(j.status)){
        value.digest=decisionKey(j)
        value.canRecover=j.status==='dispatching' && j.receipt==='prepared'
        value.action=value.canRecover?'已确认未调用发送。核准后按本次摘要 recover。':'先按原号 reconcile。仅用户确认放弃且原发送进程已停止后才 abandon，禁止补发。'
      }
      if(j.status==='held' && j.token){
        value.reason='abandoned'
        value.action='已放弃，不能重发。可按原号 reconcile 检查迟到回执。'
        value.lateResult=box.lateResult(j)
      }
      if(j.recipient===feedbackAddress && j.status==='queued'){
        const busy=box.db.prepare("SELECT 1 FROM jobs WHERE recipient=? AND status IN ('dispatching','received','running','uncertain')").get(feedbackAddress)
        value.reason=busy?'blocked':'pending'
        value.action=busy?'反馈通道存在未决单，联系管理员对账，禁止重发。':'确认专用会话空闲后按原号 run。'
      }
      return value
    }
    const find=(title,dir)=>findAntigravity(title,dir,gemini)
    for(const [key,value] of Object.entries(base.ids)) box.bind(homeProject,address(key),value)
    if(support) box.bind(homeProject,feedbackAddress,support)
    const identity=options.identity??{codex:process.env.CODEX_THREAD_ID,
      antigravity:process.env.ANTIGRAVITY_CONVERSATION_ID,dsh:process.env.DSH_SESSION_ID}
    if(['join','whoami'].includes(cmd) && target!==undefined) throw Error(usage)
    const admin=!options.mcp && cmd==='doctor'
      && !Object.values(identity).some(v=>v!=null)
    const {project,cwd,ids,from,dshCwd=cwd}=cmd==='sidecar'||admin ? base :
      await route(box,base,identity,lookup,cmd==='join')
    if(cmd==='cancel'){
      if(!target || id!==undefined) throw Error(usage)
      return out(cancelInvite(box,{project,from},target))
    }
    if(cmd==='invite'){
      if(target!=='antigravity'||!id||extra.length) throw Error('invalid arguments')
      return out(invite(box,{project,cwd,ids,from},id,find,health()))
    }
    if(['join','whoami'].includes(cmd)){
      const name=from.split('/')[0]
      return out({cwd,caller:name,registered:ids[name]===identity[name],targets:Object.keys(ids).filter(k=>k!==name),
        feedback:!!support && project!==homeProject,
        notices:box.notices(project,from),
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
        if(!base.ids[name]){if(target) out({name,ready:false,error:'host disabled'});continue}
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
      if(feedback && !support && old?.recipient!==legacyFeedback) throw Error('feedback disabled')
      let body
      if(cmd==='ping'){
        if(old && !old.body.startsWith('ping:')) throw Error('id conflict')
        body=old?.body ?? 'ping:'+randomBytes(4).toString('hex')
      }else{
        body=(options.body??readFileSync(0,'utf8')).trim()
        if(!body || body.startsWith('ping:') || body.length>6000 || body.includes('\0')) throw Error('invalid review material')
      }
      const to=feedback?(old?.recipient===legacyFeedback?legacyFeedback:feedbackAddress):address(target)
      j=box.ask({project,id,from,to,body},arm)
    }else{
      if(!['status','hold','resume','recover','abandon','ack','run','reconcile','audit','watch'].includes(cmd) || !validId(target) || extra.length ||
          (['resume','recover','abandon'].includes(cmd)?!/^[a-f0-9]{64}$/.test(id):id!==undefined)) throw Error(usage)
      j=box.get(project,target)
      if(!j || j.sender!==from) throw Error('unknown request')
      if(cmd==='status') return out({...summary(j),events:box.history(j)})
      if(cmd==='watch' && ['queued','paused','held'].includes(j.status)) return out(summary(j))
      if(cmd==='ack') return out(box.ack(j))
      if(cmd==='recover' || cmd==='abandon') return out(summary(box.resolveAttempt(j,cmd,id)))
      const changed=row=>{
        if(!row.applied) throw Error('operation not applied')
        return out(summary(row))
      }
      if(cmd==='resume'){
        if(j.recipient!==address('antigravity') || !ids.antigravity || availability(health())) throw Error('worker unavailable')
        return changed(box.resume(j,id))
      }
      if(cmd==='hold'){
        if(j.sender!==from || j.recipient!==address('antigravity')) throw Error('unknown request')
        return changed(box.hold(j))
      }
    }
    const name=j.recipient.split('/')[0]
    if([feedbackAddress,legacyFeedback].includes(j.recipient)){
      if(project===homeProject || j.sender!==from) throw Error('unknown request')
      const destination=j.recipient===legacyFeedback?base.ids.codex:support
      if(!destination) throw Error('feedback disabled')
      factories.codex=()=>codex(destination,base.cwd,config.codexExe,j.recipient===feedbackAddress)
    }else if(!ids[name] || !Object.hasOwn(factories,name) || j.recipient!==address(name)) throw Error('unbound recipient')
    if(name==='dsh' && ['audit','reconcile'].includes(cmd) && process.env.ASK_DSH_ARCHIVE==='1'){
      if(!config.dshSessionFolder || !config.dshDecoder) throw Error('missing DSH archive settings')
      if(project!==homeProject) throw Error('archive unavailable for this workspace')
      factories.dsh=()=>offlineDsh(ids.dsh,dshCwd,config.dshSessionFolder,config.dshDecoder)
    }
    if(cmd==='audit') return out(await audit(j,factories[name]()))
    if(cmd==='watch'){
      const until=Date.now()+(options.timeout??3600000)
      do {
        if(j.status!=='done') j=await deliver(box,j,factories[name](),{observe:true,timeout:0})
        if(j.status==='done'){
          if(process.stdout.isTTY) process.stdout.write('\x07')
          return out({id:j.id,status:j.status,action:'请用 status 读取回执后 ack。'})
        }
        if(Date.now()>=until) return out(summary(j))
        await delay(15000)
      } while(true)
    }
    if(['done','held','paused'].includes(j.status) && !(cmd==='reconcile' && j.status==='held' && j.token)) return out(summary(j))
    if(name==='antigravity' && cmd!=='reconcile' && j.status!=='done'){
      // Only the managed sidecar sends. This process never inherits its credentials.
      const until=Date.now()+(options.timeout??60000)
      if(cmd==='run' && !availability(health())) arm(box,j)
      if(queueInfo(box,j,health()).reason==='legacy') return out(summary(j))
      while(!availability(health()) && Date.now()<until && !['done','held','paused','uncertain'].includes(j.status)){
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
