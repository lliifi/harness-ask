import { DatabaseSync } from 'node:sqlite'
import { randomUUID,createHash } from 'node:crypto'

export const legacyFeedback='codex/feedback'
export const feedbackAddress='codex/support'
export const homeProject='ai-harness_ask'
const address = /^(codex|antigravity|dsh)\/[a-z0-9_-]+$/
const required = s => typeof s === 'string' && s.trim().length > 0
export const decisionKey=j=>createHash('sha256').update(JSON.stringify(
  [j.project,j.id,j.sender,j.token,j.status,j.receipt])).digest('hex')
export class Mailbox {
  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS jobs (
        project TEXT, id TEXT, sender TEXT, recipient TEXT, body TEXT,
        status TEXT DEFAULT 'queued', due INTEGER DEFAULT 0,
        token TEXT, receipt TEXT, result TEXT,
        PRIMARY KEY(project,id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_turn ON jobs(project,recipient)
        WHERE status IN ('dispatching','received','running','uncertain');
      -- Pre-0.6 attempts must remain on their original native thread.
      CREATE UNIQUE INDEX IF NOT EXISTS one_tool_codex_turn ON jobs((1))
        WHERE (recipient='${legacyFeedback}' OR (project='${homeProject}' AND recipient='codex/manager'))
        AND status IN ('dispatching','received','running','uncertain');
      CREATE UNIQUE INDEX IF NOT EXISTS one_support_turn ON jobs(recipient)
        WHERE recipient='${feedbackAddress}' AND status IN ('dispatching','received','running','uncertain');
      CREATE TABLE IF NOT EXISTS workspaces (
        project TEXT PRIMARY KEY, cwd TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS dsh_routes (
        project TEXT PRIMARY KEY, native TEXT NOT NULL UNIQUE, cwd TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bindings (
        project TEXT, address TEXT, native TEXT UNIQUE NOT NULL,
        PRIMARY KEY(project,address)
      );
      CREATE TABLE IF NOT EXISTS invitations (
        project TEXT PRIMARY KEY, native TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
        status TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS invite_owners(project TEXT PRIMARY KEY,sender TEXT,generation TEXT);
      CREATE TABLE IF NOT EXISTS dispositions(
        token TEXT PRIMARY KEY,project TEXT,id TEXT,sender TEXT,action TEXT,prior TEXT,at INTEGER,
        lateReceipt TEXT,lateResult TEXT
      );
      CREATE TABLE IF NOT EXISTS agy_queue_v3 (
        project TEXT, id TEXT, reason TEXT, observed INTEGER, PRIMARY KEY(project,id)
      );
      CREATE TABLE IF NOT EXISTS job_events (
        seq INTEGER PRIMARY KEY, project TEXT, id TEXT, state TEXT, at INTEGER, evidence TEXT
      );
      CREATE INDEX IF NOT EXISTS job_history ON job_events(project,id,seq);
      CREATE UNIQUE INDEX IF NOT EXISTS one_ack ON job_events(project,id) WHERE state='acknowledged';
      CREATE TRIGGER IF NOT EXISTS job_created AFTER INSERT ON jobs BEGIN
        INSERT INTO job_events(project,id,state,at) VALUES(new.project,new.id,new.status,unixepoch());
      END;
      CREATE TRIGGER IF NOT EXISTS job_changed AFTER UPDATE OF status ON jobs WHEN old.status<>new.status BEGIN
        INSERT INTO job_events(project,id,state,at,evidence)
          VALUES(new.project,new.id,new.status,unixepoch(),CASE WHEN new.status='paused' THEN new.receipt END);
      END;
    `)
  }
  close() { this.db.close() }
  history({project,id}){
    return this.db.prepare('SELECT state,at FROM job_events WHERE project=? AND id=? ORDER BY seq').all(project,id)
  }
  notices(project,sender){
    return this.db.prepare(`SELECT j.id FROM jobs j WHERE j.project=? AND j.sender=? AND j.status='done'
      AND NOT EXISTS (SELECT 1 FROM job_events e WHERE e.project=j.project AND e.id=j.id AND e.state='acknowledged')
      ORDER BY j.rowid LIMIT 50`).all(project,sender).map(row=>row.id)
  }
  ack({project,id,sender}){
    if(!this.db.prepare("SELECT 1 FROM jobs WHERE project=? AND id=? AND sender=? AND status='done'").get(project,id,sender))
      throw Error('not completed')
    this.db.prepare("INSERT OR IGNORE INTO job_events(project,id,state,at) VALUES(?,?,'acknowledged',unixepoch())").run(project,id)
    return {id,acknowledged:true}
  }
  bind(project,address,native) {
    this.db.prepare('INSERT INTO bindings VALUES(?,?,?) ON CONFLICT(project,address) DO NOTHING')
      .run(project,address,native)
    if (this.db.prepare('SELECT native FROM bindings WHERE project=? AND address=?')
      .get(project,address)?.native !== native) throw Error('binding changed')
  }
  get(project,id) {
    return this.db.prepare('SELECT * FROM jobs WHERE project=? AND id=?').get(project,id)
  }
  ask({project,id,from,to,body},onCreate) {
    if (![project,id,from,to,body].every(required) || !/^[a-z0-9_-]+$/.test(project)
      || !address.test(from) || !address.test(to) || ([feedbackAddress,legacyFeedback].includes(to)
        ? !/^ws-[a-f0-9]{64}$/.test(project) || !/^[a-z]+\/s-[a-f0-9]{64}$/.test(from)
        : from.split('/')[0] === to.split('/')[0]))
      throw Error('invalid cross-harness request')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const inserted=this.db.prepare(`INSERT INTO jobs(project,id,sender,recipient,body) VALUES(?,?,?,?,?)
        ON CONFLICT(project,id) DO NOTHING`).run(project,id,from,to,body)
      const row = this.get(project,id)
      if (row.sender !== from || row.recipient !== to || row.body !== body) throw Error('id conflict')
      if(inserted.changes) onCreate?.(this,row)
      this.db.exec('COMMIT')
      return row
    } catch(error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  pause({project,id,receipt},evidence){
    this.db.prepare("UPDATE jobs SET status='paused',receipt=? WHERE project=? AND id=? AND status='queued' AND token IS NULL AND receipt IS ?")
      .run(evidence,project,id,receipt)
    return this.get(project,id)
  }
  resume({project,id,sender},digest){
    const changed=this.db.prepare("UPDATE jobs SET status='queued' WHERE project=? AND id=? AND sender=? AND status='paused' AND token IS NULL AND json_extract(receipt,'$.digest')=?")
      .run(project,id,sender,digest)
    return {...this.get(project,id),applied:!!changed.changes}
  }
  hold({project,id,sender}) {
    const changed=this.db.prepare("UPDATE jobs SET status='held' WHERE project=? AND id=? AND sender=? AND status IN ('queued','paused') AND token IS NULL")
      .run(project,id,sender)
    return {...this.get(project,id),applied:!!changed.changes}
  }
  claim(project,to,now = Date.now(),id = null,receipt = null,prepare=false) {
    return this.db.prepare(`UPDATE OR IGNORE jobs SET status='dispatching',token=?,receipt=?
      WHERE rowid=(SELECT rowid FROM jobs WHERE project=? AND recipient=? AND status='queued'
      AND due<=? ORDER BY rowid LIMIT 1) AND (? IS NULL OR id=?) AND (token IS NOT NULL OR receipt IS ?) AND NOT EXISTS
      (SELECT 1 FROM jobs WHERE project=? AND recipient=? AND status NOT IN ('queued','done','held'))
      RETURNING *`).get(randomUUID(),prepare?'prepared':null,project,to,now,id,id,receipt,project,to)
  }
  beginSend({project,id,token}){
    return this.db.prepare(`UPDATE jobs SET receipt='sending' WHERE project=? AND id=? AND token=?
      AND status='dispatching' AND receipt='prepared' RETURNING *`).get(project,id,token)
  }
  resolveAttempt({project,id,sender},action,digest){
    this.db.exec('BEGIN IMMEDIATE')
    try{
      const job=this.get(project,id)
      if(!job?.token || job.sender!==sender || digest!==decisionKey(job)) throw Error('stale attempt')
      const prepared=job.status==='dispatching' && job.receipt==='prepared'
      if(action==='recover' && prepared){
        this.db.prepare("UPDATE jobs SET status='queued',token=NULL,receipt=NULL,due=0 WHERE project=? AND id=?").run(project,id)
      }else if(action==='abandon' && ['dispatching','received','uncertain'].includes(job.status)){
        this.db.prepare("UPDATE jobs SET status='held' WHERE project=? AND id=?").run(project,id)
      }else throw Error('invalid disposition')
      this.db.prepare('INSERT INTO dispositions(token,project,id,sender,action,prior,at) VALUES(?,?,?,?,?,?,unixepoch())')
        .run(job.token,project,id,sender,action,JSON.stringify([job.status,job.receipt]))
      this.db.prepare('INSERT INTO job_events(project,id,state,at,evidence) VALUES(?,?,?,unixepoch(),?)')
        .run(project,id,action,digest)
      const result=this.get(project,id)
      this.db.exec('COMMIT')
      return result
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  late(job,proof){
    const {token,project,id}=job
    this.db.prepare(`UPDATE dispositions SET lateReceipt=?,lateResult=? WHERE token=? AND project=?
      AND id=? AND action='abandon' AND lateReceipt IS NULL`).run(proof.receipt,proof.answer,token,project,id)
  }
  lateResult({project,id,token}){
    return this.db.prepare('SELECT lateResult FROM dispositions WHERE project=? AND id=? AND token=?').get(project,id,token)?.lateResult
  }
  // Only retry if the adapter can prove no turn started.
  advance(job,next,value = '') {
    const edges = {
      dispatching:['received','running','queued','uncertain'],
      received:['running','uncertain'],
      running:['done','uncertain'],
      uncertain:['running','queued']
    }
    if (!edges[job.status]?.includes(next)) throw Error('invalid transition')
    const retry = next === 'queued'
    if (retry ? !Number.isSafeInteger(value) || value < 0 : !required(value)) throw Error('missing evidence')
    const receipt = next === 'uncertain' && job.receipt
      ? JSON.stringify({previous:job.receipt,reason:value}) : String(value)
    const row = this.db.prepare(`UPDATE jobs SET status=?,due=?,receipt=?,result=?
      WHERE project=? AND id=? AND token=? AND status=? RETURNING *`).get(
        next,retry ? value : 0,next === 'done' ? job.receipt : receipt,
        next === 'done' ? value : null,job.project,job.id,job.token,job.status)
    if (!row) throw Error('stale attempt')
    return row
  }
  inbox(project,recipient) {
    return this.db.prepare(`SELECT id,recipient AS reviewer,result FROM jobs
      WHERE project=? AND sender=? AND status='done' ORDER BY rowid`).all(project,recipient)
  }
}
