import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
export function appServer(timeout=90000,exe='codex'){
  const child = spawn(exe,['app-server','--listen','stdio://'],{windowsHide:true,stdio:'pipe'})
  child.stderr.resume()
  const lines = createInterface({input:child.stdout})
  const pending = new Map(), completed = new Map()
  let seq=0, stopped
  function stop(error){
    stopped=error
    for(const p of pending.values()) p.reject(error)
    pending.clear()
  }
  child.on('error',stop)
  child.stdin.on('error',stop)
  child.on('exit',()=>stop(Error('app-server exited')))
  const timer=setTimeout(()=>stop(Error('timeout')),timeout)
  const send = m=>child.stdin.write(JSON.stringify(m)+'\n')
  lines.on('line',line=>{
    let m
    try {m=JSON.parse(line)} catch {return}
    if(m.method==='turn/completed'){
      const {threadId,turn}=m.params
      completed.set(threadId+'/'+turn.id,turn.status)
    }else if(m.method && m.id!=null){
      send({id:m.id,error:{code:-32601,message:'unsupported in smoke test'}})
    }else if(pending.has(m.id)){
      const p=pending.get(m.id)
      pending.delete(m.id)
      if(m.error) p.reject(Error(p.method+': '+m.error.message))
      else p.resolve(m.result)
    }
  })
  function rpc(method,params){
    if(stopped) throw stopped
    return new Promise((resolve,reject)=>{
      pending.set(++seq,{resolve,reject,method})
      send({id:seq,method,params})
    })
  }
  async function initialize(){
    await rpc('initialize',{clientInfo:{name:'ask_local',version:'0.1.0'}})
    send({method:'initialized'})
  }
  function close(){
    clearTimeout(timer)
    child.stdin.end()
    setTimeout(()=>child.kill(),5000).unref()
  }
  return { rpc, initialize, close, completed, failure:()=>stopped }
}
