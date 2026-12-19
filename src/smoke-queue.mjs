import {resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {Mailbox} from './mailbox.mjs'
import {appServer} from './codex-rpc.mjs'
import {codex,workspace} from './adapters.mjs'
import {deliver} from './delivery.mjs'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

// Keep the receiver loaded in a separate stdio server, never resume a manager here.
const disconnect=process.argv[2]==='--disconnect'
const root=resolve('.local',disconnect?'disconnect-lab':'queue-lab'),cwd=resolve(root,'empty')
mkdirSync(cwd,{recursive:true})
const db=new Mailbox(resolve(root,'queue.sqlite'))
const project='queue-lab', id='queue-01', to='codex/lab'
const host=appServer()
try {
  await host.initialize()
  const opts={cwd,sandbox:'read-only',approvalPolicy:'never',
    developerInstructions:'Answer only text challenges. Never call tools or delegate.'}
  const previous=db.db.prepare('SELECT native FROM bindings WHERE project=? AND address=?').get(project,to)
  const existing=db.get(project,id)
  const readOnly=existing && existing.status!=='queued'
  if(readOnly && !previous) throw Error('missing lab binding')
  const r=readOnly ? await host.rpc('thread/read',{threadId:previous.native,includeTurns:true})
    : previous ? await host.rpc('thread/resume',{...opts,threadId:previous.native})
    : await host.rpc('thread/start',opts)
  const threadId=r.thread.id
  if(threadId===process.env.CODEX_THREAD_ID || (!readOnly && (r.sandbox.type!=='readOnly' ||
     r.approvalPolicy!=='never')) || (previous && threadId!==previous.native)) throw Error('unexpected receiver')
  workspace(r.thread.cwd,cwd)
  db.bind(project,to,threadId)
  const seed=db.ask({project,id:'seed',from:'dsh/mock',to,body:'seed'})
  if(seed.status==='queued' && !readOnly){
    let j=db.claim(project,to,Date.now(),'seed')
    if(!j || r.thread.turns.length) throw Error('seed conflict')
    const {turn}=await host.rpc('turn/start',{threadId,input:[{type:'text',text:'No tools. Reply only READY.'}]})
    j=db.advance(j,'running',turn.id)
    while(!host.completed.has(threadId+'/'+turn.id)){
      if(host.failure()) throw host.failure()
      await new Promise(resolve=>setTimeout(resolve,100))
    }
    if(host.completed.get(threadId+'/'+turn.id)!=='completed') throw Error('seed failed')
    db.advance(j,'done','initialized')
  }else if(seed.status!=='done') throw Error('seed requires reconciliation')
  const job=db.ask({project,id,from:'dsh/mock',to,body:db.get(project,id)?.body??'ping:'+randomBytes(4).toString('hex')})
  if(disconnect && job.status==='queued'){
    const child=spawnSync(process.execPath,[fileURLToPath(new URL('./disconnect-sender.mjs',import.meta.url))],
      {windowsHide:true,timeout:45000,stdio:'inherit'})
    if(child.status!==73 || db.get(project,id).status!=='dispatching') throw Error('fault injection failed')
    console.log('sender exited after native queue acceptance, before received')
  }
  const result=await deliver(db,job,codex(threadId,cwd),{timeout:35000,observe:disconnect})
  const {thread}=await host.rpc('thread/read',{threadId,includeTurns:true})
  console.log({status:result.status,turns:thread.turns.length,challenge:job.body,result:result.result})
  if(result.status!=='done' || thread.turns.length!==2 || thread.turns[1].id!==JSON.parse(result.receipt).turn)
    process.exitCode=2
  if(!readOnly) await host.rpc('thread/unsubscribe',{threadId})
}finally{
  host.close()
  db.close()
}
