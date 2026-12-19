import { appServer } from './codex-rpc.mjs'
import {mkdirSync, realpathSync} from 'node:fs'
import {resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {Mailbox} from './mailbox.mjs'

// A new ID permits one real turn. Never accept a caller-supplied target.
const base = process.argv[2]
const resume = process.argv[3]==='--resume'
if(process.argv.length!==(resume?4:3)) throw Error('usage: <id> [--resume]')
const id = resume ? base+'.resume' : base
if (!/^[a-z][a-z0-9-]{0,39}$/.test(base ?? '')) throw Error('expected a lowercase test ID')
const root = resolve('.local','smoke-'+base)
const cwd = resolve(root,'empty')
mkdirSync(cwd,{recursive:true})
const box = new Mailbox(resolve(root,'jobs.sqlite'))
const project = 'ai-harness_ask', to = 'codex/smoke'
const seed=box.get(project,base)
if(resume && seed?.status!=='done') throw Error('complete the initial test first')
const prior=resume ? JSON.parse(seed.receipt) : null
const body = box.get(project,id)?.body ?? randomBytes(4).toString('hex')
const request = {project,id,from:'dsh/mock',to,body}
const expected = 'ACK '+id+' '+[...body].reverse().join('')
let job = box.ask(request)
if (!['queued','done'].includes(job.status)) throw Error(job.status+' requires reconciliation')
let starts=0, owned=false
const {rpc,initialize,close,completed,failure}=appServer()
function check(thread,threadId){
  if(!threadId || thread.id!==threadId || threadId===process.env.CODEX_THREAD_ID ||
    realpathSync(thread.cwd)!==realpathSync(cwd)) throw Error('target mismatch')
}
try {
  await initialize()
  const opts={cwd,sandbox:'read-only',approvalPolicy:'never',
    developerInstructions:'Only answer the text challenge. Do not use tools or delegate.'}
  if(job.status==='queued'){
    job=box.claim(project,to)
    if(!job) throw Error('already claimed')
    owned=true
    const r=resume ? await rpc('thread/resume',{...opts,threadId:prior.threadId})
      : await rpc('thread/start',opts)
    const {thread}=r
    const threadId=thread.id
    check(thread,prior?.threadId ?? threadId)
    job=box.advance(job,'received',JSON.stringify({threadId}))
    if(thread.turns.length!==Number(resume) || (resume && thread.turns[0].id!==prior.turnId)
      || r.sandbox.type!=='readOnly' || r.approvalPolicy!=='never')
      throw Error('unexpected history or permissions')
    const text='No tools. Reply only with ACK '+id+' followed by a space and the reverse of '+body
    starts++
    const {turn}=await rpc('turn/start',{threadId,input:[{type:'text',text}]})
    job=box.advance(job,'running',JSON.stringify({threadId,turnId:turn.id}))
    const key=threadId+'/'+turn.id
    while(!completed.has(key)){
      if(failure()) throw failure()
      await delay(100)
    }
    if(completed.get(key)!=='completed') throw Error('turn '+completed.get(key))
  }
  const {threadId,turnId}=JSON.parse(job.receipt)
  // Replays need only a read. Resuming would acquire a writer.
  const {thread}=await rpc('thread/read',{threadId,includeTurns:true})
  check(thread,threadId)
  const turn=thread.turns[Number(resume)]
  const follow=box.get(project,base+'.resume')
  const count=resume || follow?.status==='done' ? 2 : 1
  if(thread.turns.length!==count || (resume && thread.turns[0].id!==prior.turnId) ||
    (!resume && count===2 && thread.turns[1].id!==JSON.parse(follow.receipt).turnId) ||
    turn.id!==turnId || turn.status!=='completed' ||
    turn.items.some(i=>!['userMessage','agentMessage','reasoning'].includes(i.type)) ||
    turn.items.filter(i=>i.type==='agentMessage').at(-1)?.text.trim()!==expected)
    throw Error('turn history or challenge mismatch')
  if(owned) job=box.advance(job,'done',expected)
  if(owned) await rpc('thread/unsubscribe',{threadId})
  if(box.ask(request).result!==expected || box.claim(project,to)) throw Error('replay failed')
  console.log({id,starts,turns:thread.turns.length,body,result:job.result,status:job.status})
}catch(error){
  if(owned && job.status!=='done') box.advance(job,'uncertain',error.message)
  console.error(error.message)
  process.exitCode=1
}finally{
  close()
  box.close()
}
