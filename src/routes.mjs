import {createHash} from 'node:crypto'
import {realpathSync} from 'node:fs'
import {isAbsolute} from 'node:path'

const hash=value=>createHash('sha256').update(value).digest('hex')
export const validNative=(name,id)=>typeof id==='string' &&
  (name==='dsh'?id.startsWith('session-'):true) &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(name==='dsh'?id.slice(8):id)

export async function route(box,base,identity,lookup,join=false){
  const names=Object.keys(identity).filter(k=>identity[k]!=null)
  if(!names.length) throw Error('missing session identity')
  if(names.length!==1) throw Error('conflicting session identity')
  const name=names[0], native=identity[name]
  if(!Object.hasOwn(base.ids,name)) throw Error('host disabled')
  if(!validNative(name,native)) throw Error('invalid session identity')
  if(base.ids[name]===native) return {...base,from:name+'/manager'}
  const result=await workspaceRoute(box,base,name,native,lookup,join)
  // Sender address stays stable even if this session later becomes a receiver.
  return {...result,from:name+'/s-'+hash(native)}
}

// Local provisioning only. MCP never accepts a native ID as a tool argument.
export async function registerRecipient(box,base,name,native,lookup,expected){
  if(!Object.hasOwn(base.ids,name) || !validNative(name,native) || !expected)
    throw Error('invalid recipient')
  return workspaceRoute(box,base,name,native,lookup,true,expected)
}

export async function registerDshBridge(box,base,native,lookup,expected,projectDir){
  if(!validNative('dsh',native) || !expected || !projectDir) throw Error('invalid recipient')
  return workspaceRoute(box,base,'dsh',native,lookup,true,expected,projectDir)
}

async function workspaceRoute(box,base,name,native,lookup,join,expected,projectDir){
  let cwd
  try {
    const actual=await lookup(name,native)
    if(!isAbsolute(actual)) throw Error()
    cwd=realpathSync.native(actual)
  } catch {throw Error('cannot verify native workspace')}
  if(expected && cwd!==realpathSync.native(expected)) throw Error('workspace mismatch')
  if(cwd===realpathSync.native(base.cwd)) throw Error('reserved workspace')
  const {db}=box
  const actualDir=cwd
  if(projectDir){
    cwd=realpathSync.native(projectDir)
    if(cwd===realpathSync.native(base.cwd)) throw Error('reserved workspace')
  }else if(name==='dsh'){
    const bridge=db.prepare('SELECT d.cwd,w.cwd AS destination FROM dsh_routes d JOIN workspaces w USING(project) WHERE d.native=?').get(native)
    if(bridge){
      if(bridge.cwd!==actualDir) throw Error('workspace mismatch')
      cwd=bridge.destination
    }
  }
  const project='ws-'+hash(cwd)
  if(join){
    db.exec('BEGIN IMMEDIATE')
    try {
      if(name==='antigravity'){
        const pending=db.prepare(`SELECT native FROM invitations WHERE project=? AND
          status NOT IN ('changed','expired') AND expires>?`).get(project,Date.now())
        if(pending && pending.native!==native) throw Error('different invited conversation')
      }
      db.prepare('INSERT OR IGNORE INTO workspaces VALUES(?,?)').run(project,cwd)
      box.bind(project,name+'/manager',native)
      if(projectDir){
        db.prepare('INSERT OR IGNORE INTO dsh_routes VALUES(?,?,?)').run(project,native,actualDir)
        if(!db.prepare('SELECT 1 FROM dsh_routes WHERE project=? AND native=? AND cwd=?').get(project,native,actualDir))
          throw Error('bridge conflict')
      }
      db.exec('COMMIT')
    } catch {
      db.exec('ROLLBACK')
      throw Error('registration failed or occupied')
    }
  }
  const ids={}
  for(const row of db.prepare('SELECT address,native FROM bindings WHERE project=?').all(project)){
    const key=row.address.split('/')[0]
    if(!Object.hasOwn(base.ids,key)) continue
    if(row.address!==key+'/manager' || !validNative(key,row.native))
      throw Error('invalid manager binding')
    ids[key]=row.native
  }
  const bridge=db.prepare('SELECT native,cwd FROM dsh_routes WHERE project=?').get(project)
  if(bridge && base.ids.dsh && bridge.native!==ids.dsh) throw Error('invalid manager binding')
  return {project,cwd,ids,dshCwd:bridge?.cwd??cwd}
}
