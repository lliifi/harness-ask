import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

export const feedbackAddress='codex/feedback'
export const homeProject='ai-harness_ask'
const address = /^(codex|antigravity|dsh)\/[a-z0-9_-]+$/
const required = s => typeof s === 'string' && s.trim().length > 0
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
      -- All feedback and ordinary home reviews share one native Codex thread.
      CREATE UNIQUE INDEX IF NOT EXISTS one_tool_codex_turn ON jobs((1))
        WHERE (recipient='${feedbackAddress}' OR (project='${homeProject}' AND recipient='codex/manager'))
        AND status IN ('dispatching','received','running','uncertain');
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
      CREATE TABLE IF NOT EXISTS agy_queue (
        project TEXT, id TEXT, reason TEXT, observed INTEGER, PRIMARY KEY(project,id)
      );
    `)
  }
  close() { this.db.close() }
  bind(project,address,native) {
    this.db.prepare('INSERT INTO bindings VALUES(?,?,?) ON CONFLICT(project,address) DO NOTHING')
      .run(project,address,native)
    if (this.db.prepare('SELECT native FROM bindings WHERE project=? AND address=?')
      .get(project,address)?.native !== native) throw Error('binding changed')
  }
  get(project,id) {
    return this.db.prepare('SELECT * FROM jobs WHERE project=? AND id=?').get(project,id)
  }
  ask({project,id,from,to,body}) {
    if (![project,id,from,to,body].every(required) || !/^[a-z0-9_-]+$/.test(project)
      || !address.test(from) || !address.test(to) || (to===feedbackAddress
        ? !/^ws-[a-f0-9]{64}$/.test(project) || !/^[a-z]+\/s-[a-f0-9]{64}$/.test(from)
        : from.split('/')[0] === to.split('/')[0]))
      throw Error('invalid cross-harness request')
    this.db.prepare(`INSERT INTO jobs(project,id,sender,recipient,body) VALUES(?,?,?,?,?)
      ON CONFLICT(project,id) DO NOTHING`).run(project,id,from,to,body)
    const row = this.get(project,id)
    if (row.sender !== from || row.recipient !== to || row.body !== body) throw Error('id conflict')
    return row
  }
  hold({project,id,sender}) {
    this.db.prepare("UPDATE jobs SET status='held' WHERE project=? AND id=? AND sender=? AND status='queued' AND token IS NULL")
      .run(project,id,sender)
    return this.get(project,id)
  }
  claim(project,to,now = Date.now(),id = null) {
    return this.db.prepare(`UPDATE OR IGNORE jobs SET status='dispatching',token=?,receipt=NULL
      WHERE rowid=(SELECT rowid FROM jobs WHERE project=? AND recipient=? AND status='queued'
      AND due<=? ORDER BY rowid LIMIT 1) AND (? IS NULL OR id=?) AND NOT EXISTS
      (SELECT 1 FROM jobs WHERE project=? AND recipient=? AND status NOT IN ('queued','done','held'))
      RETURNING *`).get(randomUUID(),project,to,now,id,id,project,to)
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
