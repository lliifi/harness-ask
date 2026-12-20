import {deliver} from './delivery.mjs'
import {validNative} from './routes.mjs'
import {randomUUID} from 'node:crypto'

const recipient='antigravity/manager'
const invitation='Harness Ask 同项目收件邀请。仅当你已获用户指定为本项目反重力主管且确认愿意接收复核单时，调用 ask_join() 登记当前会话。否则请先向用户确认。此邀请不包含业务任务，不要执行或转发业务。'
const recovery={
  duplicate:'历史输入含同号。暂停待核实。用户确认误报后用 resume 和本次 digest，确认已手工提交后用 hold。',
  offline:'启动反重力并检查 Harness Ask Sidecar，恢复后按原号查状态。',
  outdated:'在反重力 Automations 重新加载 Harness Ask Sidecar。先核查历史排队单，禁止另行手发。',
  busy:'目标忙，等待空闲后自动检查，按原号查状态。',
  preflight:'检查原生会话、工作区、历史记录和 agentapi。不要手动补发。',
  legacy:'旧单未授权新版消费。如已手动处理，请由原发单会话确认后 hold。否则核对 Sidecar 已升级并在线后按原号 run。',
  held:'原单已隔离。核查手动提交或同号输入，禁止补发或冒认回执。',
  observing:'已领取，等待核验原生回复。若迟迟未完成，按原号 reconcile，不要另发。',
  blocked:'先对账同一收件端的前序单。',
  pending:'等待 Sidecar 领取，按原号查状态。',
  uncertain:'投递结果未核实，仅按原号 reconcile，禁止重发。',
  expired:'邀请已过期。确认仍需邀请后重新调用 invite。',
  changed:'目标名称、项目或绑定有变化，停止邀请并核对收件人。'
}
export const protocol=4
export function availability(beat){
  if(beat?.status!=='online') return 'offline'
  if(beat.protocol!==protocol) return 'outdated'
}
const info=reason=>reason?{reason,action:recovery[reason]}:{}
const binding=(db,p)=>db.prepare('SELECT native FROM bindings WHERE project=? AND address=?').get(p,recipient)?.native

export function invite(box,{project,cwd,from,ids},title,find,beat){
  if(from.startsWith('antigravity/')) throw Error('invalid cross-harness request')
  const native=find(title,cwd)
  if(!validNative('antigravity',native)) throw Error('no unique project conversation')
  const db=box.db
  const existing=binding(db,project)??ids.antigravity
  if(existing){
    if(existing!==native) throw Error('registration failed or occupied')
    return {status:'registered'}
  }
  const current=db.prepare('SELECT * FROM invitations WHERE project=?').get(project)
  const replace=current && (['changed','expired'].includes(current.status) ||
    (current.expires<=Date.now() && ['pending','busy','preflight'].includes(current.status)) ||
    (current.expires<=Date.now() && current.status==='sent' && current.native!==native))
  if(current && !replace && current.native!==native) throw Error('registration failed or occupied')
  if(current && !replace)
    return {status:current.status,...info(current.status)}
  const reason=availability(beat)
  if(reason) return {status:current?.status??'not_sent',...info(reason)}
  db.exec('BEGIN IMMEDIATE')
  try{
    if(binding(db,project)) throw Error('registration failed or occupied')
    if(replace && !db.prepare('DELETE FROM invitations WHERE project=? AND native=? AND status=? AND expires=?')
      .run(project,current.native,current.status,current.expires).changes) throw Error('stale invitation')
    db.prepare('INSERT OR IGNORE INTO workspaces VALUES(?,?)').run(project,cwd)
    db.prepare("INSERT INTO invitations VALUES(?,?,?,'pending',?)").run(project,native,title,Date.now()+300000)
    db.prepare('INSERT OR REPLACE INTO invite_owners VALUES(?,?,?)').run(project,from,randomUUID())
    db.exec('COMMIT')
  }catch(error){db.exec('ROLLBACK');throw error}
  const saved=db.prepare('SELECT native,status FROM invitations WHERE project=?').get(project)
  if(saved.native!==native) throw Error('registration failed or occupied')
  return {status:saved.status,...info(saved.status)}
}

export function cancelInvite(box,{project,from},title){
  const result=box.db.prepare(`DELETE FROM invitations WHERE project=? AND title=? AND status IN
    ('pending','busy','preflight','changed','expired','sent')
    AND EXISTS(SELECT 1 FROM invite_owners WHERE project=? AND sender=?)
    AND NOT EXISTS(SELECT 1 FROM bindings WHERE project=? AND address=?) RETURNING status`)
    .get(project,title,project,from,project,recipient)
  if(!result) throw Error('stale invitation')
  return {status:'cancelled',alreadySent:result.status==='sent'}
}

export async function processInvites(box,find,make){
  const {db}=box
  const update=db.prepare(`UPDATE invitations SET status=? WHERE project=? AND native=? AND status=?
    AND (SELECT generation FROM invite_owners WHERE project=invitations.project) IS ?`)
  for(const row of db.prepare(`SELECT * FROM invitations JOIN workspaces USING(project) LEFT JOIN invite_owners USING(project)
      WHERE status IN ('pending','busy','preflight')`).all()){
    const {project,native,cwd,title,status}=row
    const set=value=>update.run(value,project,native,status,row.generation).changes
    if(binding(db,project)) {set('changed');continue}
    if(row.expires<=Date.now()){set('expired');continue}
    try{
      const adapter=make(native,cwd)
      if(!(await adapter.inspect()).ready){set('busy');continue}
      if(find(title,cwd)!==native || binding(db,project)){set('changed');continue}
      if(row.expires<=Date.now()){set('expired');continue}
      if(!set('dispatching')) continue
      try{
        await adapter.send(invitation)
        update.run('sent',project,native,'dispatching',row.generation)
      }catch{update.run('uncertain',project,native,'dispatching',row.generation)}
    }catch{set('preflight')}
  }
}

export function queueInfo(box,j,beat){
  if(j.status==='paused') return {...info('duplicate'),evidence:JSON.parse(j.receipt)}
  if(j.recipient!==recipient) return {}
  if(j.status==='uncertain') return info('uncertain')
  if(j.status==='held') return info('held')
  if(['dispatching','received','running'].includes(j.status)) return info(availability(beat)??'observing')
  if(j.status!=='queued') return {}
  const q=box.db.prepare('SELECT reason FROM agy_queue_v3 WHERE project=? AND id=?').get(j.project,j.id)
  const worker=availability(beat)
  if(!q) return {...info('legacy'),worker:worker??'online',workerAction:recovery[worker]}
  if(worker) return info(worker)
  const prior=box.db.prepare(`SELECT 1 FROM jobs WHERE project=? AND recipient=? AND status NOT IN ('done','held')
    AND rowid < (SELECT rowid FROM jobs WHERE project=? AND id=?)`).get(j.project,recipient,j.project,j.id)
  return info(prior?'blocked':q.reason)
}

export function arm(box,j){
  if(j.status==='queued' && j.recipient===recipient)
    box.db.prepare("INSERT OR IGNORE INTO agy_queue_v3(project,id,reason) VALUES(?,?,'pending')").run(j.project,j.id)
}

export async function processQueue(box,homeProject,root,make){
  const {db}=box
  const next=db.prepare(`SELECT j.*,b.native,w.cwd,q.reason FROM jobs j
    JOIN bindings b ON b.project=j.project AND b.address=j.recipient
    LEFT JOIN workspaces w ON w.project=j.project
    LEFT JOIN agy_queue_v3 q ON q.project=j.project AND q.id=j.id
    WHERE j.recipient=? AND j.status NOT IN ('done','held') AND j.rowid=(
      SELECT min(rowid) FROM jobs WHERE project=j.project AND recipient=j.recipient AND status NOT IN ('done','held'))
    ORDER BY j.rowid`)
  for(const j of next.all(recipient)){
    if(j.status==='paused' || (j.status==='queued' && !j.reason)) continue
    const note=value=>db.prepare('UPDATE agy_queue_v3 SET reason=? WHERE project=? AND id=?').run(value,j.project,j.id)
    try{
      const adapter=make(j.native,j.project===homeProject?root:j.cwd)
      const result=await deliver(box,j,adapter,{timeout:0,background:true})
      if(result.status==='queued') note('busy')
      if(result.status==='received'){
        const now=Date.now()
        const since=db.prepare('UPDATE agy_queue_v3 SET observed=coalesce(observed,?) WHERE project=? AND id=? RETURNING observed')
          .get(now,j.project,j.id)
        if(since && now-since.observed>=60000)
          box.advance(result,'uncertain','no verified response before timeout')
      }
    }catch{note('preflight')}
  }
}
