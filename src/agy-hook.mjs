import {DatabaseSync} from 'node:sqlite'
import {createHash,randomBytes} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {antigravityWorkspace,workspace} from './adapters.mjs'
import {validNative} from './routes.mjs'

const path=fileURLToPath(new URL('../.local/agy-tickets.sqlite',import.meta.url))
const hash=s=>createHash('sha256').update(s).digest('hex')
const fingerprint=(name,args)=>hash(JSON.stringify([name,Object.keys(args).sort().map(k=>[k,args[k]])]))
function tickets(fn){
  const db=new DatabaseSync(path)
  try{
    db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS tickets(key TEXT PRIMARY KEY, binding TEXT, native TEXT, expires INTEGER)')
    db.prepare('DELETE FROM tickets WHERE expires<=?').run(Date.now())
    return fn(db)
  }finally{db.close()}
}

export function consume(ticket,name,args){
  if(typeof ticket!=='string'||!/^[a-f0-9]{64}$/.test(ticket)) throw Error('invalid session identity')
  const row=tickets(db=>db.prepare('DELETE FROM tickets WHERE key=? RETURNING *').get(hash(ticket)))
  if(!row || row.expires<=Date.now() || row.binding!==fingerprint(name,args)) throw Error('invalid session identity')
  return row.native
}

export function hook(event){
  const {toolCall,conversationId,rootConversationId,workspacePaths}=event
  if(event.hookEventName!=='PreToolUse'||!toolCall) return {}
  const lazy=toolCall.name==='call_mcp_tool'
  const input=toolCall.args??{}
  if(lazy && input.ServerName!=='harness-ask') return {}
  const name=lazy?input.ToolName:toolCall.name.match(/^mcp_harness[-_]ask_(ask_[a-z]+)$/)?.[1]
  if(!/^ask_(whoami|join|invite|feedback|review|ping|tasks|status|hold|cancel|recover|abandon|resume|ack|inbox|reconcile|run|audit)$/.test(name)) return {}
  const raw=lazy?(input.Arguments??{}):input
  const args=typeof raw==='string'?JSON.parse(raw):raw
  if(!validNative('antigravity',conversationId) || (rootConversationId && rootConversationId!==conversationId) ||
    workspacePaths?.length!==1 || !args || typeof args!=='object' || Array.isArray(args) || 'askTicket' in args)
    throw Error('unverified call')
  const home=join(homedir(),'.gemini')
  workspace(antigravityWorkspace(conversationId,home),workspacePaths[0])
  const ticket=randomBytes(32).toString('hex')
  tickets(db=>db.prepare('INSERT INTO tickets VALUES(?,?,?,?)')
    .run(hash(ticket),fingerprint(name,args),conversationId,Date.now()+60000))
  const updated={...args,askTicket:ticket}
  return {overwrite:lazy?{Arguments:typeof raw==='string'?JSON.stringify(updated):updated}:{askTicket:ticket}}
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try {console.log(JSON.stringify(hook(JSON.parse(readFileSync(0,'utf8')))))}
  catch {console.log(JSON.stringify({decision:'deny',reason:'Harness Ask 无法验证反重力主会话和工作区。'}))}
}
